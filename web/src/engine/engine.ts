/**
 * PreviewEngine: master clock + video pool + sound pool (animations) + compositor + subtitle layer.
 *
 * It renders the project at the current time into a canvas, using the
 * proxies (and the original when paused, for detail). It knows nothing about
 * the UI; the UI calls play/pause/seek and listens to "time"/"state".
 *
 * HyperFrames animations: the WebM of the current version when it exists,
 * otherwise live (LiveLayer, HTML-in-Canvas) when the browser supports it,
 * otherwise the WebM once it is rendered (src/core/render-policy.ts).
 */
import { duckPlan, type ClipDuck } from "../../../src/core/ducking.js";
import { backdropPlacement, backdropSigma, canHaveBackdrop, cropOf, croppedPlacement, flipOf, placeClip, uncroppedPlacement } from "../../../src/core/layout.js";
import { cropAt, transformAt } from "../../../src/core/animation.js";
import { opacityAt, resolveTimeline, sourceTimeAt, type ResolvedClip, type ResolvedTimeline, type SourceInfo } from "../../../src/core/timeline.js";
import { previewSource } from "../../../src/core/render-policy.js";
import { customValues, type VariableValues } from "../../../src/core/hf-variables.js";

import { frameSize, isAnimationAsset, resolveKeyColor, type Project } from "../../../src/schema/project.js";
import type { ProjectSnapshot } from "../../../src/server/types.js";
import { Compositor, type DrawItem } from "./compositor.js";
import { Grades } from "./grades.js";
import { SoundPool } from "./sound-pool.js";
import { SubtitleLayer, setCustomCaptionState } from "./subtitles.js";
import { LOOKAHEAD, VideoPool } from "./video-pool.js";
import { Leads, StartGate } from "./follow.js";
import { MAX_PREVIEW_RATE } from "./shuttle.js";
import { htmlInCanvasForm, LiveLayer, type LiveClip } from "./live-layer.js";
import { reportActivity } from "../activity.js";

export interface EngineEvents {
  time: number;
  state: { playing: boolean };
  /** The preview's speed changed (1 again at every stop). */
  rate: number;
  timeline: ResolvedTimeline | null;
  error: string;
}

type Listener<T> = (v: T) => void;

export class PreviewEngine {
  private compositor: Compositor;
  private pool: VideoPool;
  /** Sounds inside HyperFrames animations. */
  private sounds: SoundPool;
  private subs: SubtitleLayer;
  /** Live animations (null: this browser has no HTML-in-Canvas). */
  private live: LiveLayer | null = null;
  /** The frame waits for the live captures of this tick (drawn in their paint event). */
  private drawPending = false;
  /** Show animations live even when their video is ready (tests, comparisons). */
  preferLive = false;
  /** "Wait for the video" (slow computers): animations are not played live; the clip waits for its render. */
  waitForVideo = false;
  /** Fixed capture resolution of live animations (null: about their size on the preview canvas). */
  liveQuality: number | null = null;
  private images = new Map<string, HTMLImageElement>();
  /** Photos with their background removed (by URL of the cut-out PNG). */
  private cutoutImages = new Map<string, HTMLImageElement>();
  private snapshot: ProjectSnapshot | null = null;
  private duckMemo: { tl: ResolvedTimeline; speech: unknown; plan: Map<string, ClipDuck> } | null = null;

  /** Automatic ducking curves of the timeline (worked out again when the timeline or the speech changes). */
  duckFor(tl: ResolvedTimeline): Map<string, ClipDuck> {
    const speech = this.snapshot?.speech;
    if (this.duckMemo?.tl !== tl || this.duckMemo.speech !== speech) this.duckMemo = { tl, speech, plan: duckPlan(tl.clips, speech) };
    return this.duckMemo.plan;
  }
  private project: Project | null = null;
  timeline: ResolvedTimeline | null = null;

  private _time = 0;
  private _playing = false;
  private wall0 = 0;
  private t0 = 0;
  /** Play was just pressed: the clock stays on `t0` until the elements with sound run. */
  private held = false;
  /** Timeline seconds per second of wall time while playing (1 unless the person sped the preview up). */
  private _rate = 1;
  /** Play stops here (the marked range's end), or null. */
  private stopAt: number | null = null;
  private gate = new StartGate();
  private raf = 0;
  private listeners = new Map<keyof EngineEvents, Set<Listener<never>>>();
  /** Max preview canvas size (longest side, device px). */
  maxPreviewSide = 1280;
  private displaySize = { width: 0, height: 0 };
  /** Preview zoom: CSS px per frame px, or null to fit the area. */
  private zoom: number | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    overlay: HTMLElement,
    private readonly mediaHost: HTMLElement,
  ) {
    this.compositor = new Compositor(canvas);
    const leads = new Leads();
    this.pool = new VideoPool({
      container: mediaHost,
      urlFor: (c, variant) => this.mediaUrl(c.asset.id, variant),
      leads,
    });
    this.sounds = new SoundPool(mediaHost, leads);
    this.subs = new SubtitleLayer(overlay);
    const form = htmlInCanvasForm();
    if (form) {
      this.live = new LiveLayer(form);
      this.live.onFrame = () => this.flushDraw();
    }
    this.raf = requestAnimationFrame(this.tick);
  }

  // ---------- public API ----------

  get time(): number {
    return this._time;
  }
  get playing(): boolean {
    return this._playing;
  }
  /** The preview's speed. It lives only while playing: every stop puts it back to 1. */
  get rate(): number {
    return this._rate;
  }
  get duration(): number {
    return this.timeline?.duration ?? 0;
  }
  get fps(): number {
    return this.timeline?.fps ?? 30;
  }
  /** The browser can show animations live (HTML-in-Canvas). */
  get liveSupported(): boolean {
    return !!this.live;
  }
  /** Ids of the clips drawn live right now (debug, tests). */
  get liveClips(): string[] {
    const tl = this.timeline;
    return tl ? tl.clips.filter((c) => this.isLive(c)).map((c) => c.clip.id) : [];
  }
  set hqWhenPaused(v: boolean) {
    this.pool.hqEnabled = v;
  }
  get hqWhenPaused(): boolean {
    return this.pool.hqEnabled;
  }

  on<K extends keyof EngineEvents>(ev: K, fn: Listener<EngineEvents[K]>): () => void {
    let set = this.listeners.get(ev);
    if (!set) this.listeners.set(ev, (set = new Set()));
    set.add(fn as Listener<never>);
    return () => set.delete(fn as Listener<never>);
  }

  /** Swap only the project (live edits): cheaper than a full snapshot. */
  setProject(project: Project): void {
    if (!this.snapshot) return;
    this.setSnapshot({ ...this.snapshot, project });
  }

  setSnapshot(s: ProjectSnapshot): void {
    this.snapshot = s;
    this.project = s.project;
    try {
      const sources = new Map<string, SourceInfo>(Object.entries(s.media));
      // Clips of missing files are left out; the header reports the missing files.
      this.timeline = resolveTimeline(s.project, sources, { skipMissing: true });
    } catch (e) {
      this.timeline = null;
      this.emit("error", (e as Error).message);
    }
    setCustomCaptionState(s.captionAnimation);
    this.subs.setFonts((s as { fonts?: string[] }).fonts ?? []);
    this.subs.setProject(s.project, this.timeline);
    this.preloadImages();
    this.relayout();
    // A broken timeline (e.g. media info not there yet) has no duration: keep the playhead.
    if (this.timeline && this._time > this.duration) this.seek(this.duration);
    this.emit("timeline", this.timeline);
  }

  play(): void {
    if (this._playing || !this.timeline) return;
    if (this._time >= this.duration - 1e-3) this._time = 0;
    this._playing = true;
    this.t0 = this._time;
    this.wall0 = performance.now();
    this.held = true;
    this.gate.hold(this.wall0);
    this.emit("state", { playing: true });
  }

  pause(): void {
    if (!this._playing) return;
    // Read first: while the clock is held the time since Play was not played.
    const at = this.clockTime();
    this._playing = false;
    this.held = false;
    this._time = this.snapToFrame(at);
    this.stopAt = null;
    this.resetRate();
    this.emit("state", { playing: false });
    this.emit("time", this._time);
  }

  /** Changes the speed of what is playing (1 to MAX_PREVIEW_RATE); nothing while paused. */
  setRate(rate: number): void {
    if (!this._playing) return;
    const next = Math.min(MAX_PREVIEW_RATE, Math.max(1, rate));
    if (next === this._rate) return;
    // The clock goes on from where it is, at the new pace.
    if (!this.held) {
      this.t0 = this.clockTime();
      this.wall0 = performance.now();
    }
    this._rate = next;
    this.emit("rate", next);
  }

  private resetRate(): void {
    if (this._rate === 1) return;
    this._rate = 1;
    this.emit("rate", 1);
  }

  /** Plays from `start` and stops on `end`. A pause or a seek ends it early. */
  playRange(start: number, end: number): void {
    if (!this.timeline) return;
    const a = Math.max(0, Math.min(this.duration, start));
    const b = Math.max(0, Math.min(this.duration, end));
    if (b - a < 1 / this.fps) return;
    this.pause();
    this.seek(a); // clears stopAt
    this.stopAt = b;
    this.play();
  }

  toggle(): void {
    if (this._playing) this.pause();
    else this.play();
  }

  seek(t: number): void {
    this.stopAt = null;
    this._time = Math.max(0, Math.min(this.duration, t));
    this.t0 = this._time;
    this.wall0 = performance.now();
    if (this.held) this.gate.hold(this.wall0);
    this.emit("time", this._time);
  }

  step(frames: number): void {
    this.pause();
    this.seek(this.snapToFrame(this._time) + frames / this.fps);
  }

  /** Display size of the preview area (CSS px); the canvas keeps the frame aspect inside it. */
  setDisplaySize(width: number, height: number): void {
    this.displaySize = { width, height };
    this.relayout();
  }

  /**
   * Preview zoom (CSS px per frame px; null fits the area). Only the size on screen changes:
   * the canvas keeps its `maxPreviewSide` cap, so zooming in costs no more than fitting.
   */
  setZoom(zoom: number | null): void {
    this.zoom = zoom;
    this.relayout();
  }

  get previewZoom(): number | null {
    return this.zoom;
  }

  /** The scale that fits the frame in the area (what "Fit" shows). */
  get fitScale(): number {
    if (!this.project) return 1;
    const frame = frameSize(this.project);
    const { width, height } = this.displaySize;
    return width && height ? Math.min(width / frame.width, height / frame.height) : 1;
  }

  /** Resolves when every visible clip shows the exact frame for the current time. */
  async ready(timeoutMs = 10_000): Promise<void> {
    const until = performance.now() + timeoutMs;
    for (;;) {
      const tl = this.timeline;
      const imagesOk = [...this.images.values()].every((i) => i.complete);
      const live = tl ? tl.clips.filter((c) => this.isLive(c)) : [];
      const liveOk = live.every((c) => !c.visible || this._time < c.start || this._time >= c.end || this.live!.settled(c.clip.id, sourceTimeAt(c, this._time)));
      // An animation still waiting for its video (no live picture) has nothing to wait for yet.
      if (tl && imagesOk && liveOk && this.pool.settled(tl.clips.filter((c) => !this.isLive(c) && !this.awaitingVideo(c)), this._time, tl.fps)) {
        // Two frames: one to upload the textures, one to be sure it was drawn.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return;
      }
      if (performance.now() > until) throw new Error("preview not ready (timeout)");
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** CSS px on screen per output-frame px. */
  get displayScale(): number {
    const frame = this.project ? frameSize(this.project) : { width: 1080, height: 1920 };
    return (this.canvas.clientWidth || 1) / frame.width;
  }

  /** Visible clips at the current time, topmost first, with their placement (for hit tests). */
  clipsAtNow(): { clip: ResolvedClip; placement: ReturnType<typeof placeClip> }[] {
    const tl = this.timeline;
    if (!tl) return [];
    const frame = { width: tl.width, height: tl.height };
    return tl.clips
      .filter((c) => c.visible && this._time >= c.start && this._time < c.end)
      .map((c) => ({ clip: c, placement: placementAt(c, frame, this._time) }))
      .reverse();
  }

  /**
   * Color "#RRGGBB" of a clip's ORIGINAL pixels (before chroma key) at
   * normalized source coords (u, v) — used by the eyedropper.
   */
  sampleSource(clipId: string, u: number, v: number): string | null {
    const c = this.timeline?.clips.find((c) => c.clip.id === clipId);
    if (!c) return null;
    const src = this.sourceFor(c);
    // A video that is seeking or loading has no picture to read.
    if (!src || (src instanceof HTMLVideoElement && src.readyState < 2)) return null;
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src instanceof HTMLImageElement ? src.naturalWidth : src.width;
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src instanceof HTMLImageElement ? src.naturalHeight : src.height;
    if (!w || !h) return null;
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(src, 0, 0);
    // Average a small square: compression noise makes single pixels unreliable.
    const r = Math.max(1, Math.round(Math.min(w, h) / 200));
    const x = Math.min(w - 1, Math.max(0, Math.round(u * w)));
    const y = Math.min(h - 1, Math.max(0, Math.round(v * h)));
    const x0 = Math.max(0, x - r);
    const y0 = Math.max(0, y - r);
    const d = ctx.getImageData(x0, y0, Math.min(w - x0, 2 * r + 1), Math.min(h - y0, 2 * r + 1)).data;
    let R = 0, G = 0, B = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      R += d[i];
      G += d[i + 1];
      B += d[i + 2];
      n++;
    }
    const hex = (x: number) => Math.round(x / n).toString(16).padStart(2, "0");
    return `#${hex(R)}${hex(G)}${hex(B)}`.toUpperCase();
  }

  /**
   * Silences the animations' sounds of the main preview (an open sequence
   * plays the composition's own sounds instead): their elements are released.
   */
  suspendSounds(on: boolean): void {
    this.soundsSuspended = on;
  }
  private soundsSuspended = false;

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.pool.destroy();
    this.sounds.destroy();
    this.live?.destroy();
    this.subs.destroy();
  }

  // ---------- internals ----------

  private emit<K extends keyof EngineEvents>(ev: K, v: EngineEvents[K]): void {
    for (const fn of this.listeners.get(ev) ?? []) (fn as Listener<EngineEvents[K]>)(v);
  }

  private mediaUrl(assetId: string, variant: "proxy" | "original"): string {
    const m = this.snapshot?.media[assetId];
    const base = m?.url ?? `/media/${encodeURIComponent(assetId)}`;
    const sep = base.includes("?") ? "&" : "?";
    if (variant === "original" || !m?.proxyReady) return `${base}${sep}variant=original`;
    return `${base}${sep}variant=proxy`;
  }

  private clockTime(): number {
    return this.held ? this.t0 : this.t0 + ((performance.now() - this.wall0) / 1000) * this._rate;
  }

  /**
   * At Play the clock waits for the elements with sound to run, then starts from where they
   * are: they take a moment (long on a Bluetooth output), and a clock that left without them
   * would have them jump to catch it.
   */
  private startClock(gate: StartGate): void {
    const now = performance.now();
    const ahead = gate.settle(now);
    if (ahead === null) return;
    this.held = false;
    // `ahead` is wall seconds, the clock counts timeline seconds.
    this.t0 = this._time + ahead * this._rate;
    this.wall0 = now;
  }

  private snapToFrame(t: number): number {
    return Math.round(t * this.fps) / this.fps;
  }

  private preloadImages(): void {
    if (!this.project) return;
    for (const a of this.project.assets) {
      if (a.type !== "image" || this.images.has(a.id)) continue;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = this.mediaUrl(a.id, "original");
      this.images.set(a.id, img);
    }
  }

  private relayout(): void {
    if (!this.project) return;
    const frame = frameSize(this.project);
    const { width: dw, height: dh } = this.displaySize;
    if (!dw || !dh) return;
    const k = this.zoom ?? Math.min(dw / frame.width, dh / frame.height);
    const cssW = Math.floor(frame.width * k);
    const cssH = Math.floor(frame.height * k);
    const dpr = window.devicePixelRatio || 1;
    const px = Math.min(1, this.maxPreviewSide / Math.max(frame.width, frame.height), (k * dpr));
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.compositor.configure(frame, Math.round(frame.width * px), Math.round(frame.height * px), this.project.format.background);
    this.subs.layout(cssW, cssH);
  }

  private tick = (): void => {
    this.raf = requestAnimationFrame(this.tick);
    const tl = this.timeline;
    if (!tl || !this.project) return;

    if (this._playing) {
      const t = this.clockTime();
      const stop = this.stopAt !== null && t >= this.stopAt ? this.stopAt : t >= tl.duration ? tl.duration : null;
      if (stop !== null) {
        this._time = stop;
        this._playing = false;
        this.held = false;
        this.stopAt = null;
        this.resetRate();
        this.emit("state", { playing: false });
      } else this._time = t;
      this.emit("time", this._time);
    }

    if (this._playing) reportActivity();
    const t = this._time;
    const live = this.live ? tl.clips.filter((c) => this.isLive(c)) : [];
    const voice = this.snapshot?.voice;
    const duck = this.duckFor(tl);
    const gate = this.held ? this.gate.open() : undefined;
    const rate = this._playing ? this._rate : 1;
    this.pool.sync(live.length ? tl.clips.filter((c) => !live.includes(c)) : tl.clips, t, this._playing, tl.fps, voice, duck, this.snapshot?.cutout, gate, this.snapshot?.reversed, rate);
    // The video just got ready: keep the live frame until the video shows this instant.
    const handover = this.live ? tl.clips.filter((c) => this.handingOver(c, t)) : [];
    if (this.live) this.live.sync(this.liveSpecs([...live, ...handover], t));
    this.sounds.sync(this.soundsSuspended ? [] : tl.clips, t, this._playing, voice, duck, gate, rate);
    if (gate) this.startClock(gate);
    this.subs.update(t);
    // A paint that never came (hidden window): draw with what there is.
    if (this.drawPending) this.flushDraw();
    // Live captures arrive in this frame's paint event: draw then, so the
    // animation and the video under it show the same instant.
    if (this.live?.pending) this.drawPending = true;
    else this.compositor.draw(this.drawList(tl, t), this._playing);
  };

  private flushDraw(): void {
    if (!this.drawPending) return;
    this.drawPending = false;
    const tl = this.timeline;
    if (tl && this.project) this.compositor.draw(this.drawList(tl, this._time), this._playing);
  }

  /** True when the clip is an animation drawn live (no video of its current version, or preferLive). */
  private isLive(c: ResolvedClip): boolean {
    if (!this.live || !isAnimationAsset(c.asset)) return false;
    const hf = this.snapshot?.media[c.asset.id]?.hyperframes;
    if (!hf?.live) return false;
    const src = previewSource({
      videoReady: hf.status === "ready",
      // Waiting for the video: live only for a clip with its own values (its video is made at export).
      liveSupported: !this.waitForVideo || !!this.clipValues(c),
      liveFailed: this.live.failed.has(`${c.clip.id}|${hf.live}`),
      // The background render has the defaults: a clip with its own values is shown live.
      preferLive: this.preferLive || !!this.clipValues(c),
    });
    return src === "live";
  }

  /** An animation shown neither live nor from its video yet (its render is still missing). */
  private awaitingVideo(c: ResolvedClip): boolean {
    if (!isAnimationAsset(c.asset)) return false;
    const hf = this.snapshot?.media[c.asset.id]?.hyperframes;
    return !!hf && hf.status !== "ready" && !this.isLive(c);
  }

  /** An animation whose video became ready while it was live, before the video shows the frame. */
  private handingOver(c: ResolvedClip, t: number): boolean {
    if (!this.live || !isAnimationAsset(c.asset) || this.isLive(c) || !this.live.frameFor(c.clip.id)) return false;
    if (t < c.start || t >= c.end) return false;
    return !this.pool.settled([c], t, this.fps);
  }

  /** A clip's values of its animation's variables that differ from the defaults. */
  private clipValues(c: ResolvedClip): VariableValues | undefined {
    if (!c.clip.variables) return undefined;
    return customValues(c.clip.variables, this.snapshot?.media[c.asset.id]?.hyperframes?.variables);
  }

  /** The live clips on screen now or starting within LOOKAHEAD seconds. */
  private liveSpecs(clips: ResolvedClip[], t: number): LiveClip[] {
    const out: LiveClip[] = [];
    const frame = { width: tl0(this.timeline).width, height: tl0(this.timeline).height };
    // Preview canvas px per frame px: a composition is captured at about the size it has on screen.
    const px = this.canvas.width / (frame.width || 1);
    for (const c of clips) {
      if (!c.visible) continue;
      const active = t >= c.start && t < c.end;
      if (!active && !(c.start > t && c.start - t <= LOOKAHEAD * this._rate)) continue;
      out.push({
        clipId: c.clip.id,
        url: this.snapshot!.media[c.asset.id].hyperframes!.live!,
        width: c.source.width,
        height: c.source.height,
        active,
        time: active ? sourceTimeAt(c, t) : c.srcIn,
        scale: this.liveQuality ?? Math.min(1, ((px * placementAt(c, frame, Math.max(t, c.start)).width) / (c.source.width || 1)) * 1.1),
        variables: this.clipValues(c),
      });
    }
    return out;
  }

  /** Clip being cropped on the preview: its whole picture is drawn faintly under the crop. */
  cropGhost: string | null = null;

  /** The clips' colour tables (clip.color), shared with the inspector for the state of a LUT file. */
  readonly grades = new Grades();
  /** Clip shown without its colour for now ("hold to see the original"). */
  plainColor: string | null = null;

  private drawList(tl: ResolvedTimeline, t: number): DrawItem[] {
    const frame = { width: tl.width, height: tl.height };
    const items: DrawItem[] = [];
    for (const c of tl.clips) {
      if (!c.visible || t < c.start || t >= c.end) continue;
      const source = this.sourceFor(c);
      if (!source) continue;
      const key = c.clip.chromaKey?.enabled ? c.clip.chromaKey : undefined;
      const size = { width: c.source.width, height: c.source.height };
      const crop = cropOf(cropAt(c.clip, t - c.clip.start));
      const fl = flipOf(c.clip.transform);
      const flip = fl ? ([fl.h, fl.v] as [boolean, boolean]) : undefined;
      const grade = this.plainColor === c.clip.id ? undefined : this.grades.at(c.clip, t - c.clip.start);
      if (this.cropGhost === c.clip.id) {
        // Crop mode on the preview: the whole picture, faint, under the cropped one (as in Canva).
        const p = placementAt(c, frame, t);
        items.push({
          key: `ghost:${c.clip.id}`,
          source,
          dynamic: c.source.kind !== "image",
          placement: { ...uncroppedPlacement(p, crop), opacity: p.opacity * 0.35 },
          sourceSize: size,
          flip,
          grade,
        });
      }
      // Background removed: the backdrop is still the whole picture (as in the render), from the plain proxy.
      const bdSource =
        this.snapshot?.cutout?.[c.clip.id]?.state === "ready" ? (c.source.kind === "image" ? this.plainImage(c) : this.pool.plainFor(c.clip.id)) : source;
      if (c.clip.backdrop && bdSource && canHaveBackdrop(c.source.kind, c.source.alpha)) {
        // Blurred copy filling the frame, under the clip.
        items.push({
          key: `bd:${c.clip.id}`,
          source: bdSource,
          dynamic: c.source.kind !== "image",
          placement: { ...backdropPlacement(size, frame), opacity: opacityAt(c, t) },
          sourceSize: size,
          blur: backdropSigma(c.clip.backdrop.blur, frame),
          flip,
          grade,
        });
      }
      items.push({
        key: c.source.kind === "image" ? `img:${source instanceof HTMLImageElement ? source.src : c.asset.id}` : source instanceof HTMLCanvasElement ? `live:${c.clip.id}` : `clip:${c.clip.id}`,
        source,
        dynamic: c.source.kind !== "image",
        placement: placementAt(c, frame, t),
        sourceSize: { width: c.source.width, height: c.source.height },
        ...(crop ? { uvRect: [crop.left, crop.top, 1 - crop.right, 1 - crop.bottom] as [number, number, number, number] } : {}),
        feather: c.clip.crop?.feather || undefined,
        flip,
        grade,
        chroma: key ? { color: resolveKeyColor(key.color), similarity: key.similarity, blend: key.blend } : undefined,
      });
    }
    return items;
  }

  private plainImage(c: ResolvedClip): HTMLImageElement | null {
    const img = this.images.get(c.asset.id);
    return img?.complete && img.naturalWidth ? img : null;
  }

  private sourceFor(c: ResolvedClip): HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null {
    if (c.source.kind === "image") {
      // Background removed: the cut-out PNG (the photo shows until it has loaded).
      const cut = this.snapshot?.cutout?.[c.clip.id];
      if (cut?.state === "ready") {
        let img = this.cutoutImages.get(cut.url);
        if (!img) {
          img = new Image();
          img.crossOrigin = "anonymous";
          img.src = cut.url;
          this.cutoutImages.set(cut.url, img);
        }
        if (img.complete && img.naturalWidth) return img;
      }
      return this.plainImage(c);
    }
    if (this.isLive(c) || this.handingOver(c, this._time)) return this.live!.frameFor(c.clip.id);
    return this.pool.frameFor(c.clip.id);
  }
}

/** Where a clip is drawn at timeline time t: keyframes applied, opacity × transition ramps. */
export function placementAt(c: ResolvedClip, frame: { width: number; height: number }, t: number): ReturnType<typeof placeClip> {
  // What is left after the crop (the same geometry as the render).
  const local = t - c.clip.start;
  const p = croppedPlacement(placeClip({ width: c.source.width, height: c.source.height }, frame, transformAt(c.clip, local)), cropOf(cropAt(c.clip, local)));
  return { ...p, opacity: opacityAt(c, t) };
}

const tl0 = (tl: ResolvedTimeline | null) => tl ?? { width: 1080, height: 1920 };
