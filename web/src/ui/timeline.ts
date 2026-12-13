/**
 * Editable timeline (NLE style).
 *
 * Rows, top to bottom: ruler, subtitles, tracks (the LAST track in
 * project.tracks is drawn on top in the video, so it is the first row here).
 *
 * Mouse:
 *  - drag a clip body: move in time and between tracks
 *  - drag a clip edge: trim (left edge keeps the content under the right edge)
 *  - click/drag the ruler or an empty lane: seek (scrub)
 *  - drop an asset from the library: new clip at that time/track
 *  - Ctrl+wheel: zoom around the pointer; Shift+wheel / horizontal wheel: scroll
 *  - zoom bar under the lanes (Premiere style): the thumb is the visible time
 *    range; drag the middle to scroll, the round ends to zoom (the other end
 *    stays put), double click to fit
 *  - drag the Dissolve chip (toolbar or inspector) onto the start or the
 *    end of a clip to put a 1 s dissolve there (Esc cancels)
 *  - click a track header to make it the active track; double click its name to rename
 * Snapping (magnet) to 0, playhead, clip and subtitle edges; Alt disables it while dragging.
 *
 * Drawing. `render()` is called on every change of the store, so it does only
 * what the change asks for:
 *  - the DOM holds what the lanes show now plus a margin (`window`), never the
 *    whole project: scrolling and zooming fill in what comes into view. Blocks
 *    too narrow to tell apart are drawn bare, and of several on the same
 *    pixels only the top one. Everything that asks "what is at this point"
 *    (timeAt, laneAt, the drop targets) is worked out from the project and
 *    from sizes measured once per layout, not from the elements;
 *  - each block is kept with the clip / caption object it was drawn from. The
 *    store keeps the objects of what did not change, so a change is found by
 *    comparing them (`===`) and only those blocks are touched: position
 *    through style, inner parts (name, sound wave, gain line…) when what
 *    they show changed, selection through classes;
 *  - a full rebuild ("timeline.render") happens only on the first draw, a
 *    zoom change, a lane height change or when the tracks come, go or change
 *    order. Everything else is "timeline.patch", one per block touched.
 */
import { htmlInCanvasForm } from "../engine/live-layer.js";
import { pruneWaveforms, waveData, waveKey, waveSvg, type Wave } from "./waveform.js";
import {
  addClip, addSubtitle, addTrack, applyDissolve, deleteClip, deleteGroup, deleteSubtitle, moveGroup, duplicateClip, defaultDissolveTarget, keyframeTimes, lengthOf, moveClip,
  moveSubtitle, moveTrack, neighbors, nudgeClip, pasteClip, removeTrack, rippleDelete, rippleTrim, setTransition, snapPoints, snapTo, splitClip, trimEnd,
  trimStart, updateSubtitle, updateTrack, DEFAULT_TRANSITION_SECONDS, type Side, hasLinkedCaptions, unlinkCaptions, updateClip, setAudioFade, speedOf,
  assetIndex, clipIndex, linkedClipIds,
} from "../../../src/core/edit.js";
import { openMenu } from "./menu.js";
import { volumeAt } from "../../../src/core/animation.js";
import { duckGainAt, ducking, duckPlan, type ClipDuck } from "../../../src/core/ducking.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { perfCount } from "../perf.js";
import { isAnimationAsset, type Asset, type Clip, type Project, type SubtitleItem, type Track } from "../../../src/schema/project.js";
import type { EditorStore } from "../state/store.js";
import { iconButton, inlineIcon } from "./icons.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";

export interface TimelineEnv {
  time(): number;
  seek(tt: number): void;
  /** Open the subtitle text editor (double click on a subtitle). */
  editSubtitle(index: number): void;
  /** The resolved timeline the preview uses (transitions, handles). */
  timeline(): ResolvedTimeline | null;
  /** In/out marks (I / O). */
  marks(): { in?: number; out?: number };
  /** A recurso (from the Recursos tab) dropped on the timeline. */
  dropRecurso(path: string, category: string, trackId: string | undefined, start: number): void;
  /** Reopen the transcription screen of a clip that came from it ("Edit transcript"). */
  /** Opens the Text screen at a clip's words (or at the word said at a timeline time). */
  editTranscript(clipId: string, time?: number): void;
  /** Open an animation clip as a sequence (double click, "Open sequence"). */
  openSequence(clipId: string): void;
  /** A short notice (Ctrl+D with nowhere to put a dissolve). */
  message(text: string): void;
}

export type Tool = "select" | "razor";

const HEAD_W = 168;
const EDGE_PX = 7;
const SNAP_PX = 8;
const TAIL_S = 10; // empty space after the end, so clips can be dragged further
const LANE_HEIGHTS = [34, 56, 88];
/** A block narrower than this (px) is drawn bare: its two edge grips alone would cover it, and no name or wave fits. */
const TINY_PX = 8;
/** No block is drawn narrower than this (px): bare blocks of a lane no wider than it that start on the same stretch of it are one block. */
const MIN_PX = 4;
/** The drawn window moves in steps of this many px and keeps at least one step of margin on each side of the view. */
const WIN_STEP = 256;

type Drag =
  | { kind: "clip"; id: string; mode: "move" | "start" | "end"; base: Project; x0: number; t0: number; start0: number; len: number; snap?: SnapMemo }
  | { kind: "sub"; index: number; mode: "move" | "start" | "end"; base: Project; x0: number; t0: number; start0: number; end0: number; snap?: SnapMemo }
  | { kind: "trans"; clipId: string; side: Side; base: Project; anchor: number; dissolve: boolean }
  | { kind: "fade"; clipId: string; side: Side; base: Project; anchor: number }
  | { kind: "group"; base: Project; x0: number; t0: number }
  | { kind: "scrub" };

/** The snap points of a drag: the same for every move while the playhead stays where it is. */
type SnapMemo = { playhead: number; points: number[] };

/** A lane and the blocks in it, in the order they are in the DOM. */
interface LaneRec {
  el: HTMLElement;
  cls: string;
  order: HTMLElement[];
}

/** What the sound part of a clip (wave, gain line, fades) was drawn from. */
interface SoundKey {
  audio: Clip["audio"];
  volume: unknown;
  srcIn: number;
  len: number;
  speed: number;
  duck: ClipDuck | undefined;
  start: number;
  wave: Wave | null | undefined;
  from: number;
  to: number;
}

/** A clip's block and what each of its parts was drawn from (compared on the next draw). */
interface ClipRec {
  el: HTMLDivElement;
  stamp: number;
  lane: string;
  c: Clip | null;
  asset: Asset | undefined;
  media: string;
  linked: boolean;
  len: number;
  tiny: boolean;
  cls: string;
  title: string;
  left: number;
  width: number;
  hasSound: boolean;
  speed: number;
  labelKey: string;
  label: HTMLElement | null;
  edgeL: HTMLElement | null;
  edgeR: HTMLElement | null;
  sound: SoundKey | null;
  soundEls: Element[];
  muteKey: string;
  mute: HTMLElement | null;
  kfClip: Clip | null;
  kfs: HTMLElement[];
}

interface SubRec {
  el: HTMLDivElement;
  stamp: number;
  item: SubtitleItem | null;
  cls: string;
  tiny: boolean;
  label: HTMLElement | null;
}

interface TransRec {
  el: HTMLDivElement;
  stamp: number;
  key: string;
}

/** Zoom bar drag: move the thumb, or one of its ends (zoom keeping the other end). */
type BarDrag = { mode: "move" | "l" | "r"; x0: number; t0: number; t1: number; span: number };

/** Where a dragged dissolve would land. */
type DissolveTarget = { clipId: string; side: Side; track: string; start: number; end: number };

export class TimelineView {
  private root = div("tl");
  private toolbar = div("tl-toolbar");
  private heads = div("tl-heads");
  private scroll = div("tl-scroll");
  private content = div("tl-content");
  private playhead = div("tl-playhead");
  private guide = div("tl-guide");
  private pps = 0; // pixels per second; 0 = fit on next render
  private magnet = true;
  /** Height of the track lanes (px): taller lanes show the sound wave bigger. */
  private laneH = LANE_HEIGHTS.includes(Number(localStorage.getItem("chrisCut.laneHeight"))) ? Number(localStorage.getItem("chrisCut.laneHeight")) : LANE_HEIGHTS[1];
  private drag: Drag | null = null;
  /** Several clips / subtitles selected together (Ctrl+A, Ctrl+click): moved and deleted as one. */
  private groupClips = new Set<string>();
  private groupSubs = new Set<number>();
  private tool: Tool = "select";
  private clipboard: Clip | null = null;
  private zoombar = div("tl-zoom");
  private zbTrack = div("tl-zb-track");
  private zbThumb = div("tl-zb-thumb");
  private barDrag: BarDrag | null = null;
  /** Drop-zone feedback while a dissolve is dragged. */
  private dzHalf = div("tl-dz-half");
  private dzBox = div("tl-dz-box");
  /** The "working" track: the selected clip's track, or the last track header clicked. */
  private activeTrack: string | null = null;
  private lastSelClip = "";
  /** Track whose name is being edited inline (double click on the name). */
  private renaming: { id: string; value: string; focus: boolean } | null = null;

  // What is drawn now (see "Drawing" at the top of the file).
  private drawn: { pps: number; laneH: number; tracks: Track[]; trackIds: string; lo: number; hi: number } | null = null;
  private lanes = new Map<string, LaneRec>();
  private subsLane: LaneRec | null = null;
  private clipRecs = new Map<string, ClipRec>();
  private subRecs = new Map<number, SubRec>();
  private transRecs = new Map<string, TransRec>();
  private rulerEl = div("tl-ruler");
  private ticks: HTMLElement[] = [];
  private ticksKey = "";
  private marksEl: HTMLElement | null = null;
  private marksKey = "";
  private endEl = div("tl-end");
  private endAt = -1;
  private headsFor: { tracks: Track[]; hidden: boolean; active: string | null; renaming: string | null } | null = null;
  private toolbarKey = "";
  private stamp = 0;
  /** A full rebuild is counted once, not once per block. */
  private quiet = false;
  private wavesFor: { assets: Asset[]; media: unknown } | null = null;
  private waveFrame = 0;
  private durationFor: { clips: Clip[]; items: SubtitleItem[]; own: number | undefined; media: unknown; value: number } | null = null;

  // Sizes and positions, measured when the layout changes (ResizeObserver, scroll events) instead
  // of read on every pointer move, wheel event or playing frame (a read after a change of the
  // DOM makes the browser lay everything out again, there and then).
  /** Width and height of the lanes' viewport, and width of the zoom bar. */
  private viewW = 0;
  private viewH = 0;
  private zbW = 0;
  /** Scroll position of the lanes. */
  private sl = 0;
  private st = 0;
  private contentW = 0;
  /** Where the lanes' viewport is on the page. */
  private viewAt: { left: number; top: number } | null = null;
  /** Top and bottom of each lane inside the content. */
  private laneBoxes: { id: string; top: number; bottom: number }[] | null = null;
  private headX = NaN;
  private cursor = "";
  /** Ctrl+wheel steps waiting for the next frame (a burst of wheel events is one zoom). */
  private wheelZoom: { factor: number; anchor: number } | null = null;

  constructor(host: HTMLElement, private readonly store: EditorStore, private readonly env: TimelineEnv) {
    const body = div("tl-body");
    this.scroll.appendChild(this.content);
    body.append(this.heads, this.scroll);
    this.root.append(this.toolbar, body, this.zoombar);
    host.appendChild(this.root);
    this.buildToolbar();
    this.buildZoomBar();
    this.heads.addEventListener("dblclick", (e) => {
      const name = (e.target as HTMLElement).closest<HTMLElement>(".name");
      const id = name?.closest<HTMLElement>("[data-track]")?.dataset.track;
      if (id) this.startRename(id);
    });

    this.content.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.content.addEventListener("pointermove", (e) => this.onPointerMove(e));
    this.content.addEventListener("pointerup", () => this.onPointerUp());
    this.content.addEventListener("pointercancel", () => this.onPointerUp());
    // Double click: detected on pointerdown (the first click re-renders the timeline, so the
    // browser's dblclick would land on the lanes, not on the clip).
    this.content.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    this.scroll.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    // The track names follow the lanes (no scrollbar of their own): the wheel over them scrolls the lanes.
    this.heads.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.metaKey) return;
        if (e.altKey) return this.onWheel(e);
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.scroll.clientHeight : 1;
        const dy = (e.shiftKey ? 0 : e.deltaY) * unit;
        if (!dy) return;
        e.preventDefault();
        this.scroll.scrollTop += dy;
      },
      { passive: false },
    );
    // Scroll events come once per frame, before it is drawn: what scrolled into view is filled in here.
    this.scroll.addEventListener("scroll", () => {
      this.st = this.scroll.scrollTop;
      this.heads.scrollTop = this.st;
      this.sl = this.scroll.scrollLeft;
      this.updateZoomBar();
      this.fillWindow();
    });
    const moved = () => (this.viewAt = null);
    window.addEventListener("resize", moved);
    this.content.addEventListener("pointerenter", moved);
    this.content.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("application/x-chris-asset") || e.dataTransfer?.types.includes("application/x-chris-recurso")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    });
    this.content.addEventListener("drop", (e) => this.onDrop(e));
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.drag && this.drag.kind !== "scrub") {
        this.drag = null;
        this.store.cancel();
      }
    });
    const sizes = new ResizeObserver(() => {
      this.measure();
      this.render();
    });
    sizes.observe(this.scroll);
    sizes.observe(this.zbTrack);
  }

  // ------------------------------------------------------------ public

  /**
   * Brings the timeline up to date with the store: called on every change, it
   * touches only what changed (see "Drawing" at the top of the file).
   * `scrollTo`: the scroll position (px) the lanes go to with this draw.
   */
  render(scrollTo?: number): void {
    const p = this.store.project;
    if (!p) return;
    if (!this.viewW) this.measure();
    const duration = this.duration();
    if (this.pps <= 0) this.fit();
    this.updateActiveTrack(p);
    const d = this.drawn;
    const trackIds = d && d.tracks === p.tracks ? d.trackIds : p.tracks.map((tr) => tr.id).join("\n");
    const full = !d || d.pps !== this.pps || d.laneH !== this.laneH || d.trackIds !== trackIds;
    const contentW = Math.max((duration + TAIL_S) * this.pps, this.viewW);
    if (contentW !== this.contentW) {
      this.contentW = contentW;
      this.content.style.width = `${contentW}px`;
    }
    // Where the lanes will be: the window is drawn for that place, then they are scrolled to it.
    if (scrollTo !== undefined) this.sl = Math.min(Math.max(0, scrollTo), Math.max(0, contentW - this.viewW));
    if (full) this.rebuild(p, trackIds);
    else if (d.tracks !== p.tracks) {
      // Only here, and both together: a draw of the window between two renders (scrolling, following
      // the playhead) must not make the lanes look up to date with tracks they were not built for.
      d.tracks = p.tracks;
      d.trackIds = trackIds;
    }
    this.quiet = full;
    this.fill(p, duration);
    this.quiet = false;
    this.drawHeads(p);
    if (scrollTo !== undefined) this.scrollTo(scrollTo);
    this.setTime(this.env.time());
    this.updateToolbar();
    this.updateZoomBar();
  }

  setTime(tt: number, follow = false): void {
    const x = tt * this.pps;
    if (x !== this.headX) {
      this.headX = x;
      // A transform: the playhead moves on every playing frame without a new layout of the lanes.
      this.playhead.style.transform = `translateX(${x}px)`;
    }
    if (follow && (x > this.sl + this.viewW - 40 || x < this.sl)) this.scrollTo(Math.max(0, x - 80));
  }

  fit(): void {
    const w = Math.max(200, this.viewW - 24);
    this.pps = w / Math.max(1, this.duration());
  }

  zoom(factor: number, anchorX?: number): void {
    const anchor = anchorX ?? this.viewW / 2;
    const tAtAnchor = (this.sl + anchor) / this.pps;
    this.pps = Math.min(2000, Math.max(2, this.pps * factor));
    this.store.setView({ zoom: Math.round(this.pps * 100) / 100 });
    this.render(tAtAnchor * this.pps - anchor);
  }

  /** Split / delete / duplicate the selection (also used by keyboard shortcuts). */
  splitSelected(): void {
    const s = this.store.selection;
    if (s?.kind !== "clip") return;
    const { project, newId } = splitClip(this.store.project, this.store.media, s.id, this.env.time());
    if (newId && this.store.apply(project)) this.store.select({ kind: "clip", id: newId });
  }

  /**
   * Add edit (Ctrl+K): cuts the selected clip at the playhead, or with no
   * clip selected (or `all`, Ctrl+Shift+K) every clip under the playhead on unlocked tracks.
   */
  splitAtPlayhead(all = false): void {
    const s = this.store.selection;
    const tt = this.env.time();
    if (!all && s?.kind === "clip") return this.splitSelected();
    let p = this.store.project;
    const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
    for (const c of [...p.clips]) {
      if (locked.has(c.track)) continue;
      p = splitClip(p, this.store.media, c.id, tt).project;
    }
    if (p !== this.store.project) this.store.apply(p);
  }

  /** Right click on a clip or a subtitle: its actions. */
  private onContextMenu(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const clipEl = target.closest<HTMLElement>("[data-clip]");
    const subEl = target.closest<HTMLElement>("[data-sub]");
    if (!clipEl && !subEl) return;
    e.preventDefault();
    const p = this.store.project;
    if (subEl) {
      const index = Number(subEl.dataset.sub);
      const it = p.subtitles.items[index];
      if (!it) return;
      this.store.select({ kind: "subtitle", index });
      const owner = it.clip ? p.clips.find((c) => c.id === it.clip) : undefined;
      openMenu(e.clientX, e.clientY, [
        { label: t("timeline.editText"), icon: "caption", run: () => this.env.editSubtitle(index) },
        owner ? { label: t("timeline.editTranscript"), icon: "transcript", run: () => this.env.editTranscript(owner.id, it.start) } : "-",
        owner ? { label: t("timeline.unlinkVideo"), icon: "unlink", run: () => this.store.apply(unlinkCaptions(this.store.project, [owner.id])) } : "-",
        "-",
        { label: t("timeline.deleteCaption"), icon: "trash", key: "Delete", danger: true, run: () => this.deleteSelected() },
      ]);
      return;
    }
    const id = clipEl!.dataset.clip!;
    const c = p.clips.find((x) => x.id === id);
    if (!c) return;
    this.store.select({ kind: "clip", id });
    const linked = hasLinkedCaptions(p, id);
    const kind = this.store.media[c.asset]?.kind;
    const tt = this.env.time();
    let len = 0;
    try {
      len = lengthOf(c, this.store.media, p.assets);
    } catch {
      /* unknown length */
    }
    const under = tt > c.start + 1e-3 && tt < c.start + len - 1e-3;
    openMenu(e.clientX, e.clientY, [
      isAnimationAsset(p.assets.find((a) => a.id === c.asset)) ? { label: t("timeline.openSeq"), icon: "motion", key: "duplo clique", run: () => this.env.openSequence(id) } : "-",
      kind === "video" || kind === "audio" ? { label: t("timeline.editTranscript"), icon: "transcript", key: "T", run: () => this.env.editTranscript(id, tt > c.start && tt < c.start + len ? tt : undefined) } : "-",
      linked ? { label: t("timeline.unlinkCaption"), icon: "unlink", run: () => this.store.apply(unlinkCaptions(this.store.project, [id])) } : "-",
      "-",
      kind !== "image"
        ? {
            label: c.audio.muted ? t("timeline.unmute") : t("timeline.mute"),
            icon: c.audio.muted ? "volume" : "mute",
            run: () => this.store.apply(updateClip(this.store.project, id, { audio: { ...c.audio, muted: !c.audio.muted } })),
          }
        : "-",
      { label: t("timeline.split"), icon: "split", key: "Ctrl+K", disabled: !under, run: () => this.splitSelected() },
      { label: t("timeline.duplicate"), icon: "duplicate", key: "Ctrl+Shift+D", run: () => this.duplicateSelected() },
      "-",
      { label: linked ? t("timeline.deleteWithCaption") : t("timeline.delete"), icon: "trash", key: "Delete", danger: true, run: () => this.deleteSelected() },
    ]);
  }

  /** True when a group (Ctrl+A / Ctrl+click) is selected. */
  get hasGroup(): boolean {
    return this.groupClips.size + this.groupSubs.size > 1;
  }

  /** Ctrl+A: every clip on unlocked tracks and every subtitle not tied to a clip. */
  selectAll(): void {
    const p = this.store.project;
    const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
    this.groupClips = new Set(p.clips.filter((c) => !locked.has(c.track)).map((c) => c.id));
    this.groupSubs = new Set(p.subtitles.items.flatMap((it, i) => (it.clip ? [] : [i])));
    this.store.select(null);
    this.render();
  }

  clearGroup(): boolean {
    if (!this.groupClips.size && !this.groupSubs.size) return false;
    this.groupClips.clear();
    this.groupSubs.clear();
    this.render();
    return true;
  }

  /** Ctrl+click: adds or takes out a clip / subtitle (the one selected before joins the group). */
  private toggleInGroup(kind: "clip" | "sub", id: string | number): void {
    const s = this.store.selection;
    if (s?.kind === "clip") this.groupClips.add(s.id);
    if (s?.kind === "subtitle") this.groupSubs.add(s.index);
    const set = (kind === "clip" ? this.groupClips : this.groupSubs) as Set<string | number>;
    if (set.has(id)) set.delete(id);
    else set.add(id);
    this.store.select(null);
    this.render();
  }

  deleteSelected(): void {
    if (this.groupClips.size || this.groupSubs.size) {
      this.store.apply(deleteGroup(this.store.project, [...this.groupClips], [...this.groupSubs]));
      this.groupClips.clear();
      this.groupSubs.clear();
      this.store.select(null);
      this.render();
      return;
    }
    const s = this.store.selection;
    if (s?.kind === "clip") this.store.apply(deleteClip(this.store.project, s.id));
    else if (s?.kind === "subtitle") this.store.apply(deleteSubtitle(this.store.project, s.index));
    else if (s?.kind === "transition") this.store.apply(setTransition(this.store.project, s.clipId, s.side, undefined));
    this.store.select(null);
  }

  /** Shift+Delete: delete and close the gap. */
  rippleDeleteSelected(): void {
    const s = this.store.selection;
    if (s?.kind !== "clip") return this.deleteSelected();
    this.store.apply(rippleDelete(this.store.project, this.store.media, s.id));
    this.store.select(null);
  }

  /** Q / W: ripple trim the start/end of the clip under the playhead (selected one first). */
  rippleTrimAtPlayhead(side: "start" | "end"): void {
    const tt = this.env.time();
    const p = this.store.project;
    const s = this.store.selection;
    const under = p.clips.filter((c) => {
      try {
        return tt > c.start && tt < c.start + lengthOf(c, this.store.media, p.assets);
      } catch {
        return false;
      }
    });
    const target = (s?.kind === "clip" && under.find((c) => c.id === s.id)) || under.sort((a, b) => trackIndex(p, b.track) - trackIndex(p, a.track))[0];
    if (!target) return;
    this.store.apply(rippleTrim(p, this.store.media, target.id, tt, side));
    if (side === "start") this.env.seek(target.start);
  }

  /** Alt+←/→: move the selected clip by frames. */
  nudgeSelected(frames: number): void {
    const s = this.store.selection;
    if (s?.kind === "clip") this.store.apply(nudgeClip(this.store.project, s.id, frames));
  }

  copySelected(): boolean {
    const s = this.store.selection;
    if (s?.kind !== "clip") return false;
    this.clipboard = structuredClone(this.store.project.clips.find((c) => c.id === s.id) ?? null);
    return !!this.clipboard;
  }

  cutSelected(): void {
    if (this.copySelected()) this.deleteSelected();
  }

  /** Ctrl+V: paste the copied clip at the playhead, on its track. */
  paste(): void {
    if (!this.clipboard) return;
    const { project, clipId } = pasteClip(this.store.project, this.clipboard, this.env.time());
    if (this.store.apply(project)) this.store.select({ kind: "clip", id: clipId });
  }

  /**
   * Ctrl+D (Premiere's "apply default video transition"): a 1 s dissolve on
   * both edges of the selected clip (or of every clip in a Ctrl+click / Ctrl+A
   * group); with no clip selected, on the edit point nearest the playhead
   * (`defaultDissolveTarget`: the active track first). Returns null when
   * applied, else the message saying why nothing could be.
   */
  applyDefaultDissolve(): string | null {
    const p = this.store.project;
    if (!p) return t("timeline.noDissolve");
    const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
    const s = this.store.selection;
    const picked = s?.kind === "clip" ? [s.id] : this.groupClips.size ? [...this.groupClips] : [];
    const clips = picked.flatMap((id) => p.clips.find((c) => c.id === id) ?? []);
    if (clips.length) {
      const free = clips.filter((c) => !locked.has(c.track));
      if (!free.length) return t("timeline.dissolveLocked");
      let next = p;
      for (const c of free) {
        next = applyDissolve(next, this.store.media, c.id, "in").project;
        next = applyDissolve(next, this.store.media, c.id, "out").project;
      }
      return this.store.apply(next) ? null : t("timeline.noDissolve");
    }
    const target = defaultDissolveTarget(p, this.store.media, this.env.time(), {
      tolerance: Math.max(0.25, 12 / (this.pps || 1)),
      preferTrack: this.activeTrack,
    });
    if (!target) return t(p.clips.length && p.clips.every((c) => locked.has(c.track)) ? "timeline.dissolveLocked" : "timeline.noDissolve");
    const r = applyDissolve(p, this.store.media, target.clipId, target.side);
    if (!this.store.apply(r.project)) return t("timeline.noDissolve");
    this.store.select({ kind: "transition", clipId: r.clipId, side: r.side });
    return null;
  }

  /** Ctrl+D and the toolbar's Dissolve chip: apply, or say why nothing could be. */
  dissolveShortcut(): void {
    const why = this.applyDefaultDissolve();
    if (why) this.env.message(why);
  }

  /** ↑ / ↓: playhead to the previous / next edit point (clip edges). */
  goToEdit(dir: -1 | 1): void {
    const tt = this.env.time();
    const p = this.store.project;
    const pts = [
      ...new Set(
        p.clips.flatMap((c) => {
          try {
            return [c.start, c.start + lengthOf(c, this.store.media, p.assets)];
          } catch {
            return [];
          }
        }),
      ),
    ].sort((a, b) => a - b);
    const half = 0.5 / p.format.fps;
    const to = dir > 0 ? pts.find((x) => x > tt + half) : [...pts].reverse().find((x) => x < tt - half);
    if (to !== undefined) this.env.seek(to);
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.root.classList.toggle("razor", tool === "razor");
    this.updateToolbar();
  }

  get currentTool(): Tool {
    return this.tool;
  }

  zoomIn(): void {
    this.zoom(1.5);
  }
  zoomOut(): void {
    this.zoom(1 / 1.5);
  }
  zoomFit(): void {
    this.pps = 0;
    this.store.setView({ zoom: undefined });
    this.render(0);
  }

  /** Visible time range of the lanes (s), as the zoom bar shows it. */
  visibleRange(): { start: number; end: number } {
    const pps = this.pps || 1;
    return { start: this.sl / pps, end: (this.sl + this.viewW) / pps };
  }

  /** Shows exactly [start, end] (s): zoom to fit that range, then scroll to it. */
  showRange(start: number, end: number): void {
    const cw = Math.max(1, this.viewW);
    this.pps = Math.min(2000, Math.max(2, cw / Math.max(1e-3, end - start)));
    this.store.setView({ zoom: Math.round(this.pps * 100) / 100 });
    this.render(start * this.pps);
  }

  duplicateSelected(): void {
    const s = this.store.selection;
    if (s?.kind !== "clip") return;
    const { project, newId } = duplicateClip(this.store.project, this.store.media, s.id);
    if (this.store.apply(project)) this.store.select({ kind: "clip", id: newId });
  }

  /** Zoom and snapping from project.editor (loaded, or changed by an agent). */
  applyView(): void {
    const v = this.store.view;
    this.pps = v.zoom ?? 0;
    this.magnet = v.snap ?? true;
    this.render();
  }

  toggleMagnet(): void {
    this.magnet = !this.magnet;
    this.store.setView({ snap: this.magnet ? undefined : false });
    this.updateToolbar();
  }

  // ------------------------------------------------------------ rendering

  private duration(): number {
    const p = this.store.project;
    const media = this.store.media;
    const m = this.durationFor;
    // Asked on every draw, scroll and zoom bar update: worked out again only when what it reads changed.
    if (m && m.clips === p.clips && m.items === p.subtitles.items && m.own === p.duration && m.media === media) return m.value;
    let end = p.duration ?? 0;
    for (const c of p.clips) {
      try {
        end = Math.max(end, c.start + lengthOf(c, media, p.assets));
      } catch {
        /* asset without media info yet */
      }
    }
    for (const s of p.subtitles.items) end = Math.max(end, s.end);
    const value = Math.max(end, 1);
    this.durationFor = { clips: p.clips, items: p.subtitles.items, own: p.duration, media, value };
    return value;
  }

  private buildToolbar(): void {
    const btn = (name: string, tip: string, fn: () => void, cls = "", key?: string) => iconButton(name, tip, fn, { cls: `tb-i ${cls}`, key });
    this.toolbar.append(
      btn("select", t("shortcuts.select"), () => this.setTool("select"), "tool-select", "V"),
      btn("razor", t("timeline.razor"), () => this.setTool("razor"), "tool-razor", "C"),
      sep(),
      btn("split", t("timeline.cut"), () => this.splitAtPlayhead(), "split", "Ctrl+K"),
      btn("duplicate", t("timeline.dupTip"), () => this.duplicateSelected(), "needs-clip", "Ctrl+Shift+D"),
      this.dissolveChip(),
      btn("trash", t("timeline.deleteTip"), () => this.deleteSelected(), "needs-sel", "Delete"),
      sep(),
      btn("magnet", t("timeline.snapTip"), () => this.toggleMagnet(), "magnet", "S"),
      sep(),
      btn("addTrack", t("timeline.newTrack"), () => {
        this.store.apply(addTrack(this.store.project).project);
      }, "add-track"),
      btn("caption", t("timeline.newCaption"), () => {
        const { project, index } = addSubtitle(this.store.project, this.env.time());
        if (this.store.apply(project)) {
          this.store.select({ kind: "subtitle", index });
          this.env.editSubtitle(index);
        }
      }, "add-sub"),
      div("tb-spacer"),
      btn("laneHeight", t("shortcuts.trackHeight"), () => this.cycleLaneHeight(), "flat lane-h", t("timeline.keyAltWheel")),
      btn("zoomOut", t("timeline.zoomOut"), () => this.zoomOut(), "flat", "−"),
      btn("fit", t("timeline.zoomFit"), () => this.zoomFit(), "flat", "\\"),
      btn("zoomIn", t("timeline.zoomIn"), () => this.zoomIn(), "flat", "="),
    );
  }

  /** Cycles the lane height (small, medium, large). */
  cycleLaneHeight(dir: 1 | -1 = 1): void {
    const i = LANE_HEIGHTS.indexOf(this.laneH);
    this.laneH = LANE_HEIGHTS[(i + dir + LANE_HEIGHTS.length) % LANE_HEIGHTS.length];
    localStorage.setItem("chrisCut.laneHeight", String(this.laneH));
    this.render();
  }

  /** Alt+wheel: one size taller/shorter, stopping at the largest and smallest (no wrap-around). */
  private stepLaneHeight(dir: 1 | -1): void {
    const i = Math.max(0, Math.min(LANE_HEIGHTS.length - 1, LANE_HEIGHTS.indexOf(this.laneH) + dir));
    if (LANE_HEIGHTS[i] === this.laneH) return;
    this.laneH = LANE_HEIGHTS[i];
    localStorage.setItem("chrisCut.laneHeight", String(this.laneH));
    this.render();
  }
  /** Wheel distance gathered for the next lane-height step (trackpads send many small events). */
  private laneWheel = 0;

  private updateToolbar(): void {
    const s = this.store.selection;
    const key = `${s?.kind}|${this.magnet}|${this.tool}`;
    if (key === this.toolbarKey) return;
    this.toolbarKey = key;
    for (const b of this.toolbar.querySelectorAll<HTMLButtonElement>(".needs-clip")) b.disabled = s?.kind !== "clip";
    for (const b of this.toolbar.querySelectorAll<HTMLButtonElement>(".needs-sel")) b.disabled = !s || s.kind === "subtitles";
    this.toolbar.querySelector(".magnet")?.classList.toggle("on", this.magnet);
    this.toolbar.querySelector(".tool-select")?.classList.toggle("on", this.tool === "select");
    this.toolbar.querySelector(".tool-razor")?.classList.toggle("on", this.tool === "razor");
  }

  // ---- sizes and the drawn window

  /** Reads the sizes everything else is worked out from (after a resize, or before the first draw). */
  private measure(): void {
    this.viewW = this.scroll.clientWidth;
    this.viewH = this.scroll.clientHeight;
    this.zbW = this.zbTrack.clientWidth;
    this.sl = this.scroll.scrollLeft;
    this.st = this.scroll.scrollTop;
    this.viewAt = null;
  }

  /** Where the lanes' viewport is on the page (measured once, until something may have moved it). */
  private view(): { left: number; top: number } {
    if (!this.viewAt) {
      const r = this.scroll.getBoundingClientRect();
      this.viewAt = { left: r.left, top: r.top };
    }
    return this.viewAt;
  }

  /** The stretch of the content (px) that is drawn: the view and a margin, in steps (so most scrolling changes nothing). */
  private windowPx(): [number, number] {
    return [Math.floor(this.sl / WIN_STEP) * WIN_STEP - WIN_STEP, Math.ceil((this.sl + this.viewW) / WIN_STEP) * WIN_STEP + WIN_STEP];
  }

  /** After scrolling: draws what came into the window and drops what left it. */
  private fillWindow(): void {
    const d = this.drawn;
    const p = this.store.project;
    if (!d || !p) return;
    const [lo, hi] = this.windowPx();
    if (lo !== d.lo || hi !== d.hi) this.fill(p, this.duration());
  }

  /** Scrolls the lanes to `x` px (the browser keeps it inside the content) and draws what shows there. */
  private scrollTo(x: number): void {
    this.scroll.scrollLeft = x;
    this.sl = this.scroll.scrollLeft;
    this.updateZoomBar();
    this.fillWindow();
  }

  /** One block touched outside a full rebuild. */
  private patched(): void {
    if (!this.quiet) perfCount("timeline.patch");
  }

  // ---- full rebuild

  private laneClass(track: Track): string {
    return `tl-lane${track.locked ? " locked" : ""}${track.hidden ? " off" : ""}${track.id === this.activeTrack ? " active" : ""}`;
  }

  /** Starts over: the ruler and the empty lanes. `fill` then draws the blocks of the window. */
  private rebuild(p: Project, trackIds: string): void {
    perfCount("timeline.render");
    this.root.style.setProperty("--lane-h", `${this.laneH}px`);
    this.clipRecs.clear();
    this.subRecs.clear();
    this.transRecs.clear();
    this.lanes.clear();
    this.rulerEl = div("tl-ruler");
    this.ticks = [];
    this.ticksKey = "";
    this.marksEl = null;
    this.marksKey = "";
    this.endEl = div("tl-end");
    this.endEl.title = t("timeline.videoEnd");
    this.endAt = -1;
    this.rulerEl.appendChild(this.endEl);
    const subs = div("tl-lane tl-lane-subs");
    subs.dataset.lane = "subs";
    this.subsLane = { el: subs, cls: subs.className, order: [] };
    const lanes: HTMLElement[] = [];
    for (let i = p.tracks.length - 1; i >= 0; i--) {
      const track = p.tracks[i]!;
      const cls = this.laneClass(track);
      const el = div(cls);
      el.dataset.lane = track.id;
      this.lanes.set(track.id, { el, cls, order: [] });
      lanes.push(el);
    }
    this.content.replaceChildren(this.rulerEl, subs, ...lanes, this.dropLane(), this.playhead, this.guide);
    this.drawn = { pps: this.pps, laneH: this.laneH, tracks: p.tracks, trackIds, lo: NaN, hi: NaN };
    this.laneBoxes = null;
  }

  // ---- drawing what changed

  /** Brings the ruler, the lanes and the blocks of the window in line with the project. */
  private fill(p: Project, duration: number): void {
    const d = this.drawn!;
    const [lo, hi] = this.windowPx();
    d.lo = lo;
    d.hi = hi;
    for (const track of p.tracks) {
      const lane = this.lanes.get(track.id);
      const cls = this.laneClass(track);
      if (!lane || lane.cls === cls) continue;
      lane.cls = lane.el.className = cls;
      this.patched();
    }
    this.drawRuler(duration, lo, hi);
    const stamp = ++this.stamp;
    this.fillSubs(p, lo, hi, stamp);
    this.fillClips(p, lo, hi, stamp);
    this.pruneWaves(p);
  }

  private drawRuler(duration: number, lo: number, hi: number): void {
    const minPx = 70;
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * this.pps >= minPx) ?? 600;
    // Only the ticks of the window.
    const first = Math.max(0, Math.floor(lo / this.pps / step));
    const last = Math.min(Math.floor((duration + TAIL_S) / step + 1e-9), Math.floor(hi / this.pps / step));
    const key = `${step}|${first}|${last}`;
    if (key !== this.ticksKey) {
      this.ticksKey = key;
      for (const tick of this.ticks) tick.remove();
      this.ticks = [];
      for (let i = first; i <= last; i++) {
        const tt = i * step;
        const tick = div("tl-tick");
        tick.style.left = `${tt * this.pps}px`;
        tick.textContent = fmtRuler(tt, step);
        this.ticks.push(tick);
      }
      this.rulerEl.prepend(...this.ticks);
      this.patched();
    }
    const m = this.env.marks();
    const marksKey = m.in !== undefined || m.out !== undefined ? `${m.in ?? 0}|${m.out ?? duration}` : "";
    if (marksKey !== this.marksKey) {
      this.marksKey = marksKey;
      if (!marksKey) {
        this.marksEl?.remove();
        this.marksEl = null;
      } else {
        if (!this.marksEl) {
          this.marksEl = div("tl-marks");
          this.marksEl.title = t("timeline.range");
          this.rulerEl.insertBefore(this.marksEl, this.endEl);
        }
        place(this.marksEl, m.in ?? 0, m.out ?? duration, this.pps);
      }
      this.patched();
    }
    if (duration !== this.endAt) {
      this.endAt = duration;
      this.endEl.style.left = `${duration * this.pps}px`;
    }
  }

  /** Puts the blocks of a lane in the order `want` (they are stacked in that order); most draws change nothing. */
  private setOrder(lane: LaneRec, want: HTMLElement[]): void {
    const had = lane.order;
    lane.order = want;
    if (had.length === want.length && want.every((el, i) => el === had[i])) return;
    let cur = lane.el.firstElementChild;
    for (const el of want) {
      if (el === cur) cur = cur.nextElementSibling;
      else lane.el.insertBefore(el, cur);
    }
  }

  /**
   * True when a bare block starting at `left` px, `w` px wide, would sit on
   * one already drawn in its lane (blocks are visited from the top one down,
   * so the one kept is the one that shows). Only blocks drawn at the smallest
   * width share a place: a wider one shows beside whatever starts in its slot,
   * so it is always drawn (and takes no slot: it does not hide a narrow one).
   */
  private covered(taken: Map<string, Set<number>>, lane: string, left: number, w: number): boolean {
    if (w > MIN_PX) return false;
    let set = taken.get(lane);
    if (!set) taken.set(lane, (set = new Set()));
    const slot = Math.floor(left / MIN_PX);
    if (set.has(slot)) return true;
    set.add(slot);
    return false;
  }

  private fillSubs(p: Project, lo: number, hi: number, stamp: number): void {
    const lane = this.subsLane!;
    const pps = this.pps;
    const sel = this.store.selection;
    const selIndex = sel?.kind === "subtitle" ? sel.index : -1;
    const selClip = sel?.kind === "clip" ? sel.id : null;
    const off = p.subtitles.hidden ? " off" : "";
    const items = p.subtitles.items;
    const taken = new Map<string, Set<number>>();
    const want: HTMLElement[] = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const s = items[i]!;
      const left = s.start * pps;
      const w = (s.end - s.start) * pps;
      if (left > hi || left + Math.max(MIN_PX, w) < lo) continue;
      const isSel = selIndex === i || this.groupSubs.has(i);
      const selLinked = !!s.clip && selClip === s.clip;
      // The selected one keeps its grips; anything highlighted is always drawn.
      const tiny = w < TINY_PX && selIndex !== i;
      if (tiny && !isSel && !selLinked && this.covered(taken, "subs", left, w)) continue;
      let r = this.subRecs.get(i);
      let dirty = false;
      if (!r) {
        const el = div("");
        el.dataset.sub = String(i);
        this.subRecs.set(i, (r = { el, stamp, item: null, cls: "", tiny: false, label: null }));
        dirty = true;
      }
      r.stamp = stamp;
      const cls = `tl-clip tl-sub${isSel ? " sel" : ""}${selLinked ? " sel-linked" : ""}${off}${s.clip ? " tl-linked" : ""}${tiny ? " tl-tiny" : ""}`;
      if (cls !== r.cls) {
        r.cls = r.el.className = cls;
        dirty = true;
      }
      if (r.item !== s || r.tiny !== tiny) {
        const before = r.item;
        if (!before || before.start !== s.start || before.end !== s.end) place(r.el, s.start, s.end, pps);
        if (!before || before.start !== s.start || before.end !== s.end || before.text !== s.text)
          r.el.title = t("timeline.captionTip", { text: s.text, from: fmtRuler(s.start, 0.1), to: fmtRuler(s.end, 0.1) });
        if (tiny) {
          if (r.label) r.el.replaceChildren();
          r.label = null;
        } else if (!r.label) {
          r.label = text(s.text.replace(/\n/g, " "));
          r.el.replaceChildren(div("tl-edge l"), r.label, div("tl-edge r"));
        } else if (before?.text !== s.text) r.label.textContent = s.text.replace(/\n/g, " ");
        r.item = s;
        r.tiny = tiny;
        dirty = true;
      }
      if (dirty) this.patched();
      want.push(r.el);
    }
    for (const [i, r] of this.subRecs) {
      if (r.stamp === stamp) continue;
      r.el.remove();
      this.subRecs.delete(i);
      this.patched();
    }
    this.setOrder(lane, want.reverse());
  }

  private fillClips(p: Project, lo: number, hi: number, stamp: number): void {
    const pps = this.pps;
    const sel = this.store.selection;
    const selClip = sel?.kind === "clip" ? sel.id : null;
    const selSubClip = sel?.kind === "subtitle" ? p.subtitles.items[sel.index]?.clip : undefined;
    const media = this.store.media;
    const taken = new Map<string, Set<number>>();
    const want = new Map<string, HTMLElement[]>();
    /** Clips of the window with a transition of their own, for the boxes drawn after. */
    const fades: [Clip, number][] = [];
    for (let i = p.clips.length - 1; i >= 0; i--) {
      const c = p.clips[i]!;
      if (!this.lanes.has(c.track)) continue;
      let len: number;
      let known = true;
      try {
        len = lengthOf(c, media, p.assets);
      } catch {
        len = 1;
        known = false;
      }
      const left = c.start * pps;
      const w = len * pps;
      if (left > hi || left + Math.max(MIN_PX, w) < lo) continue;
      const isSel = selClip === c.id || this.groupClips.has(c.id);
      const selLinked = selSubClip !== undefined && selSubClip === c.id;
      // The selected one keeps its grips; anything highlighted is always drawn.
      const tiny = w < TINY_PX && selClip !== c.id;
      if (tiny && !isSel && !selLinked && this.covered(taken, c.track, left, w)) continue;
      if (known && (c.transitionIn || c.transitionOut)) fades.push([c, len]);
      // Two clips with one id (a project written by hand): the second gets a key of its own.
      let key = c.id;
      let r = this.clipRecs.get(key);
      if (r?.stamp === stamp) r = this.clipRecs.get((key = `${c.id}\n${i}`));
      if (!r) {
        const el = div("");
        el.dataset.clip = c.id;
        r = {
          el, stamp, lane: c.track, c: null, asset: undefined, media: "", linked: false, len: 0, tiny: false, cls: "", title: "", left: NaN, width: NaN,
          hasSound: false, speed: 1, labelKey: "", label: null, edgeL: null, edgeR: null, sound: null, soundEls: [], muteKey: "", mute: null, kfClip: null, kfs: [],
        };
        this.clipRecs.set(key, r);
      }
      r.stamp = stamp;
      if (r.lane !== c.track) {
        // Dragged to another track: its lane puts it in place below.
        r.el.remove();
        r.lane = c.track;
      }
      if (this.patchClip(r, p, c, len, tiny, isSel, selLinked, selClip === c.id, lo, hi)) this.patched();
      let list = want.get(c.track);
      if (!list) want.set(c.track, (list = []));
      list.push(r.el);
    }
    for (const [key, r] of this.clipRecs) {
      if (r.stamp === stamp) continue;
      r.el.remove();
      this.clipRecs.delete(key);
      this.patched();
    }
    const boxes = this.fillTransitions(p, fades.reverse(), lo, hi, stamp);
    for (const [id, lane] of this.lanes) this.setOrder(lane, [...(want.get(id)?.reverse() ?? []), ...(boxes.get(id) ?? [])]);
  }

  /** What a clip's block shows of its file's state (the media info is a new object on every update from the server). */
  private mediaKey(m: EditorStore["media"][string] | undefined): string {
    if (!m) return "-";
    const hf = m.hyperframes;
    return `${m.kind}|${m.hasAudio}|${m.duration}|${m.url}|${hf ? `${hf.status}|${hf.error ?? ""}|${hf.codeError ?? ""}` : ""}`;
  }

  /**
   * Draws clip `c` in its block, part by part, each only when what it shows
   * changed since the last draw. True when something was written.
   */
  private patchClip(r: ClipRec, p: Project, c: Clip, len: number, tiny: boolean, isSel: boolean, selLinked: boolean, showKeys: boolean, lo: number, hi: number): boolean {
    const pps = this.pps;
    const b = r.el;
    const asset = assetIndex(p.assets).get(c.asset);
    const m = this.store.media[c.asset];
    const mk = this.mediaKey(m);
    const linked = linkedClipIds(p.subtitles.items).has(c.id);
    let dirty = false;
    if (r.tiny !== tiny || !r.c) {
      // Bare or whole: start from an empty block.
      b.replaceChildren();
      r.label = r.mute = null;
      r.labelKey = r.muteKey = "";
      r.sound = null;
      r.soundEls = [];
      r.kfClip = null;
      r.kfs = [];
      r.edgeL = tiny ? null : div("tl-edge l");
      r.edgeR = tiny ? null : div("tl-edge r");
      if (!tiny) b.append(r.edgeL!, r.edgeR!);
      r.tiny = tiny;
      r.c = null;
      dirty = true;
    }
    if (r.c !== c || r.asset !== asset || r.media !== mk || r.linked !== linked || r.len !== len) {
      const hf = m?.hyperframes;
      const kind = isAnimationAsset(asset) ? "hyperframes" : (m?.kind ?? asset?.type ?? "video");
      const left = c.start * pps;
      const width = Math.max(MIN_PX, len * pps);
      if (left !== r.left) {
        b.style.left = `${(r.left = left)}px`;
        dirty = true;
      }
      if (width !== r.width) {
        b.style.width = `${(r.width = width)}px`;
        dirty = true;
      }
      // With the live engine an animation shows at once: its render (when idle) is only for the export.
      const live = !!hf && hf.status !== "error" && liveSupported();
      const hfNote = live
        ? ""
        : hf?.status === "rendering"
          ? t("timeline.hfRendering")
          : hf?.status === "pending"
            ? t("timeline.hfPending")
            : hf?.status === "error"
              ? t("timeline.hfError")
              : "";
      const liveNote = live ? (hf!.status === "ready" ? t("timeline.liveReady") : hf!.status === "rendering" ? t("timeline.liveRendering") : t("timeline.liveIdle")) : "";
      const name = c.name ?? asset?.name ?? c.asset;
      const sound = !!m?.hasAudio && kind !== "image";
      const sp = speedOf(c, p.assets);
      let title = `${name}  (${c.id})${hf ? t("timeline.hfNote") : ""}${hf?.error ? `\n${hf.error}` : hfNote}${liveNote}\n${fmtRuler(c.start, 0.1)} → ${fmtRuler(c.start + len, 0.1)}${c.chromaKey?.enabled ? "\nchroma key" : ""}`;
      // Remotion: the code stopped compiling; the clip keeps playing the last version that did.
      if (hf?.codeError) title += `\n⚠ ${t("timeline.codeError")}\n${hf.codeError}`;
      if (sp !== 1) title += `\n${t("timeline.speedNote", { speed: fmtSpeed(sp) })}`;
      if (linked) title += t("timeline.linkedNote");
      if (title !== r.title) {
        b.title = r.title = title;
        dirty = true;
      }
      r.cls =
        `tl-clip tl-${kind}${c.chromaKey?.enabled ? " tl-chroma" : ""}${!m ? " missing" : ""}` +
        `${hf && hf.status !== "ready" && !live ? ` tl-hf-${hf.status === "pending" ? "rendering" : hf.status}` : ""}` +
        `${sound && c.audio.muted ? " muted" : ""}${hf?.codeError ? " tl-code-error" : ""}${linked ? " tl-linked" : ""}`;
      const labelKey = `${name}${hfNote}\n${hf ? 1 : 0}${hf?.codeError ? 1 : 0}${linked ? 1 : 0}|${sp}`;
      if (!tiny && labelKey !== r.labelKey) {
        r.labelKey = labelKey;
        const label = text(`${name}${hfNote}`);
        if (hf) label.prepend(inlineIcon("motion", 12));
        if (hf?.codeError) {
          const warn = text("⚠");
          warn.className = "tl-code-warn";
          warn.setAttribute("aria-label", t("timeline.codeError"));
          label.prepend(warn);
        }
        if (sp !== 1) {
          // Speed badge (slow motion or faster) before the name.
          const badge = text(fmtSpeed(sp));
          badge.className = `tl-speed${sp < 1 ? " slow" : ""}`;
          badge.dataset.speed = String(sp);
          label.prepend(badge);
        }
        if (linked) label.prepend(inlineIcon("link", 11));
        if (r.label) r.label.replaceWith(label);
        else b.insertBefore(label, r.edgeR);
        r.label = label;
        dirty = true;
      }
      r.hasSound = sound;
      r.speed = sp;
      r.c = c;
      r.asset = asset;
      r.media = mk;
      r.linked = linked;
      r.len = len;
    }
    const cls = `${r.cls}${isSel ? " sel" : ""}${selLinked ? " sel-linked" : ""}${tiny ? " tl-tiny" : ""}`;
    if (cls !== b.className) {
      b.className = cls;
      dirty = true;
    }
    if (tiny) return dirty;
    if (this.drawSound(r, c, len, m, asset, lo, hi)) dirty = true;
    const muteKey = r.hasSound && len * pps > 46 ? (c.audio.muted ? "on" : "off") : "";
    if (muteKey !== r.muteKey) {
      r.muteKey = muteKey;
      r.mute?.remove();
      r.mute = null;
      if (muteKey) {
        const id = c.id;
        r.mute = iconButton(
          c.audio.muted ? "mute" : "volume",
          c.audio.muted ? t("timeline.unmuteClip") : t("timeline.muteClip"),
          () => {
            // The clip as it is when clicked (this button outlives the object it was drawn from).
            const now = clipIndex(this.store.project.clips).get(id);
            if (now) this.store.apply(updateClip(this.store.project, id, { audio: { ...now.audio, muted: !now.audio.muted } }));
          },
          { cls: `tl-mute${c.audio.muted ? " on" : ""}`, data: { mute: id } },
        );
        b.insertBefore(r.mute, r.kfs[0] ?? null);
      }
      dirty = true;
    }
    const kfClip = showKeys ? c : null;
    if (kfClip !== r.kfClip) {
      r.kfClip = kfClip;
      for (const k of r.kfs) k.remove();
      r.kfs = [];
      if (kfClip) {
        for (const kt of keyframeTimes(c)) {
          if (kt < 0 || kt > len) continue;
          const d = div("tl-kf");
          d.style.left = `${kt * pps}px`;
          d.dataset.kf = String(c.start + kt);
          d.title = t("timeline.kfTip", { time: fmtRuler(c.start + kt, 0.1) });
          r.kfs.push(d);
        }
        b.append(...r.kfs);
      }
      dirty = true;
    }
    return dirty;
  }

  /** The waves that arrived are drawn on the next frame (several files answer close together). */
  private onWave = (): void => {
    if (this.waveFrame) return;
    this.waveFrame = requestAnimationFrame(() => {
      this.waveFrame = 0;
      this.render();
    });
  };

  /** Forgets the waveforms of files that left the project (looked at when the files or their info change). */
  private pruneWaves(p: Project): void {
    const media = this.store.media;
    if (this.wavesFor?.assets === p.assets && this.wavesFor.media === media) return;
    this.wavesFor = { assets: p.assets, media };
    const keep = new Set<string>();
    for (const a of p.assets) {
      const m = media[a.id];
      if (m?.hasAudio) keep.add(waveKey(a.id, `${a.path}|${m.duration}|${m.url}`));
    }
    pruneWaveforms(keep);
  }

  /**
   * The sound part of a clip: the wave, and over it the gain line (volume
   * keyframes × the clip's audio fades × ducking) and the two fade handles on
   * its top corners (drag to resize). Drawn again only when the sound, the
   * stretch of the file, the speech it ducks under or the part of a long clip
   * inside the window changed: moving the clip changes none of them.
   */
  private drawSound(r: ClipRec, c: Clip, len: number, m: EditorStore["media"][string] | undefined, asset: Asset | undefined, lo: number, hi: number): boolean {
    if (!r.hasSound || !m) {
      if (!r.sound) return false;
      for (const el of r.soundEls) el.remove();
      r.soundEls = [];
      r.sound = null;
      return true;
    }
    const pps = this.pps;
    const w = Math.max(1, len * pps);
    const left = c.start * pps;
    // The part of the clip inside the window (px from its left edge): all of it, unless the clip is longer than the window.
    const from = Math.max(0, lo - left);
    const to = Math.min(w, hi - left);
    const wave = waveData(c.asset, `${asset?.path}|${m.duration}|${m.url}`, this.onWave);
    const tl = ducking(c) ? this.env.timeline() : null;
    const duck = tl ? duckPlan(tl.clips, this.store.snapshot?.speech).get(c.id) : undefined;
    const k = r.sound;
    if (
      k && k.audio === c.audio && k.volume === c.keyframes?.volume && k.srcIn === c.in && k.len === len && k.speed === r.speed &&
      k.duck === duck && (!duck || k.start === c.start) && k.wave === wave && k.from === from && k.to === to
    )
      return false;
    r.sound = { audio: c.audio, volume: c.keyframes?.volume, srcIn: c.in, len, speed: r.speed, duck, start: c.start, wave, from, to };
    for (const el of r.soundEls) el.remove();
    const waveH = Math.round((this.laneH - 6) * (this.laneH > 40 ? 0.68 : 0.55));
    const part: [number, number] | undefined = from > 0 || to < w ? [from, to] : undefined;
    // The wave covers the source seconds the clip plays (len × speed), squeezed or stretched to its width.
    const svg = wave ? waveSvg(wave, c.in, len * r.speed, len * pps, waveH, c.audio.muted ? 0.15 : c.audio.volume, part) : null;
    r.soundEls = [...(svg ? [svg] : []), ...this.soundOverlay(c, len, waveH, duck, from, to)];
    for (const el of r.soundEls) r.el.insertBefore(el, r.edgeL);
    return true;
  }

  /** The gain line, the ducked stretches and the fade handles of a clip, for the part from `from` to `to` px. */
  private soundOverlay(c: Clip, len: number, waveH: number, duck: ClipDuck | undefined, from: number, to: number): HTMLElement[] {
    const w = Math.max(1, len * this.pps);
    const fin = Math.min(c.audio.fadeIn ?? 0, len);
    const fout = Math.min(c.audio.fadeOut ?? 0, len);
    // Gain at local time t, drawn so that 100% sits at 30% from the top of the wave and 200% at the top.
    const level = (tt: number) => {
      const v = volumeAt(c, tt) * (duck ? duckGainAt(duck.spans, c.start + tt, duck.settings) : 1);
      const fade = Math.min(1, fin > 0 ? tt / fin : 1, fout > 0 ? (len - tt) / fout : 1);
      return Math.max(0, v * Math.max(0, fade));
    };
    const y = (g: number) => Math.max(1, Math.min(waveH - 1, waveH * (1 - Math.min(2, g) * 0.35)));
    const pts: string[] = [];
    const steps = Math.min(400, Math.max(8, Math.round(w / 4)));
    for (let i = Math.max(0, Math.floor((from / w) * steps)); i <= Math.min(steps, Math.ceil((to / w) * steps)); i++) {
      const tt = (i / steps) * len;
      pts.push(`${((tt / len) * w).toFixed(1)},${y(level(tt)).toFixed(1)}`);
    }
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", duck ? "tl-gain duck" : "tl-gain");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(waveH));
    svg.setAttribute("viewBox", `0 0 ${w} ${waveH}`);
    const line = document.createElementNS(ns, "polyline");
    line.setAttribute("points", pts.join(" "));
    svg.appendChild(line);
    const wrap = div("tl-gain-box");
    wrap.style.height = `${waveH}px`;
    // Where the music goes down: a shaded band per speech stretch, so a
    // quiet track whose line only moves a few pixels still shows it.
    if (duck) {
      for (const [a, b] of duck.spans) {
        const zFrom = Math.max(0, a - duck.settings.lead - c.start);
        const zTo = Math.min(len, b + duck.settings.release - c.start);
        if (zTo <= zFrom || zTo * this.pps < from || zFrom * this.pps > to) continue;
        const z = div("tl-duck-zone");
        z.style.left = `${zFrom * this.pps}px`;
        z.style.width = `${(zTo - zFrom) * this.pps}px`;
        wrap.appendChild(z);
      }
    }
    wrap.appendChild(svg);
    const handle = (side: Side) => {
      const d = side === "in" ? fin : fout;
      const hd = div(`tl-fade-h ${side}${d > 0 ? " set" : ""}`);
      hd.dataset.fade = `${c.id}:${side}`;
      hd.style.bottom = `${waveH - 5}px`;
      hd.style[side === "in" ? "left" : "right"] = `${Math.max(0, d * this.pps) - 5}px`;
      hd.title = t(d > 0 ? "timeline.fadeTipChange" : "timeline.fadeTipCreate", { fade: side === "in" ? t("timeline.fadeIn") : t("timeline.fadeOut"), dur: d.toFixed(2) });
      return hd;
    };
    return [wrap, handle("in"), handle("out")];
  }

  /**
   * Boxes for the transitions inside the window, by lane: across the cut for
   * dissolves, inside the clip for fades (`fades`: the window's clips that
   * have one, with their length).
   */
  private fillTransitions(p: Project, fades: [Clip, number][], lo: number, hi: number, stamp: number): Map<string, HTMLElement[]> {
    const tl = this.env.timeline();
    const sel = this.store.selection;
    const pps = this.pps;
    const out = new Map<string, HTMLElement[]>();
    const box = (track: string, clipId: string, side: Side, from: number, to: number, dissolve: boolean, dur: number) => {
      if (from * pps > hi || Math.max(to * pps, from * pps + MIN_PX) < lo) return;
      const id = `${clipId}:${side}`;
      let r = this.transRecs.get(id);
      // The same box twice (odd data): the first one stays.
      if (r?.stamp === stamp) return;
      const selected = sel?.kind === "transition" && sel.clipId === clipId && sel.side === side;
      const key = `${track}|${from}|${to}|${dissolve}|${dur}|${selected}`;
      if (!r) {
        const el = div("");
        el.dataset.trans = id;
        this.transRecs.set(id, (r = { el, stamp, key: "" }));
      }
      r.stamp = stamp;
      if (r.key !== key) {
        r.key = key;
        const b = r.el;
        b.className = `tl-trans${dissolve ? " cross" : side === "in" ? " fade-in" : " fade-out"}${selected ? " sel" : ""}`;
        place(b, from, to, pps);
        b.title = t("timeline.transTip", { name: dissolve ? t("timeline.crossDissolve") : side === "in" ? t("timeline.dissolveIn") : t("timeline.dissolveOut"), dur: dur.toFixed(2) });
        const mark = div("label tl-trans-ico");
        mark.append(inlineIcon(dissolve ? "dissolve" : side === "in" ? "fadeIn" : "fadeOut", 12));
        b.replaceChildren(div("tl-edge l"), mark, div("tl-edge r"));
        this.patched();
      }
      let list = out.get(track);
      if (!list) out.set(track, (list = []));
      list.push(r.el);
    };
    const clips = clipIndex(p.clips);
    const crossFrom = new Set<string>();
    const crossTo = new Set<string>();
    for (const d of tl?.dissolves ?? []) {
      const into = clips.get(d.to);
      if (!into || !this.lanes.has(into.track)) continue;
      const tin = into.transitionIn;
      const owner = tin && tin.cross !== false ? { id: d.to, side: "in" as Side } : { id: d.from, side: "out" as Side };
      box(into.track, owner.id, owner.side, d.cut - d.before, d.cut + d.after, true, d.before + d.after);
      crossFrom.add(d.from);
      crossTo.add(d.to);
    }
    for (const [c, len] of fades) {
      if (c.transitionIn && !crossTo.has(c.id)) {
        const d = Math.min(c.transitionIn.duration, len);
        box(c.track, c.id, "in", c.start, c.start + d, false, d);
      }
      if (c.transitionOut && !crossFrom.has(c.id)) {
        const d = Math.min(c.transitionOut.duration, len);
        box(c.track, c.id, "out", c.start + len - d, c.start + len, false, d);
      }
    }
    for (const [id, r] of this.transRecs) {
      if (r.stamp === stamp) continue;
      r.el.remove();
      this.transRecs.delete(id);
      this.patched();
    }
    return out;
  }

  private dropLane(): HTMLElement {
    const d = div("tl-lane tl-drop");
    d.dataset.lane = "new";
    d.textContent = t("timeline.dropNew");
    return d;
  }

  /** The track names column: made again only when the tracks, the active one or a rename changed. */
  private drawHeads(p: Project): void {
    const hidden = !!p.subtitles.hidden;
    const h = this.headsFor;
    if (h && h.tracks === p.tracks && h.hidden === hidden && h.active === this.activeTrack && h.renaming === (this.renaming?.id ?? null)) return;
    this.headsFor = { tracks: p.tracks, hidden, active: this.activeTrack, renaming: this.renaming?.id ?? null };
    this.heads.replaceChildren(...this.headRows(p));
    this.patched();
    if (this.renaming?.focus) {
      this.renaming.focus = false;
      const input = this.heads.querySelector<HTMLInputElement>("input.rename");
      input?.focus();
      input?.select();
    }
  }

  private headRows(p: Project): HTMLElement[] {
    const rows: HTMLElement[] = [div("tl-head tl-head-ruler")];
    const subs = div("tl-head");
    const subsName = text(t("timeline.captions"));
    subsName.className = "name";
    subs.append(
      subsName,
      iconBtn(p.subtitles.hidden ? "eyeOff" : "eye", p.subtitles.hidden ? t("timeline.showCaptions") : t("timeline.hideCaptions"), () => {
        const now = this.store.project;
        this.store.apply({ ...now, subtitles: { ...now.subtitles, hidden: !now.subtitles.hidden } });
      }, p.subtitles.hidden),
    );
    subs.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      this.store.select({ kind: "subtitles" });
    };
    rows.push(subs);

    for (let i = p.tracks.length - 1; i >= 0; i--) {
      const tt = p.tracks[i];
      const h = div(`tl-head${tt.id === this.activeTrack ? " active" : ""}`);
      h.dataset.track = tt.id;
      h.onclick = (e) => {
        if ((e.target as HTMLElement).closest("button, input")) return;
        this.setActiveTrack(tt.id);
      };
      let name: HTMLElement;
      if (this.renaming?.id === tt.id) {
        name = this.renameInput(tt.id);
      } else {
        name = text(tt.name ?? tt.id);
        name.className = "name";
        name.title = t("timeline.trackTip");
      }
      h.append(
        name,
        iconBtn(tt.hidden ? "eyeOff" : "eye", tt.hidden ? t("timeline.showTrack") : t("timeline.hideTrack"), () => this.store.apply(updateTrack(this.store.project, tt.id, { hidden: !tt.hidden })), tt.hidden),
        iconBtn(tt.muted ? "mute" : "volume", tt.muted ? t("timeline.unmuteTrack") : t("timeline.muteTrack"), () => this.store.apply(updateTrack(this.store.project, tt.id, { muted: !tt.muted })), tt.muted),
        iconBtn(tt.locked ? "lock" : "unlock", tt.locked ? t("timeline.unlock") : t("timeline.lock"), () => this.store.apply(updateTrack(this.store.project, tt.id, { locked: !tt.locked })), tt.locked),
        iconBtn("up", t("timeline.up"), () => this.store.apply(moveTrack(this.store.project, tt.id, 1)), false, i === p.tracks.length - 1),
        iconBtn("down", t("timeline.down"), () => this.store.apply(moveTrack(this.store.project, tt.id, -1)), false, i === 0),
        iconBtn("close", t("timeline.deleteTrack"), () => {
          // Counted when asked: the names column is not made again when clips come and go.
          const n = this.store.project.clips.filter((c) => c.track === tt.id).length;
          if (n && !confirm(t("timeline.deleteTrackConfirm", { name: tt.name ?? tt.id, clips: tn("timeline.clips", n) }))) return;
          this.store.apply(removeTrack(this.store.project, tt.id));
        }),
      );
      rows.push(h);
    }
    rows.push(div("tl-head tl-head-drop"));
    return rows;
  }

  // ------------------------------------------------------------ interaction

  // Both from the measured sizes and the scroll position, not from the elements: asked on every
  // pointer move of a drag, right after the move before changed the DOM.

  private timeAt(clientX: number): number {
    return Math.max(0, (clientX - (this.view().left - this.sl)) / this.pps);
  }

  private laneAt(clientY: number): string | null {
    // Lanes keep their place and height until the next full rebuild (which forgets these).
    this.laneBoxes ??= [...this.content.querySelectorAll<HTMLElement>(":scope > [data-lane]")].map((l) => ({ id: l.dataset.lane!, top: l.offsetTop, bottom: l.offsetTop + l.offsetHeight }));
    const y = clientY - (this.view().top - this.st);
    for (const l of this.laneBoxes) if (y >= l.top && y < l.bottom) return l.id;
    return null;
  }

  /** The last press on a clip or subtitle, to tell a double click. */
  private lastPress: { key: string; at: number; x: number; y: number } | null = null;

  /**
   * Double click on a subtitle edits its text; on an animation clip it opens the
   * sequence. Captions are subtitles: they never open a sequence.
   */
  private doubleClick(e: PointerEvent, target: HTMLElement): boolean {
    const sub = target.closest<HTMLElement>("[data-sub]");
    const clipEl = sub ? null : target.closest<HTMLElement>("[data-clip]");
    const key = sub ? `s:${sub.dataset.sub}` : clipEl ? `c:${clipEl.dataset.clip}` : "";
    const last = this.lastPress;
    const now = performance.now();
    this.lastPress = key ? { key, at: now, x: e.clientX, y: e.clientY } : null;
    if (!key || !last || last.key !== key || now - last.at > 450 || Math.hypot(e.clientX - last.x, e.clientY - last.y) > 6) return false;
    this.lastPress = null;
    if (sub) {
      this.env.editSubtitle(Number(sub.dataset.sub));
      return true;
    }
    const c = this.store.project.clips.find((x) => x.id === clipEl!.dataset.clip);
    if (c && isAnimationAsset(this.store.project.assets.find((a) => a.id === c.asset))) {
      this.env.openSequence(c.id);
      return true;
    }
    return false;
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    // A press measures again where the lanes are: a drag then works from that.
    this.viewAt = null;
    const target = e.target as HTMLElement;
    if (this.tool === "select" && !e.altKey && this.doubleClick(e, target)) {
      e.preventDefault();
      return;
    }
    const kfEl = target.closest<HTMLElement>("[data-kf]");
    if (kfEl) {
      this.env.seek(Number(kfEl.dataset.kf));
      e.preventDefault();
      return;
    }
    if (target.closest("[data-mute]")) return; // its own click handler
    const fadeEl = target.closest<HTMLElement>("[data-fade]");
    if (fadeEl) {
      const [clipId, side] = fadeEl.dataset.fade!.split(":") as [string, Side];
      const p0 = this.store.project;
      const c = p0.clips.find((x) => x.id === clipId)!;
      const len = lengthOf(c, this.store.media, p0.assets);
      this.store.select({ kind: "clip", id: clipId });
      this.drag = { kind: "fade", clipId, side, base: p0, anchor: side === "in" ? c.start : c.start + len };
      this.content.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const transEl = target.closest<HTMLElement>("[data-trans]");
    const clipEl = transEl ? null : target.closest<HTMLElement>("[data-clip]");
    const subEl = target.closest<HTMLElement>("[data-sub]");
    const p = this.store.project;
    if (transEl) {
      const [clipId, side] = transEl.dataset.trans!.split(":") as [string, Side];
      const r = transEl.getBoundingClientRect();
      const onEdge = e.clientX - r.left <= EDGE_PX || r.right - e.clientX <= EDGE_PX;
      this.store.select({ kind: "transition", clipId, side });
      if (onEdge) {
        const c = p.clips.find((c) => c.id === clipId)!;
        const len = lengthOf(c, this.store.media, p.assets);
        const dissolve = transEl.classList.contains("cross");
        const cut = dissolve ? (side === "in" ? c.start : c.start + len) : 0;
        // Dissolve: duration = 2 × distance to the cut. Fade: distance to the clip edge.
        const anchor = dissolve ? cut : side === "in" ? c.start : c.start + len;
        this.drag = { kind: "trans", clipId, side, base: p, anchor, dissolve };
        this.content.setPointerCapture(e.pointerId);
      }
      e.preventDefault();
      return;
    }
    if (clipEl && this.tool === "razor") {
      const tt = this.magnet && !e.altKey ? snapTo(this.timeAt(e.clientX), [this.env.time()], SNAP_PX / this.pps).t : this.timeAt(e.clientX);
      const { project, newId } = splitClip(p, this.store.media, clipEl.dataset.clip!, tt);
      if (newId) this.store.apply(project);
      e.preventDefault();
      return;
    }
    const mode = (el: HTMLElement): "move" | "start" | "end" => {
      const r = el.getBoundingClientRect();
      if (e.clientX - r.left <= EDGE_PX) return "start";
      if (r.right - e.clientX <= EDGE_PX) return "end";
      return "move";
    };

    const toggle = e.ctrlKey || e.metaKey;
    if ((clipEl || subEl) && toggle) {
      if (clipEl) this.toggleInGroup("clip", clipEl.dataset.clip!);
      else this.toggleInGroup("sub", Number(subEl!.dataset.sub));
      e.preventDefault();
      return;
    }
    // A member of the group: drag the whole group.
    if ((clipEl && this.groupClips.has(clipEl.dataset.clip!)) || (subEl && this.groupSubs.has(Number(subEl.dataset.sub)))) {
      // Undo / edits since the group was made may have removed members.
      for (const id of this.groupClips) if (!p.clips.some((c) => c.id === id)) this.groupClips.delete(id);
      for (const i of this.groupSubs) if (!p.subtitles.items[i]) this.groupSubs.delete(i);
      if (this.hasGroup) {
        this.drag = { kind: "group", base: p, x0: e.clientX, t0: this.timeAt(e.clientX) };
        this.content.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    if (this.groupClips.size || this.groupSubs.size) {
      this.groupClips.clear();
      this.groupSubs.clear();
    }
    if (clipEl) {
      // Measure before select(): selecting re-renders the timeline and detaches clipEl.
      const m = mode(clipEl);
      let id = clipEl.dataset.clip!;
      let base = p;
      const c0 = p.clips.find((c) => c.id === id)!;
      if (p.tracks.find((tt) => tt.id === c0.track)?.locked) {
        this.store.select({ kind: "clip", id });
        return;
      }
      // Alt+drag (Premiere): drag a copy, the original stays.
      if (e.altKey && m === "move") {
        const r = pasteClip(p, c0, c0.start, c0.track);
        base = r.project;
        id = r.clipId;
      }
      this.store.select({ kind: "clip", id });
      const c = base.clips.find((c) => c.id === id)!;
      this.drag = { kind: "clip", id, mode: m, base, x0: e.clientX, t0: this.timeAt(e.clientX), start0: c.start, len: lengthOf(c, this.store.media, base.assets) };
      if (base !== p) this.store.transient(base);
    } else if (subEl) {
      const m = mode(subEl);
      const index = Number(subEl.dataset.sub);
      this.store.select({ kind: "subtitle", index });
      const s = p.subtitles.items[index];
      this.drag = { kind: "sub", index, mode: m, base: p, x0: e.clientX, t0: this.timeAt(e.clientX), start0: s.start, end0: s.end };
    } else {
      if (!target.closest(".tl-ruler")) this.store.select(null);
      this.drag = { kind: "scrub" };
      this.env.seek(this.timeAt(e.clientX));
    }
    this.content.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  private onPointerMove(e: PointerEvent): void {
    const d = this.drag;
    // Cursor feedback on edges.
    if (!d) {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-clip],[data-sub]");
      let cursor = "";
      if (el) {
        // The block's place as it was drawn (its style), not as the browser would measure it now.
        const x = e.clientX - (this.view().left - this.sl) - parseFloat(el.style.left);
        cursor = x <= EDGE_PX || parseFloat(el.style.width) - x <= EDGE_PX ? "ew-resize" : "grab";
      }
      if (cursor !== this.cursor) this.content.style.cursor = this.cursor = cursor;
      return;
    }
    if (d.kind === "scrub") {
      this.env.seek(this.timeAt(e.clientX));
      return;
    }
    if (d.kind === "fade") {
      const dist = Math.abs(this.timeAt(e.clientX) - d.anchor);
      this.store.transient(setAudioFade(d.base, this.store.media, d.clipId, d.side, dist));
      return;
    }
    if (d.kind === "trans") {
      const dist = Math.abs(this.timeAt(e.clientX) - d.anchor);
      const fps = d.base.format.fps;
      const dur = Math.max(1 / fps, Math.round((d.dissolve ? dist * 2 : dist) * fps) / fps);
      this.store.transient(setTransition(d.base, d.clipId, d.side, dur));
      return;
    }
    if (d.kind === "group") {
      if (Math.abs(e.clientX - d.x0) < 3) return;
      this.store.transient(moveGroup(d.base, [...this.groupClips], [...this.groupSubs], this.timeAt(e.clientX) - d.t0));
      return;
    }
    if (Math.abs(e.clientX - d.x0) < 3 && d.mode === "move" && d.kind === "clip" && this.laneAt(e.clientY) === null) return;

    const tt = this.timeAt(e.clientX);
    const useSnap = this.magnet && !e.altKey;
    const tol = SNAP_PX / this.pps;
    let pts: number[] = [];
    if (useSnap) {
      // The same points for the whole drag (it edits `d.base` every time), unless the playhead moves meanwhile.
      const playhead = this.env.time();
      if (d.snap?.playhead !== playhead)
        d.snap = { playhead, points: snapPoints(d.base, this.store.media, { playhead, ignoreClip: d.kind === "clip" ? d.id : undefined, ignoreSubtitle: d.kind === "sub" ? d.index : undefined }) };
      pts = d.snap.points;
    }
    let guide: number | null = null;

    if (d.kind === "clip") {
      let next: Project;
      if (d.mode === "move") {
        let start = d.start0 + (tt - d.t0);
        if (useSnap) {
          const a = snapTo(start, pts, tol);
          const b = snapTo(start + d.len, pts, tol);
          if (a.snapped !== null && (b.snapped === null || Math.abs(a.t - start) <= Math.abs(b.t - (start + d.len)))) {
            start = a.t;
            guide = a.t;
          } else if (b.snapped !== null) {
            start = b.t - d.len;
            guide = b.t;
          }
        }
        // Moving onto another (unlocked) track row changes the clip's track.
        const lane = this.laneAt(e.clientY);
        const track = lane && d.base.tracks.some((tr) => tr.id === lane && !tr.locked) ? lane : undefined;
        next = moveClip(d.base, d.id, start, track);
      } else {
        const s = useSnap ? snapTo(tt, pts, tol) : { t: tt, snapped: null };
        guide = s.snapped;
        next = d.mode === "start" ? trimStart(d.base, this.store.media, d.id, s.t) : trimEnd(d.base, this.store.media, d.id, s.t);
      }
      this.store.transient(next);
    } else {
      let next: Project;
      if (d.mode === "move") {
        let start = d.start0 + (tt - d.t0);
        const len = d.end0 - d.start0;
        if (useSnap) {
          const a = snapTo(start, pts, tol);
          const b = snapTo(start + len, pts, tol);
          if (a.snapped !== null) (start = a.t), (guide = a.t);
          else if (b.snapped !== null) (start = b.t - len), (guide = b.t);
        }
        next = moveSubtitle(d.base, d.index, start);
      } else {
        const s = useSnap ? snapTo(tt, pts, tol) : { t: tt, snapped: null };
        guide = s.snapped;
        next = updateSubtitle(d.base, d.index, d.mode === "start" ? { start: Math.min(s.t, d.end0 - 0.04) } : { end: Math.max(s.t, d.start0 + 0.04) });
      }
      this.store.transient(next);
    }
    this.showGuide(guide);
  }

  private onPointerUp(): void {
    const d = this.drag;
    this.drag = null;
    this.showGuide(null);
    if (d && d.kind !== "scrub") this.store.commit();
    if (!d) return;
  }

  private showGuide(tt: number | null): void {
    this.guide.style.display = tt === null ? "none" : "block";
    if (tt !== null) this.guide.style.left = `${tt * this.pps}px`;
  }

  private onWheel(e: WheelEvent): void {
    if (e.altKey && !e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      // Alt+wheel: taller/shorter lanes (bigger sound wave).
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      // A change of direction starts over; one step per notch of a mouse wheel (≥ 50 px).
      if (Math.sign(e.deltaY) !== Math.sign(this.laneWheel)) this.laneWheel = 0;
      this.laneWheel += e.deltaY * unit;
      if (Math.abs(this.laneWheel) < 50) return;
      const dir = this.laneWheel < 0 ? 1 : -1;
      this.laneWheel = 0;
      this.stepLaneHeight(dir);
      return;
    }
    if (!e.ctrlKey && !e.metaKey) {
      // The lanes have no native horizontal scrollbar (the zoom bar replaces it).
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      if (dx) {
        e.preventDefault();
        // The scroll event that follows (one per frame) draws what comes into view.
        this.scroll.scrollLeft += dx;
        this.sl = this.scroll.scrollLeft;
      }
      return;
    }
    e.preventDefault();
    // A burst of wheel events is one zoom, on the next frame, around where the pointer is now.
    const waiting = this.wheelZoom;
    this.wheelZoom = { factor: (waiting?.factor ?? 1) * (e.deltaY < 0 ? 1.25 : 1 / 1.25), anchor: e.clientX - this.view().left };
    if (waiting) return;
    requestAnimationFrame(() => {
      const z = this.wheelZoom;
      this.wheelZoom = null;
      if (z) this.zoom(z.factor, z.anchor);
    });
  }


  // ------------------------------------------------------------ active track & rename

  /** The selected clip's track becomes the active one when the selection changes. */
  private updateActiveTrack(p: Project): void {
    const s = this.store.selection;
    const c = s?.kind === "clip" ? clipIndex(p.clips).get(s.id) : undefined;
    const key = c ? `${c.id}@${c.track}` : "";
    if (c && key !== this.lastSelClip) this.activeTrack = c.track;
    this.lastSelClip = key;
    if (this.activeTrack && !p.tracks.some((tt) => tt.id === this.activeTrack)) this.activeTrack = null;
  }

  /** Clicking a track header makes it the working track (highlighted). */
  setActiveTrack(id: string | null): void {
    if (this.activeTrack === id) return;
    this.activeTrack = id;
    this.render();
  }

  get currentTrack(): string | null {
    return this.activeTrack;
  }

  /** Double click on a track name: edit it in place (Enter/blur saves, Esc cancels). */
  startRename(id: string): void {
    const tt = this.store.project.tracks.find((tt) => tt.id === id);
    if (!tt) return;
    this.activeTrack = id;
    this.renaming = { id, value: tt.name ?? tt.id, focus: true };
    this.render();
  }

  private renameInput(id: string): HTMLInputElement {
    const input = document.createElement("input");
    input.className = "rename";
    input.value = this.renaming!.value;
    input.title = t("timeline.enterEsc");
    input.oninput = () => this.renaming && (this.renaming.value = input.value);
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        this.finishRename(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.finishRename(false);
      }
    };
    input.onblur = () => {
      if (input.isConnected && this.renaming?.id === id) this.finishRename(true);
    };
    input.onpointerdown = (e) => e.stopPropagation();
    return input;
  }

  private finishRename(save: boolean): void {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    const tt = this.store.project.tracks.find((tt) => tt.id === r.id);
    const name = r.value.trim() || undefined;
    const unchanged = name === tt?.name || (!tt?.name && name === tt?.id);
    if (save && tt && !unchanged) {
      if (this.store.apply(updateTrack(this.store.project, r.id, { name }))) return;
    }
    this.render();
  }

  // ------------------------------------------------------------ zoom bar

  private buildZoomBar(): void {
    const pad = div("tl-zb-pad");
    pad.style.width = `${HEAD_W}px`;
    this.zbThumb.innerHTML = `<i class="tl-zb-h l" data-zb="l"></i><i class="tl-zb-h r" data-zb="r"></i>`;
    this.zbThumb.title = t("timeline.zoomBar");
    this.zbTrack.appendChild(this.zbThumb);
    this.zoombar.append(pad, this.zbTrack);
    this.zbTrack.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const { start, end } = this.visibleRange();
      const span = this.barSpan();
      const W = Math.max(1, this.zbW);
      const handle = (e.target as HTMLElement).dataset.zb as "l" | "r" | undefined;
      let t0 = start;
      let t1 = Math.min(end, span);
      if (!handle && !(e.target as HTMLElement).closest(".tl-zb-thumb")) {
        // Click on the empty bar: center the view there, then keep dragging.
        const len = t1 - t0;
        const at = ((e.clientX - this.zbTrack.getBoundingClientRect().left) / W) * span;
        t0 = Math.min(Math.max(0, at - len / 2), Math.max(0, span - len));
        t1 = t0 + len;
        this.scrollTo(t0 * this.pps);
      }
      this.barDrag = { mode: handle ?? "move", x0: e.clientX, t0, t1, span };
      this.zbTrack.setPointerCapture(e.pointerId);
      this.zoombar.classList.add("dragging");
    });
    this.zbTrack.addEventListener("pointermove", (e) => {
      const d = this.barDrag;
      if (!d) return;
      const W = Math.max(1, this.zbW);
      const dt = ((e.clientX - d.x0) / W) * d.span;
      const cw = Math.max(1, this.viewW);
      const minLen = cw / 2000;
      const maxLen = cw / 2;
      if (d.mode === "move") {
        const len = d.t1 - d.t0;
        const t0 = Math.min(Math.max(0, d.t0 + dt), Math.max(0, d.span - len));
        this.scrollTo(t0 * this.pps);
      } else if (d.mode === "l") {
        const t0 = Math.min(Math.max(0, d.t0 + dt, d.t1 - maxLen), d.t1 - minLen);
        this.showRange(t0, d.t1);
      } else {
        const t1 = Math.max(Math.min(d.span, d.t1 + dt, d.t0 + maxLen), d.t0 + minLen);
        this.showRange(d.t0, t1);
      }
    });
    const up = () => {
      if (!this.barDrag) return;
      this.barDrag = null;
      this.zoombar.classList.remove("dragging");
      this.updateZoomBar();
    };
    this.zbTrack.addEventListener("pointerup", up);
    this.zbTrack.addEventListener("pointercancel", up);
    this.zbTrack.addEventListener("dblclick", () => this.zoomFit());
  }

  /** Seconds the whole zoom bar stands for: the project fitted, or more when scrolled past it. */
  private barSpan(): number {
    if (this.barDrag) return this.barDrag.span;
    const cw = Math.max(1, this.viewW);
    const fitSpan = (this.duration() * cw) / Math.max(1, cw - 24);
    return Math.max(fitSpan, this.visibleRange().end, 0.1);
  }

  private updateZoomBar(): void {
    if (!this.pps) return;
    // From the sizes measured at the last resize and the scroll position kept by the scroll events: nothing is read here.
    const W = this.zbW;
    const span = this.barSpan();
    const { start, end } = this.visibleRange();
    const e = Math.min(end, span);
    const left = (start / span) * W;
    const width = Math.max(28, ((e - start) / span) * W);
    const key = `${Math.min(left, Math.max(0, W - width))}|${width}|${start.toFixed(3)}|${e.toFixed(3)}`;
    if (key === this.zbKey) return;
    this.zbKey = key;
    this.zbThumb.style.left = `${Math.min(left, Math.max(0, W - width))}px`;
    this.zbThumb.style.width = `${width}px`;
    this.zbThumb.dataset.start = start.toFixed(3);
    this.zbThumb.dataset.end = e.toFixed(3);
  }
  private zbKey = "";

  // ------------------------------------------------------------ dissolve drag & drop

  /** The Dissolve toolbar chip: click = Ctrl+D, drag = drop on a clip edge. */
  private dissolveChip(): HTMLButtonElement {
    const b = iconButton(
      "dissolve",
      t("timeline.dissolveTool"),
      () => this.dissolveShortcut(),
      { cls: "tb-i dz-chip", key: "Ctrl+D", label: t("timeline.dissolve") },
    );
    b.addEventListener("pointerdown", (e) => this.beginDissolveDrag(e));
    return b;
  }

  /**
   * Starts dragging a dissolve (from the toolbar chip or the inspector). A
   * ghost follows the pointer; over a clip, its start or end half lights up
   * with a preview of the 1 s transition; releasing there applies it (one
   * undo step). Esc or releasing elsewhere cancels.
   */
  beginDissolveDrag(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.viewAt = null;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost: HTMLElement | null = null;
    let target: DissolveTarget | null = null;
    const move = (ev: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        ghost = div("dz-ghost");
        ghost.replaceChildren(inlineIcon("dissolve", 13), t("timeline.dissolve"));
        document.body.appendChild(ghost);
        document.body.classList.add("dz-dragging");
      }
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY + 10}px`;
      target = this.dissolveTargetAt(ev.clientX, ev.clientY);
      ghost.classList.toggle("ok", !!target);
      ghost.replaceChildren(inlineIcon("dissolve", 13), target ? t("timeline.dissolveSide", { side: target.side === "in" ? t("timeline.sideStart") : t("timeline.sideEnd") }) : t("timeline.dissolve"));
      this.showDropZone(target);
    };
    const end = (apply: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      this.showDropZone(null);
      if (!ghost) return;
      ghost.remove();
      document.body.classList.remove("dz-dragging");
      if (apply && target) {
        const r = applyDissolve(this.store.project, this.store.media, target.clipId, target.side);
        if (this.store.apply(r.project)) this.store.select({ kind: "transition", clipId: r.clipId, side: r.side });
      }
    };
    const up = () => end(true);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      end(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
  }

  /** Clip edge under the pointer for a dissolve drop: the left half is the start, the right half the end. */
  private dissolveTargetAt(clientX: number, clientY: number): DissolveTarget | null {
    const r = this.view();
    if (clientX < r.left || clientX > r.left + this.viewW || clientY < r.top || clientY > r.top + this.viewH) return null;
    const p = this.store.project;
    const lane = this.laneAt(clientY);
    const track = p.tracks.find((tt) => tt.id === lane);
    if (!track || track.locked) return null;
    const tt = this.timeAt(clientX);
    for (let i = p.clips.length - 1; i >= 0; i--) {
      const c = p.clips[i]!;
      if (c.track !== track.id || this.store.media[c.asset]?.kind === "audio") continue;
      let len: number;
      try {
        len = lengthOf(c, this.store.media, p.assets);
      } catch {
        continue;
      }
      if (tt < c.start || tt > c.start + len) continue;
      return { clipId: c.id, side: tt < c.start + len / 2 ? "in" : "out", track: track.id, start: c.start, end: c.start + len };
    }
    return null;
  }

  /** Lights the half of the clip that would get the dissolve, with the 1 s transition drawn on its edge. */
  private showDropZone(tt: DissolveTarget | null): void {
    if (!tt) {
      this.dzHalf.remove();
      this.dzBox.remove();
      return;
    }
    const lane = this.lanes.get(tt.track)?.el;
    if (!lane) return;
    const mid = (tt.start + tt.end) / 2;
    place(this.dzHalf, tt.side === "in" ? tt.start : mid, tt.side === "in" ? mid : tt.end, this.pps);
    const p = this.store.project;
    const nb = neighbors(p, this.store.media, tt.clipId);
    const cross = tt.side === "in" ? !!nb.prev : !!nb.next;
    const d = Math.min(DEFAULT_TRANSITION_SECONDS, tt.end - tt.start);
    const cut = tt.side === "in" ? tt.start : tt.end;
    const [a, b] = cross ? [cut - d / 2, cut + d / 2] : tt.side === "in" ? [tt.start, tt.start + d] : [tt.end - d, tt.end];
    place(this.dzBox, a, b, this.pps);
    this.dzBox.className = `tl-dz-box${cross ? " cross" : tt.side === "in" ? " fade-in" : " fade-out"}`;
    this.dzBox.replaceChildren(inlineIcon(cross ? "dissolve" : tt.side === "in" ? "fadeIn" : "fadeOut", 12), cross ? "cross dissolve 1 s" : tt.side === "in" ? "aparecer 1 s" : "sumir 1 s");
    this.dzHalf.dataset.side = tt.side;
    this.dzHalf.dataset.target = `${tt.clipId}:${tt.side}`;
    if (this.dzHalf.parentElement !== lane) lane.append(this.dzHalf, this.dzBox);
  }

  private onDrop(e: DragEvent): void {
    const rec = e.dataTransfer?.getData("application/x-chris-recurso");
    if (rec) {
      e.preventDefault();
      const { path, category } = JSON.parse(rec) as { path: string; category: string };
      const lane = this.laneAt(e.clientY);
      const tt = this.magnet ? snapTo(this.timeAt(e.clientX), snapPoints(this.store.project, this.store.media, { playhead: this.env.time() }), SNAP_PX / this.pps).t : this.timeAt(e.clientX);
      this.env.dropRecurso(path, category, lane && lane !== "subs" && lane !== "new" ? lane : undefined, tt);
      return;
    }
    const assetId = e.dataTransfer?.getData("application/x-chris-asset");
    if (!assetId) return;
    e.preventDefault();
    let p = this.store.project;
    let lane = this.laneAt(e.clientY);
    if (!lane || lane === "subs" || lane === "new") {
      const r = addTrack(p);
      p = r.project;
      lane = r.trackId;
    }
    const kind = this.store.media[assetId]?.kind;
    if (kind === "audio" && !lane) return;
    const snapped = this.magnet ? snapTo(this.timeAt(e.clientX), snapPoints(p, this.store.media, { playhead: this.env.time() }), SNAP_PX / this.pps).t : this.timeAt(e.clientX);
    const { project, clipId } = addClip(p, this.store.media, { assetId, trackId: lane, start: snapped });
    if (this.store.apply(project)) this.store.select({ kind: "clip", id: clipId });
  }
}

// ------------------------------------------------------------ helpers

function div(cls: string): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  return d;
}
/** A speed as the interface shows it: "0.5×", "2×" (in the interface's number format). */
export function fmtSpeed(sp: number): string {
  return `${fmtNumber(sp, { maximumFractionDigits: 2 })}×`;
}

function text(s: string): HTMLSpanElement {
  const tt = document.createElement("span");
  tt.className = "label";
  tt.textContent = s;
  return tt;
}
function trackIndex(p: Project, trackId: string): number {
  return p.tracks.findIndex((tt) => tt.id === trackId);
}
function trackOf(p: Project, clipId: string): number {
  const c = p.clips.find((c) => c.id === clipId);
  return c ? trackIndex(p, c.track) : -1;
}
function sep(): HTMLElement {
  return div("tb-sep");
}
function iconBtn(name: string, tip: string, fn: () => void, active = false, disabled = false): HTMLButtonElement {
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
function place(b: HTMLElement, start: number, end: number, pps: number): void {
  b.style.left = `${start * pps}px`;
  b.style.width = `${Math.max(4, (end - start) * pps)}px`;
}
function fmtRuler(tt: number, step: number): string {
  const m = Math.floor(tt / 60);
  const s = tt - m * 60;
  const sec = step < 1 ? s.toFixed(1) : String(Math.round(s));
  return `${m}:${sec.padStart(step < 1 ? 4 : 2, "0")}`;
}

export function fmtTime(tt: number, fps: number): string {
  const m = Math.floor(tt / 60);
  const s = Math.floor(tt % 60);
  const f = Math.floor((tt - Math.floor(tt)) * fps + 1e-6);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

export { HEAD_W };

let liveCache: boolean | undefined;
/** The browser shows animations live (HTML-in-Canvas). */
function liveSupported(): boolean {
  return (liveCache ??= htmlInCanvasForm() !== null);
}
