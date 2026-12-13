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
 *
 * A frame is composed only when something it is made from changed: the
 * project or the media (`setSnapshot`), the time, the display size, a video
 * that has a new frame, an image that loaded, a live animation still loading
 * or capturing. Everything that can change the picture calls `invalidate()`;
 * paused with nothing changing, no animation frame is even requested. Each
 * composed frame looks only at the clips around the playhead (`clipWindow`).
 */
import { duckPlan, type ClipDuck } from "../../../src/core/ducking.js";
import { backdropPlacement, backdropSigma, canHaveBackdrop, cropOf, croppedPlacement, placeClip, uncroppedPlacement } from "../../../src/core/layout.js";
import { cropAt, transformAt } from "../../../src/core/animation.js";
import { opacityAt, resolveTimeline, sourceTimeAt, type ResolvedClip, type ResolvedTimeline, type SourceInfo } from "../../../src/core/timeline.js";
import { previewSource } from "../../../src/core/render-policy.js";
import { customValues, type VariableValues } from "../../../src/core/hf-variables.js";

import { frameSize, isAnimationAsset, resolveKeyColor, type Project } from "../../../src/schema/project.js";
import type { ProjectSnapshot } from "../../../src/server/types.js";
import { Compositor, type DrawItem } from "./compositor.js";
import { SoundPool } from "./sound-pool.js";
import { SubtitleLayer, setCustomCaptionState } from "./subtitles.js";
import { LOOKAHEAD, VideoPool } from "./video-pool.js";
import { clipWindow } from "./clip-window.js";
import { htmlInCanvasForm, LiveLayer, type LiveClip } from "./live-layer.js";
import { reportActivity } from "../activity.js";

export interface EngineEvents {
  time: number;
  state: { playing: boolean };
  timeline: ResolvedTimeline | null;
  error: string;
  /** A frame was composed (what follows the picture, like the handles over it, redraws now). */
  frame: number;
}

const NO_CLIPS: ResolvedClip[] = [];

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
  private _preferLive = false;
  private _waitForVideo = false;
  private _liveQuality: number | null = null;
  /** Show animations live even when their video is ready (tests, comparisons). */
  get preferLive(): boolean {
    return this._preferLive;
  }
  set preferLive(v: boolean) {
    this._preferLive = v;
    this.invalidate();
  }
  /** "Wait for the video" (slow computers): animations are not played live; the clip waits for its render. */
  get waitForVideo(): boolean {
    return this._waitForVideo;
  }
  set waitForVideo(v: boolean) {
    this._waitForVideo = v;
    this.invalidate();
  }
  /** Fixed capture resolution of live animations (null: about their size on the preview canvas). */
  get liveQuality(): number | null {
    return this._liveQuality;
  }
  set liveQuality(v: number | null) {
    this._liveQuality = v;
    this.invalidate();
  }
  /** Something the picture is made from changed since the last composed frame. */
  private dirty = false;
  /** Composed frames still to upload every video again (a seek just landed, see Compositor.draw). */
  private fresh = 0;
  private images = new Map<string, HTMLImageElement>();
  /** Photos with their background removed (by URL of the cut-out PNG). */
  private cutoutImages = new Map<string, HTMLImageElement>();
  private snapshot: ProjectSnapshot | null = null;
  private duckMemo: { tl: ResolvedTimeline; speech: unknown; plan: Map<string, ClipDuck> } | null = null;
  /** The media info as the map `resolveTimeline` takes (made again only for new media info). */
  private sources: { media: ProjectSnapshot["media"]; map: Map<string, SourceInfo> } | null = null;
  private valuesMemo = new WeakMap<object, { decls: unknown; values: VariableValues | undefined }>();

  /**
   * Automatic ducking curves of the timeline, asked once per timeline (the
   * plan itself is shared with the timeline view and the inspector: `duckPlan`).
   */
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
  private raf = 0;
  private listeners = new Map<keyof EngineEvents, Set<Listener<never>>>();
  private _maxPreviewSide = 1280;
  /** Max preview canvas size (longest side, device px). */
  get maxPreviewSide(): number {
    return this._maxPreviewSide;
  }
  set maxPreviewSide(v: number) {
    this._maxPreviewSide = v;
    this.relayout();
  }
  private displaySize = { width: 0, height: 0 };
  /** The canvas's CSS size as last set (0: not laid out yet), so nobody has to ask the layout for it. */
  private css = { width: 0, height: 0, frameW: 0, frameH: 0 };
  /** Backbuffer size and background wanted, applied when the next frame is composed. */
  private canvasWant: { frame: { width: number; height: number }; width: number; height: number; background: string } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    overlay: HTMLElement,
    private readonly mediaHost: HTMLElement,
  ) {
    this.compositor = new Compositor(canvas);
    this.pool = new VideoPool({
      container: mediaHost,
      urlFor: (c, variant) => this.mediaUrl(c.asset.id, variant),
      onChange: (landed) => {
        if (landed) this.fresh = 2;
        this.invalidate();
      },
    });
    this.sounds = new SoundPool(mediaHost);
    this.sounds.onChange = () => this.invalidate();
    this.subs = new SubtitleLayer(overlay);
    // A font that arrives changes how the static subtitles measure: they are drawn again.
    document.fonts?.addEventListener?.("loadingdone", this.invalidate);
    const form = htmlInCanvasForm();
    if (form) {
      this.live = new LiveLayer(form);
      this.live.onFrame = () => this.flushDraw();
    }
  }

  /**
   * Something the picture is made from changed: it is composed again on the
   * next animation frame (once, however many times this is called before it).
   */
  invalidate = (): void => {
    this.dirty = true;
    this.wake();
  };

  private wake(): void {
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  // ---------- public API ----------

  get time(): number {
    return this._time;
  }
  get playing(): boolean {
    return this._playing;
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
    this.invalidate();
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
    const before = this.snapshot;
    const p0 = this.project;
    const p = s.project;
    this.snapshot = s;
    this.project = p;
    // Unchanged parts of a project keep their identity (the store's contract), so the
    // timeline is resolved again only when something it reads is another object.
    const same =
      !!this.timeline && !!before && !!p0 && before.media === s.media && p0.clips === p.clips && p0.tracks === p.tracks && p0.assets === p.assets &&
      p0.format === p.format && p0.duration === p.duration && p0.subtitles.items === p.subtitles.items && p0.subtitles.hidden === p.subtitles.hidden;
    if (!same) {
      try {
        if (this.sources?.media !== s.media) this.sources = { media: s.media, map: new Map<string, SourceInfo>(Object.entries(s.media)) };
        // Clips of missing files are left out; the header reports the missing files.
        this.timeline = resolveTimeline(p, this.sources.map, { skipMissing: true });
      } catch (e) {
        this.timeline = null;
        this.emit("error", (e as Error).message);
      }
    }
    setCustomCaptionState(s.captionAnimation);
    this.subs.setFonts((s as { fonts?: string[] }).fonts ?? []);
    this.subs.setProject(p, this.timeline);
    if (p0?.assets !== p.assets || before?.media !== s.media) this.preloadImages();
    if (before?.cutout !== s.cutout) this.pruneCutouts();
    this.relayout();
    // A broken timeline (e.g. media info not there yet) has no duration: keep the playhead.
    if (this.timeline && this._time > this.duration) this.seek(this.duration);
    this.emit("timeline", this.timeline);
    this.invalidate();
  }

  play(): void {
    if (this._playing || !this.timeline) return;
    if (this._time >= this.duration - 1e-3) this._time = 0;
    this._playing = true;
    this.t0 = this._time;
    this.wall0 = performance.now();
    this.emit("state", { playing: true });
    this.invalidate();
  }

  pause(): void {
    if (!this._playing) return;
    this._playing = false;
    this._time = this.snapToFrame(this.clockTime());
    this.emit("state", { playing: false });
    this.emit("time", this._time);
    this.invalidate();
  }

  toggle(): void {
    if (this._playing) this.pause();
    else this.play();
  }

  seek(t: number): void {
    this._time = Math.max(0, Math.min(this.duration, t));
    this.t0 = this._time;
    this.wall0 = performance.now();
    this.emit("time", this._time);
    this.invalidate();
  }

  step(frames: number): void {
    this.pause();
    this.seek(this.snapToFrame(this._time) + frames / this.fps);
  }

  /** Display size of the preview area (CSS px); the canvas keeps the frame aspect inside it. */
  setDisplaySize(width: number, height: number): void {
    if (this.displaySize.width === width && this.displaySize.height === height) return;
    this.displaySize = { width, height };
    this.relayout();
  }

  /** Resolves when every visible clip shows the exact frame for the current time. */
  async ready(timeoutMs = 10_000): Promise<void> {
    const until = performance.now() + timeoutMs;
    for (;;) {
      const tl = this.timeline;
      const imagesOk = [...this.images.values()].every((i) => i.complete);
      const now = tl ? clipWindow(tl).around(this._time, this._time + LOOKAHEAD) : NO_CLIPS;
      const live = now.filter((c) => this.isLive(c));
      const liveOk = live.every((c) => !c.visible || this._time < c.start || this._time >= c.end || this.live!.settled(c.clip.id, sourceTimeAt(c, this._time)));
      // An animation still waiting for its video (no live picture) has nothing to wait for yet.
      if (tl && imagesOk && liveOk && this.pool.settled(now.filter((c) => !this.isLive(c) && !this.awaitingVideo(c)), this._time, tl.fps)) {
        // Two frames, both composed with every video uploaded again: the
        // decoder may hand the frame over a moment after it says it is there.
        this.fresh = Math.max(this.fresh, 2);
        this.invalidate();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return;
      }
      // Whatever is still missing is looked at again (the pool is driven by composed frames).
      this.invalidate();
      if (performance.now() > until) throw new Error("preview not ready (timeout)");
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /**
   * CSS px on screen per output-frame px. From the width this engine gave the
   * canvas (nothing else sizes it), so reading it never forces a layout.
   */
  get displayScale(): number {
    const frame = this.project ? frameSize(this.project) : { width: 1080, height: 1920 };
    return (this.css.width || 1) / frame.width;
  }

  /** Visible clips at the current time, topmost first, with their placement (for hit tests). */
  clipsAtNow(): { clip: ResolvedClip; placement: ReturnType<typeof placeClip> }[] {
    const tl = this.timeline;
    if (!tl) return [];
    const frame = { width: tl.width, height: tl.height };
    return clipWindow(tl)
      .around(this._time, this._time + LOOKAHEAD)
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
    if (!src) return null;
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
    this.invalidate();
  }
  private soundsSuspended = false;

  destroy(): void {
    cancelAnimationFrame(this.raf);
    document.fonts?.removeEventListener?.("loadingdone", this.invalidate);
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
    return this.t0 + (performance.now() - this.wall0) / 1000;
  }

  private snapToFrame(t: number): number {
    return Math.round(t * this.fps) / this.fps;
  }

  private preloadImages(): void {
    if (!this.project) return;
    const used = new Set<string>();
    for (const a of this.project.assets) {
      if (a.type !== "image") continue;
      used.add(a.id);
      if (this.images.has(a.id)) continue;
      this.images.set(a.id, this.loadImage(this.mediaUrl(a.id, "original")));
    }
    // Only the project's images are kept (one decoded picture each).
    for (const id of this.images.keys()) if (!used.has(id)) this.images.delete(id);
  }

  /** An image that composes a frame as soon as it has loaded. */
  private loadImage(url: string): HTMLImageElement {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.addEventListener("load", this.invalidate);
    img.addEventListener("error", this.invalidate);
    img.src = url;
    return img;
  }

  /** Drops the cut-out photos the project no longer uses (a cut-out made again has a new URL). */
  private pruneCutouts(): void {
    if (!this.cutoutImages.size) return;
    const used = new Set<string>();
    for (const c of Object.values(this.snapshot?.cutout ?? {})) if (c.state === "ready") used.add(c.url);
    for (const url of this.cutoutImages.keys()) if (!used.has(url)) this.cutoutImages.delete(url);
  }

  private relayout(): void {
    if (!this.project) return;
    const frame = frameSize(this.project);
    const { width: dw, height: dh } = this.displaySize;
    if (!dw || !dh) return;
    const k = Math.min(dw / frame.width, dh / frame.height);
    const cssW = Math.floor(frame.width * k);
    const cssH = Math.floor(frame.height * k);
    const dpr = window.devicePixelRatio || 1;
    const px = Math.min(1, this.maxPreviewSide / Math.max(frame.width, frame.height), (k * dpr));
    const css = this.css;
    if (css.width !== cssW || css.height !== cssH || css.frameW !== frame.width || css.frameH !== frame.height) {
      this.css = { width: cssW, height: cssH, frameW: frame.width, frameH: frame.height };
      this.canvas.style.width = `${cssW}px`;
      this.canvas.style.height = `${cssH}px`;
      this.subs.layout(cssW, cssH);
    }
    // The backbuffer follows when the next frame is composed: once per frame however many
    // resize events came, and drawn at once (a new size empties the canvas).
    this.canvasWant = { frame, width: Math.round(frame.width * px), height: Math.round(frame.height * px), background: this.project.format.background };
    this.invalidate();
  }

  private tick = (): void => {
    this.raf = 0;
    const tl = this.timeline;
    if (!tl || !this.project) {
      this.dirty = false;
      this.emit("frame", this._time);
      return;
    }

    if (this._playing) {
      const t = this.clockTime();
      if (t >= tl.duration) {
        this._time = tl.duration;
        this._playing = false;
        this.dirty = true;
        this.emit("state", { playing: false });
      } else this._time = t;
      this.emit("time", this._time);
    }

    if (this._playing) {
      reportActivity();
      this.wake();
    } else if (!this.dirty) return;
    this.dirty = false;
    // Kept for two composed frames after a seek lands.
    const fresh = this.fresh > 0;
    if (fresh && --this.fresh > 0) this.invalidate();
    if (this.canvasWant) {
      const w = this.canvasWant;
      this.canvasWant = null;
      this.compositor.configure(w.frame, w.width, w.height, w.background);
    }

    const t = this._time;
    // Only the clips around the playhead: what plays now or starts within LOOKAHEAD.
    const near = clipWindow(tl).around(t, t + LOOKAHEAD);
    const live = this.live ? near.filter((c) => this.isLive(c)) : NO_CLIPS;
    const voice = this.snapshot?.voice;
    const duck = this.duckFor(tl);
    this.pool.sync(live.length ? near.filter((c) => !live.includes(c)) : near, t, this._playing, tl.fps, voice, duck, this.snapshot?.cutout);
    if (this.live) {
      // The video just got ready: keep the live frame until the video shows this instant.
      const handover = near.filter((c) => this.handingOver(c, t));
      this.live.sync(this.liveSpecs([...live, ...handover], t));
      // Loading and capturing are followed frame by frame, until every live clip shows what was asked.
      if (this.live.busy) this.invalidate();
    }
    this.sounds.sync(this.soundsSuspended ? NO_CLIPS : near, t, this._playing, voice, duck);
    this.subs.update(t);
    // A paint that never came (hidden window): draw with what there is.
    if (this.drawPending) this.flushDraw();
    // Live captures arrive in this frame's paint event: draw then, so the
    // animation and the video under it show the same instant.
    if (this.live?.pending) this.drawPending = true;
    else this.compositor.draw(this.drawList(near, tl, t), fresh);
    this.emit("frame", t);
  };

  private flushDraw(): void {
    if (!this.drawPending) return;
    this.drawPending = false;
    const tl = this.timeline;
    if (tl && this.project) this.compositor.draw(this.drawList(clipWindow(tl).around(this._time, this._time + LOOKAHEAD), tl, this._time), this.fresh > 0);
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
    const vars = c.clip.variables;
    if (!vars) return undefined;
    // Asked several times per frame: worked out once per (values, declarations), both never changed in place.
    const decls = this.snapshot?.media[c.asset.id]?.hyperframes?.variables;
    let m = this.valuesMemo.get(vars);
    if (!m || m.decls !== decls) this.valuesMemo.set(vars, (m = { decls, values: customValues(vars, decls) }));
    return m.values;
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
      if (!active && !(c.start > t && c.start - t <= LOOKAHEAD)) continue;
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

  private _cropGhost: string | null = null;
  /** Clip being cropped on the preview: its whole picture is drawn faintly under the crop. */
  get cropGhost(): string | null {
    return this._cropGhost;
  }
  set cropGhost(id: string | null) {
    this._cropGhost = id;
    this.invalidate();
  }

  /** The picture a source holds now, as a number that changes with it (see DrawItem.version). */
  private versionOf(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement): number {
    if (source instanceof HTMLVideoElement) return this.pool.version(source);
    return source instanceof HTMLCanvasElement ? (this.live?.version(source) ?? 0) : 0;
  }

  /** `clips`: the clips around t, in the timeline's order (bottom layer first). */
  private drawList(clips: ResolvedClip[], tl: ResolvedTimeline, t: number): DrawItem[] {
    const frame = { width: tl.width, height: tl.height };
    const items: DrawItem[] = [];
    for (const c of clips) {
      if (!c.visible || t < c.start || t >= c.end) continue;
      const source = this.sourceFor(c);
      if (!source) continue;
      const key = c.clip.chromaKey?.enabled ? c.clip.chromaKey : undefined;
      const size = { width: c.source.width, height: c.source.height };
      const crop = cropOf(cropAt(c.clip, t - c.clip.start));
      if (this.cropGhost === c.clip.id) {
        // Crop mode on the preview: the whole picture, faint, under the cropped one (as in Canva).
        const p = placementAt(c, frame, t);
        items.push({
          key: `ghost:${c.clip.id}`,
          source,
          version: this.versionOf(source),
          placement: { ...uncroppedPlacement(p, crop), opacity: p.opacity * 0.35 },
          sourceSize: size,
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
          version: this.versionOf(bdSource),
          placement: { ...backdropPlacement(size, frame), opacity: opacityAt(c, t) },
          sourceSize: size,
          blur: backdropSigma(c.clip.backdrop.blur, frame),
        });
      }
      items.push({
        key: c.source.kind === "image" ? `img:${source instanceof HTMLImageElement ? source.src : c.asset.id}` : source instanceof HTMLCanvasElement ? `live:${c.clip.id}` : `clip:${c.clip.id}`,
        source,
        version: this.versionOf(source),
        placement: placementAt(c, frame, t),
        sourceSize: { width: c.source.width, height: c.source.height },
        ...(crop ? { uvRect: [crop.left, crop.top, 1 - crop.right, 1 - crop.bottom] as [number, number, number, number] } : {}),
        feather: c.clip.crop?.feather || undefined,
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
          img = this.loadImage(cut.url);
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
