/**
 * Sequence editor: a HyperFrames animation opened like a nested sequence in
 * Premiere (docs/PLAN-SEQUENCES.md, sections 4, 5, 6 and 12).
 *
 * Double click on an animation clip (or "Open sequence" in its menu) puts
 * the animation in the timeline area, with a breadcrumb "Project › <name>"
 * (Esc or a click on "Projeto" goes back):
 *  - one lane per data-track-index; each timed element is a clip (visual,
 *    audio with its waveform, video, nested composition); under it, its GSAP
 *    tweens as bars with keyframe diamonds; read-only items show a lock;
 *  - the part of the animation the project clip does not use is shaded;
 *  - the preview shows the composition live (LiveComposition: a same-origin
 *    iframe sought to the sequence time, no render);
 *  - the inspector edits the selected element (position, size, rotation,
 *    opacity, dissolve, sound, text) and the declared variables.
 *
 * The HTML is the source of truth: every edit is an operation sent to
 * POST /api/sequence/:assetId/op with the hash of the text it was made on
 * (409: someone else changed the file → reload and tell; 422: the edit is
 * not possible → the server's Portuguese message). Each edit becomes one
 * step {file, before, after} in the project's undo history (EditorStore
 * external steps), replayed with PUT and the same hash check.
 * While a value is dragged, the edit is computed here (src/core/hf-edit.ts
 * runs in the browser) and the live page is updated without reload; the file
 * is written on release. The file is watched (polling its hash) so edits by
 * Claude or a code editor reload the sequence.
 *
 * Sound: the live page stays muted (the server injects that); the sounds of
 * the composition play in the editor's SoundPool on the sequence clock
 * (composition seconds), read from the HTML the live page shows right now,
 * so each edit (timing, track, volume, fades, media start, added or removed
 * <audio>) is heard at once. Files come from the /hf/ route (path kept inside
 * the animation's folder). The main preview's sounds are suspended meanwhile.
 */
import type { SequenceElement, SequenceModel, SequenceOp, SequenceProp, SequenceTween, SequenceValues, SequenceVariable } from "../../../src/core/hf-edit.js";
import { lengthOf, speedOf } from "../../../src/core/edit.js";
import type { Clip, Project } from "../../../src/schema/project.js";
import type { ChatSequenceContext } from "../../../src/server/types.js";
import { compositionAudio, resolveSounds, soundGainAt, soundSourceTime, type CompositionSoundRef } from "../../../src/core/composition-audio.js";
import { LiveComposition } from "../engine/live-composition.js";
import { SoundPool, type PoolSound } from "../engine/sound-pool.js";
import type { EditorStore, ExternalStep } from "../state/store.js";
import { CodeEditor, type CodeSaveResult, type CompileError } from "./code-editor.js";
import { h } from "./dom.js";
import { setEditingAnimation } from "../activity.js";
import { iconButton, inlineIcon } from "./icons.js";
import { dragText, prow, scrubInput, section, type ScrubOptions } from "./inspector.js";
import { waveformElement } from "./waveform.js";
import { t } from "../../../src/i18n/index.js";
import { keyframeValueAt } from "../../../src/core/remotion-sequence.js";
import { SeqHandles, type HandleProp } from "./seq-handles.js";
import { SeqCrop, type CropEdges } from "./seq-crop.js";
import { openMenu, type MenuItem } from "./menu.js";
import { compareFrames, sampleFrames, sampleTimes, type FrameDifference } from "../../../src/core/hf-compare.js";

export interface SequenceEnv {
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** The sequence opened or closed (main.ts swaps the transport and the preview). */
  changed(open: boolean): void;
  /** Time display of the transport. */
  showTime(tt: number, duration: number, fps: number): void;
  playState(playing: boolean): void;
}

interface Loaded {
  file: string;
  hash: string;
  text: string;
  model: SequenceModel;
  /** A Remotion animation: read-only, no HTML (`text` is empty), shown by its own live page. */
  engine?: "remotion";
  live?: string;
}

type Sel = { element: string; kf?: { time: number; tween: string } } | null;

type Drag =
  | { kind: "el"; id: string; mode: "move" | "start" | "end"; x0: number; y0: number; start0: number; dur0: number; track0: number; moved: boolean; el: HTMLElement }
  | { kind: "kf"; element: string; tween: string; from: number; props?: SequenceProp[]; x0: number; moved: boolean; el: HTMLElement }
  | { kind: "scrub" };

const HEAD_W = 168;
const EL_H = 26;
const TW_H = 13;
const EDGE_PX = 7;
const TAIL_S = 1;
const POLL_MS = 2000;
const LOCK_TIP = t("sequence.lockTip");

type Lane = { key: string; label: string; elements: SequenceElement[] };
const PROP_LABEL: Record<SequenceProp, string> = {
  x: "X",
  y: "Y",
  scale: t("inspector.zoom"),
  rotation: t("inspector.rotation"),
  opacity: t("inspector.opacity"),
  width: t("sequence.width"),
  height: t("sequence.height"),
  "--crop-left": t("inspector.left"),
  "--crop-top": t("inspector.cropTop"),
  "--crop-right": t("inspector.right"),
  "--crop-bottom": t("inspector.cropBottom"),
  "--crop-feather": t("inspector.feather"),
};
const DEFAULTS: Record<SequenceProp, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, width: 0, height: 0, "--crop-left": 0, "--crop-top": 0, "--crop-right": 0, "--crop-bottom": 0, "--crop-feather": 0 };
const SEQ_PROPS = new Set<string>(Object.keys(DEFAULTS));
/** The crop edges and the soft edge, in the order the inspector shows them. */
const CROP_ROWS: SequenceProp[] = ["--crop-left", "--crop-top", "--crop-right", "--crop-bottom", "--crop-feather"];

type HfModule = typeof import("../../../src/core/hf-edit.js");
let hfModule: Promise<HfModule> | null = null;
/** The HTML writer, loaded on the first live drag (it brings the HyperFrames parsers). */
const hf = () => (hfModule ??= import("../../../src/core/hf-edit.js"));

interface CallResult<T> {
  ok: boolean;
  status: number;
  data: T & { error?: string };
}
async function call<T>(method: string, url: string, body?: unknown): Promise<CallResult<T>> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  return { ok: r.ok, status: r.status, data };
}

const div = (cls: string) => h("div", { class: cls });
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** A text typed as `$nome`: the element becomes the variable "nome". */
const VAR_TYPED = /^\s*\$([A-Za-z_][A-Za-z0-9_-]*)\s*$/;

/** A variable id from a text ("Nome do reitor" → "nome_do_reitor"), not among `taken`. */
function uniqueVarId(from: string, taken: string[]): string {
  let base = from
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24)
    .replace(/_+$/, "");
  if (!/^[a-z_]/.test(base)) base = base ? `t_${base}` : "texto";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}_${i}`;
  return id;
}

function fmtRuler(tt: number, step: number): string {

  const m = Math.floor(tt / 60);
  const s = tt - m * 60;
  const ss = step < 1 ? s.toFixed(1) : String(Math.round(s));
  return m ? `${m}:${ss.padStart(step < 1 ? 4 : 2, "0")}` : `${ss}s`;
}

export class SequenceEditor {
  private assetId: string | null = null;
  private clipId: string | null = null;
  private cur: Loaded | null = null;
  private time = 0;
  private playing = false;
  private shuttleRate = 0;
  private frame = 0;
  private sel: Sel = null;
  private pps = 0;
  private drag: Drag | null = null;
  /** Edits in flight: the watcher waits, and a new edit waits for the previous one. */
  private queue: Promise<unknown> = Promise.resolve();
  private busy = 0;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  /** A live drag in progress: the latest edit to show, drawn once per frame. */
  private livePending: SequenceOp | null = null;
  private liveFrame = 0;
  private liveDragging = false;

  private root = h("div", { class: "tl seq" });
  private toolbar = div("tl-toolbar seq-bar");
  private shared = div("seq-shared");
  private heads = div("tl-heads");
  private scroll = div("tl-scroll");
  private content = div("tl-content");
  private playhead = div("tl-playhead");
  private stage = div("seq-stage");
  private frameBox = div("seq-frame");
  private live: LiveComposition;
  /** Remotion: move, scale and rotate a <Sequence> on the preview. */
  private handles: SeqHandles;
  private cropper: SeqCrop;
  /** Playhead when crop mode started (moving it ends the mode). */
  private cropTime = 0;
  private sounds: SoundPool;
  private soundBox = h("div", { class: "seq-sounds", hidden: "" });
  /** The HTML the live page shows (the file, or a value being dragged): the sounds come from it. */
  private soundText = "";
  private soundRefs: { text: string; refs: CompositionSoundRef[] } | null = null;
  private soundFrame = 0;
  private insp = h("div", { class: "insp seq-insp" });
  /** "Code": the animation's files in a code editor next to the preview (ui/code-editor.ts). */
  readonly code: CodeEditor;

  constructor(
    private readonly store: EditorStore,
    private readonly hosts: { timeline: HTMLElement; stage: HTMLElement; inspector: HTMLElement },
    private readonly env: SequenceEnv,
  ) {
    const body = div("tl-body");
    this.scroll.appendChild(this.content);
    body.append(this.heads, this.scroll);
    this.root.append(this.toolbar, this.shared, body);
    this.root.hidden = true;
    this.stage.hidden = true;
    this.insp.hidden = true;
    this.stage.appendChild(this.frameBox);
    this.live = new LiveComposition(this.frameBox);
    this.handles = new SeqHandles(this.frameBox, {
      doc: () => (this.cur?.engine === "remotion" ? this.live.document : null),
      scale: () => {
        const w = this.model?.composition.width;
        return w ? this.frameBox.getBoundingClientRect().width / w : 1;
      },
      candidates: () => {
        if (this.cur?.engine !== "remotion") return [];
        const half = 0.5 / this.fps;
        return (this.model?.elements ?? []).filter((e) => e.codeStyle && e.pageNode && this.time >= e.start - half && this.time < e.start + (e.duration ?? Infinity) - half);
      },
      selected: () => this.selectedElement() ?? null,
      select: (id) => {
        this.stopPlayback();
        this.select({ element: id });
      },
      values: (e) => ({ x: this.valueOf(e, "x"), y: this.valueOf(e, "y"), scale: this.valueOf(e, "scale"), rotation: this.valueOf(e, "rotation") }),
      editable: (e, p: HandleProp) => !!e.codeStyle && !e.tweens.some((tw) => tw.id.startsWith("st-") && !tw.dissolve && tw.props.includes(p) && !tw.editable),
      commit: (e, values, kind) =>
        this.run([{ op: "props", element: e.id, time: r3(this.time), values }], kind === "move" ? t("inspector.position") : kind === "scale" ? t("inspector.zoom") : t("inspector.rotation")),
    });
    const EDGE: Record<keyof CropEdges, SequenceProp> = { left: "--crop-left", top: "--crop-top", right: "--crop-right", bottom: "--crop-bottom" };
    this.cropper = new SeqCrop(this.frameBox, {
      doc: () => this.live.document,
      scale: () => {
        const w = this.model?.composition.width;
        return w ? this.frameBox.getBoundingClientRect().width / w : 1;
      },
      node: (e) => this.pageNode(e),
      values: (e) => ({ left: this.valueOf(e, "--crop-left"), top: this.valueOf(e, "--crop-top"), right: this.valueOf(e, "--crop-right"), bottom: this.valueOf(e, "--crop-bottom") }),
      current: (e) => this.isOpen && this.selectedElement()?.id === e.id && Math.abs(this.time - this.cropTime) < 0.5 / this.fps,
      commit: (e, changed) =>
        this.run([this.cropOp(e, Object.fromEntries(Object.entries(changed).map(([k, v]) => [EDGE[k as keyof CropEdges], v])))], t("inspector.crop")),
      changed: (on) => {
        this.insp.classList.toggle("cropping", on);
        this.frameBox.classList.toggle("cropping", on);
      },
    });
    // Double click on an element in the preview: crop mode on it.
    this.frameBox.addEventListener("dblclick", (ev) => {
      if (this.cropper.active) return;
      const e = this.elementAt(ev.clientX, ev.clientY);
      if (e) this.startCrop(e);
    });
    document.body.appendChild(this.soundBox);
    this.sounds = new SoundPool(this.soundBox);
    this.live.onReady = () => (this.renderInspector(), this.handles.refresh());
    this.live.onError = (m) => this.env.message(m, "warn");
    hosts.timeline.appendChild(this.root);
    hosts.stage.appendChild(this.stage);
    hosts.inspector.appendChild(this.insp);
    this.code = new CodeEditor(hosts.stage, {
      assetId: () => this.assetId,
      entry: () => (this.cur?.engine === "remotion" ? null : this.cur),
      saveEntry: (text, base) => this.saveText(text, base),
      reloadLive: () => this.reloadLiveCode(),
      pushStep: (step) => this.store.pushExternal(step),
      message: (text, kind) => this.env.message(text, kind),
      typed: () => this.cur?.engine === "remotion",
    });
    // The preview area itself (it narrows when the code panel opens).
    new ResizeObserver(() => this.isOpen && this.fitFrame()).observe(this.stage);
    new ResizeObserver(() => this.isOpen && this.renderTimeline()).observe(this.scroll);

    this.content.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.content.addEventListener("pointermove", (e) => this.onPointerMove(e));
    this.content.addEventListener("pointerup", (e) => this.onPointerUp(e));
    this.content.addEventListener("pointercancel", () => this.cancelDrag());
    this.content.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    this.scroll.addEventListener("scroll", () => (this.heads.scrollTop = this.scroll.scrollTop));
    this.scroll.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.zoom(e.deltaY < 0 ? 1.25 : 0.8);
        } else if (e.shiftKey || e.deltaX) {
          e.preventDefault();
          this.scroll.scrollLeft += e.deltaX || e.deltaY;
        }
      },
      { passive: false },
    );
    store.on((reason) => {
      if (!this.isOpen) return;
      if (reason === "project" || reason === "media") this.onProject();
    });
    document.addEventListener("visibilitychange", () => this.isOpen && !document.hidden && void this.poll());
  }

  get isOpen(): boolean {
    return this.assetId !== null;
  }
  /** Asset and clip being edited (tests and the chat context). */
  get state(): { assetId: string | null; clipId: string | null; time: number; selection: Sel; hash: string } {
    return { assetId: this.assetId, clipId: this.clipId, time: this.time, selection: this.sel, hash: this.cur?.hash ?? "" };
  }

  /** What the chat needs about the open sequence ("this element", "here"). */
  get chatContext(): ChatSequenceContext | undefined {
    if (!this.assetId || !this.cur) return undefined;
    const e = this.selectedElement();
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    return {
      clipId: this.clipId,
      assetId: this.assetId,
      engine: this.cur.engine ?? "hyperframes",
      file: this.cur.file,
      time: r3(this.time),
      frame: Math.round(this.time * this.fps),
      fps: this.fps,
      element: e
        ? {
            id: e.id,
            label: e.label,
            tag: e.tag,
            start: r3(e.start),
            duration: e.duration === null ? null : r3(e.duration),
            ...(e.text ? { text: e.text.slice(0, 120) } : {}),
            ...(e.code ? { code: e.code } : {}),
            ...(this.sel?.kf ? { keyframe: r3(this.sel.kf.time) } : {}),
            ...(e.readOnly ? { readOnly: e.readOnly } : {}),
          }
        : undefined,
    };
  }

  private get model(): SequenceModel | null {
    return this.cur?.model ?? null;
  }
  private get fps(): number {
    return this.model?.composition.fps || 30;
  }
  private get duration(): number {
    const m = this.model;
    if (!m) return 1;
    if (m.composition.duration) return m.composition.duration;
    let end = 0;
    for (const e of m.elements) if (e.timed) end = Math.max(end, e.start + (e.duration ?? 0));
    return Math.max(end, this.live.window?.__player?.getDuration?.() ?? 0, 1);
  }
  private clip(): Clip | undefined {
    return this.store.project.clips.find((c) => c.id === this.clipId);
  }
  private name(): string {
    const p = this.store.project;
    const c = this.clip();
    const a = p.assets.find((x) => x.id === this.assetId);
    return c?.name ?? a?.name ?? this.assetId ?? "";
  }

  // ------------------------------------------------------------ open / close

  /** Opens the animation of a clip. Captions are not sequences (they keep their text editing). */
  async open(clipId: string): Promise<boolean> {
    const p = this.store.project;
    const c = p.clips.find((x) => x.id === clipId);
    const asset = c && p.assets.find((a) => a.id === c.asset);
    if (!c || (asset?.type !== "hyperframes" && asset?.type !== "remotion")) return false;
    const r = await call<Loaded>("GET", `/api/sequence/${encodeURIComponent(asset.id)}`);
    if (!r.ok) {
      this.env.message(t("sequence.openError", { error: r.data.error ?? `HTTP ${r.status}` }), "error");
      return false;
    }
    const wasOpen = this.isOpen;
    this.stopPlayback();
    this.assetId = asset.id;
    setEditingAnimation(asset.id);
    this.clipId = clipId;
    this.cur = r.data;
    this.liveKey = r.data.engine === "remotion" ? r.data.hash : "";
    this.sel = null;
    this.pps = 0;
    // Start at the part of the animation the clip shows.
    this.time = Math.min(c.in ?? 0, this.duration);
    this.root.hidden = false;
    this.stage.hidden = false;
    this.insp.hidden = false;
    document.body.classList.add("seq-open");
    void this.live.load(this.liveUrl(), r.data.text, this.time);
    this.soundText = r.data.text;
    this.soundRefs = null;
    this.startSounds();
    void hf().catch(() => {}); // the writer for live drags, ready before the first one
    this.fitFrame();
    this.render();
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    this.code.opened(asset.id);
    if (!wasOpen) this.env.changed(true);
    return true;
  }

  close(): void {
    if (!this.isOpen || !this.code.confirmDiscard()) return;
    this.code.closed();
    this.stopPlayback();
    this.cancelDrag();
    this.handles.cancel();
    void this.cropper.end(false);
    clearInterval(this.pollTimer);
    this.assetId = null;
    setEditingAnimation(null);
    this.clipId = null;
    this.cur = null;
    this.sel = null;
    this.root.hidden = true;
    this.stage.hidden = true;
    this.insp.hidden = true;
    this.live.detach();
    this.stopSounds();
    document.body.classList.remove("seq-open");
    this.env.changed(false);
  }

  private liveUrl(): string {
    if (this.cur?.live) return this.cur.live;
    const file = this.cur?.file.split("/").pop() ?? "index.html";
    return `/hf/${encodeURIComponent(this.assetId!)}/${encodeURIComponent(file)}`;
  }

  /** The project changed (undo of "Separar", clip deleted, media info). */
  private onProject(): void {
    const c = this.clip();
    if (!c) return this.close();
    if (c.asset !== this.assetId) {
      void this.open(c.id);
      return;
    }
    this.renderShared();
    this.renderTimeline();
  }

  // ------------------------------------------------------------ transport

  toggle(): void {
    if (this.playing || this.shuttleRate) this.stopPlayback();
    else this.play();
  }

  play(): void {
    this.stopShuttle();
    if (this.time >= this.duration - 1 / this.fps) this.time = 0;
    this.playing = true;
    this.live.play(this.time);
    this.env.playState(true);
    const tick = () => {
      if (!this.playing) return;
      const tt = this.live.time;
      this.setTime(tt, false);
      if (tt >= this.duration - 1e-3) return this.stopPlayback();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stopPlayback(): void {
    this.stopShuttle();
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.frame);
    this.live.pause();
    this.seek(Math.round(this.time * this.fps) / this.fps);
    this.env.playState(false);
  }

  private stopShuttle(): void {
    if (!this.shuttleRate) return;
    this.shuttleRate = 0;
    cancelAnimationFrame(this.frame);
    this.seek(Math.round(this.time * this.fps) / this.fps);
  }

  /** J / L: 1×, 2×, 4× (1× forward plays), the same backwards. */
  shuttle(dir: 1 | -1): void {
    const cur = this.shuttleRate || (this.playing ? 1 : 0);
    const next = Math.sign(cur) === dir ? Math.min(4, Math.abs(cur) * 2) * dir : dir;
    this.stopPlayback();
    if (next === 1) return this.play();
    this.shuttleRate = next;
    let last = performance.now();
    const tick = (now: number) => {
      if (!this.shuttleRate) return;
      const tt = this.time + ((now - last) / 1000) * this.shuttleRate;
      last = now;
      this.seek(tt);
      if (tt <= 0 || tt >= this.duration) return this.stopShuttle();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  seek(tt: number): void {
    this.setTime(tt, true);
  }

  step(frames: number): void {
    this.stopPlayback();
    this.seek(Math.round((this.time + frames / this.fps) * this.fps) / this.fps);
  }

  private setTime(tt: number, seekPage: boolean): void {
    this.time = Math.max(0, Math.min(this.duration, tt));
    if (seekPage) this.live.seek(this.time);
    this.playhead.style.left = `${this.time * this.pps}px`;
    this.env.showTime(this.time, this.duration, this.fps);
    if (!this.playing && !this.shuttleRate) this.scheduleInspector();
    this.handles.refresh();
  }

  private inspFrame = 0;
  private scheduleInspector(): void {
    cancelAnimationFrame(this.inspFrame);
    this.inspFrame = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && this.insp.contains(a) && a.matches("input, textarea, select")) return;
      if (this.liveDragging) return;
      this.renderInspector();
    });
  }

  // ------------------------------------------------------------ sound

  /** Sounds of the composition, on its own clock, as the HTML the live page shows says. */
  private soundList(): PoolSound[] {
    const assetId = this.assetId;
    if (assetId && this.cur?.engine === "remotion") return this.remotionSounds(assetId);
    if (!assetId || !this.soundText) return [];
    if (this.soundRefs?.text !== this.soundText) this.soundRefs = { text: this.soundText, refs: compositionAudio(this.soundText) };
    const refs = this.soundRefs.refs;
    if (!refs.length) return [];
    const url = (src: string) => `/hf/${encodeURIComponent(assetId)}/${src.split("/").map(encodeURIComponent).join("/")}`;
    // File lengths: what the server measured, else what the browser read when it loaded the file;
    // unknown yet (a file just added) plays until its window ends, and the browser stops at the file's end.
    const probed = new Map((this.store.media[assetId]?.sounds ?? []).map((s) => [s.src, s.length]));
    const sounds = resolveSounds(refs, this.duration, (src) => probed.get(src) ?? this.sounds.lengthOf(url(src)) ?? 1e6);
    return sounds.map((s, i) => ({
      key: `${assetId}#${i}`,
      url: url(s.src),
      sound: s,
      start: s.start,
      end: s.start + s.duration,
      gainAt: (tt) => soundGainAt(s, tt),
      sourceTimeAt: (tt) => soundSourceTime(s, tt),
    }));
  }

  /** A Remotion animation's sounds: as the probe measured them (the server serves each file). */
  private remotionSounds(assetId: string): PoolSound[] {
    return (this.store.media[assetId]?.sounds ?? []).map((s, i) => {
      const url = (s as { url?: string }).url ?? `/rm/${encodeURIComponent(assetId)}/${s.src.split("/").map(encodeURIComponent).join("/")}`;
      return {
        key: `${assetId}#rm${i}`,
        url,
        sound: s,
        start: s.start,
        end: s.start + s.duration,
        gainAt: (tt) => soundGainAt(s, tt),
        sourceTimeAt: (tt) => soundSourceTime(s, tt),
      };
    });
  }

  /** Keeps the composition's sounds in step with the sequence clock while it is open. */
  private startSounds(): void {
    cancelAnimationFrame(this.soundFrame);
    const tick = () => {
      if (!this.isOpen) return;
      this.sounds.syncSounds(this.soundList(), this.time, this.playing);
      this.soundFrame = requestAnimationFrame(tick);
    };
    tick();
  }

  private stopSounds(): void {
    cancelAnimationFrame(this.soundFrame);
    this.sounds.destroy();
    this.soundText = "";
    this.soundRefs = null;
  }

  // ------------------------------------------------------------ keys

  /** Keys while the sequence is open. Returns true when handled (the main timeline must not act). */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.isOpen) return false;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const code = e.code;
    if (mod) {
      // Undo/redo, save and the chat work as usual; nothing else may touch the hidden project timeline.
      if (code === "KeyS" && this.code.dirty) {
        e.preventDefault();
        void this.code.save();
        return true;
      }
      if (["KeyZ", "KeyY", "KeyS", "Period"].includes(code)) return false;
      e.preventDefault();
      return true;
    }
    const frames = e.shiftKey ? 5 : 1;
    if (k === " ") this.toggle();
    else if (code === "KeyL") this.shuttle(1);
    else if (code === "KeyJ") this.shuttle(-1);
    else if (code === "KeyK") this.stopPlayback();
    else if (k === "ArrowLeft") this.step(-frames);
    else if (k === "ArrowRight") this.step(frames);
    else if (k === "Home") (this.stopPlayback(), this.seek(0));
    else if (k === "End") (this.stopPlayback(), this.seek(this.duration));
    else if (k === "[") this.goToKeyframe(-1);
    else if (k === "]") this.goToKeyframe(1);
    else if (k === "=" || k === "+") this.zoom(1.25);
    else if (k === "-" || k === "_") this.zoom(0.8);
    else if (k === "\\") this.zoomFit();
    else if (code === "KeyE") this.code.toggle();
    else if (k === "Delete" || k === "Backspace") this.deleteSelected();
    else if (k === "Escape") {
      if (this.drag) this.cancelDrag();
      else if (this.sel) this.select(null);
      else this.close();
    } else if (k === "?") return false;
    else return true;
    e.preventDefault();
    return true;
  }

  private goToKeyframe(dir: -1 | 1): void {
    const e = this.selectedElement();
    if (!e) return;
    const half = 0.5 / this.fps;
    const times = [...new Set(e.tweens.flatMap((tt) => tt.keyframes.map((k) => k.time)))].sort((a, b) => a - b);
    const to = dir > 0 ? times.find((x) => x > this.time + half) : [...times].reverse().find((x) => x < this.time - half);
    if (to !== undefined) (this.stopPlayback(), this.seek(to));
  }

  private deleteSelected(): void {
    const s = this.sel;
    if (s && !s.kf) return this.deleteElement(s.element);
    if (!s?.kf) return;
    const tw = this.selectedElement()?.tweens.find((tt) => tt.id === s.kf!.tween);
    if (tw && !tw.editable) return this.env.message(`${tw.reason ?? t("sequence.readOnly")}. ${tw.unroll ? t("sequence.unrollPointer") : `${LOCK_TIP}.`}`, "info");
    const props = tw ? tw.props.filter((p): p is SequenceProp => SEQ_PROPS.has(p)) : undefined;
    void this.run([{ op: "remove-keyframe", element: s.element, time: s.kf.time, props: props?.length ? props : undefined }], t("sequence.removeKf"), () => {
      this.sel = { element: s.element };
    });
  }

  // ------------------------------------------------------------ layers and the element menu

  private lockKey(): string {
    return `chriscut.seqLocks.${this.assetId ?? ""}`;
  }
  /** Locked elements of this animation (kept in the browser: a lock is a view setting, not part of the code). */
  private locks(): Set<string> {
    try {
      const v = JSON.parse(localStorage.getItem(this.lockKey()) ?? "[]");
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  }
  private isLocked(id: string): boolean {
    return this.locks().has(id);
  }
  private setLocked(ids: string[], locked: boolean): void {
    const s = this.locks();
    for (const id of ids) locked ? s.add(id) : s.delete(id);
    try {
      if (s.size) localStorage.setItem(this.lockKey(), JSON.stringify([...s]));
      else localStorage.removeItem(this.lockKey());
    } catch {
      /* storage full or off: the lock lasts until the page reloads */
    }
    this.renderTimeline();
  }
  /** Refuses an edit of a locked element (with a notice). */
  private lockedNotice(id: string): boolean {
    if (!this.isLocked(id)) return false;
    this.env.message(t("sequence.lockedEl"), "info");
    return true;
  }

  /** Timed lanes, top first, as track numbers. */
  private laneTracks(): number[] {
    return this.lanes().filter((l) => l.key !== "inner").map((l) => Number(l.key));
  }

  /** Can this lane move one place up (dir 1) or down (dir -1)? HyperFrames reorders lanes; Remotion swaps one <Sequence> with its neighbour. */
  private canMoveLane(lane: Lane, dir: 1 | -1): boolean {
    if (lane.key === "inner") return false;
    if (this.cur?.engine === "remotion") {
      const e = lane.elements[0];
      if (lane.elements.length !== 1 || !e.code) return false;
      return this.model!.elements.some((x) => x.parent === e.parent && x.id !== e.id && x.code && (dir > 0 ? x.track > e.track : x.track < e.track));
    }
    const tracks = this.laneTracks();
    const i = tracks.indexOf(Number(lane.key));
    return i >= 0 && (dir > 0 ? i > 0 : i < tracks.length - 1);
  }
  private moveLane(lane: Lane, dir: 1 | -1): void {
    if (!this.canMoveLane(lane, dir)) return;
    if (lane.elements.some((e) => this.lockedNotice(e.id))) return;
    const label = dir > 0 ? t("sequence.bringForward") : t("sequence.sendBackward");
    if (this.cur?.engine === "remotion") {
      const e = lane.elements[0];
      void this.run([{ op: "track", element: e.id, track: e.track + dir }], label);
      return;
    }
    const order = this.laneTracks();
    const i = order.indexOf(Number(lane.key));
    const j = i - dir;
    [order[i], order[j]] = [order[j], order[i]];
    void this.run([{ op: "layer-order", order }], label);
  }
  private laneOf(e: SequenceElement): Lane | undefined {
    return this.lanes().find((l) => l.elements.some((x) => x.id === e.id));
  }

  private canHide(e: SequenceElement): boolean {
    return this.cur?.engine !== "remotion" || (!!e.code && e.kind !== "audio");
  }
  private canMute(e: SequenceElement): boolean {
    return e.kind === "audio" || e.kind === "video";
  }

  /** Eye, speaker, lock and up/down on a lane's head (like the project timeline's tracks). */
  private laneButtons(lane: Lane): HTMLElement[] {
    const ids = lane.elements.map((e) => e.id);
    const hideable = lane.elements.filter((e) => this.canHide(e));
    const media = lane.elements.filter((e) => this.canMute(e));
    const hidden = hideable.length > 0 && hideable.every((e) => e.hidden);
    const muted = media.length > 0 && media.every((e) => e.muted);
    const locked = ids.length > 0 && ids.every((id) => this.isLocked(id));
    const out: HTMLElement[] = [];
    if (hideable.length)
      out.push(
        laneBtn(hidden ? "eyeOff" : "eye", hidden ? t("timeline.showTrack") : t("timeline.hideTrack"), () => {
          if (hideable.some((e) => this.lockedNotice(e.id))) return;
          void this.run(hideable.map((e) => ({ op: "hide", element: e.id, hidden: !hidden })), hidden ? t("sequence.showEl") : t("sequence.hideEl"));
        }, hidden),
      );
    if (media.length)
      out.push(
        laneBtn(muted ? "mute" : "volume", muted ? t("timeline.unmuteTrack") : t("timeline.muteTrack"), () => {
          if (media.some((e) => this.lockedNotice(e.id))) return;
          void this.run(media.map((e) => ({ op: "mute", element: e.id, muted: !muted })), muted ? t("timeline.unmute") : t("timeline.mute"));
        }, muted),
      );
    out.push(laneBtn(locked ? "lock" : "unlock", locked ? t("timeline.unlock") : t("sequence.lockLane"), () => this.setLocked(ids, !locked), locked));
    if (lane.key !== "inner") {
      out.push(
        laneBtn("up", t("timeline.up"), () => this.moveLane(lane, 1), false, !this.canMoveLane(lane, 1)),
        laneBtn("down", t("timeline.down"), () => this.moveLane(lane, -1), false, !this.canMoveLane(lane, -1)),
      );
    }
    return out;
  }

  /** Where an element is written: Remotion knows its JSX; for HyperFrames, its opening tag in the HTML. */
  private codeOf(e: SequenceElement): { file?: string; line: number; column: number } | null {
    if (e.code) return e.code;
    const text = this.cur?.text;
    if (!text) return null;
    const esc = e.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`\\s(?:id|data-hf-id)=["']${esc}["']`).exec(text);
    if (!m) return null;
    const tagStart = text.lastIndexOf("<", m.index);
    const before = text.slice(0, tagStart);
    const line = before.split("\n").length;
    return { line, column: tagStart - (before.lastIndexOf("\n") + 1) };
  }
  private showCode(e: SequenceElement): void {
    const c = this.codeOf(e);
    if (!c) return;
    if (c.file) void this.code.reveal(c.file, c.line, c.column);
    else void this.code.revealEntry(c.line, c.column);
  }

  private deleteElement(id: string): void {
    const e = this.model?.elements.find((x) => x.id === id);
    if (!e || this.lockedNotice(id)) return;
    void this.run([{ op: "delete", element: id }], t("sequence.deleteEl"), () => {
      this.sel = null;
    });
  }
  private duplicateElement(id: string): void {
    if (this.lockedNotice(id)) return;
    void this.run([{ op: "duplicate", element: id }], t("timeline.duplicate"));
  }
  private canSplit(e: SequenceElement): boolean {
    if (this.cur?.engine === "remotion" || !e.timed || e.readOnly) return false;
    const { start, end } = this.span(e);
    return this.time > start + 1e-3 && this.time < end - 1e-3;
  }
  private splitElement(id: string): void {
    const e = this.model?.elements.find((x) => x.id === id);
    if (!e || !this.canSplit(e) || this.lockedNotice(id)) return;
    void this.run([{ op: "split", element: id, time: this.snap(this.time) }], t("timeline.split"));
  }

  private onContextMenu(ev: MouseEvent): void {
    const elEl = (ev.target as HTMLElement).closest<HTMLElement>(".seq-el[data-el]");
    const e = elEl && this.model?.elements.find((x) => x.id === elEl.dataset.el);
    if (!e) return;
    ev.preventDefault();
    if (this.sel?.element !== e.id || this.sel.kf) this.select({ element: e.id });
    const locked = this.isLocked(e.id);
    const lane = this.laneOf(e);
    const remotion = this.cur?.engine === "remotion";
    const items: MenuItem[] = [
      this.canHide(e)
        ? { label: e.hidden ? t("sequence.showEl") : t("sequence.hideEl"), icon: e.hidden ? "eye" : "eyeOff", disabled: locked, run: () => void this.run([{ op: "hide", element: e.id, hidden: !e.hidden }], e.hidden ? t("sequence.showEl") : t("sequence.hideEl")) }
        : "-",
      this.canMute(e)
        ? { label: e.muted ? t("timeline.unmute") : t("timeline.mute"), icon: e.muted ? "volume" : "mute", disabled: locked, run: () => void this.run([{ op: "mute", element: e.id, muted: !e.muted }], e.muted ? t("timeline.unmute") : t("timeline.mute")) }
        : "-",
      { label: locked ? t("timeline.unlock") : t("sequence.lockEl"), icon: locked ? "unlock" : "lock", run: () => this.setLocked([e.id], !locked) },
      "-",
      !remotion ? { label: t("timeline.split"), icon: "split", disabled: locked || !this.canSplit(e), run: () => this.splitElement(e.id) } : "-",
      { label: t("timeline.duplicate"), icon: "duplicate", disabled: locked, run: () => this.duplicateElement(e.id) },
      lane ? { label: t("sequence.bringForward"), icon: "up", disabled: locked || !this.canMoveLane(lane, 1), run: () => this.moveLane(lane, 1) } : "-",
      lane ? { label: t("sequence.sendBackward"), icon: "down", disabled: locked || !this.canMoveLane(lane, -1), run: () => this.moveLane(lane, -1) } : "-",
      "-",
      this.codeOf(e) ? { label: t("remotionSeq.showCode"), icon: "code", run: () => this.showCode(e) } : "-",
      "-",
      { label: t("timeline.delete"), icon: "trash", key: "Delete", danger: true, disabled: locked, run: () => this.deleteElement(e.id) },
    ];
    openMenu(ev.clientX, ev.clientY, items);
  }

  // ------------------------------------------------------------ edits

  /**
   * Sends operations one after the other (each on the text the previous one
   * left) and records them as one undo step.
   */
  run(ops: SequenceOp[], label: string, after?: () => void): Promise<boolean> {
    const job = this.queue.then(() => this.runNow(ops, label, after));
    this.queue = job.catch(() => {});
    return job;
  }

  private async runNow(ops: SequenceOp[], label: string, after?: () => void): Promise<boolean> {
    if (this.cur?.engine === "remotion") return this.runRemotion(ops, label, after);
    if (!this.cur || !this.assetId || !ops.length) return false;
    const assetId = this.assetId;
    const file = this.cur.file;
    const startHash = this.cur.hash;
    const before = this.cur.text;
    this.busy++;
    try {
      let hash = startHash;
      let text = before;
      let model = this.cur.model;
      for (const op of ops) {
        const r = await call<{ hash: string; before: string; after: string; model: SequenceModel; text?: string }>(
          "POST",
          `/api/sequence/${encodeURIComponent(assetId)}/op`,
          { hash, op },
        );
        if (r.status === 409) {
          this.adopt({ file, hash: r.data.hash, text: r.data.text ?? text, model: r.data.model });
          this.env.message(t("sequence.changedOutside"), "warn");
          if (text !== before) this.pushStep(assetId, file, before, text, startHash, hash, label);
          return false;
        }
        if (!r.ok) {
          this.env.message(r.data.error ?? t("sequence.editError", { status: r.status }), "error");
          // Earlier ops of this group were written: keep them (one undo step).
          if (text !== before) {
            this.pushStep(assetId, file, before, text, startHash, hash, label);
            this.adopt({ file, hash, text, model });
          } else this.adopt(this.cur!, true);
          return false;
        }
        hash = r.data.hash;
        text = r.data.after;
        model = r.data.model;
      }
      if (text !== before) this.pushStep(assetId, file, before, text, startHash, hash, label);
      after?.();
      if (this.assetId === assetId) this.adopt({ file, hash, text, model });
      return true;
    } catch (e) {
      this.env.message(t("sequence.writeError", { message: (e as Error).message }), "error");
      return false;
    } finally {
      this.busy--;
    }
  }

  /**
   * A Remotion animation: each operation is written to its code (only the
   * number literals change); the files it touched are one undo step. The
   * reply shows the edit at once; the structure of the new code (probed by
   * the server) replaces it when ready.
   */
  private async runRemotion(ops: SequenceOp[], label: string, after?: () => void): Promise<boolean> {
    if (!this.cur || !this.assetId || !ops.length) return false;
    const assetId = this.assetId;
    const file = this.cur.file;
    type CodeFile = { path: string; before: string; after: string; hashBefore: string; hashAfter: string };
    type Reply = { hash: string; files: CodeFile[]; model: SequenceModel; live: string };
    const files = new Map<string, CodeFile>();
    let ok = true;
    this.busy++;
    try {
      for (const op of ops) {
        const r = await call<Reply>("POST", `/api/sequence/${encodeURIComponent(assetId)}/op`, { hash: this.cur!.hash, op });
        if (!r.ok) {
          if (r.status === 409) this.env.message(t("sequence.changedOutside"), "warn");
          else this.env.message(r.data.error ?? t("sequence.editError", { status: r.status }), "error");
          if (r.status === 409 && r.data.model) this.adoptRemotion({ file, hash: r.data.hash, text: "", model: r.data.model, engine: "remotion", live: r.data.live });
          else this.render();
          ok = false;
          break;
        }
        for (const f of r.data.files) {
          const known = files.get(f.path);
          files.set(f.path, known ? { ...f, before: known.before, hashBefore: known.hashBefore } : f);
        }
        if (this.assetId === assetId) this.adoptRemotion({ file, hash: r.data.hash, text: "", model: r.data.model, engine: "remotion", live: r.data.live });
      }
      if (files.size) this.pushCodeStep(assetId, [...files.values()], label);
      if (ok) after?.();
      if (files.size) void this.refreshRemotion(assetId);
      return ok;
    } catch (e) {
      this.env.message(t("sequence.writeError", { message: (e as Error).message }), "error");
      return false;
    } finally {
      this.busy--;
    }
  }

  /** Shows a version of a Remotion animation (the live page follows its code, without reloading when it can). */
  private adoptRemotion(next: Loaded): void {
    if (!this.isOpen) return;
    this.cur = next;
    if (this.sel && !next.model.elements.some((e) => e.id === this.sel!.element)) this.sel = null;
    if (next.hash !== this.liveKey && next.live) void this.swapLive(next.hash, next.live);
    this.render();
  }

  /** Version (folder fingerprint) of the Remotion code the live page runs. */
  private liveKey = "";
  /** Brings the live page to another version of the code: the module is swapped in place (same frame), else the page reloads. */
  private async swapLive(key: string, live: string): Promise<void> {
    this.liveKey = key;
    // A preview of a drag still being swapped in would land after this version.
    await this.previewDone;
    if (this.liveKey !== key) return;
    this.previewed = false;
    const bundle = live.replace(/page\.html\?mode=live&k=/, "b/bundle.js?k=");
    const w = this.live.window as (Window & { __chrisHotSwap?: (b: string) => Promise<boolean> }) | null;
    const swapped = w?.__chrisHotSwap ? await w.__chrisHotSwap(bundle).catch(() => false) : false;
    if (this.liveKey !== key) return;
    if (swapped) this.live.seek(this.time);
    else await this.live.load(live, "", this.time);
    this.handles.refresh();
  }

  /** A file the page uses was saved: HyperFrames reloads; Remotion compiles, swaps the module and says what does not compile. */
  private reloadLiveCode(): void | Promise<CompileError[] | null> {
    if (!this.cur) return;
    if (this.cur.engine !== "remotion") {
      void this.live.load(this.liveUrl(), this.cur.text, this.time);
      return;
    }
    return this.rebuildRemotion();
  }

  private async rebuildRemotion(): Promise<CompileError[] | null> {
    const assetId = this.assetId;
    if (!assetId) return null;
    const r = await call<{ hash: string; live: string; errors: CompileError[] }>("GET", `/api/sequence/${encodeURIComponent(assetId)}/build`).catch(() => null);
    if (!r?.ok || this.assetId !== assetId) return null;
    if (!r.data.errors.length) {
      // The editor learns at once that it compiles; the page catches up on its own.
      void this.swapLive(r.data.hash, r.data.live);
      void this.refreshRemotion(assetId);
    }
    return r.data.errors;
  }

  /** The structure of the current code, once the server has probed it. */
  private async refreshRemotion(assetId: string): Promise<void> {
    const r = await call<Loaded>("GET", `/api/sequence/${encodeURIComponent(assetId)}`).catch(() => null);
    if (!r?.ok || this.assetId !== assetId || this.busy || this.drag) return;
    this.adoptRemotion(r.data);
  }

  /** One undo step over the code files an edit changed (each replayed only if it is still what we left). */
  private pushCodeStep(assetId: string, files: { path: string; before: string; after: string; hashBefore: string; hashAfter: string }[], label: string): void {
    const hashes = new Map(files.map((f) => [f.path, { before: f.hashBefore, after: f.hashAfter }]));
    const put = async (to: "before" | "after"): Promise<boolean> => {
      for (const f of to === "before" ? [...files].reverse() : files) {
        const h = hashes.get(f.path)!;
        const r = await call<{ hash: string }>("PUT", `/api/sequence/${encodeURIComponent(assetId)}/file`, { path: f.path, text: f[to], hash: to === "before" ? h.after : h.before });
        if (!r.ok) {
          this.env.message(r.status === 409 ? t("sequence.undoConflict", { file: f.path }) : (r.data.error ?? `HTTP ${r.status}`), "warn");
          return false;
        }
        if (to === "before") h.before = r.data.hash;
        else h.after = r.data.hash;
      }
      if (this.assetId === assetId) void this.refreshRemotion(assetId);
      return true;
    };
    this.store.pushExternal({ external: true, label: t("sequence.undoLabel", { label }), undo: () => put("before"), redo: () => put("after") });
  }

  /** Writes the whole HTML (the code editor's save) if the file is still `base`: one undo step. */
  saveText(text: string, base: { hash: string; text: string }): Promise<CodeSaveResult> {
    const job = this.queue.then(async (): Promise<CodeSaveResult> => {
      if (!this.cur || !this.assetId) return { ok: false, error: t("codeEditor.seqClosed") };
      const assetId = this.assetId;
      const file = this.cur.file;
      this.busy++;
      try {
        const r = await call<{ hash: string; model: SequenceModel; text?: string }>("PUT", `/api/sequence/${encodeURIComponent(assetId)}`, { hash: base.hash, text });
        if (r.status === 409) return { ok: false, conflict: { hash: r.data.hash, text: r.data.text ?? "" } };
        if (!r.ok) return { ok: false, error: r.data.error ?? `HTTP ${r.status}` };
        if (text !== base.text) this.pushStep(assetId, file, base.text, text, base.hash, r.data.hash, t("codeEditor.edit"));
        if (this.assetId === assetId) this.adopt({ file, hash: r.data.hash, text, model: r.data.model });
        return { ok: true, hash: r.data.hash };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      } finally {
        this.busy--;
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }

  /** One undo step {file, before, after}, replayed with PUT if the file is still what we left. */
  private pushStep(assetId: string, file: string, before: string, after: string, hashBefore: string, hashAfter: string, label: string): void {
    let hb = hashBefore;
    let ha = hashAfter;
    const put = async (text: string, expect: string): Promise<string | null> => {
      const r = await call<{ hash: string; model: SequenceModel; text?: string }>("PUT", `/api/sequence/${encodeURIComponent(assetId)}`, { hash: expect, text });
      if (r.status === 409) {
        this.env.message(t("sequence.undoConflict", { file: file }), "warn");
        if (this.assetId === assetId && r.data.model) this.adopt({ file, hash: r.data.hash, text: r.data.text ?? "", model: r.data.model });
        return null;
      }
      if (!r.ok) {
        this.env.message(r.data.error ?? t("sequence.undoError", { status: r.status }), "error");
        return null;
      }
      if (this.assetId === assetId) this.adopt({ file, hash: r.data.hash, text, model: r.data.model });
      return r.data.hash;
    };
    const step: ExternalStep = {
      external: true,
      label: t("sequence.undoLabel", { label: label }),
      // Busy until the answer is adopted: the file is written before the answer arrives, and an edit
      // sent in between would carry the old hash and be refused as "changed by another program".
      undo: () =>
        this.whileBusy(async () => {
          const h2 = await put(before, ha);
          if (h2 === null) return false;
          hb = h2;
          return true;
        }),
      redo: () =>
        this.whileBusy(async () => {
          const h2 = await put(after, hb);
          if (h2 === null) return false;
          ha = h2;
          return true;
        }),
    };
    this.store.pushExternal(step);
  }

  private async whileBusy<T>(fn: () => Promise<T>): Promise<T> {
    this.busy++;
    try {
      return await fn();
    } finally {
      this.busy--;
    }
  }

  /** Takes a version of the file as the current one and redraws (the live page follows). */
  private adopt(next: Loaded, force = false): void {
    if (!this.isOpen) return;
    const changed = force || next.hash !== this.cur?.hash || next.text !== this.cur?.text;
    this.cur = next;
    if (this.sel && !next.model.elements.some((e) => e.id === this.sel!.element)) this.sel = null;
    if (changed && next.text) {
      this.live.apply(next.text, this.time);
      this.soundText = next.text;
      this.code.entryChanged(next);
    }
    this.render();
  }

  /** Watches the file: an edit by Claude or a code editor reloads the sequence (and is one undo step). */
  private async poll(): Promise<void> {
    if (!this.isOpen || this.busy || this.drag || this.liveDragging || this.handles.dragging || document.hidden) return;
    const assetId = this.assetId!;
    const r = await call<Loaded>("GET", `/api/sequence/${encodeURIComponent(assetId)}`).catch(() => null);
    if (!r?.ok || this.assetId !== assetId || this.busy || !this.cur || r.data.hash === this.cur.hash) return;
    if (r.data.engine === "remotion") {
      // The code changed (the code editor, Claude): a new structure and the new module, no undo step here.
      this.adoptRemotion(r.data);
      return;
    }
    const old = this.cur;
    this.pushStep(assetId, old.file, old.text, r.data.text, old.hash, r.data.hash, t("sequence.external"));
    this.adopt(r.data);
    this.env.message(t("sequence.externalHint"), "info");
  }

  /** Shows an edit in the live page while a value is dragged (computed here, not written). */
  private previewLive(op: SequenceOp): void {
    if (this.cur?.engine === "remotion") return this.previewRemotion(op);
    this.livePending = op;
    this.liveDragging = true;
    if (this.liveFrame) return;
    this.liveFrame = requestAnimationFrame(async () => {
      this.liveFrame = 0;
      const pending = this.livePending;
      this.livePending = null;
      if (!pending || !this.cur) return;
      try {
        const html = (await hf()).applySequenceOp(this.cur.text, pending);
        if (this.liveDragging) {
          this.live.apply(html, this.time);
          this.soundText = html;
        }
      } catch {
        /* not possible: the release will say why */
      }
    });
  }

  /** End of a live drag: writes the edit. */
  private commitLive(op: SequenceOp, label: string): void {
    this.liveDragging = false;
    this.livePending = null;
    void this.run([op], label).then((ok) => this.endPreview(ok));
  }

  // Remotion drags: style values go straight to the node's inline style; other edits are built in
  // memory by the server (POST …/preview) and swapped into the page. One request at a time, the latest wins.
  private previewNext: SequenceOp | null = null;
  private previewDone: Promise<void> = Promise.resolve();
  private previewBusy = false;
  /** The page runs a module built for a drag (not the code on disk). */
  private previewed = false;
  /** Nodes whose inline style a drag changed, with what they had. */
  private overridden = new Map<HTMLElement, { translate: string; scale: string; rotate: string; opacity: string }>();

  private previewRemotion(op: SequenceOp): void {
    if (op.op === "media") return; // sound: nothing to see
    this.liveDragging = true;
    if (op.op === "props" && this.previewStyle(op)) return;
    this.previewNext = op;
    if (!this.previewBusy) this.previewDone = this.pumpPreview();
  }

  /** x/y/scale/rotation/opacity of a <Sequence> at the playhead: its node shows them at once. */
  private previewStyle(op: Extract<SequenceOp, { op: "props" }>): boolean {
    const e = this.model?.elements.find((x) => x.id === op.element);
    if (!e?.codeStyle || !e.pageNode || Math.abs(op.time - this.time) > 0.5 / this.fps) return false;
    // The crop needs the mask in the code: the server builds the drag in memory.
    if (Object.keys(op.values).some((k) => k.startsWith("--crop-"))) return false;
    let node: HTMLElement | null = null;
    try {
      node = this.live.document?.querySelector<HTMLElement>(e.pageNode) ?? null;
    } catch {
      node = null;
    }
    if (!node) return false;
    const st = node.style;
    if (!this.overridden.has(node)) this.overridden.set(node, { translate: st.translate, scale: st.scale, rotate: st.rotate, opacity: st.opacity });
    const v = (p: SequenceProp) => (typeof op.values[p] === "number" ? (op.values[p] as number) : this.valueOf(e, p));
    st.translate = `${v("x")}px ${v("y")}px`;
    st.scale = String(v("scale"));
    st.rotate = `${v("rotation")}deg`;
    st.opacity = String(v("opacity"));
    this.handles.refresh();
    return true;
  }

  private async pumpPreview(): Promise<void> {
    this.previewBusy = true;
    try {
      while (this.previewNext && this.liveDragging && this.assetId && this.cur) {
        const op = this.previewNext;
        this.previewNext = null;
        const r = await fetch(`/api/sequence/${encodeURIComponent(this.assetId)}/preview`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hash: this.cur.hash, op }),
        }).catch(() => null);
        if (!r?.ok) continue; // not possible (or stale): the release says why
        const js = await r.text();
        const w = this.live.window as (Window & { __chrisHotSwap?: (b: string) => Promise<boolean>; Blob: typeof Blob; URL: typeof URL }) | null;
        if (!this.liveDragging || !w?.__chrisHotSwap) break;
        const url = w.URL.createObjectURL(new w.Blob([js], { type: "text/javascript" }));
        try {
          if (await w.__chrisHotSwap(url).catch(() => false)) {
            this.previewed = true;
            this.live.seek(this.time);
            this.handles.refresh();
          }
        } finally {
          w.URL.revokeObjectURL(url);
        }
      }
    } finally {
      this.previewBusy = false;
    }
  }

  /** A drag ended: written, the new version replaces what was shown; not written, the page goes back to the code. */
  private endPreview(ok: boolean): void {
    this.liveDragging = false;
    this.previewNext = null;
    if (!ok) {
      for (const [node, st] of this.overridden) Object.assign(node.style, st);
      if (this.previewed && this.cur?.live) void this.swapLive(this.liveKey, this.cur.live);
    }
    this.overridden.clear();
    this.handles.refresh();
  }

  // ------------------------------------------------------------ "Separar este clipe"

  private sharedCount(): number {
    return this.store.project.clips.filter((c) => c.asset === this.assetId).length;
  }

  /** Copies the animation folder and points only this clip at the copy (one undo step in the project). */
  async separate(): Promise<void> {
    const c = this.clip();
    const assetId = this.assetId;
    if (!c || !assetId) return;
    const r = await call<{ path: string; name: string }>("POST", `/api/sequence/${encodeURIComponent(assetId)}/separate`);
    if (!r.ok) return this.env.message(r.data.error ?? t("sequence.detachError", { status: r.status }), "error");
    const p: Project = structuredClone(this.store.project);
    const ids = new Set(p.assets.map((a) => a.id));
    let id = r.data.name.replace(/[^\w-]/g, "_") || `${assetId}-2`;
    for (let n = 2; ids.has(id); n++) id = `${r.data.name}_${n}`;
    const type = p.assets.find((a) => a.id === assetId)?.type === "remotion" ? "remotion" : "hyperframes";
    p.assets.push({ id, type, path: r.data.path, name: r.data.name });
    const clip = p.clips.find((x) => x.id === c.id);
    if (!clip) return;
    clip.asset = id;
    if (this.store.apply(p)) {
      this.env.message(t("sequence.detached", { name: r.data.name }), "info");
      await this.open(c.id);
    }
  }

  // ------------------------------------------------------------ rendering

  private render(): void {
    if (!this.isOpen) return;
    this.renderBar();
    this.renderShared();
    this.renderTimeline();
    this.renderInspector();
    this.env.showTime(this.time, this.duration, this.fps);
  }

  private renderBar(): void {
    // Chips like the project's name next to the logo: the project (click to go back) › the open sequence.
    const project = this.store.project.name || t("inspector.project");
    const back = h(
      "button",
      { class: "seq-crumb", "data-tip": t("sequence.back"), "data-key": "Esc", "aria-label": t("sequence.back"), onclick: () => this.close() },
      inlineIcon("video", 13),
      h("span", { class: "seq-chip-text" }, project),
    );
    const name = this.name();
    this.toolbar.replaceChildren(
      h(
        "nav",
        { class: "seq-crumbs", "aria-label": t("sequence.nav") },
        back,
        h("span", { class: "seq-sep" }, "›"),
        h("span", { class: "seq-name", title: name, "aria-current": "page" }, inlineIcon("motion", 13), h("span", { class: "seq-chip-text" }, name)),
      ),
      h("span", { class: "seq-file", title: this.cur?.file ?? "" }, this.cur?.file ?? ""),
      div("tb-spacer"),
      this.code.button(),
      iconButton("zoomOut", t("timeline.zoomOut"), () => this.zoom(0.8), { cls: "tb-i flat", key: "−" }),
      iconButton("fit", t("sequence.zoomFit"), () => this.zoomFit(), { cls: "tb-i flat", key: "\\" }),
      iconButton("zoomIn", t("timeline.zoomIn"), () => this.zoom(1.25), { cls: "tb-i flat", key: "=" }),
    );
  }

  private renderShared(): void {
    const n = this.sharedCount();
    this.shared.hidden = n <= 1;
    if (n <= 1) return this.shared.replaceChildren();
    this.shared.replaceChildren(
      inlineIcon("link", 13),
      h("span", {}, t("sequence.shared", { n: n })),
      h("button", { class: "seq-separate", onclick: () => void this.separate() }, t("sequence.detach")),
    );
  }

  private zoom(f: number): void {
    const anchor = this.scroll.clientWidth / 2;
    const tt = (this.scroll.scrollLeft + anchor) / (this.pps || 1);
    this.pps = Math.min(4000, Math.max(10, (this.pps || 100) * f));
    this.renderTimeline();
    this.scroll.scrollLeft = tt * this.pps - anchor;
  }
  private zoomFit(): void {
    this.pps = 0;
    this.renderTimeline();
  }

  /** Lanes, top to bottom: the highest data-track-index first; elements without timing of their own last. */
  private lanes(): Lane[] {
    const m = this.model!;
    const byTrack = new Map<number, SequenceElement[]>();
    const inner: SequenceElement[] = [];
    for (const e of m.elements) {
      if (e.timed) byTrack.set(e.track, [...(byTrack.get(e.track) ?? []), e]);
      else if (e.tweens.length || e.cssAnimations.length) inner.push(e);
    }
    // A layer with one named element (data-label, a <Sequence>'s name) shows that name.
    const named = (els: SequenceElement[], tt: number) => (els.length === 1 && els[0].label ? els[0].label : t("sequence.layerN", { n: tt }));
    const out = [...byTrack.keys()].sort((a, b) => b - a).map((tt) => ({ key: String(tt), label: named(byTrack.get(tt)!, tt), elements: byTrack.get(tt)! }));
    if (inner.length) out.push({ key: "inner", label: t("sequence.untimed"), elements: inner });
    return out;
  }

  /** Where an element sits on the sequence timeline. */
  private span(e: SequenceElement): { start: number; end: number } {
    if (e.timed) return { start: e.start, end: e.start + (e.duration ?? Math.max(0.1, this.duration - e.start)) };
    const parent = e.parent ? this.model!.elements.find((x) => x.id === e.parent) : undefined;
    return parent?.timed ? this.span(parent) : { start: 0, end: this.duration };
  }

  private renderTimeline(): void {
    const m = this.model;
    if (!m) return;
    const dur = this.duration;
    if (this.pps <= 0) this.pps = Math.max(10, (Math.max(200, this.scroll.clientWidth - 24)) / dur);
    const width = (dur + TAIL_S) * this.pps;
    this.content.style.width = `${Math.max(width, this.scroll.clientWidth)}px`;
    const rows: HTMLElement[] = [this.ruler(dur)];
    const headRows: HTMLElement[] = [div("tl-head tl-head-ruler")];
    for (const lane of this.lanes()) {
      const laneEl = div("tl-lane seq-lane");
      laneEl.dataset.lane = lane.key;
      let height: number;
      if (lane.key === "inner") {
        let y = 0;
        for (const e of lane.elements) {
          laneEl.appendChild(this.elementBox(e, y));
          y += EL_H + TW_H * e.tweens.length + 6;
        }
        height = y;
      } else {
        const maxTw = Math.max(0, ...lane.elements.map((e) => e.tweens.length));
        for (const e of lane.elements) laneEl.appendChild(this.elementBox(e, 0));
        height = EL_H + TW_H * maxTw + 8;
      }
      laneEl.style.height = `${height}px`;
      rows.push(laneEl);
      const head = div("tl-head seq-head");
      head.dataset.laneHead = lane.key;
      head.style.height = `${height}px`;
      const name = h("span", { class: "name", title: lane.key === "inner" ? lane.label : `${lane.label} · ${t("sequence.layerN", { n: lane.key })}` }, lane.label);
      head.append(name, ...this.laneButtons(lane));
      headRows.push(head);
    }
    rows.push(...this.trimShade(dur), this.playhead);
    this.content.replaceChildren(...rows);
    this.heads.replaceChildren(...headRows);
    this.heads.style.width = `${HEAD_W}px`;
    this.playhead.style.left = `${this.time * this.pps}px`;
  }

  private ruler(dur: number): HTMLElement {
    const r = div("tl-ruler");
    const step = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60].find((s) => s * this.pps >= 60) ?? 120;
    for (let tt = 0; tt <= dur + TAIL_S + 1e-9; tt += step) {
      const tick = div("tl-tick");
      tick.style.left = `${tt * this.pps}px`;
      tick.textContent = fmtRuler(tt, step);
      r.appendChild(tick);
    }
    const end = div("tl-end");
    end.style.left = `${dur * this.pps}px`;
    end.title = t("sequence.animEnd");
    r.appendChild(end);
    return r;
  }

  /** The part of the animation the project clip does not show (before its entry, after its end). */
  private trimShade(dur: number): HTMLElement[] {
    const c = this.clip();
    if (!c) return [];
    let len = dur;
    try {
      len = lengthOf(c, this.store.media, this.store.project.assets);
    } catch {
      /* unknown length: the whole animation */
    }
    const a = Math.max(0, c.in ?? 0);
    const b = Math.min(dur + TAIL_S, a + len * speedOf(c, this.store.project.assets)); // timeline length → animation seconds
    const out: HTMLElement[] = [];
    const shade = (from: number, to: number, side: string) => {
      if (to - from <= 1e-3) return;
      const s = div(`seq-trimmed ${side}`);
      s.style.left = `${from * this.pps}px`;
      s.style.width = `${(to - from) * this.pps}px`;
      s.title = t("sequence.outside");
      out.push(s);
    };
    shade(0, a, "before");
    shade(b, dur + TAIL_S, "after");
    return out;
  }

  private elementBox(e: SequenceElement, top: number): HTMLElement {
    const { start, end } = this.span(e);
    const wrap = div("seq-item");
    const sel = this.sel?.element === e.id;
    const ro = e.readOnly;
    const b = div(`tl-clip seq-el seq-${e.kind}${sel ? " sel" : ""}${ro ? " ro" : ""}${e.timed ? "" : " untimed"}${e.hidden ? " off" : ""}${e.muted ? " muted" : ""}${this.isLocked(e.id) ? " locked" : ""}`);
    b.dataset.el = e.id;
    b.style.left = `${start * this.pps}px`;
    b.style.width = `${Math.max(2, (end - start) * this.pps)}px`;
    b.style.top = `${top + 3}px`;
    b.style.height = `${EL_H - 4}px`;
    b.style.bottom = "auto";
    const kindLabel = { visual: t("sequence.kindElement"), audio: t("inspector.kindAudio"), video: t("inspector.kindVideo"), composition: t("sequence.kindComposition") }[e.kind];
    b.title = `${e.label ?? e.text ?? e.id} (${kindLabel}, ${e.selector})\n${r3(start)}s → ${r3(end)}s${e.startReference ? t("sequence.startRef", { ref: e.startReference }) : ""}${ro ? t("sequence.roNote", { reason: ro, tip: LOCK_TIP }) : ""}`;
    if (e.kind === "audio" || e.kind === "video") {
      if (e.src && this.assetId) {
        const wave = waveformElement(
          this.assetId,
          this.cur?.hash ?? "",
          e.mediaStart ?? 0,
          end - start,
          (end - start) * this.pps,
          EL_H - 6,
          e.volume ?? 1,
          () => this.renderTimeline(),
          `/api/sequence/${encodeURIComponent(this.assetId)}/waveform?src=${encodeURIComponent(e.src)}`,
        );
        if (wave) b.appendChild(wave);
      }
    }
    const label = h("div", { class: "label" });
    const icon = { visual: "motion", audio: "audio", video: "video", composition: "motion" }[e.kind];
    label.append(inlineIcon(icon, 11));
    if (ro) label.append(inlineIcon("lock", 11, LOCK_TIP));
    if (e.hidden) label.append(inlineIcon("eyeOff", 11, t("sequence.hiddenEl")));
    if (e.muted) label.append(inlineIcon("mute", 11, t("sequence.mutedEl")));
    if (e.variable) label.append(h("span", { class: "var-badge", "data-tip": t("sequence.varTip") }, `$${e.variable}`));
    label.append(` ${e.label ?? (e.text ? `“${e.text}”` : e.id)}`);
    b.append(label);
    if (e.timed && !ro && !this.isLocked(e.id)) b.append(div("tl-edge l"), div("tl-edge r"));
    const nodes: HTMLElement[] = [b];
    e.tweens.forEach((tw, i) => nodes.push(this.tweenBar(e, tw, top + EL_H + i * TW_H)));
    wrap.append(...nodes);
    return wrap;
  }

  private tweenBar(e: SequenceElement, tw: SequenceTween, top: number): HTMLElement {
    const row = div(`seq-tween${tw.editable ? "" : " ro"}${tw.dissolve ? " dissolve" : ""}`);
    row.style.top = `${top}px`;
    const rep = tw.repeat ? ` ↻${tw.repeat.count < 0 ? "∞" : `×${tw.repeat.count}`}${tw.repeat.yoyo ? " yoyo" : ""}` : "";
    const name = (tw.dissolve ? (tw.dissolve === "in" ? t("sequence.dissolveIn") : t("sequence.dissolveOut")) : `${tw.method}: ${tw.props.join(", ") || "—"}`) + rep;
    if (tw.start === null || tw.duration === null) {
      // Unknown timing (generated by code): a lock at the element's start.
      row.style.left = `${this.span(e).start * this.pps}px`;
      row.style.width = "auto";
      row.classList.add("unknown");
      row.append(inlineIcon("lock", 10, LOCK_TIP), ` ${name}`);
      row.title = t("sequence.roTween", { name: name, reason: tw.reason ?? t("sequence.computed"), tip: LOCK_TIP });
      return row;
    }
    row.style.left = `${tw.start * this.pps}px`;
    row.style.width = `${Math.max(3, tw.duration * this.pps)}px`;
    row.title = `${name}\n${r3(tw.start)}s → ${r3(tw.start + tw.duration)}s${tw.ease ? ` · ${tw.ease}` : ""}${tw.repeat ? `\n${t("sequence.repeatTip")}` : ""}${tw.editable ? "" : t("sequence.roNote2", { reason: tw.reason ?? "", tip: LOCK_TIP })}`;
    if (!tw.editable) row.append(inlineIcon("lock", 10, LOCK_TIP));
    if (rep) row.append(h("span", { class: "seq-rep" }, rep.trim()));
    for (const kf of tw.keyframes) {
      const d = div(`seq-kf${this.sel?.kf && this.sel.element === e.id && Math.abs(this.sel.kf.time - kf.time) < 1e-4 ? " sel" : ""}`);
      d.style.left = `${(kf.time - tw.start) * this.pps}px`;
      d.dataset.kf = String(kf.time);
      d.dataset.el = e.id;
      d.dataset.tween = tw.id;
      const vals = Object.entries(kf.values).map(([k, v]) => `${k}: ${v}`).join(", ");
      d.title = t("sequence.kfTip", { time: r3(kf.time), vals: vals ? `\n${vals}` : "", hint: tw.editable ? t("sequence.kfDrag") : `\n${LOCK_TIP}` });
      row.appendChild(d);
    }
    return row;
  }

  // ------------------------------------------------------------ timeline interaction

  private timeAt(clientX: number): number {
    const r = this.content.getBoundingClientRect();
    return Math.max(0, (clientX - r.left) / this.pps);
  }
  private laneAt(clientY: number): string | null {
    for (const l of this.content.querySelectorAll<HTMLElement>("[data-lane]")) {
      const r = l.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return l.dataset.lane!;
    }
    return null;
  }
  private snap(tt: number): number {
    return Math.round(tt * this.fps) / this.fps;
  }

  private select(sel: Sel): void {
    this.sel = sel;
    this.renderTimeline();
    this.renderInspector();
  }
  /** The node of an element on the live page (Remotion: its <Sequence>'s node; HyperFrames: its selector). */
  private pageNode(e: SequenceElement): HTMLElement | null {
    const sel = this.cur?.engine === "remotion" ? e.pageNode : e.selector;
    if (!sel) return null;
    try {
      return (this.live.document?.querySelector(sel) as HTMLElement | null) ?? null;
    } catch {
      return null;
    }
  }

  /** Elements whose crop can be edited: drawn, editable, on screen at the playhead. */
  private croppable(e: SequenceElement): boolean {
    if (e.kind === "audio" || e.readOnly) return false;
    if (this.cur?.engine === "remotion" && !e.codeStyle) return false;
    const half = 0.5 / this.fps;
    return this.time >= e.start - half && this.time < e.start + (e.duration ?? Infinity) - half;
  }

  /** The innermost croppable element drawn under a screen point. */
  private elementAt(clientX: number, clientY: number): SequenceElement | null {
    const doc = this.live.document;
    const w = this.model?.composition.width;
    if (!doc || !w) return null;
    const r = this.frameBox.getBoundingClientRect();
    const k = r.width / w;
    const list = (this.model?.elements ?? []).filter((e) => this.croppable(e));
    for (const hit of doc.elementsFromPoint((clientX - r.left) / k, (clientY - r.top) / k))
      for (let n: Element | null = hit; n; n = n.parentElement) {
        const e = list.find((x) => {
          const sel = this.cur?.engine === "remotion" ? x.pageNode : x.selector;
          try {
            return !!sel && n!.matches(sel);
          } catch {
            return false;
          }
        });
        if (e) return e;
      }
    return null;
  }

  /** Crop mode on the preview for an element (handles over its picture, as in Canva). */
  private startCrop(e: SequenceElement): void {
    if (e.kind === "audio" || e.readOnly || (this.cur?.engine === "remotion" && !e.codeStyle)) return;
    this.stopPlayback();
    if (this.sel?.element !== e.id) this.select({ element: e.id });
    // Off screen at the playhead: go to where it shows (a little after it starts, past an entrance).
    const seeked = !this.croppable(e);
    if (seeked) this.seek(r3(e.start + Math.min(0.5, (e.duration ?? 1) / 2)));
    // The live page may take a few frames to draw it there.
    let tries = seeked ? 30 : 0;
    const go = () => {
      if (!this.isOpen || this.selectedElement()?.id !== e.id) return;
      this.cropTime = this.time;
      if (this.cropper.start(e)) return;
      if (tries-- > 0) requestAnimationFrame(go);
      else this.env.message(t("sequence.cropNoNode"), "warn");
    };
    go();
  }

  /**
   * A crop edit at the playhead. One stopwatch and one keyframe for the whole crop: once it is
   * animated, every value is written at that time (the ones not given keep what they show).
   */
  private cropOp(e: SequenceElement, changes: Partial<Record<SequenceProp, number>>): SequenceOp {
    const remotion = this.cur?.engine === "remotion";
    const keyed = e.tweens.some((tt) => (!remotion || tt.id.startsWith("st-")) && !tt.global && !tt.dissolve && tt.props.some((p) => CROP_ROWS.includes(p as SequenceProp)));
    const clamp = (p: SequenceProp, v: number) => r3(Math.max(0, Math.min(p === "--crop-feather" ? 500 : 100, v)));
    const values: SequenceValues = keyed
      ? Object.fromEntries(CROP_ROWS.map((x) => [x, clamp(x, changes[x] ?? this.valueOf(e, x))]))
      : Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, clamp(k as SequenceProp, v as number)]));
    return { op: "props", element: e.id, time: r3(this.time), values };
  }

  private selectedElement(): SequenceElement | undefined {
    return this.model?.elements.find((e) => e.id === this.sel?.element);
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 || !this.model) return;
    const target = e.target as HTMLElement;
    const kfEl = target.closest<HTMLElement>("[data-kf]");
    const elEl = target.closest<HTMLElement>(".seq-el[data-el]");
    this.stopPlayback();
    if (kfEl) {
      const time = Number(kfEl.dataset.kf);
      const element = kfEl.dataset.el!;
      const tw = this.model.elements.find((x) => x.id === element)?.tweens.find((tt) => tt.id === kfEl.dataset.tween);
      this.sel = { element, kf: { time, tween: kfEl.dataset.tween! } };
      this.seek(time);
      this.renderInspector();
      this.content.querySelectorAll(".seq-kf.sel").forEach((x) => x.classList.remove("sel"));
      kfEl.classList.add("sel");
      if (tw?.editable && !this.isLocked(element)) {
        const props = tw.props.filter((p): p is SequenceProp => SEQ_PROPS.has(p));
        this.drag = { kind: "kf", element, tween: tw.id, from: time, props: props.length ? props : undefined, x0: e.clientX, moved: false, el: kfEl };
        this.content.setPointerCapture(e.pointerId);
      }
      e.preventDefault();
      return;
    }
    if (elEl) {
      const id = elEl.dataset.el!;
      const el = this.model.elements.find((x) => x.id === id)!;
      const r = elEl.getBoundingClientRect();
      const mode = e.clientX - r.left <= EDGE_PX ? "start" : r.right - e.clientX <= EDGE_PX ? "end" : "move";
      if (this.sel?.element !== id || this.sel.kf) {
        this.sel = { element: id };
        this.content.querySelectorAll(".seq-el.sel, .seq-kf.sel").forEach((x) => x.classList.remove("sel"));
        elEl.classList.add("sel");
        this.renderInspector();
      }
      if (el.timed && !el.readOnly && !this.isLocked(id)) {
        const { start, end } = this.span(el);
        this.drag = { kind: "el", id, mode, x0: e.clientX, y0: e.clientY, start0: start, dur0: end - start, track0: el.track, moved: false, el: elEl };
        this.content.setPointerCapture(e.pointerId);
      }
      e.preventDefault();
      return;
    }
    if (!target.closest(".tl-ruler") && this.sel) this.select(null);
    this.drag = { kind: "scrub" };
    this.seek(this.timeAt(e.clientX));
    this.content.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  private onPointerMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d) {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".seq-el[data-el]");
      if (el && !el.classList.contains("ro") && !el.classList.contains("untimed")) {
        const r = el.getBoundingClientRect();
        this.content.style.cursor = e.clientX - r.left <= EDGE_PX || r.right - e.clientX <= EDGE_PX ? "ew-resize" : "grab";
      } else this.content.style.cursor = "";
      return;
    }
    if (d.kind === "scrub") return this.seek(this.timeAt(e.clientX));
    const dt = (e.clientX - d.x0) / this.pps;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && (d.kind !== "el" || Math.abs(e.clientY - d.y0) < 6)) return;
    d.moved = true;
    if (d.kind === "kf") {
      const to = Math.max(0, this.snap(d.from + dt));
      d.el.style.transform = `translateX(${(to - d.from) * this.pps}px)`;
      if (this.cur?.engine === "remotion" && Math.abs(to - d.from) > 1e-6) this.previewRemotion({ op: "move-keyframe", element: d.element, from: d.from, to, props: d.props });
      return;
    }
    const { start, dur } = this.dragResult(d, dt);
    d.el.style.left = `${start * this.pps}px`;
    d.el.style.width = `${Math.max(2, dur * this.pps)}px`;
    if (this.cur?.engine === "remotion" && (Math.abs(start - d.start0) > 1e-6 || Math.abs(dur - d.dur0) > 1e-6))
      this.previewRemotion(d.mode === "move" ? { op: "timing", element: d.id, start: r3(start) } : { op: "timing", element: d.id, start: r3(start), duration: r3(dur) });
    if (d.mode === "move") {
      const lane = this.laneAt(e.clientY);
      d.el.style.transform = lane && lane !== "inner" && lane !== String(d.track0) ? "translateY(-3px)" : "";
      d.el.classList.toggle("to-lane", !!lane && lane !== "inner" && lane !== String(d.track0));
    }
  }

  private dragResult(d: Extract<Drag, { kind: "el" }>, dt: number): { start: number; dur: number } {
    const min = 1 / this.fps;
    if (d.mode === "move") return { start: Math.max(0, this.snap(d.start0 + dt)), dur: d.dur0 };
    if (d.mode === "start") {
      const start = Math.min(d.start0 + d.dur0 - min, Math.max(0, this.snap(d.start0 + dt)));
      return { start, dur: d.start0 + d.dur0 - start };
    }
    return { start: d.start0, dur: Math.max(min, this.snap(d.dur0 + dt)) };
  }

  private onPointerUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d || d.kind === "scrub" || !d.moved) return;
    const dt = (e.clientX - d.x0) / this.pps;
    if (d.kind === "kf") {
      const to = Math.max(0, this.snap(d.from + dt));
      if (Math.abs(to - d.from) < 1e-6) return (this.endPreview(false), this.renderTimeline());
      void this.run([{ op: "move-keyframe", element: d.element, from: d.from, to, props: d.props }], t("sequence.moveKf"), () => {
        this.sel = { element: d.element, kf: { time: to, tween: "" } };
      }).then((ok) => (this.endPreview(ok), ok || this.renderTimeline()));
      return;
    }
    const { start, dur } = this.dragResult(d, dt);
    const ops: SequenceOp[] = [];
    const lane = d.mode === "move" ? this.laneAt(e.clientY) : null;
    if (Math.abs(start - d.start0) > 1e-6 || Math.abs(dur - d.dur0) > 1e-6)
      ops.push(d.mode === "move" ? { op: "timing", element: d.id, start: r3(start) } : { op: "timing", element: d.id, start: r3(start), duration: r3(dur) });
    if (lane && lane !== "inner" && lane !== String(d.track0)) ops.push({ op: "track", element: d.id, track: Number(lane) });
    if (!ops.length) return (this.endPreview(false), this.renderTimeline());
    void this.run(ops, ops.some((o) => o.op === "track") ? t("sequence.moveLayer") : d.mode === "move" ? t("sequence.moveEl") : t("sequence.trimEl")).then((ok) => (this.endPreview(ok), ok || this.renderTimeline()));
  }

  private cancelDrag(): void {
    if (!this.drag) return;
    this.drag = null;
    if (this.liveDragging) this.endPreview(false);
    this.renderTimeline();
  }

  // ------------------------------------------------------------ preview frame

  private fitFrame(): void {
    const m = this.model;
    if (!m) return;
    const r = this.stage.getBoundingClientRect();
    const { width, height } = m.composition;
    const s = Math.max(0.05, Math.min(r.width / width, r.height / height));
    this.frameBox.style.width = `${width * s}px`;
    this.frameBox.style.height = `${height * s}px`;
    const f = this.live.iframe;
    f.style.width = `${width}px`;
    f.style.height = `${height}px`;
    f.style.transform = `scale(${s})`;
    this.handles.refresh();
  }

  // ------------------------------------------------------------ inspector

  private renderInspector(): void {
    if (!this.isOpen || !this.model) return;
    const e = this.selectedElement();
    this.insp.replaceChildren(...(e ? this.elementPanel(e) : this.compositionPanel()));
    this.handles.refresh();
  }

  /** A number field: dragging shows the value, the release (or typing) writes it. */
  private scrub(value: number, make: (v: number) => SequenceOp, label: string, o: ScrubOptions = {}): HTMLElement {
    return this.field(value, make, label, o, false);
  }

  /** Like `scrub`, and while dragging the live page shows the edit without writing it (PoC 3). */
  private liveScrub(value: number, make: (v: number) => SequenceOp, label: string, o: ScrubOptions = {}): HTMLElement {
    return this.field(value, make, label, o, true);
  }

  private field(value: number, make: (v: number) => SequenceOp, label: string, o: ScrubOptions, live: boolean): HTMLElement {
    let last: number | null = null;
    return scrubInput(
      value,
      {
        drag: (v) => {
          last = v;
          // Remotion: every visible edit shows while dragging (the page gets a module built in memory).
          if (live || this.cur?.engine === "remotion") this.previewLive(make(v));
        },
        dragEnd: () => {
          if (last !== null) this.commitLive(make(last), label);
          last = null;
        },
        set: (v) => {
          this.liveDragging = false;
          void this.run([make(v)], label);
        },
      },
      o,
    );
  }

  private compositionPanel(): HTMLElement[] {
    const m = this.model!;
    const c = m.composition;
    const out: HTMLElement[] = [
      h(
        "div",
        { class: "insp-head" },
        h("div", { class: "title" }, this.name()),
        h("div", { class: "sub" }, t("sequence.header", { width: c.width, height: c.height, dur: r3(this.duration), file: this.cur?.file ?? "" })),
      ),
    ];
    if (m.variables.length) out.push(section([t("sequence.vars"), t("sequence.varsHint")], ...m.variables.map((v) => this.variableRow(v))));
    if (m.warnings.length) out.push(section(t("sequence.warnings"), ...m.warnings.map((w) => h("p", { class: "hint" }, w))));
    if (m.composition.code) out.push(h("p", { class: "hint rm-code" }, `<Composition> · ${m.composition.code.file}:${m.composition.code.line} `, this.codeLink(m.composition.code)));
    out.push(
      section(
        [t("sequence.title"), t("sequence.hint")],
        h("p", { class: "hint" }, t("sequence.hint2")),
      ),
    );
    return out;
  }

  private variableRow(v: SequenceVariable): HTMLElement {
    const label = v.label ?? v.id;
    const set = (value: unknown) => void this.run([{ op: "variable", id: v.id, value }], t("sequence.varLabel", { label: label }));
    if (v.type === "number") return prow(label, this.scrub(Number(v.default) || 0, (x) => ({ op: "variable", id: v.id, value: x }), t("sequence.varLabel", { label: label }), { step: 1, digits: 2 }));
    if (v.type === "boolean") {
      const cb = h("input", { type: "checkbox", checked: !!v.default });
      cb.addEventListener("change", () => set(cb.checked));
      return h("label", { class: "f" }, h("span", {}, label), cb);
    }
    const input = h("input", { type: v.type === "color" ? "color" : "text", value: String(v.default ?? ""), "data-var": v.id });
    input.addEventListener("change", () => set(input.value));
    return h("label", { class: "f" }, h("span", {}, label), input);
  }

  /** The value of a property at the playhead: what GSAP has in the live page, else the base value. */
  private valueOf(e: SequenceElement, p: SequenceProp): number {
    if (this.cur?.engine === "remotion") {
      // The <Sequence>'s style animations only: a probed interpolate() is named after its variable, not a property.
      const tw = e.tweens.find((x) => x.id.startsWith("st-") && !x.dissolve && x.props[0] === p && x.keyframes.length);
      if (tw) return keyframeValueAt(tw, this.time);
    }
    const live = e.selector ? this.live.value(e.selector, p) : null;
    if (live !== null) return live;
    const b = Number(e.base[p]);
    return Number.isFinite(b) ? b : DEFAULTS[p];
  }

  /** A Remotion element: what can be written back to the code (timing, volume, interpolate() keyframes). */
  private remotionPanel(e: SequenceElement): HTMLElement[] {
    const out: HTMLElement[] = [];
    const fps = this.fps;
    const tcell = (label: string, el: HTMLElement) => h("div", { class: "tcell" }, h("label", {}, label), el);
    if (e.code) out.push(h("p", { class: "hint rm-code" }, t("remotionSeq.editable", { where: `${e.code.file}:${e.code.line}` }), " ", this.codeLink(e.code)));
    if (e.kind === "audio") {
      const media = (field: "volume" | "fadeIn" | "fadeOut" | "mediaStart", label: string, o: ScrubOptions) =>
        this.scrub((e[field] as number | undefined) ?? (field === "volume" ? 1 : 0), (v) => ({ op: "media", element: e.id, [field]: r3(Math.max(0, v)) }), label, o);
      out.push(
        section(
          [t("sequence.sound"), t("sequence.soundHint")],
          prow(t("inspector.volume"), media("volume", t("inspector.volume"), { scale: 100, min: 0, max: 200, suffix: "%" })),
          prow(t("timeline.fadeIn"), media("fadeIn", t("timeline.fadeIn"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
          prow(t("timeline.fadeOut"), media("fadeOut", t("timeline.fadeOut"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
          prow(t("sequence.mediaStart"), media("mediaStart", t("sequence.mediaStart"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
        ),
      );
    } else {
      out.push(
        h(
          "section",
          { class: "tgrid" },
          tcell(t("inspector.start"), this.scrub(e.start, (v) => ({ op: "timing", element: e.id, start: r3(Math.max(0, v)) }), t("sequence.moveEl"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
          tcell(t("inspector.duration"), this.scrub(e.duration ?? 0, (v) => ({ op: "timing", element: e.id, duration: r3(Math.max(1 / fps, v)) }), t("sequence.trimEl"), { step: 1 / fps, min: 1 / fps, digits: 2, suffix: "s" })),
          tcell(t("sequence.layer"), this.scrub(e.track, (v) => ({ op: "track", element: e.id, track: Math.round(v) }), t("sequence.changeLayer"), { step: 1, min: 0, digits: 0 })),
        ),
      );
    }
    if (e.codeStyle) {
      // The <Sequence>'s style (CSS translate, scale, rotate, opacity): fixed values, or keyframes of an interpolate().
      const prop = (p: SequenceProp, o: ScrubOptions = {}) =>
        this.liveScrub(this.valueOf(e, p), (v) => ({ op: "props", element: e.id, time: r3(this.time), values: { [p]: r3(v) } }), PROP_LABEL[p], { tip: PROP_LABEL[p], ...o });
      out.push(
        section(
          [t("inspector.motion"), t("sequence.motionHint")],
          this.animated(e, ["x", "y"], prow(t("inspector.position"), prop("x", { suffix: "X" }), prop("y", { suffix: "Y" }))),
          this.animated(e, ["scale"], prow(t("inspector.zoom"), prop("scale", { scale: 100, min: 1, max: 5000, suffix: "%" }))),
          this.animated(e, ["rotation"], prow(t("inspector.rotation"), prop("rotation", { min: -3600, max: 3600, suffix: "°" }))),
          this.animated(e, ["opacity"], prow(t("inspector.opacity"), prop("opacity", { scale: 100, min: 0, max: 100, suffix: "%" }))),
        ),
      );
      out.push(this.cropSection(e));
      const dis = (edge: "in" | "out") =>
        this.scrub(e.dissolve[edge]?.duration ?? 0, (v) => ({ op: "dissolve", element: e.id, edge, duration: v > 1e-3 ? r3(v) : null }), edge === "in" ? t("sequence.dissolveIn") : t("sequence.dissolveOut"), {
          step: 1 / fps,
          min: 0,
          digits: 2,
          suffix: "s",
          tip: t("sequence.dissolveZero"),
        });
      out.push(section([t("timeline.dissolve"), t("sequence.dissolveHint")], prow(t("inspector.transIn"), dis("in")), prow(t("inspector.transOut"), dis("out"))));
    }
    if (e.text !== undefined || e.variable) out.push(this.textSection(e));
    return [...out, ...this.remotionTweens(e)];
  }

  /**
   * Crop of the element, written in its code as CSS variables read by a mask
   * (src/core/crop-css.ts): each edge in percent of the element's box, the soft
   * edge in px; each one animates on its own (stopwatch).
   */
  private cropSection(e: SequenceElement): HTMLElement {
    // One stopwatch and one keyframe for the whole crop: once animated, a change keys every value at the playhead.
    const op = (p: SequenceProp, v: number): SequenceOp => this.cropOp(e, { [p]: v });
    const edge = (p: SequenceProp) => this.liveScrub(this.valueOf(e, p), (v) => op(p, v), PROP_LABEL[p], { tip: PROP_LABEL[p], min: 0, max: 100, step: 1, digits: 1, suffix: "%" });
    let last: number | null = null;
    const feather = dragText(
      PROP_LABEL["--crop-feather"],
      this.valueOf(e, "--crop-feather"),
      {
        drag: (v) => {
          last = v;
          this.previewLive(op("--crop-feather", v));
        },
        dragEnd: () => {
          if (last !== null) this.commitLive(op("--crop-feather", last), PROP_LABEL["--crop-feather"]);
          last = null;
        },
      },
      { min: 0, max: 500, step: 1, suffix: " px", tip: t("inspector.featherDrag") },
    );
    feather.dataset.prop = "--crop-feather";
    const onPreview = h("button", { class: "crop-on-preview", type: "button", title: t("inspector.cropOnPreviewHint"), onclick: () => this.startCrop(e) }, t("inspector.cropOnPreview"));
    const s = section(
      [t("inspector.crop"), t("sequence.cropHint")],
      onPreview,
      this.animated(e, CROP_ROWS, prow(t("inspector.cropTB"), edge("--crop-top"), edge("--crop-bottom"))),
      prow(t("inspector.cropLR"), edge("--crop-left"), edge("--crop-right")),
      feather,
    );
    s.classList.add("seq-crop");
    return s;
  }

  /** The interpolate()/spring() calls of an element: keyframe times and values (locked when computed). */
  /** "View in code": the code panel opens at that line. */
  private codeLink(code: { file: string; line: number; column: number }): HTMLElement {
    const where = `${code.file}:${code.line}`;
    return h(
      "button",
      { class: "btn sm flat rm-show-code", type: "button", "data-tip": t("remotionSeq.showCodeTip", { where }), onclick: () => void this.code.reveal(code.file, code.line, code.column) },
      inlineIcon("code", 12),
      ` ${t("remotionSeq.showCode")}`,
    );
  }

  private remotionTweens(e: SequenceElement): HTMLElement[] {
    const fps = this.fps;
    // The style's own animations are in the Motion section.
    return e.tweens.filter((tw) => !tw.id.startsWith("st-")).map((tw) => {
      const prop = tw.props[0] ?? "";
      const link = tw.code ? this.codeLink(tw.code) : null;
      if (!tw.editable)
        return section(`${tw.method} · ${prop}`, h("p", { class: "hint" }, inlineIcon("lock", 11), ` ${tw.reason ?? t("sequence.readOnly")} `, link));
      const rows = tw.keyframes.map((kf, i) => {
        const v = kf.values[prop];
        return h(
          "div",
          { class: "rm-kf", "data-kf": String(i) },
          this.scrub(kf.time, (x) => ({ op: "move-keyframe", element: e.id, from: kf.time, to: r3(Math.max(0, x)) }), t("sequence.moveKf"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" }),
          typeof v === "number" ? this.scrub(v, (x) => ({ op: "code-value", tween: tw.id, index: i, value: r3(x) }), prop, { step: 1, digits: 2, tip: prop }) : h("span", { class: "hint" }, String(v ?? "")),
        );
      });
      const add = h("button", { class: "btn sm rm-add-kf", type: "button", title: t("sequence.addKf") }, `+ ${t("sequence.addKf")}`);
      add.addEventListener("click", () => void this.run([{ op: "code-keyframe", tween: tw.id, time: r3(this.time) }], t("sequence.addKf")));
      // A spring() has only its start and end.
      return section(`${tw.method} · ${prop}${tw.code ? ` · ${tw.code.file}:${tw.code.line}` : ""}`, ...rows, h("div", { class: "rm-tw-foot" }, tw.method === "spring" ? null : add, link));
    });
  }

  /** "Make editable": tweens that repeat, stagger or animate several elements, each with its button. */
  private unrollSection(list: SequenceTween[]): HTMLElement {
    const rows = list.map((tw) => {
      const rep = tw.repeat;
      const what =
        tw.unroll === "repeat" && rep
          ? t("sequence.unrollRepeat", { n: rep.count < 0 ? "∞" : String(rep.count), yoyo: rep.yoyo ? " (yoyo)" : "" })
          : t(tw.unroll === "stagger" ? "sequence.unrollStagger" : "sequence.unrollTargets", { n: tw.targets.length });
      return h(
        "div",
        { class: "seq-unroll" },
        h("span", {}, `${tw.method} ${tw.props.join(", ")}: ${what}`),
        h("button", { class: "btn sm", type: "button", "data-tip": t("sequence.unrollTip"), onclick: () => void this.unroll(tw) }, t("sequence.unroll")),
      );
    });
    return section([t("sequence.unrollTitle"), t("sequence.unrollHint")], ...rows);
  }

  /**
   * Rewrites the tween as plain ones (one per cycle or per element) only after
   * both versions played the same at every frame, forward and backward; else
   * nothing changes and the editor says where they differ.
   */
  private async unroll(tw: SequenceTween): Promise<void> {
    const cur = this.cur;
    const assetId = this.assetId;
    if (!cur || !assetId || this.checking) return;
    this.checking = true;
    try {
      const r = await call<{ error?: string; pages?: { before: string; after: string } }>("POST", `/api/sequence/${encodeURIComponent(assetId)}/op`, { hash: cur.hash, op: { op: "unroll", tween: tw.id }, check: true });
      if (!r.ok || !r.data.pages) return this.env.message(r.data.error ?? t("sequence.editError", { status: r.status }), r.status === 409 ? "warn" : "error");
      this.env.message(t("sequence.unrollChecking"), "info");
      let diff: FrameDifference | null;
      try {
        diff = await this.compareVersions(cur.model, r.data.pages);
      } catch (e) {
        return this.env.message(t("sequence.unrollCheckFailed", { message: (e as Error).message }), "error");
      }
      if (this.cur !== cur) return this.env.message(t("sequence.changedOutside"), "warn");
      if (diff) return this.env.message(t("sequence.unrollDiffers", { time: r3(diff.time) }), "warn");
      if (await this.run([{ op: "unroll", tween: tw.id }], t("sequence.unroll"))) this.env.message(t("sequence.unrolled"), "info");
    } finally {
      this.checking = false;
    }
  }
  private checking = false;

  /** Loads both versions in hidden frames and compares what each element looks like at every frame. */
  private async compareVersions(model: SequenceModel, pages: { before: string; after: string }): Promise<FrameDifference | null> {
    const { width, height, fps } = model.composition;
    const duration = model.composition.duration ?? Math.max(1, ...model.elements.map((e) => e.start + (e.duration ?? 0)));
    const times = sampleTimes(duration, fps || 30);
    const base = new URL(this.liveUrl(), location.href).href;
    const sample = async (html: string) => {
      const f = document.createElement("iframe");
      f.className = "seq-check";
      f.style.cssText = `position:fixed;left:-30000px;top:0;width:${width || 1080}px;height:${height || 1920}px;border:0;visibility:hidden;pointer-events:none`;
      const tag = `<base href="${base.replace(/"/g, "&quot;")}">`;
      f.srcdoc = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html;
      const loaded = new Promise<void>((resolve) => (f.onload = () => resolve()));
      document.body.append(f);
      try {
        await loaded;
        const w = f.contentWindow as (Window & { __player?: { seek?: unknown }; __timelines?: Record<string, unknown> }) | null;
        const started = performance.now();
        while (!w?.__player?.seek && !Object.keys(w?.__timelines ?? {}).length) {
          if (performance.now() - started > 8000) throw new Error(t("engine.animationNoResponse"));
          await new Promise((r) => setTimeout(r, 30));
        }
        await f.contentDocument?.fonts?.ready;
        return sampleFrames(w!, times);
      } finally {
        f.remove();
      }
    };
    return compareFrames(await sample(pages.before), await sample(pages.after), times);
  }

  private elementPanel(e: SequenceElement): HTMLElement[] {
    const kindLabel = { visual: "elemento", audio: t("inspector.kindAudio"), video: t("inspector.kindVideo"), composition: t("sequence.kindNested") }[e.kind];
    const head = h(
      "div",
      { class: "insp-head" },
      h("div", { class: "title" }, e.label ?? (e.text ? `“${e.text}”` : e.id), e.variable ? h("span", { class: "var-badge" }, `$${e.variable}`) : null),

      h("div", { class: "sub" }, `${kindLabel} · ${e.selector}${e.src ? ` · ${e.src}` : ""}`),
    );
    const out: HTMLElement[] = [head];
    if (e.readOnly) {
      out.push(section(t("sequence.readOnly"), h("p", { class: "hint" }, inlineIcon("lock", 12), ` ${e.readOnly}. ${LOCK_TIP}.`), e.code && this.cur?.engine === "remotion" ? this.codeLink(e.code) : null));
      // Remotion: the element's own place is computed, its text and interpolate() keyframes may still be literals in the code.
      if (this.cur?.engine === "remotion") {
        if (e.text !== undefined || e.variable) out.push(this.textSection(e));
        out.push(...this.remotionTweens(e));
      }
      return out;
    }
    if (this.cur?.engine === "remotion") return [...out, ...this.remotionPanel(e)];
    const unrollable = e.tweens.filter((tw) => tw.unroll);
    if (unrollable.length) out.push(this.unrollSection(unrollable));
    const fps = this.fps;
    if (e.timed) {
      const tcell = (label: string, el: HTMLElement) => h("div", { class: "tcell" }, h("label", {}, label), el);
      const { start, end } = this.span(e);
      out.push(
        h(
          "section",
          { class: "tgrid" },
          tcell(t("inspector.start"), this.scrub(start, (v) => ({ op: "timing", element: e.id, start: r3(Math.max(0, v)) }), t("sequence.moveEl"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
          tcell(t("inspector.duration"), this.scrub(end - start, (v) => ({ op: "timing", element: e.id, duration: r3(Math.max(1 / fps, v)) }), t("sequence.trimEl"), { step: 1 / fps, min: 1 / fps, digits: 2, suffix: "s" })),
          tcell(t("sequence.layer"), this.scrub(e.track, (v) => ({ op: "track", element: e.id, track: Math.max(0, Math.round(v)) }), t("sequence.changeLayer"), { step: 1, min: 0, digits: 0 })),
        ),
      );
    }
    if (e.kind !== "audio") {
      const prop = (p: SequenceProp, o: ScrubOptions = {}) =>
        this.liveScrub(this.valueOf(e, p), (v) => ({ op: "props", element: e.id, time: r3(this.time), values: { [p]: r3(v) } }), PROP_LABEL[p], { tip: PROP_LABEL[p], ...o });
      const hasSize = e.base.width !== undefined || e.base.height !== undefined || e.tweens.some((tt) => tt.props.includes("width") || tt.props.includes("height"));
      out.push(
        section(
          [
            t("inspector.motion"),
            t("sequence.motionHint"),
          ],
          this.animated(e, ["x", "y"], prow(t("inspector.position"), prop("x", { suffix: "X" }), prop("y", { suffix: "Y" }))),
          this.animated(e, ["scale"], prow(t("inspector.zoom"), prop("scale", { scale: 100, min: 1, max: 5000, suffix: "%" }))),
          this.animated(e, ["rotation"], prow(t("inspector.rotation"), prop("rotation", { min: -3600, max: 3600, suffix: "°" }))),
          this.animated(e, ["opacity"], prow(t("inspector.opacity"), prop("opacity", { scale: 100, min: 0, max: 100, suffix: "%" }))),
          hasSize ? this.animated(e, ["width", "height"], prow(t("captionStyle.size"), prop("width", { min: 0, suffix: "L" }), prop("height", { min: 0, suffix: "A" }))) : null,
        ),
      );
      out.push(this.cropSection(e));
      if (e.timed) {
        const dis = (edge: "in" | "out") =>
          this.scrub(e.dissolve[edge]?.duration ?? 0, (v) => ({ op: "dissolve", element: e.id, edge, duration: v > 1e-3 ? r3(v) : null }), edge === "in" ? t("sequence.dissolveIn") : t("sequence.dissolveOut"), {
            step: 1 / fps,
            min: 0,
            digits: 2,
            suffix: "s",
            tip: t("sequence.dissolveZero"),
          });
        out.push(section([t("timeline.dissolve"), t("sequence.dissolveHint")], prow(t("inspector.transIn"), dis("in")), prow(t("inspector.transOut"), dis("out"))));
      }
    }
    if (e.kind === "audio" || e.kind === "video") {
      const media = (field: "volume" | "fadeIn" | "fadeOut" | "mediaStart", label: string, o: ScrubOptions) =>
        this.scrub((e[field] as number | undefined) ?? (field === "volume" ? 1 : 0), (v) => ({ op: "media", element: e.id, [field]: r3(Math.max(0, v)) }), label, o);
      out.push(
        section(
          [t("sequence.sound"), t("sequence.soundHint")],
          prow(t("inspector.volume"), media("volume", t("inspector.volume"), { scale: 100, min: 0, max: 200, suffix: "%" })),
          prow(t("timeline.fadeIn"), media("fadeIn", t("timeline.fadeIn"), { step: 0.05, min: 0, digits: 2, suffix: "s" })),
          prow(t("timeline.fadeOut"), media("fadeOut", t("timeline.fadeOut"), { step: 0.05, min: 0, digits: 2, suffix: "s" })),
          prow(t("sequence.mediaStart"), media("mediaStart", t("sequence.mediaStart"), { step: 1 / fps, min: 0, digits: 2, suffix: "s" })),
        ),
      );
    }
    if (e.text !== undefined || e.variable) out.push(this.textSection(e));
    const ro = e.tweens.filter((tt) => !tt.editable);
    if (ro.length || e.cssAnimations.length)
      out.push(
        section(
          t("sequence.readOnly"),
          ...ro.map((tt) => h("p", { class: "hint" }, inlineIcon("lock", 11), ` ${tt.method} ${tt.props.join(", ")}: ${tt.reason ?? ""}`)),
          ...e.cssAnimations.map((s) => h("p", { class: "hint" }, inlineIcon("lock", 11), t("sequence.cssAnim", { name: s }))),
          h("p", { class: "hint" }, `${LOCK_TIP}.`),
        ),
      );
    return out;
  }

  /**
   * The text of an element. Typing `$nome` turns it into the variable "nome"
   * (each clip of the project can then give its own text, in the main
   * inspector); a variable's text is its default value.
   */
  private textSection(e: SequenceElement): HTMLElement {
    const m = this.model!;
    const decl = e.variable ? m.variables.find((v) => v.id === e.variable) : undefined;
    const shown = decl && decl.default !== undefined ? String(decl.default) : (e.text ?? "");
    const ta = h("textarea", { rows: 2, "data-focus": "seqtext", placeholder: t("sequence.varPlaceholder") });
    ta.value = shown;
    ta.addEventListener("change", () => {
      const v = ta.value;
      if (v === shown) return;
      const name = v.match(VAR_TYPED)?.[1];
      if (name) {
        if (name !== e.variable) void this.run([{ op: "bind-variable", element: e.id, id: name }], t("sequence.varDollar", { name: name }));
        else ta.value = shown;
        return;
      }
      if (e.variable) {
        // The default of the variable and the fallback text in the element stay the same.
        const ops: SequenceOp[] = decl ? [{ op: "variable", id: e.variable, value: v }] : [];
        if (e.text !== undefined) ops.push({ op: "text", element: e.id, text: v });
        void this.run(ops, t("sequence.varDollar", { name: e.variable }));
      } else void this.run([{ op: "text", element: e.id, text: v }], t("captionStyle.text"));
    });
    const actions = h("div", { class: "seq-var-actions" });
    // Remotion: a prop is declared in the component's code (ask Claude or use the code editor to add one).
    if (this.cur?.engine === "remotion") {
      /* no bind/unbind */
    } else if (e.variable) {
      actions.append(
        h("button", { class: "btn sm", "data-act": "unbind-var", onclick: () => void this.run([{ op: "unbind-variable", element: e.id }], t("sequence.unbind")) }, t("sequence.unbind")),
      );
    } else {
      actions.append(
        h(
          "button",
          { class: "btn sm", "data-act": "bind-var", "data-tip": t("sequence.bindTip"), onclick: () => {
            const id = uniqueVarId(e.label ?? e.text ?? e.id, m.variables.map((x) => x.id));
            void this.run([{ op: "bind-variable", element: e.id, id }], t("sequence.varDollar", { name: id }));
          } },
          t("sequence.bind"),
        ),
      );
    }
    const title: string | [string, string] = e.variable
      ? [t("sequence.textVar", { name: e.variable }), t("sequence.textVarHint")]
      : [t("captionStyle.text"), t("sequence.textHint")];
    return section(title, ta, actions);
  }

  /** Stopwatch and ◆ for a property row (the same buttons as the project inspector). */
  private animated(e: SequenceElement, props: SequenceProp[], row: HTMLElement): HTMLElement {
    const remotion = this.cur?.engine === "remotion";
    // A base set (gsap.set off the timeline) is a fixed value, not an animation.
    const tweens = e.tweens.filter((tt) => (!remotion || tt.id.startsWith("st-")) && !tt.global && !tt.dissolve && tt.props.some((p) => (props as string[]).includes(p)));
    const on = tweens.length > 0;
    const editable = tweens.every((tt) => tt.editable);
    const half = 0.5 / this.fps;
    const times = [...new Set(tweens.flatMap((tt) => tt.keyframes.map((k) => k.time)))].sort((a, b) => a - b);
    const here = times.find((tt) => Math.abs(tt - this.time) <= half);
    const prev = [...times].reverse().find((tt) => tt < this.time - half);
    const next = times.find((tt) => tt > this.time + half);
    const values = () => Object.fromEntries(props.map((p) => [p, r3(this.valueOf(e, p))]));
    const btn = (name: string, tip: string, fn: () => void, cls = "", disabled = false, key?: string) =>
      iconButton(name, tip, (ev) => (ev.preventDefault(), fn()), { cls: `sm kf ${cls}`, disabled, key });
    row.classList.add("anim");
    if (on) row.classList.add("animated");
    row.dataset.prop = props.join("");
    row.append(
      h(
        "span",
        { class: "kfs" },
        btn(
          "stopwatch",
          on ? t("sequence.animated") : t("inspector.animOn"),
          () => !on && void this.run([{ op: "keyframe", element: e.id, time: r3(this.time), values: values() }], t("sequence.animate")),
          on ? "on watch" : "watch",
          on,
        ),
        on ? btn("keyPrev", t("inspector.kfPrev"), () => (this.stopPlayback(), this.seek(prev!)), "flat", prev === undefined, "[") : null,
        on
          ? btn(
              "keyframe",
              !editable ? t("sequence.roDot", { tip: LOCK_TIP }) : here !== undefined ? t("inspector.kfRemove") : t("inspector.kfAdd"),
              () =>
                void this.run(
                  [here !== undefined ? { op: "remove-keyframe", element: e.id, time: here, props } : { op: "keyframe", element: e.id, time: r3(this.time), values: values() }],
                  here !== undefined ? t("sequence.removeKf") : t("sequence.addKf"),
                ),
              here !== undefined ? "on dia" : "flat dia",
              !editable,
            )
          : null,
        on ? btn("keyNext", t("inspector.kfNext"), () => (this.stopPlayback(), this.seek(next!)), "flat", next === undefined, "]") : null,
      ),
    );
    return row;
  }
}

function laneBtn(name: string, tip: string, fn: () => void, active = false, disabled = false): HTMLButtonElement {
  return iconButton(
    name,
    tip,
    (e) => {
      e.stopPropagation();
      fn();
    },
    { cls: `hb-i${active ? " on" : ""}`, disabled },
  );
}
