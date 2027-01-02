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
 *  - drag an asset from the library: the clip it will become (its whole length) is drawn
 *    faded where it would land, amber over another clip; the drop makes it there
 *  - Ctrl+wheel: zoom around the pointer; Shift+wheel / horizontal wheel: scroll
 *  - zoom bar under the lanes (Premiere style): the thumb is the visible time
 *    range; drag the middle to scroll, the round ends to zoom (the other end
 *    stays put), double click to fit
 *  - drag the Dissolve chip (toolbar or inspector) onto the start or the
 *    end of a clip to put a 1 s dissolve there (Esc cancels)
 *  - pull an ear of the playhead (the two brackets under the ruler) to mark a range: the left one
 *    marks from the pointer to the playhead, the right one from the playhead to the pointer; a
 *    bracket of the marked range in the ruler moves that end (Esc cancels both)
 *  - click a track header to make it the active track; double click its name to rename
 * Snapping (magnet) to 0, playhead, clip and subtitle edges; Alt disables it while dragging.
 */
import "../styles/marks.css";
import { htmlInCanvasForm } from "../engine/live-layer.js";
import { waveformElement } from "./waveform.js";
import {
  addClip, addSubtitle, clipSourceAt, addTrack, applyDissolve, deleteClip, deleteGroup, deleteSubtitle, moveGroup, duplicateClip, defaultDissolveTarget, keyframeTimes, lengthOf, moveClip, moveKeyframesAt, shownKeyframes,
  moveSubtitle, moveTrack, neighbors, nudgeClip, pasteClip, removeTrack, rippleDelete, rippleTrim, setTransition, snapPoints, snapTo, splitClip, trimEnd,
  trimStart, updateSubtitle, updateTrack, DEFAULT_IMAGE_DURATION, DEFAULT_TRANSITION_SECONDS, type Side, hasLinkedCaptions, unlinkCaptions, updateClip, setAudioFade, speedOf,
  freezePoint,
} from "../../../src/core/edit.js";
import { earRange, markAt, marksRange, moveMark, type Marks } from "../../../src/core/marks.js";
import { api } from "../api.js";
import { loadThumb } from "./thumbs.js";
import { openMenu, type MenuItem } from "./menu.js";
import { canReframeClip } from "./reframe-dialog.js";
import { setCamera, setOfClip } from "../../../src/core/multicam.js";
import { checkingClip } from "./reframe-check.js";
import { PERSON_COLOURS, reframeWho } from "../../../src/core/reframe.js";
import { levelFactor, volumeAt } from "../../../src/core/animation.js";
import { duckGainAt, ducking, duckPlan, type ClipDuck } from "../../../src/core/ducking.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { clipReversed, isAnimationAsset, type Clip, type Project } from "../../../src/schema/project.js";
import type { EditorStore } from "../state/store.js";
import { iconButton, inlineIcon } from "./icons.js";
import { draggedMedia } from "./drag-media.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";

export interface TimelineEnv {
  time(): number;
  seek(tt: number): void;
  /** Open the subtitle text editor (double click on a subtitle). */
  editSubtitle(index: number): void;
  /** The resolved timeline the preview uses (transitions, handles). */
  timeline(): ResolvedTimeline | null;
  /** In/out marks (I / O). */
  marks(): Marks;
  /** Sets the marks (saved in project.editor: not an undo step). */
  setMarks(m: Marks): void;
  /** The marks drawn right now changed (also while an ear is pulled): the transport's chip follows. */
  marksShown?(m: Marks): void;
  /** Stops playback (an ear is pulled from a playhead that stands still). */
  pause(): void;
  /** The ruler's menu over the marked range. */
  playRange(): void;
  exportRange(): void;
  /** A recurso (from the Recursos tab) dropped on the timeline. */
  dropRecurso(path: string, category: string, trackId: string | undefined, start: number): void;
  /** Reopen the transcription screen of a clip that came from it ("Edit transcript"). */
  /** Opens the Text screen at a clip's words (or at the word said at a timeline time). */
  editTranscript(clipId: string, time?: number): void;
  /** Open an animation clip as a sequence (double click, "Open sequence"). */
  openSequence(clipId: string): void;
  /** A short notice (Ctrl+D with nowhere to put a dissolve). */
  message(text: string): void;
  /** "Enquadramento automático…": the person-choice dialog of a video clip. */
  reframe?(clipId: string): void;
  /** Asks where a missing file is now (web/src/ui/relink.ts). */
  locate?(assetId: string): void;
  /** The green "Auto edit" button: opens the assistant with the auto edit card. */
  autoEdit?(): void;
  /** The Edit with AI button's state: a draft is kept, or a build runs (8.1). */
  journeyState?(): "draft" | "building" | null;
  /** The journey's stretches where they are now (8.2), and opening one. */
  stretches?(): { run: string; n: number; title: string; at: number; start: number; end: number }[];
  openStretch?(run: string): void;
  /** "Create animation": a new conversation in the assistant with the animation guide. */
  newAnimation?(): void;
  /** The footage search's button and field (web/src/ui/footage-search.ts), shown among the tools. */
  search?: HTMLElement;
}

export type Tool = "select" | "razor";

const HEAD_W = 168;
const EDGE_PX = 7;
const SNAP_PX = 8;
/** Room an ear of the playhead takes beside the line. */
const EAR_PX = 17;
const TAIL_S = 10; // empty space after the end, so clips can be dragged further
const LANE_HEIGHTS = [34, 56, 88];
/** Keyframe diamonds never closer than this (px): zoomed out, a clip shows only some of them (shownKeyframes). */
const KF_MIN_PX = 12;

type Drag =
  | { kind: "clip"; id: string; mode: "move" | "start" | "end"; base: Project; x0: number; t0: number; start0: number; len: number }
  | { kind: "sub"; index: number; mode: "move" | "start" | "end"; base: Project; x0: number; t0: number; start0: number; end0: number }
  | { kind: "trans"; clipId: string; side: Side; base: Project; anchor: number; dissolve: boolean }
  | { kind: "fade"; clipId: string; side: Side; base: Project; anchor: number }
  | { kind: "group"; base: Project; x0: number; t0: number }
  | { kind: "kf"; clipId: string; from: number; start: number; len: number; base: Project; x0: number; cur: number }
  | { kind: "mark"; side: "in" | "out"; from: "ear" | "edge"; anchor: number; before: Marks; x0: number; moved: boolean; points: number[] }
  | { kind: "scrub" };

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
  /** The marked range: in the ruler (the rail and its two brackets) and over the tracks (the tint). */
  private markRail = div("tl-marks");
  private markIn = div("tl-mark-edge in");
  private markOut = div("tl-mark-edge out");
  private markShade = div("tl-mark-shade");
  /** While an ear or a bracket is dragged: where the edge is and the range's length. */
  private markTip = div("tl-mark-tip");
  /** The marks drawn while a drag moves (null: the saved ones). */
  private markDraft: Marks | null = null;
  private rulerEl: HTMLElement | null = null;
  /** The playhead's two ears, children of it: they move with its one `left`. */
  private ears = div("tl-ears");
  private earShift = 0;
  private pps = 0; // pixels per second; 0 = fit on next render
  /** The fit was made for an empty timeline: the first thing put on it fits again (else a whole video showed as its first second). */
  private fitEmpty = false;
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
  /** The clip a library file would become, drawn while the file is dragged over the lanes (see drag-media.ts). */
  private ghost: { assetId: string; len: number; points: number[]; el: HTMLElement; x: number; y: number; sl: number; alt: boolean } | null = null;
  /** Track whose name is being edited inline (double click on the name). */
  private renaming: { id: string; value: string; focus: boolean } | null = null;

  constructor(host: HTMLElement, private readonly store: EditorStore, private readonly env: TimelineEnv) {
    const body = div("tl-body");
    this.scroll.appendChild(this.content);
    body.append(this.heads, this.scroll);
    this.root.append(this.toolbar, body, this.zoombar);
    host.appendChild(this.root);
    this.buildToolbar();
    this.buildZoomBar();
    this.buildMarks();
    this.heads.addEventListener("dblclick", (e) => {
      const name = (e.target as HTMLElement).closest<HTMLElement>(".name");
      const id = name?.closest<HTMLElement>("[data-track]")?.dataset.track;
      if (id) this.startRename(id);
    });

    this.content.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.content.addEventListener("pointermove", (e) => this.onPointerMove(e));
    this.content.addEventListener("pointerup", () => this.onPointerUp());
    this.content.addEventListener("pointercancel", () => this.onPointerUp());
    // A release the page never saw (outside the window, over another app) must still end the drag.
    this.content.addEventListener("lostpointercapture", () => this.onPointerUp());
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
    this.scroll.addEventListener("scroll", () => {
      this.heads.scrollTop = this.scroll.scrollTop;
      this.updateZoomBar();
    });
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("application/x-chris-asset") || e.dataTransfer?.types.includes("application/x-chris-recurso")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        this.showGhost(e);
      }
    };
    this.content.addEventListener("dragenter", over);
    this.content.addEventListener("dragover", over);
    this.content.addEventListener("dragleave", (e) => {
      if (!this.content.contains(e.relatedTarget as Node | null)) this.hideGhost();
    });
    this.content.addEventListener("drop", (e) => this.onDrop(e));
    window.addEventListener("dragend", () => this.hideGhost());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.drag?.kind === "mark") {
        // Marks are not the store's: what was marked is drawn again.
        this.endMarkDrag();
        this.drag = null;
        this.showGuide(null);
        this.drawMarks();
        return;
      }
      if (e.key === "Escape" && this.drag && this.drag.kind !== "scrub") {
        this.drag = null;
        this.store.cancel();
      }
      // Playing or pausing hands the playhead to the player: the mouse lets go of it.
      if (e.key === " " && this.drag?.kind === "scrub") this.drag = null;
    });
    new ResizeObserver(() => this.render()).observe(this.scroll);
  }

  // ------------------------------------------------------------ public

  render(): void {
    const p = this.store.project;
    if (!p) return;
    this.root.style.setProperty("--lane-h", `${this.laneH}px`);
    const duration = this.duration();
    if (this.pps <= 0 || (this.fitEmpty && !this.isEmpty())) this.fit();
    const width = (duration + TAIL_S) * this.pps;
    this.content.style.width = `${Math.max(width, this.scroll.clientWidth)}px`;
    const stretches = this.stretchLane();
    this.content.replaceChildren(this.ruler(duration), ...(stretches ? [stretches] : []), this.subtitleLane(p), this.dropLane(), ...this.trackLanes(p), this.markShade, this.playhead, this.guide);
    this.drawMarks();
    this.heads.replaceChildren(...this.headRows(p));
    this.askHeight(`${p.tracks.length}|${this.laneH}|${stretches ? 1 : 0}`);
    if (this.renaming?.focus) {
      this.renaming.focus = false;
      const input = this.heads.querySelector<HTMLInputElement>("input.rename");
      input?.focus();
      input?.select();
    }
    this.setTime(this.env.time());
    this.updateToolbar();
    this.updateZoomBar();
  }

  /**
   * The height that shows every track (`--tl-need`): the page gives the timeline that much,
   * between its usual share of the window and a larger one, unless the person dragged its
   * top line. Measured only when the rows change (tracks, their height, the Stretches lane).
   * It grows at once and gets smaller only when the pointer is not over the timeline: tracks
   * made shorter with Alt + wheel took the timeline from under the pointer, and the next
   * turn of the wheel went to the preview.
   */
  private heightKey = "";
  private need = 0;
  private shrinkLater: (() => void) | null = null;
  private askHeight(key: string): void {
    if (key === this.heightKey) return;
    // (the rows themselves: the column's own scroll height is never less than the room it has)
    let rows = 0;
    for (const row of this.heads.children) rows += (row as HTMLElement).offsetHeight;
    if (!rows) return; // not on screen yet
    this.heightKey = key;
    const need = this.toolbar.offsetHeight + rows + this.zoombar.offsetHeight + 4;
    const host = this.root.parentElement;
    if (!host) return;
    if (this.shrinkLater) host.removeEventListener("pointerleave", this.shrinkLater);
    this.shrinkLater = null;
    const set = () => {
      this.need = need;
      host.style.setProperty("--tl-need", `${need}px`);
    };
    if (need >= this.need || !host.matches(":hover")) return set();
    this.shrinkLater = () => {
      this.shrinkLater = null;
      set();
    };
    host.addEventListener("pointerleave", this.shrinkLater, { once: true });
  }

  setTime(tt: number, follow = false): void {
    const x = tt * this.pps;
    this.playhead.style.left = `${x}px`;
    // At the very start the left ear would be cut off: the ears move over (written only when it changes).
    const shift = x < EAR_PX ? EAR_PX - x : 0;
    if (shift !== this.earShift) {
      this.earShift = shift;
      this.ears.style.transform = shift ? `translateX(${shift}px)` : "";
    }
    if (follow) {
      const { scrollLeft, clientWidth } = this.scroll;
      if (x > scrollLeft + clientWidth - 40 || x < scrollLeft) this.scroll.scrollLeft = Math.max(0, x - 80);
    }
  }

  /** The marks changed and nothing else did: draws them without rebuilding the timeline. */
  redrawMarks(): void {
    this.drawMarks();
  }

  fit(): void {
    const w = Math.max(200, this.scroll.clientWidth - 24);
    this.fitEmpty = this.isEmpty();
    this.pps = w / Math.max(1, this.duration());
  }

  /** Nothing on the timeline yet. */
  private isEmpty(): boolean {
    const p = this.store.project;
    return !p.clips.length && !p.subtitles.items.length && !p.duration;
  }

  zoom(factor: number, anchorX?: number): void {
    const anchor = anchorX ?? this.scroll.clientWidth / 2;
    const tAtAnchor = (this.scroll.scrollLeft + anchor) / this.pps;
    this.pps = Math.min(2000, Math.max(2, this.pps * factor));
    this.fitEmpty = false;
    this.store.setView({ zoom: Math.round(this.pps * 100) / 100 });
    this.render();
    this.scroll.scrollLeft = tAtAnchor * this.pps - anchor;
    // Now, not at the scroll's event a frame later: until then the bar showed the old place at the new zoom.
    this.updateZoomBar();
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

  /** A freeze frame is being made (the server renders the still): a second press is ignored. */
  private freezing = false;

  /**
   * Freeze frame (Shift + F, the clip's menu): the selected clip when it is a video under the
   * playhead, else the topmost visible video clip under the playhead on an unlocked track. The
   * still is made by the server from the original file; the project comes back as one change (one undo).
   */
  async freezeAtPlayhead(clipId?: string): Promise<void> {
    if (this.freezing) return;
    const tt = this.env.time();
    const p = this.store.project;
    const can = (id: string) => !!freezePoint(p, this.store.media, id, tt);
    const sel = this.store.selection;
    let id = clipId ?? (sel?.kind === "clip" && can(sel.id) ? sel.id : undefined);
    if (!id) {
      // Drawn bottom to top: the last one under the playhead is on top.
      const under = (this.env.timeline()?.clips ?? []).filter((c) => c.visible && tt >= c.start - 1e-6 && tt < c.end - 1e-6 && can(c.clip.id));
      id = under[under.length - 1]?.clip.id;
    }
    if (!id || !can(id)) {
      this.env.message(t("freeze.noVideo"));
      return;
    }
    this.freezing = true;
    this.root.classList.add("freezing");
    try {
      // The server works on the saved project: an edit still waiting to be saved goes first.
      await this.store.flush();
      const r = await api.freezeFrame(id, tt);
      this.selectWhenThere(r.clipId);
    } catch (e) {
      this.env.message((e as Error).message);
    } finally {
      this.freezing = false;
      this.root.classList.remove("freezing");
    }
  }

  /** Selects a clip the server just added, now or as soon as its project arrives. */
  private selectWhenThere(id: string): void {
    if (this.store.project.clips.some((c) => c.id === id)) return this.store.select({ kind: "clip", id });
    const off = this.store.on(() => {
      if (!this.store.project.clips.some((c) => c.id === id)) return;
      off();
      this.store.select({ kind: "clip", id });
    });
    setTimeout(off, 10_000);
  }

  /** Right click on a clip or a subtitle: its actions. */
  /**
   * Multicam: on a shot, or on a clip of a set's sound file, the other cameras to show over
   * that clip's stretch (`setCamera`: the same instants, one undo step).
   */
  private cameraMenu(c: Clip, len: number): MenuItem[] {
    const p = this.store.project;
    const set = setOfClip(p, c);
    if (!set) return [];
    const name = (id: string) => p.assets.find((a) => a.id === id)?.name ?? id;
    const video = (id: string) => this.store.media[id]?.kind === "video";
    const ids = [...new Set([set.sound, ...set.cameras.map((x) => x.asset)])].filter((id) => video(id) && id !== (c.multicam ? c.asset : ""));
    // On the sound file's own clip its picture is what shows when nothing is above: offered too, to clear the stretch.
    const items = ids.map((id) => ({
      label: t("multicam.camera", { name: name(id) }),
      icon: "video",
      run: () => {
        try {
          this.store.apply(setCamera(this.store.project, this.store.media, set.id, c.start, c.start + len, id));
        } catch (err) {
          this.env.message?.((err as Error).message);
        }
      },
    }));
    return items.length ? [...items, "-"] : [];
  }

  private onContextMenu(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const clipEl = target.closest<HTMLElement>("[data-clip]");
    const subEl = target.closest<HTMLElement>("[data-sub]");
    if (this.marksMenu(e, target)) return;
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
    const canFreeze = !this.freezing && !!freezePoint(p, this.store.media, id, tt);
    const gone = !this.store.media[c.asset] && !isAnimationAsset(p.assets.find((a) => a.id === c.asset)) && !!this.env.locate;
    openMenu(e.clientX, e.clientY, [
      ...(gone ? [{ label: t("relink.locate"), icon: "link", run: () => this.env.locate!(c.asset) }, "-" as const] : []),
      isAnimationAsset(p.assets.find((a) => a.id === c.asset)) ? { label: t("timeline.openSeq"), icon: "motion", key: t("timeline.keyDoubleClick"), run: () => this.env.openSequence(id) } : "-",
      kind === "video" || kind === "audio" ? { label: t("timeline.editTranscript"), icon: "transcript", key: "T", run: () => this.env.editTranscript(id, tt > c.start && tt < c.start + len ? tt : undefined) } : "-",
      ...(this.env.reframe && canReframeClip(p, this.store.media, c) ? [{ label: t("reframe.menu"), icon: "target", run: () => this.env.reframe?.(id) }] : []),
      ...this.cameraMenu(c, len),
      linked ? { label: t("timeline.unlinkCaption"), icon: "unlink", run: () => this.store.apply(unlinkCaptions(this.store.project, [id])) } : "-",
      "-",
      // (a video with no sound has nothing to mute, like the clip's own button)
      kind !== "image" && this.store.media[c.asset]?.hasAudio !== false
        ? {
            label: c.audio.muted ? t("timeline.unmute") : t("timeline.mute"),
            icon: c.audio.muted ? "volume" : "mute",
            run: () => this.store.apply(updateClip(this.store.project, id, { audio: { ...c.audio, muted: !c.audio.muted } })),
          }
        : "-",
      { label: t("timeline.split"), icon: "split", key: "Ctrl+K", disabled: !under, run: () => this.splitSelected() },
      ...(kind !== "audio" ? [{ label: t("timeline.freeze"), icon: "freeze", key: "Shift+F", disabled: !canFreeze, run: () => void this.freezeAtPlayhead(id) }] : []),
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
    this.render();
    this.scroll.scrollLeft = 0;
    this.updateZoomBar();
  }

  /** Visible time range of the lanes (s), as the zoom bar shows it. */
  visibleRange(): { start: number; end: number } {
    const pps = this.pps || 1;
    return { start: this.scroll.scrollLeft / pps, end: (this.scroll.scrollLeft + this.scroll.clientWidth) / pps };
  }

  /** Shows exactly [start, end] (s): zoom to fit that range, then scroll to it. */
  showRange(start: number, end: number): void {
    const cw = Math.max(1, this.scroll.clientWidth);
    this.pps = Math.min(2000, Math.max(2, cw / Math.max(1e-3, end - start)));
    this.fitEmpty = false;
    this.store.setView({ zoom: Math.round(this.pps * 100) / 100 });
    this.render();
    this.scroll.scrollLeft = start * this.pps;
    this.updateZoomBar();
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
    this.fitEmpty = false;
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
    let end = p.duration ?? 0;
    for (const c of p.clips) {
      try {
        end = Math.max(end, c.start + lengthOf(c, this.store.media, p.assets));
      } catch {
        /* asset without media info yet */
      }
    }
    for (const s of p.subtitles.items) end = Math.max(end, s.end);
    return Math.max(end, 1);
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
      ...(this.env.search ? [sep(), this.env.search] : []),
      ...(this.env.autoEdit || this.env.newAnimation ? [sep()] : []),
      ...(this.env.autoEdit ? [this.autoEditButton()] : []),
      ...(this.env.newAnimation ? [this.newAnimationButton()] : []),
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
    for (const b of this.toolbar.querySelectorAll<HTMLButtonElement>(".needs-clip")) b.disabled = s?.kind !== "clip";
    for (const b of this.toolbar.querySelectorAll<HTMLButtonElement>(".needs-sel")) b.disabled = !s || s.kind === "subtitles";
    this.toolbar.querySelector(".magnet")?.classList.toggle("on", this.magnet);
    this.toolbar.querySelector(".tool-select")?.classList.toggle("on", this.tool === "select");
    this.toolbar.querySelector(".tool-razor")?.classList.toggle("on", this.tool === "razor");
  }

  private ruler(duration: number): HTMLElement {
    const r = div("tl-ruler");
    const minPx = 70;
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * this.pps >= minPx) ?? 600;
    for (let tt = 0; tt <= duration + TAIL_S; tt += step) {
      const tick = div("tl-tick");
      tick.style.left = `${tt * this.pps}px`;
      tick.textContent = fmtRuler(tt, step);
      r.appendChild(tick);
    }
    const end = div("tl-end");
    end.style.left = `${duration * this.pps}px`;
    end.title = t("timeline.videoEnd");
    r.appendChild(end);
    this.rulerEl = r;
    return r;
  }

  // ------------------------------------------------------------ the marked range

  /** The playhead's head and ears, and what the brackets are. */
  private buildMarks(): void {
    this.markIn.dataset.mark = "in";
    this.markOut.dataset.mark = "out";
    const ear = (side: "in" | "out", tip: string, key: string, d: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `tl-ear ${side}`;
      b.dataset.ear = side;
      b.tabIndex = -1; // for the mouse: the keys are I and O
      b.dataset.tip = tip;
      b.dataset.key = key;
      b.setAttribute("aria-label", tip);
      b.innerHTML = `<svg width="9" height="11" viewBox="0 0 9 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
      return b;
    };
    this.ears.append(ear("in", t("timeline.earIn"), "I", "M6.5 1.5h-3v8h3"), ear("out", t("timeline.earOut"), "O", "M2.5 1.5h3v8h-3"));
    const top = div("tl-ph-top");
    top.append(div("tl-ph-head"), this.ears);
    this.playhead.append(top);
  }

  /** Draws the marks. Called by render(), when they change and while one is dragged: never per frame. */
  private drawMarks(): void {
    if (!this.rulerEl) return;
    const m = this.markDraft ?? this.env.marks();
    const r = marksRange(m, this.duration());
    const pulling = this.drag?.kind === "mark" && this.drag.from === "ear" && this.markDraft !== null;
    const put = (el: HTMLElement, host: HTMLElement, on: boolean, before: HTMLElement | null = null) => {
      if (!on) el.remove();
      else if (el.parentElement !== host) host.insertBefore(el, before);
    };
    put(this.markRail, this.rulerEl, !!r);
    put(this.markShade, this.content, !!r, this.playhead);
    // While an ear is pulled the range is not set yet: its brackets come at the release.
    put(this.markIn, this.rulerEl, !!r && !pulling && m.in !== undefined);
    put(this.markOut, this.rulerEl, !!r && !pulling && m.out !== undefined);
    if (r) {
      place(this.markRail, r.start, r.end, this.pps);
      place(this.markShade, r.start, r.end, this.pps);
      this.markIn.style.left = `${r.start * this.pps}px`;
      this.markOut.style.left = `${r.end * this.pps}px`;
    }
    this.env.marksShown?.(m);
  }

  /** Where the dragged edge is and how long the range is, next to the edge. */
  private showMarkTip(side: "in" | "out"): void {
    const m = this.markDraft;
    const r = m && marksRange(m, this.duration());
    if (!r || !this.rulerEl) return this.markTip.remove();
    const fps = this.store.project.format.fps;
    const edge = side === "in" ? r.start : r.end;
    this.markTip.textContent = `${fmtTime(edge, fps)} · ${fmtTime(r.end - r.start, fps)}`;
    this.markTip.style.left = `${this.content.getBoundingClientRect().left + edge * this.pps}px`;
    this.markTip.style.top = `${this.rulerEl.getBoundingClientRect().bottom + 26}px`;
    if (!this.markTip.isConnected) document.body.append(this.markTip);
  }

  private endMarkDrag(): void {
    this.markDraft = null;
    this.markTip.remove();
    for (const el of [this.markIn, this.markOut, ...this.ears.children]) el.classList.remove("on");
  }

  /** The ruler over the marked range: play it, export only it, clear it. False: not there. */
  private marksMenu(e: MouseEvent, target: HTMLElement): boolean {
    if (!target.closest(".tl-ruler, [data-ear]")) return false;
    const r = marksRange(this.env.marks(), this.duration());
    const at = this.timeAt(e.clientX);
    if (!r || (!target.closest("[data-mark]") && (at < r.start || at > r.end))) return false;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      { label: t("timeline.playRange"), icon: "play", key: "Ctrl+Shift+Space", run: () => this.env.playRange() },
      { label: t("timeline.exportRange"), icon: "render", key: "Ctrl+M", run: () => this.env.exportRange() },
      "-",
      { label: t("shortcuts.clearInOut"), icon: "close", key: "Ctrl+Shift+X", run: () => this.env.setMarks({}) },
    ]);
    return true;
  }

  /** The "Stretches" lane (8.2): one block per stretch the journey built; never draggable, never selected. */
  private stretchLane(): HTMLElement | null {
    const list = this.env.stretches?.() ?? [];
    if (!list.length) return null;
    const lane = div("tl-lane tl-stretches");
    lane.dataset.lane = "stretches";
    for (const s of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tl-stretch";
      b.dataset.act = "stretch";
      b.dataset.run = s.run;
      place(b, s.start, s.end, this.pps);
      b.textContent = `${s.n} · ${s.title}`;
      b.dataset.tip = `${s.title} · ${fmtRuler(s.end - s.start, 1)} · ${new Date(s.at).toLocaleDateString()}`;
      b.onpointerdown = (e) => e.stopPropagation();
      b.onclick = (e) => {
        e.stopPropagation();
        this.env.openStretch?.(s.run);
      };
      lane.append(b);
    }
    return lane;
  }

  private subtitleLane(p: Project): HTMLElement {
    const lane = div("tl-lane tl-lane-subs");
    lane.dataset.lane = "subs";
    const sel = this.store.selection;
    p.subtitles.items.forEach((s, i) => {
      // A caption linked to a grouped clip shows in the group too: it moves and goes with its clip.
      const grouped = this.groupSubs.has(i) || (!!s.clip && this.groupClips.has(s.clip));
      const b = div(`tl-clip tl-sub${(sel?.kind === "subtitle" && sel.index === i) || grouped ? " sel" : ""}${s.clip && sel?.kind === "clip" && sel.id === s.clip ? " sel-linked" : ""}${p.subtitles.hidden ? " off" : ""}${s.clip ? " tl-linked" : ""}`);
      b.dataset.sub = String(i);
      place(b, s.start, s.end, this.pps);
      b.title = t("timeline.captionTip", { text: s.text, from: fmtRuler(s.start, 0.1), to: fmtRuler(s.end, 0.1) });
      b.append(div("tl-edge l"), text(s.text.replace(/\n/g, " ")), div("tl-edge r"));
      lane.appendChild(b);
    });
    return lane;
  }

  private trackLanes(p: Project): HTMLElement[] {
    const sel = this.store.selection;
    this.updateActiveTrack(p);
    const who = reframeWho(p);
    const out: HTMLElement[] = [];
    for (let i = p.tracks.length - 1; i >= 0; i--) {
      const track = p.tracks[i];
      const lane = div(`tl-lane${track.locked ? " locked" : ""}${track.hidden ? " off" : ""}${track.id === this.activeTrack ? " active" : ""}`);
      lane.dataset.lane = track.id;
      for (const c of p.clips.filter((c) => c.track === track.id)) {
        const asset = p.assets.find((a) => a.id === c.asset);
        const hf = this.store.media[c.asset]?.hyperframes;
        const kind = isAnimationAsset(asset) ? "hyperframes" : (this.store.media[c.asset]?.kind ?? asset?.type ?? "video");
        let len = 0;
        try {
          len = lengthOf(c, this.store.media, p.assets);
        } catch {
          len = 1;
        }
        const b = div(
          `tl-clip tl-${kind}${c.chromaKey?.enabled ? " tl-chroma" : ""}${(sel?.kind === "clip" && sel.id === c.id) || this.groupClips.has(c.id) ? " sel" : ""}${sel?.kind === "subtitle" && p.subtitles.items[sel.index]?.clip === c.id ? " sel-linked" : ""}${!this.store.media[c.asset] ? " missing" : ""}`,
        );
        b.dataset.clip = c.id;
        place(b, c.start, c.start + len, this.pps);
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
        if (hf && hf.status !== "ready" && !live) b.classList.add(`tl-hf-${hf.status === "pending" ? "rendering" : hf.status}`);
        const liveNote = live ? (hf!.status === "ready" ? t("timeline.liveReady") : hf!.status === "rendering" ? t("timeline.liveRendering") : t("timeline.liveIdle")) : "";
        b.title = `${c.name ?? asset?.name ?? c.asset}  (${c.id})${hf ? t("timeline.hfNote") : ""}${hf?.error ? `\n${hf.error}` : hfNote}${liveNote}\n${fmtRuler(c.start, 0.1)} → ${fmtRuler(c.start + len, 0.1)}${c.chromaKey?.enabled ? "\nchroma key" : ""}`;
        const m = this.store.media[c.asset];
        const sound = !!m?.hasAudio && kind !== "image";
        if (sound) {
          const waveH = Math.round((this.laneH - 6) * (this.laneH > 40 ? 0.68 : 0.55));
          // The wave covers the source seconds the clip plays (len × speed), squeezed or stretched to its width.
          const wave = waveformElement(c.asset, `${asset?.path}|${m.duration}|${m.url}`, c.in, len * speedOf(c, p.assets), len * this.pps, waveH, c.audio.muted ? 0.15 : c.audio.volume * levelFactor(c), () => this.render());
          if (wave) {
            // Played in reverse: the sound runs from the end of its piece to its start.
            if (clipReversed(c, asset?.type)) wave.style.transform = "scaleX(-1)";
            b.appendChild(wave);
          }
          b.append(...this.soundOverlay(c, len, waveH));
          if (c.audio.muted) b.classList.add("muted");
        }
        const label = text(`${c.name ?? asset?.name ?? c.asset}${hfNote}`);
        if (hf) label.prepend(inlineIcon("motion", 12));
        if (m && asset && (kind === "video" || kind === "image")) {
          // The clip's first frame, and its last when there is room: what is in it, and where each cut lands.
          const tileW = Math.round((this.laneH - 6) * Math.min(2, Math.max(0.5, m.width / Math.max(1, m.height))));
          const widthPx = len * this.pps;
          const frame = 1 / Math.max(1, p.format.fps);
          const at = (tt: number) => (kind === "image" ? 0 : Math.max(0, clipSourceAt(c, p.assets, len, tt)));
          // (loaded a few at a time, only on screen, and at once when already seen: thumbs.ts)
          const tile = (side: "head" | "tail", time: number): HTMLImageElement | null => {
            const img = document.createElement("img");
            img.className = `tl-thumb ${side}`;
            img.alt = "";
            img.decoding = "async";
            img.draggable = false;
            img.style.width = `${tileW}px`;
            if (c.transform?.flipH || c.transform?.flipV) img.style.transform = `scale(${c.transform.flipH ? -1 : 1}, ${c.transform.flipV ? -1 : 1})`;
            img.onerror = () => img.remove();
            return loadThumb(img, api.footageThumbUrl(c.asset, time)) ? img : null;
          };
          const head = widthPx >= 24 ? tile("head", at(c.start)) : null;
          if (head) {
            b.append(head);
            b.classList.add("tl-pic");
            label.style.left = `${Math.min(tileW, widthPx) + 5}px`;
          }
          const tail = kind === "video" && widthPx >= tileW * 3 ? tile("tail", at(c.start + len - frame)) : null;
          if (tail) {
            b.append(tail);
            label.style.right = `${tileW + 5}px`;
          }
        }
        if (!m && asset && !isAnimationAsset(asset)) {
          // The file is not where it was: said on the clip, with the way to find it again.
          b.title += `\n${t("relink.notFound")}`;
          label.prepend(inlineIcon("warning", 12));
          if (this.env.locate) {
            const find = iconButton("link", t("relink.locate"), (e) => (e.stopPropagation(), this.env.locate!(c.asset)), { cls: "sm flat tl-locate", data: { act: "locate" } });
            find.addEventListener("pointerdown", (e) => e.stopPropagation());
            b.append(find);
          }
        }
        if (hf?.codeError) {
          // Remotion: the code stopped compiling; the clip keeps playing the last version that did.
          b.classList.add("tl-code-error");
          b.title += `\n⚠ ${t("timeline.codeError")}\n${hf.codeError}`;
          const warn = text("⚠");
          warn.className = "tl-code-warn";
          warn.setAttribute("aria-label", t("timeline.codeError"));
          label.prepend(warn);
        }
        const sp = speedOf(c, p.assets);
        if (sp !== 1) {
          // Speed badge (slow motion or faster) before the name.
          const badge = text(fmtSpeed(sp));
          badge.className = `tl-speed${sp < 1 ? " slow" : ""}`;
          badge.dataset.speed = String(sp);
          label.prepend(badge);
          b.title += `\n${t("timeline.speedNote", { speed: fmtSpeed(sp) })}`;
        }
        if (clipReversed(c, asset?.type)) {
          // Played in reverse: a mark before the name.
          const mark = inlineIcon("reverse", 11);
          mark.classList.add("tl-reverse");
          label.prepend(mark);
          b.classList.add("tl-reversed");
          b.title += `\n${t("timeline.reverseNote")}`;
        }
        if (hasLinkedCaptions(p, c.id)) {
          label.prepend(inlineIcon("link", 11));
          b.classList.add("tl-linked");
          b.title += t("timeline.linkedNote");
        }
        if (c.reframe?.unsure) {
          // "Who speaks" was not sure here: a "?" (a spinner while the assistant checks it); a click opens the window on it.
          const q = div(`tl-rf-unsure${checkingClip(c.id) ? " checking" : ""}`);
          q.dataset.tip = t("reframe.unsureTip");
          q.setAttribute("role", "button");
          if (checkingClip(c.id)) q.append(inlineIcon("refresh", 10));
          else q.textContent = "?";
          q.addEventListener("pointerdown", (e) => e.stopPropagation());
          q.addEventListener("click", (e) => {
            e.stopPropagation();
            this.env.reframe?.(c.id);
          });
          label.prepend(q);
        } else if (who.has(c.id)) {
          // The person this clip follows: the same colour on every piece of theirs.
          const n = who.get(c.id)!;
          const dot = div("tl-rf-who");
          dot.style.background = PERSON_COLOURS[n % PERSON_COLOURS.length];
          dot.dataset.who = String(n + 1);
          dot.dataset.tip = t("reframe.whoTip", { n: n + 1 });
          label.prepend(dot);
        }
        b.append(div("tl-edge l"), label, div("tl-edge r"));
        if (sound && len * this.pps > 46) {
          const mute = iconButton(c.audio.muted ? "mute" : "volume", c.audio.muted ? t("timeline.unmuteClip") : t("timeline.muteClip"), () =>
            this.store.apply(updateClip(this.store.project, c.id, { audio: { ...c.audio, muted: !c.audio.muted } })),
          { cls: `tl-mute${c.audio.muted ? " on" : ""}`, data: { mute: c.id } });
          b.appendChild(mute);
        }
        const rf = this.store.snapshot?.reframe?.[c.id];
        if (rf?.state === "working") {
          // Auto reframe being analysed: a thin bar along the bottom of the clip.
          const pct = Math.round(Math.min(1, Math.max(0, rf.progress)) * 100);
          const bar = div("tl-reframe-bar");
          bar.style.width = `${pct}%`;
          bar.dataset.reframe = String(pct);
          b.appendChild(bar);
          b.title += `\n${t("reframe.job", { label: `${pct}%` })}`;
        }
        if (sel?.kind === "clip" && sel.id === c.id) {
          // Zoomed out, only some diamonds (never overlapping); the one dragged and the one at the playhead always show.
          const times = keyframeTimes(c).filter((kt) => kt >= 0 && kt <= len);
          const half = 0.5 / p.format.fps;
          const pinned = [this.env.time() - c.start, ...(this.drag?.kind === "kf" && this.drag.clipId === c.id ? [this.drag.from, this.drag.cur] : [])];
          const pins = times.filter((kt) => pinned.some((x) => Math.abs(x - kt) <= half));
          for (const k of shownKeyframes(times, this.pps, KF_MIN_PX, pins)) {
            const d = div(`tl-kf${k.hidden ? " more" : ""}`);
            d.style.left = `${k.t * this.pps}px`;
            d.dataset.kf = String(c.start + k.t);
            d.dataset.kfClip = c.id;
            d.title = t("timeline.kfTip", { time: fmtRuler(c.start + k.t, 0.1) }) + (k.hidden ? `\n${tn("timeline.kfHidden", k.hidden)}` : "");
            b.appendChild(d);
          }
        }
        lane.appendChild(b);
      }
      for (const box of this.transitionBoxes(p, track.id)) lane.appendChild(box);
      out.push(lane);
    }
    return out;
  }

  /**
   * Over the sound wave: the gain line (volume keyframes × the clip's audio
   * fades) and the two fade handles on its top corners (drag to resize).
   */
  private duckMemo: { tl: unknown; speech: unknown; plan: Map<string, ClipDuck> } | null = null;
  /** Automatic ducking curves (the same ones the preview and the export use). */
  private duckPlan(): Map<string, ClipDuck> {
    const tl = this.env.timeline();
    const speech = this.store.snapshot?.speech;
    if (!tl) return new Map();
    if (this.duckMemo?.tl !== tl || this.duckMemo.speech !== speech) this.duckMemo = { tl, speech, plan: duckPlan(tl.clips, speech) };
    return this.duckMemo.plan;
  }

  private soundOverlay(c: Clip, len: number, waveH: number): HTMLElement[] {
    const w = Math.max(1, len * this.pps);
    const fin = Math.min(c.audio.fadeIn ?? 0, len);
    const fout = Math.min(c.audio.fadeOut ?? 0, len);
    const duck = ducking(c) ? this.duckPlan().get(c.id) : undefined;
    // Gain at local time t, drawn so that 100% sits at 30% from the top of the wave and 200% at the top.
    const level = (tt: number) => {
      const v = volumeAt(c, tt) * (duck ? duckGainAt(duck.spans, c.start + tt, duck.settings) : 1);
      const fade = Math.min(1, fin > 0 ? tt / fin : 1, fout > 0 ? (len - tt) / fout : 1);
      return Math.max(0, v * Math.max(0, fade));
    };
    const y = (g: number) => Math.max(1, Math.min(waveH - 1, waveH * (1 - Math.min(2, g) * 0.35)));
    const pts: string[] = [];
    const steps = Math.min(400, Math.max(8, Math.round(w / 4)));
    for (let i = 0; i <= steps; i++) {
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
        const from = Math.max(0, a - duck.settings.lead - c.start);
        const to = Math.min(len, b + duck.settings.release - c.start);
        if (to <= from) continue;
        const z = div("tl-duck-zone");
        z.style.left = `${from * this.pps}px`;
        z.style.width = `${(to - from) * this.pps}px`;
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

  /** Boxes for the transitions of a track: across the cut for dissolves, inside the clip for fades. */
  private transitionBoxes(p: Project, trackId: string): HTMLElement[] {
    const tl = this.env.timeline();
    const sel = this.store.selection;
    const out: HTMLElement[] = [];
    const box = (clipId: string, side: Side, from: number, to: number, dissolve: boolean, dur: number) => {
      const b = div(`tl-trans${dissolve ? " cross" : side === "in" ? " fade-in" : " fade-out"}${sel?.kind === "transition" && sel.clipId === clipId && sel.side === side ? " sel" : ""}`);
      b.dataset.trans = `${clipId}:${side}`;
      place(b, from, to, this.pps);
      b.title = t("timeline.transTip", { name: dissolve ? t("timeline.crossDissolve") : side === "in" ? t("timeline.dissolveIn") : t("timeline.dissolveOut"), dur: dur.toFixed(2) });
      const mark = div("label tl-trans-ico");
      mark.append(inlineIcon(dissolve ? "dissolve" : side === "in" ? "fadeIn" : "fadeOut", 12));
      b.append(div("tl-edge l"), mark, div("tl-edge r"));
      out.push(b);
    };
    const clips = p.clips.filter((c) => c.track === trackId);
    const ids = new Set(clips.map((c) => c.id));
    const crossFrom = new Set<string>();
    const crossTo = new Set<string>();
    for (const d of tl?.dissolves ?? []) {
      if (!ids.has(d.to)) continue;
      const tin = p.clips.find((c) => c.id === d.to)?.transitionIn;
      const owner = tin && tin.cross !== false ? { id: d.to, side: "in" as Side } : { id: d.from, side: "out" as Side };
      box(owner.id, owner.side, d.cut - d.before, d.cut + d.after, true, d.before + d.after);
      crossFrom.add(d.from);
      crossTo.add(d.to);
    }
    for (const c of clips) {
      let len: number;
      try {
        len = lengthOf(c, this.store.media, p.assets);
      } catch {
        continue;
      }
      if (c.transitionIn && !crossTo.has(c.id)) {
        const d = Math.min(c.transitionIn.duration, len);
        box(c.id, "in", c.start, c.start + d, false, d);
      }
      if (c.transitionOut && !crossFrom.has(c.id)) {
        const d = Math.min(c.transitionOut.duration, len);
        box(c.id, "out", c.start + len - d, c.start + len, false, d);
      }
    }
    return out;
  }

  /**
   * Where a file is dropped to get a track of its own. It sits above the tracks because that is
   * where the new track is made (on top of the others): at the bottom, a video dropped "under"
   * everything came out covering everything.
   */
  private dropLane(): HTMLElement {
    const d = div("tl-lane tl-drop");
    d.dataset.lane = "new";
    d.textContent = t("timeline.dropNew");
    return d;
  }

  private headRows(p: Project): HTMLElement[] {
    const rows: HTMLElement[] = [div("tl-head tl-head-ruler")];
    if (this.env.stretches?.().length) {
      const head = div("tl-head tl-head-stretches");
      const name = text(t("journey.stretches"));
      name.className = "name";
      head.append(inlineIcon("wand", 12), name);
      rows.push(head);
    }
    const subs = div("tl-head");
    const subsName = text(t("timeline.captions"));
    subsName.className = "name";
    subs.append(
      subsName,
      iconBtn(p.subtitles.hidden ? "eyeOff" : "eye", p.subtitles.hidden ? t("timeline.showCaptions") : t("timeline.hideCaptions"), () => {
        const next = structuredClone(this.store.project);
        next.subtitles.hidden = !next.subtitles.hidden;
        this.store.apply(next);
      }, p.subtitles.hidden),
    );
    subs.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      this.store.select({ kind: "subtitles" });
    };
    rows.push(subs);
    // The row of the "new track" lane: above the tracks, where a new track is made.
    rows.push(div("tl-head tl-head-drop"));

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
      const n = p.clips.filter((c) => c.track === tt.id).length;
      h.append(
        name,
        iconBtn(tt.hidden ? "eyeOff" : "eye", tt.hidden ? t("timeline.showTrack") : t("timeline.hideTrack"), () => this.store.apply(updateTrack(this.store.project, tt.id, { hidden: !tt.hidden })), tt.hidden),
        iconBtn(tt.muted ? "mute" : "volume", tt.muted ? t("timeline.unmuteTrack") : t("timeline.muteTrack"), () => this.store.apply(updateTrack(this.store.project, tt.id, { muted: !tt.muted })), tt.muted),
        iconBtn(tt.locked ? "lock" : "unlock", tt.locked ? t("timeline.unlock") : t("timeline.lock"), () => this.store.apply(updateTrack(this.store.project, tt.id, { locked: !tt.locked })), tt.locked),
        iconBtn("up", t("timeline.up"), () => this.store.apply(moveTrack(this.store.project, tt.id, 1)), false, i === p.tracks.length - 1),
        iconBtn("down", t("timeline.down"), () => this.store.apply(moveTrack(this.store.project, tt.id, -1)), false, i === 0),
        iconBtn("close", t("timeline.deleteTrack"), () => {
          if (n && !confirm(t("timeline.deleteTrackConfirm", { name: tt.name ?? tt.id, clips: tn("timeline.clips", n) }))) return;
          this.store.apply(removeTrack(this.store.project, tt.id));
        }),
      );
      rows.push(h);
    }
    return rows;
  }

  // ------------------------------------------------------------ interaction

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
    const target = e.target as HTMLElement;
    const ear = target.closest<HTMLElement>("[data-ear]");
    const edge = ear ? null : target.closest<HTMLElement>("[data-mark]");
    if (ear || edge) {
      if (ear) this.env.pause(); // the playhead is the anchor: it stands still
      const side = (ear ? ear.dataset.ear : edge!.dataset.mark) as "in" | "out";
      const anchor = this.env.time();
      // The places an edge snaps to, worked out once for the whole drag.
      const points = snapPoints(this.store.project, this.store.media, { playhead: edge ? anchor : undefined });
      (ear ?? edge)!.classList.add("on");
      this.drag = { kind: "mark", side, from: ear ? "ear" : "edge", anchor, before: this.env.marks(), x0: e.clientX, moved: false, points };
      this.content.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (this.tool === "select" && !e.altKey && this.doubleClick(e, target)) {
      e.preventDefault();
      return;
    }
    const kfEl = target.closest<HTMLElement>("[data-kf]");
    if (kfEl) {
      // A click goes to the keyframe; dragging moves it (every property keyed at that time).
      const at = Number(kfEl.dataset.kf);
      this.env.seek(at);
      const c = this.store.project.clips.find((x) => x.id === kfEl.dataset.kfClip);
      if (c) {
        const p0 = this.store.project;
        this.drag = { kind: "kf", clipId: c.id, from: at - c.start, start: c.start, len: lengthOf(c, this.store.media, p0.assets), base: p0, x0: e.clientX, cur: at - c.start };
        this.content.setPointerCapture(e.pointerId);
      }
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
    const subIndex = subEl ? Number(subEl.dataset.sub) : -1;
    const linkedTo = subEl ? p.subtitles.items[subIndex]?.clip : undefined;
    if ((clipEl && this.groupClips.has(clipEl.dataset.clip!)) || (subEl && (this.groupSubs.has(subIndex) || (!!linkedTo && this.groupClips.has(linkedTo))))) {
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
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-kf],[data-clip],[data-sub]");
      if (el?.dataset.kf) this.content.style.cursor = "ew-resize";
      else if (el) {
        const r = el.getBoundingClientRect();
        this.content.style.cursor = e.clientX - r.left <= EDGE_PX || r.right - e.clientX <= EDGE_PX ? "ew-resize" : "grab";
      } else this.content.style.cursor = "";
      return;
    }
    // No button held: the release was missed, so the mouse is only passing over.
    if (e.buttons === 0) {
      this.onPointerUp();
      return;
    }
    if (d.kind === "mark") {
      if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
      d.moved = true;
      this.autoScroll(e.clientX);
      const fps = this.store.project.format.fps;
      const at = this.timeAt(e.clientX);
      const s = this.magnet && !e.altKey ? snapTo(at, d.points, SNAP_PX / this.pps) : { t: at, snapped: null };
      // An ear starts a new range (the old one is gone while it is pulled); a bracket moves its own mark.
      this.markDraft = d.from === "ear" ? (earRange(d.side, d.anchor, s.t, fps, this.duration()) ?? {}) : moveMark(d.before, d.side, s.t, fps, this.duration());
      this.showGuide(s.snapped);
      this.drawMarks();
      this.showMarkTip(d.side);
      return;
    }
    if (d.kind === "scrub") {
      this.env.seek(this.timeAt(e.clientX));
      return;
    }
    if (d.kind === "kf") {
      if (Math.abs(e.clientX - d.x0) < 3) return;
      const fps = d.base.format.fps;
      const at = Math.min(Math.max(d.start, Math.round(this.timeAt(e.clientX) * fps) / fps), d.start + d.len);
      d.cur = at - d.start; // drawn while dragged, however many diamonds are hidden around it
      this.store.transient(moveKeyframesAt(d.base, d.clipId, d.from, at - d.start, d.len));
      this.env.seek(at);
      this.showGuide(at);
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
    const pts = useSnap
      ? snapPoints(d.base, this.store.media, {
          playhead: this.env.time(),
          ignoreClip: d.kind === "clip" ? d.id : undefined,
          ignoreSubtitle: d.kind === "sub" ? d.index : undefined,
        })
      : [];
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
    if (d?.kind === "mark") {
      const draft = this.markDraft;
      this.endMarkDrag();
      if (!d.moved) {
        // A click: the ear marks at the playhead (as I / O do); a bracket takes the playhead to its mark.
        if (d.from === "ear") this.env.setMarks(markAt(d.before, d.side, d.anchor));
        else this.env.seek(d.before[d.side]!);
      } else if (draft && (draft.in !== undefined || draft.out !== undefined)) this.env.setMarks(draft);
      else this.drawMarks(); // pulled the wrong way or back to nothing: the old range is back
      return; // never store.commit(): marks are not an undo step
    }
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
        this.scroll.scrollLeft += dx;
      }
      return;
    }
    e.preventDefault();
    const r = this.scroll.getBoundingClientRect();
    this.zoom(e.deltaY < 0 ? 1.25 : 1 / 1.25, e.clientX - r.left);
  }


  // ------------------------------------------------------------ active track & rename

  /** The selected clip's track becomes the active one when the selection changes. */
  private updateActiveTrack(p: Project): void {
    const s = this.store.selection;
    const c = s?.kind === "clip" ? p.clips.find((c) => c.id === s.id) : undefined;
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
      const W = Math.max(1, this.zbTrack.clientWidth);
      const handle = (e.target as HTMLElement).dataset.zb as "l" | "r" | undefined;
      let t0 = start;
      let t1 = Math.min(end, span);
      if (!handle && !(e.target as HTMLElement).closest(".tl-zb-thumb")) {
        // Click on the empty bar: center the view there, then keep dragging.
        const len = t1 - t0;
        const at = ((e.clientX - this.zbTrack.getBoundingClientRect().left) / W) * span;
        t0 = Math.min(Math.max(0, at - len / 2), Math.max(0, span - len));
        t1 = t0 + len;
        this.scroll.scrollLeft = t0 * this.pps;
      }
      this.barDrag = { mode: handle ?? "move", x0: e.clientX, t0, t1, span };
      this.zbTrack.setPointerCapture(e.pointerId);
      this.zoombar.classList.add("dragging");
    });
    this.zbTrack.addEventListener("pointermove", (e) => {
      const d = this.barDrag;
      if (!d) return;
      const W = Math.max(1, this.zbTrack.clientWidth);
      const dt = ((e.clientX - d.x0) / W) * d.span;
      const cw = Math.max(1, this.scroll.clientWidth);
      const minLen = cw / 2000;
      const maxLen = cw / 2;
      if (d.mode === "move") {
        const len = d.t1 - d.t0;
        const t0 = Math.min(Math.max(0, d.t0 + dt), Math.max(0, d.span - len));
        this.scroll.scrollLeft = t0 * this.pps;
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
    const cw = Math.max(1, this.scroll.clientWidth);
    const fitSpan = (this.duration() * cw) / Math.max(1, cw - 24);
    return Math.max(fitSpan, this.visibleRange().end, 0.1);
  }

  private updateZoomBar(): void {
    if (!this.pps) return;
    const W = this.zbTrack.clientWidth;
    const span = this.barSpan();
    const { start, end } = this.visibleRange();
    const e = Math.min(end, span);
    const left = (start / span) * W;
    const width = Math.max(28, ((e - start) / span) * W);
    this.zbThumb.style.left = `${Math.min(left, Math.max(0, W - width))}px`;
    this.zbThumb.style.width = `${width}px`;
    this.zbThumb.dataset.start = start.toFixed(3);
    this.zbThumb.dataset.end = e.toFixed(3);
  }

  // ------------------------------------------------------------ dissolve drag & drop

  /** The Dissolve toolbar chip: click = Ctrl+D, drag = drop on a clip edge. */
  /** The one eye-catching button of the toolbar: green, a wand and its name (the card opens in the assistant). */
  /** "Edit with AI" (docs/AI-JOURNEY.md 8.1): opens the journey; a dot while a draft is kept, a spinner while it builds. */
  private autoEditButton(): HTMLButtonElement {
    const b = iconButton("wand", t("journey.openTip"), () => this.env.autoEdit?.(), { cls: "tb-i ae-btn", label: t("journey.title"), data: { act: "auto-edit" } });
    const label = document.createElement("span");
    label.className = "ae-btn-label";
    label.textContent = t("journey.title");
    b.append(label);
    this.aeBtn = b;
    this.paintJourneyButton();
    return b;
  }
  private aeBtn: HTMLButtonElement | null = null;

  /** The button's state (8.1), painted again when the journey's draft changes. */
  paintJourneyButton(): void {
    const b = this.aeBtn;
    if (!b) return;
    const st = this.env.journeyState?.() ?? null;
    b.classList.toggle("has-draft", st === "draft");
    b.classList.toggle("building", st === "building");
    const tip = st === "draft" ? t("journey.openTip.draft") : st === "building" ? t("journey.openTip.building") : t("journey.openTip");
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  }

  /** "Create animation", next to auto edit: the same look (both open a job of their own in the assistant). */
  private newAnimationButton(): HTMLButtonElement {
    const b = iconButton("motion", t("animGuide.openTip"), () => this.env.newAnimation?.(), { cls: "tb-i ae-btn anim-btn", label: t("animGuide.create"), data: { act: "new-animation" } });
    const label = document.createElement("span");
    label.className = "ae-btn-label";
    label.textContent = t("animGuide.create");
    b.append(label);
    return b;
  }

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
    const r = this.scroll.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
    const p = this.store.project;
    const lane = this.laneAt(clientY);
    const track = p.tracks.find((tt) => tt.id === lane);
    if (!track || track.locked) return null;
    const tt = this.timeAt(clientX);
    for (const c of [...p.clips].reverse()) {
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
    const lane = this.content.querySelector<HTMLElement>(`[data-lane="${CSS.escape(tt.track)}"]`);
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
    // The same place the dragged clip was drawn at (both its edges snap).
    const g = this.ghostFor(assetId);
    const at = this.dropPlace(e.clientX, e.clientY, g.len, g.points, e.altKey);
    this.hideGhost();
    let p = this.store.project;
    let lane = at.lane;
    if (lane === "new") {
      const r = addTrack(p);
      p = r.project;
      lane = r.trackId;
    }
    const { project, clipId } = addClip(p, this.store.media, { assetId, trackId: lane, start: at.start });
    if (this.store.apply(project)) this.store.select({ kind: "clip", id: clipId });
  }

  /**
   * Where a dragged library file lands: the track under the pointer ("new" on its own lane above
   * the tracks, over the captions or under the last track) and the start under the pointer, snapped by
   * whichever of its two edges is nearer a snap point (Alt: no snapping).
   * The first file of an empty timeline starts at 0: the empty lanes are one second
   * wide, and a start under the pointer left a fraction of a second of black before it.
   */
  private dropPlace(clientX: number, clientY: number, len: number, points: number[], alt: boolean): { lane: string; start: number; snapped: number | null } {
    const raw = this.isEmpty() && !alt ? 0 : this.timeAt(clientX);
    let start = raw;
    let snapped: number | null = null;
    if (this.magnet && !alt) {
      const tol = SNAP_PX / this.pps;
      const a = snapTo(raw, points, tol).snapped;
      const b = len > 0 ? snapTo(raw + len, points, tol).snapped : null;
      if (a !== null && (b === null || Math.abs(a - raw) <= Math.abs(b - raw - len))) start = snapped = a;
      else if (b !== null && b - len >= 0) {
        start = b - len;
        snapped = b;
      }
    }
    const lane = this.laneAt(clientY);
    return { lane: !lane || lane === "subs" ? "new" : lane, start: Math.max(0, start), snapped };
  }

  /** The clip-to-be of a library file: its length (a photo's default, a video's whole file) and its look, made once per drag. */
  private ghostFor(assetId: string): NonNullable<TimelineView["ghost"]> {
    if (this.ghost?.assetId === assetId) return this.ghost;
    this.hideGhost();
    const p = this.store.project;
    const media = this.store.media;
    const asset = p.assets.find((a) => a.id === assetId);
    let len = DEFAULT_IMAGE_DURATION;
    try {
      // What the drop will make (addClip), on a copy: one copy per drag, not per move.
      let q = p;
      let track = q.tracks[0]?.id;
      if (!track) ({ project: q, trackId: track } = addTrack(q));
      const r = addClip(q, media, { assetId, trackId: track, start: 0 });
      len = lengthOf(r.project.clips.find((c) => c.id === r.clipId)!, media, r.project.assets);
    } catch {
      /* not read yet: the default length */
    }
    if (!(len > 0) || !Number.isFinite(len)) len = DEFAULT_IMAGE_DURATION;
    const m = media[assetId];
    const kind = isAnimationAsset(asset) ? "hyperframes" : (m?.kind ?? asset?.type ?? "video");
    const el = div(`tl-clip tl-${kind} tl-ghost`);
    el.dataset.ghost = assetId;
    if (m?.hasAudio && kind !== "image") {
      const waveH = Math.round((this.laneH - 6) * (this.laneH > 40 ? 0.68 : 0.55));
      const wave = waveformElement(assetId, `${asset?.path}|${m.duration}|${m.url}`, 0, len, len * this.pps, waveH, 1, () => {
        // The wave arrived during the drag: made again at the next move.
        if (this.ghost?.assetId === assetId) this.hideGhost();
      });
      if (wave) el.appendChild(wave);
    }
    el.append(text(asset?.name ?? assetId));
    const points = snapPoints(p, media, { playhead: this.env.time() });
    return (this.ghost = { assetId, len, points, el, x: NaN, y: NaN, sl: NaN, alt: false });
  }

  /** Draws the dragged library file as the clip it will be, where it will land (amber when it covers another clip). */
  private showGhost(e: DragEvent): void {
    const id = draggedMedia();
    if (!id || !e.dataTransfer?.types.includes("application/x-chris-asset")) return;
    this.autoScroll(e.clientX);
    const g = this.ghostFor(id);
    // Chrome repeats dragover while the pointer rests: nothing to redo then.
    if (g.x === e.clientX && g.y === e.clientY && g.sl === this.scroll.scrollLeft && g.alt === e.altKey && g.el.isConnected) return;
    g.x = e.clientX;
    g.y = e.clientY;
    g.sl = this.scroll.scrollLeft;
    g.alt = e.altKey;
    const at = this.dropPlace(e.clientX, e.clientY, g.len, g.points, e.altKey);
    const lane = this.content.querySelector<HTMLElement>(`[data-lane="${CSS.escape(at.lane)}"]`);
    if (!lane) return this.hideGhost();
    const end = at.start + g.len;
    place(g.el, at.start, end, this.pps);
    const p = this.store.project;
    const over =
      at.lane !== "new" &&
      p.clips.some((c) => {
        if (c.track !== at.lane || c.start >= end - 1e-6) return false;
        try {
          return c.start + lengthOf(c, this.store.media, p.assets) > at.start + 1e-6;
        } catch {
          return false;
        }
      });
    g.el.classList.toggle("over", over);
    if (g.el.parentElement !== lane) lane.appendChild(g.el);
    this.showGuide(at.snapped);
  }

  private hideGhost(): void {
    if (!this.ghost) return;
    this.ghost.el.remove();
    this.ghost = null;
    this.showGuide(null);
  }

  /** Dragging a file near the left or right end of the lanes scrolls them. */
  private autoScroll(clientX: number): void {
    const r = this.scroll.getBoundingClientRect();
    const zone = 40;
    if (clientX > r.right - zone) this.scroll.scrollLeft += Math.ceil((clientX - (r.right - zone)) / 2);
    else if (clientX < r.left + zone && this.scroll.scrollLeft > 0) this.scroll.scrollLeft -= Math.ceil((r.left + zone - clientX) / 2);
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
