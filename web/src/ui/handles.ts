/**
 * Direct manipulation on the preview:
 *  - click a clip on screen to select it (topmost visible clip under the pointer)
 *  - drag to move (snaps to the frame center; Shift locks the axis)
 *  - drag a corner to zoom (uniform), drag the top knob to rotate (Shift: 15° steps)
 *  - drag a subtitle to move ALL subtitles (or just this one if it has its own position)
 *  - drag a corner of the selected subtitle to change the text size, a side its width (px, live)
 *  - double click a subtitle to edit its text in place
 *  - eyedropper mode: the next click picks the source color of the selected clip
 *  - crop mode (double click a clip, or Crop in the inspector), as in Canva: the
 *    whole picture shows faintly, the edge and corner handles crop, dragging
 *    the picture moves it under the crop; Enter or a click outside ends, Esc cancels
 *
 * Nothing here runs by itself. The boxes are redrawn when the engine composes
 * a frame (the project, the time or the display size changed), when the
 * selection changes and, while a subtitle is selected, when its node changes.
 * A drag makes one edit per animation frame, from the newest pointer position
 * (the release always applies the exact last one), and each edit copies only
 * what it changes (src/core/edit.ts), never the project.
 */
import { cropAt, transformAt } from "../../../src/core/animation.js";
import { cropOf, uncroppedPlacement, type ClipPlacement, type CropRect } from "../../../src/core/layout.js";
import { clipIndex, setPropAt, setPropsAt, updateSubtitle } from "../../../src/core/edit.js";
import type { Project } from "../../../src/schema/project.js";
import type { PreviewEngine } from "../engine/engine.js";
import type { EditorStore } from "../state/store.js";

const SNAP_SCREEN_PX = 8;

type Drag =
  | { kind: "move"; id: string; base: Project; px0: number; py0: number; x0: number; y0: number }
  | { kind: "scale"; id: string; base: Project; cx: number; cy: number; d0: number; s0: number }
  | { kind: "rotate"; id: string; base: Project; cx: number; cy: number; a0: number; r0: number }
  | { kind: "sub"; index: number; base: Project; px0: number; py0: number; x0: number; y0: number; own: boolean }
  | { kind: "subSize"; base: Project; cx: number; cy: number; d0: number; s0: number }
  | { kind: "subWidth"; base: Project; cx: number }
  | { kind: "cropEdge"; id: string; base: Project; edges: string; full: ClipPlacement; crop: CropRect }
  | { kind: "cropPan"; id: string; base: Project; px0: number; py0: number; full: ClipPlacement; crop: CropRect; x0: number; y0: number };

const NO_CROP: CropRect = { left: 0, top: 0, right: 0, bottom: 0 };

/** What a drag step reads from its pointer event. */
interface Pointer {
  x: number;
  y: number;
  shift: boolean;
  alt: boolean;
}

/** The project with other values in the look of the captions; everything else is shared. */
function withStyle(p: Project, patch: Partial<Project["subtitles"]["style"]>): Project {
  return { ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, ...patch } } };
}

export class PreviewHandles {
  private layer = document.createElement("div");
  private box = document.createElement("div");
  private subBox = document.createElement("div");
  private subSize = document.createElement("div");
  private guideV = document.createElement("div");
  private guideH = document.createElement("div");
  private drag: Drag | null = null;
  private picking: ((hex: string) => void) | null = null;
  private editor: HTMLTextAreaElement | null = null;
  private cropBox = document.createElement("div");
  private cropFull = document.createElement("div");
  private cropping: { id: string; entry: Project } | null = null;
  /** A redraw of the boxes is asked for the next animation frame. */
  private raf = 0;
  /** The newest pointer position of the drag not applied yet, and the frame that will apply it. */
  private pending: Pointer | null = null;
  private moveRaf = 0;
  /** Where the overlay is on screen, read once when a drag starts (reading it per move would force a layout each time). */
  private dragRect: DOMRect | null = null;
  /** While a subtitle is selected: tells when its node on screen changes (the composition loads, another phrase shows). */
  private watcher: MutationObserver;
  private watching = false;
  /** The nodes of the selected subtitle, kept while the watcher sees no node come or go. */
  private subNodes: { index: number; nodes: HTMLElement[] } | null = null;

  constructor(
    private readonly overlay: HTMLElement,
    private readonly engine: PreviewEngine,
    private readonly store: EditorStore,
  ) {
    this.layer.className = "handles";
    this.box.className = "sel-box";
    this.box.innerHTML = `<i data-h="scale" class="h tl"></i><i data-h="scale" class="h tr"></i><i data-h="scale" class="h bl"></i><i data-h="scale" class="h br"></i><i data-h="rotate" class="h rot"></i>`;
    this.subBox.className = "sub-box";
    this.subBox.innerHTML = ["tl", "tr", "bl", "br"].map((c) => `<i data-sh="size" class="sh ${c}"></i>`).join("") + ["l", "r"].map((c) => `<i data-sh="width" class="sh ${c}"></i>`).join("");
    this.subSize.className = "sub-size";
    this.guideV.className = "guide v";
    this.guideH.className = "guide h";
    this.cropBox.className = "crop-box";
    this.cropBox.innerHTML = ["tl", "t", "tr", "r", "br", "b", "bl", "l"].map((c) => `<i data-c="${c}" class="ch ${c}"></i>`).join("");
    this.cropFull.className = "crop-full";
    this.layer.append(this.cropFull, this.box, this.cropBox, this.subBox, this.subSize, this.guideV, this.guideH);
    overlay.appendChild(this.layer);

    this.layer.addEventListener("pointerdown", (e) => this.down(e));
    this.layer.addEventListener("pointermove", (e) => this.move(e));
    this.layer.addEventListener("pointerup", () => this.up());
    this.layer.addEventListener("pointercancel", () => this.up());
    this.layer.addEventListener("dblclick", (e) => {
      if (this.cropping) return this.endCrop(true);
      const i = this.subtitleAt(e.clientX, e.clientY);
      if (i !== null) return this.editSubtitleInline(i);
      const f = this.toFrame(e.clientX, e.clientY);
      const id = this.clipAt(f.x, f.y);
      if (id) this.startCrop(id);
    });
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.cropping || (e.key !== "Enter" && e.key !== "Escape")) return;
        if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
        e.preventDefault();
        e.stopPropagation();
        this.endCrop(e.key === "Enter");
      },
      true,
    );
    this.watcher = new MutationObserver((list) => {
      if (this.foreign(list)) this.refresh();
    });
    // The engine composed a frame: the project, the time or the size changed.
    engine.on("frame", () => this.draw());
    store.on((reason) => {
      if (reason === "selection" || reason === "view") this.refresh();
    });
    document.fonts?.addEventListener?.("loadingdone", () => this.refresh());
    this.refresh();
  }

  /** Redraws the boxes on the next animation frame. */
  private refresh(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  /** True when the changes seen are not this layer's own boxes; forgets the subtitle's nodes when nodes came or went. */
  private foreign(list: MutationRecord[]): boolean {
    let any = false;
    for (const m of list) {
      if (this.layer.contains(m.target)) continue;
      any = true;
      if (m.type === "childList" || m.attributeName === "data-index") this.subNodes = null;
    }
    return any;
  }

  /** Eyedropper: the next click on the preview reports the color under it (selected clip's source). */
  pickColor(cb: (hex: string) => void): void {
    this.picking = cb;
    this.layer.classList.add("picking");
  }

  cancelPick(): void {
    this.picking = null;
    this.layer.classList.remove("picking");
  }

  // ------------------------------------------------------------ crop mode

  get croppingId(): string | null {
    return this.cropping?.id ?? null;
  }

  /** Crop mode on a clip: its whole picture shows faintly, with crop handles. */
  startCrop(id: string): void {
    if (this.cropping?.id === id) return;
    if (this.cropping) this.endCrop(true);
    this.engine.pause();
    this.store.select({ kind: "clip", id });
    this.cropping = { id, entry: this.store.project };
    this.engine.cropGhost = id;
    this.layer.classList.add("cropping");
    this.refresh();
  }

  /** Leaves crop mode, keeping the changes or (Esc) going back to how the clip was. */
  endCrop(keep: boolean): void {
    const c = this.cropping;
    if (!c) return;
    this.cropping = null;
    this.engine.cropGhost = null;
    this.layer.classList.remove("cropping");
    if (!keep && this.store.project !== c.entry) this.store.apply(c.entry);
    this.refresh();
  }

  /** The crop at the playhead and the whole picture's placement, for the clip being cropped. */
  private cropState(id: string): { crop: CropRect; full: ClipPlacement; x: number; y: number } | null {
    const hit = this.engine.clipsAtNow().find((c) => c.clip.clip.id === id);
    if (!hit) return null;
    const clip = hit.clip.clip;
    const local = this.engine.time - clip.start;
    const crop = cropOf(cropAt(clip, local)) ?? NO_CROP;
    const tr = transformAt(clip, local);
    return { crop, full: uncroppedPlacement(hit.placement, crop), x: tr.x ?? this.frameW() / 2, y: tr.y ?? this.frameH() / 2 };
  }

  /** Point (frame px) in the coordinates of a placement: u, v from 0 to 1 across it (may fall outside). */
  private uv(p: ClipPlacement, fx: number, fy: number): { u: number; v: number } {
    const a = (-p.rotation * Math.PI) / 180;
    const dx = fx - p.cx;
    const dy = fy - p.cy;
    return { u: (dx * Math.cos(a) - dy * Math.sin(a)) / p.width + 0.5, v: (dx * Math.sin(a) + dy * Math.cos(a)) / p.height + 0.5 };
  }

  /** One edit for the whole step: the four edges and, when the picture moved under the crop, its position. */
  private setCrop(base: Project, id: string, cr: CropRect, pos?: { x: number; y: number }): Project {
    const r = (v: number) => Math.round(v * 10000) / 10000;
    return setPropsAt(
      base,
      id,
      {
        ...(pos ? { x: Math.round(pos.x * 10) / 10, y: Math.round(pos.y * 10) / 10 } : {}),
        cropLeft: r(cr.left),
        cropTop: r(cr.top),
        cropRight: r(cr.right),
        cropBottom: r(cr.bottom),
      },
      this.localTime(base, id),
    );
  }

  // ------------------------------------------------------------ geometry

  private toFrame(clientX: number, clientY: number, r: DOMRect = this.overlay.getBoundingClientRect()): { x: number; y: number } {
    const k = this.engine.displayScale;
    return { x: (clientX - r.left) / k, y: (clientY - r.top) / k };
  }

  /** Point (frame px) in clip-local normalized coords, or null if outside. */
  private local(id: string, fx: number, fy: number): { u: number; v: number } | null {
    const hit = this.engine.clipsAtNow().find((c) => c.clip.clip.id === id);
    if (!hit) return null;
    const p = hit.placement;
    const a = (-p.rotation * Math.PI) / 180;
    const dx = fx - p.cx;
    const dy = fy - p.cy;
    const lx = dx * Math.cos(a) - dy * Math.sin(a);
    const ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) > p.width / 2 || Math.abs(ly) > p.height / 2) return null;
    return { u: lx / p.width + 0.5, v: ly / p.height + 0.5 };
  }

  private clipAt(fx: number, fy: number): string | null {
    for (const c of this.engine.clipsAtNow()) {
      const track = this.store.project.tracks.find((t) => t.id === c.clip.clip.track);
      if (track?.locked) continue;
      if (this.local(c.clip.clip.id, fx, fy)) return c.clip.clip.id;
    }
    return null;
  }

  /** The node of a subtitle on screen (an animated subtitle has one per phrase: the one showing). */
  private subtitleNode(index: number): HTMLElement | null {
    let all = this.subNodes?.index === index ? this.subNodes.nodes : null;
    if (!all) {
      all = [...this.overlay.querySelectorAll<HTMLElement>(`.subtitle[data-index="${index}"]`)];
      // Only kept while the watcher would say that nodes came or went.
      this.subNodes = this.watching ? { index, nodes: all } : null;
    }
    return all.find((n) => n.style.visibility !== "hidden") ?? all[0] ?? null;
  }

  /** The box of a subtitle's text (an animated phrase's block is as wide as the caption area). */
  private subtitleRect(node: HTMLElement): DOMRect {
    return (node.querySelector<HTMLElement>(".line") ?? node).getBoundingClientRect();
  }

  private subtitleAt(clientX: number, clientY: number): number | null {
    for (const n of this.overlay.querySelectorAll<HTMLElement>(".subtitle")) {
      if (n.style.visibility === "hidden") continue;
      const r = this.subtitleRect(n);
      if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 4 && clientY <= r.bottom + 4) return Number(n.dataset.index);
    }
    return null;
  }

  // ------------------------------------------------------------ pointer

  private down(e: PointerEvent): void {
    if (e.button !== 0 || this.editor) return;
    // Whatever this press starts (a drag, crop mode ending) shows on the next frame.
    this.refresh();
    this.dragRect = this.overlay.getBoundingClientRect();
    const f = this.toFrame(e.clientX, e.clientY, this.dragRect);
    const sel = this.store.selection;
    const p = this.store.project;

    if (this.picking) {
      const id = sel?.kind === "clip" ? sel.id : this.clipAt(f.x, f.y);
      const uv = id ? this.local(id, f.x, f.y) : null;
      const hex = id && uv ? this.engine.sampleSource(id, uv.u, uv.v) : null;
      const cb = this.picking;
      this.cancelPick();
      if (hex) cb(hex);
      return;
    }

    if (this.cropping) {
      const id = this.cropping.id;
      const st = this.cropState(id);
      const edges = (e.target as HTMLElement).dataset.c;
      const { u, v } = st ? this.uv(st.full, f.x, f.y) : { u: -1, v: -1 };
      if (!st || (!edges && (u < 0 || u > 1 || v < 0 || v > 1))) {
        // A click outside the picture ends crop mode.
        this.endCrop(true);
        return;
      }
      this.drag = edges
        ? { kind: "cropEdge", id, base: p, edges, full: st.full, crop: st.crop }
        : { kind: "cropPan", id, base: p, px0: f.x, py0: f.y, full: st.full, crop: st.crop, x0: st.x, y0: st.y };
      this.layer.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    const subHandle = (e.target as HTMLElement).dataset.sh;
    const subNode = sel?.kind === "subtitle" ? this.overlay.querySelector<HTMLElement>(`.subtitle[data-index="${sel.index}"]`) : null;
    if (subHandle && subNode) {
      // The caption's look (every caption): size from the corners, width from the sides.
      const r = subNode.getBoundingClientRect();
      const c = this.toFrame(r.left + r.width / 2, r.top + r.height / 2);
      this.drag =
        subHandle === "size"
          ? { kind: "subSize", base: p, cx: c.x, cy: c.y, d0: Math.max(4, Math.hypot(f.x - c.x, f.y - c.y)), s0: p.subtitles.style.fontSize }
          : { kind: "subWidth", base: p, cx: c.x };
      this.layer.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const handle = (e.target as HTMLElement).dataset.h;
    if (handle && sel?.kind === "clip") {
      const hit = this.engine.clipsAtNow().find((c) => c.clip.clip.id === sel.id);
      if (hit) {
        const { cx, cy } = hit.placement;
        const t = transformAt(hit.clip.clip, this.engine.time - hit.clip.clip.start);
        this.drag =
          handle === "scale"
            ? { kind: "scale", id: sel.id, base: p, cx, cy, d0: Math.hypot(f.x - cx, f.y - cy), s0: t.scale }
            : { kind: "rotate", id: sel.id, base: p, cx, cy, a0: Math.atan2(f.y - cy, f.x - cx), r0: t.rotation };
      }
    } else {
      const si = this.subtitleAt(e.clientX, e.clientY);
      if (si !== null) {
        this.store.select({ kind: "subtitle", index: si });
        const it = p.subtitles.items[si];
        const st = p.subtitles.style;
        const own = it.x !== undefined || it.y !== undefined;
        const W = this.frameW();
        const H = this.frameH();
        this.drag = {
          kind: "sub", index: si, base: p, px0: f.x, py0: f.y, own,
          x0: (own ? it.x : undefined) ?? st.x ?? W / 2,
          y0: (own ? it.y : undefined) ?? st.y ?? H * 0.8,
        };
      } else {
        // Prefer the selected clip when the pointer is inside it, else the topmost one.
        const id = sel?.kind === "clip" && this.local(sel.id, f.x, f.y) ? sel.id : this.clipAt(f.x, f.y);
        if (!id) {
          this.store.select(null);
          return;
        }
        this.store.select({ kind: "clip", id });
        const c = p.clips.find((c) => c.id === id)!;
        const t = transformAt(c, this.engine.time - c.start);
        this.drag = { kind: "move", id, base: p, px0: f.x, py0: f.y, x0: t.x ?? this.frameW() / 2, y0: t.y ?? this.frameH() / 2 };
      }
    }
    this.layer.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  private move(e: PointerEvent): void {
    if (!this.drag) {
      this.layer.style.cursor = this.picking ? "crosshair" : "";
      return;
    }
    this.pending = { x: e.clientX, y: e.clientY, shift: e.shiftKey, alt: e.altKey };
    // One edit per animation frame: the first move of a frame is applied at once,
    // the ones after it wait for the next frame, where only the newest counts.
    if (this.moveRaf) return;
    this.step();
    this.moveRaf = requestAnimationFrame(this.pump);
  }

  private pump = (): void => {
    this.moveRaf = 0;
    if (!this.pending || !this.drag) return;
    this.step();
    this.moveRaf = requestAnimationFrame(this.pump);
  };

  /** Applies the newest pointer position of the drag as one live edit. */
  private step(): void {
    const e = this.pending;
    const d = this.drag;
    this.pending = null;
    if (!e || !d) return;
    const f = this.toFrame(e.x, e.y, this.dragRect ?? undefined);
    const snap = SNAP_SCREEN_PX / this.engine.displayScale;
    const W = this.frameW();
    const H = this.frameH();
    let gv = false;
    let gh = false;

    if (d.kind === "cropEdge") {
      // The edges follow the pointer, over the whole picture (fixed while dragging).
      const { u, v } = this.uv(d.full, f.x, f.y);
      const cr = { ...d.crop };
      const m = 0.99;
      if (/l/.test(d.edges)) cr.left = Math.max(0, Math.min(m - cr.right, u));
      if (/r/.test(d.edges)) cr.right = Math.max(0, Math.min(m - cr.left, 1 - u));
      if (/t/.test(d.edges)) cr.top = Math.max(0, Math.min(m - cr.bottom, v));
      if (/b/.test(d.edges)) cr.bottom = Math.max(0, Math.min(m - cr.top, 1 - v));
      this.store.transient(this.setCrop(d.base, d.id, cr));
      return;
    }
    if (d.kind === "cropPan") {
      // The picture moves under the crop, which stays put; it stops where its edge meets the crop.
      const a = (-d.full.rotation * Math.PI) / 180;
      const dx = f.x - d.px0;
      const dy = f.y - d.py0;
      let du = (dx * Math.cos(a) - dy * Math.sin(a)) / d.full.width;
      let dv = (dx * Math.sin(a) + dy * Math.cos(a)) / d.full.height;
      du = Math.max(-d.crop.right, Math.min(d.crop.left, du));
      dv = Math.max(-d.crop.bottom, Math.min(d.crop.top, dv));
      const r = (d.full.rotation * Math.PI) / 180;
      const mx = du * d.full.width;
      const my = dv * d.full.height;
      const cr = { left: d.crop.left - du, right: d.crop.right + du, top: d.crop.top - dv, bottom: d.crop.bottom + dv };
      this.store.transient(this.setCrop(d.base, d.id, cr, { x: d.x0 + mx * Math.cos(r) - my * Math.sin(r), y: d.y0 + mx * Math.sin(r) + my * Math.cos(r) }));
      return;
    }

    if (d.kind === "subSize") {
      const fontSize = Math.max(8, Math.min(600, Math.round(d.s0 * (Math.hypot(f.x - d.cx, f.y - d.cy) / d.d0))));
      this.store.transient(withStyle(d.base, { fontSize }));
      this.subSize.textContent = `${fontSize} px`;
      return;
    }
    if (d.kind === "subWidth") {
      const maxWidth = Math.max(80, Math.min(W * 2, Math.round(Math.abs(f.x - d.cx) * 2)));
      this.store.transient(withStyle(d.base, { maxWidth }));
      this.subSize.textContent = `↔ ${maxWidth} px`;
      return;
    }
    if (d.kind === "move" || d.kind === "sub") {
      let dx = f.x - d.px0;
      let dy = f.y - d.py0;
      if (e.shift) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      let x = d.x0 + dx;
      let y = d.y0 + dy;
      if (!e.alt && Math.abs(x - W / 2) < snap) (x = W / 2), (gv = true);
      if (d.kind === "move" && !e.alt && Math.abs(y - H / 2) < snap) (y = H / 2), (gh = true);
      x = Math.round(x);
      y = Math.round(y);
      if (d.kind === "move") {
        this.store.transient(setPropsAt(d.base, d.id, { x, y }, this.localTime(d.base, d.id)));
      } else if (d.own) {
        this.store.transient(updateSubtitle(d.base, d.index, { x, y }));
      } else {
        this.store.transient(withStyle(d.base, { x, y }));
      }
    } else if (d.kind === "scale") {
      const dist = Math.hypot(f.x - d.cx, f.y - d.cy);
      const scale = Math.max(0.02, Math.round(d.s0 * (dist / Math.max(1, d.d0)) * 1000) / 1000);
      this.store.transient(setPropAt(d.base, d.id, "scale", this.localTime(d.base, d.id), scale));
    } else {
      let rot = d.r0 + ((Math.atan2(f.y - d.cy, f.x - d.cx) - d.a0) * 180) / Math.PI;
      rot = ((rot + 540) % 360) - 180;
      rot = e.shift ? Math.round(rot / 15) * 15 : Math.round(rot * 10) / 10;
      this.store.transient(setPropAt(d.base, d.id, "rotation", this.localTime(d.base, d.id), rot));
    }
    this.guideV.style.display = gv ? "block" : "none";
    this.guideH.style.display = gh ? "block" : "none";
  }

  /** The playhead in the clip's own time: where a drag writes (a keyframe when the property is animated, else the static value). */
  private localTime(p: Project, id: string): number {
    return this.engine.time - clipIndex(p.clips).get(id)!.start;
  }

  private up(): void {
    if (!this.drag) return;
    // The release applies the exact last position, whatever frame it came in.
    if (this.pending) this.step();
    cancelAnimationFrame(this.moveRaf);
    this.moveRaf = 0;
    this.drag = null;
    this.dragRect = null;
    this.guideV.style.display = this.guideH.style.display = "none";
    this.store.commit();
    this.refresh();
  }

  private frameW(): number {
    return this.engine.timeline?.width ?? 1080;
  }
  private frameH(): number {
    return this.engine.timeline?.height ?? 1920;
  }

  // ------------------------------------------------------------ drawing

  private draw(): void {
    const sel = this.store.selection;
    // Only a selected subtitle needs watching: a clip's box follows the project and the time alone.
    const watch = sel?.kind === "subtitle";
    if (watch !== this.watching) {
      this.watching = watch;
      this.subNodes = null;
      if (watch) this.watcher.observe(this.overlay, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-index"] });
      else this.watcher.disconnect();
    } else if (watch) this.foreign(this.watcher.takeRecords());
    const k = this.engine.displayScale;
    const hit = sel?.kind === "clip" ? this.engine.clipsAtNow().find((c) => c.clip.clip.id === sel.id) : undefined;
    // Crop mode ends when its clip is no longer selected or on screen.
    if (this.cropping && (!hit || hit.clip.clip.id !== this.cropping.id) && !this.drag) this.endCrop(true);
    const crop = this.cropping ? this.cropState(this.cropping.id) : null;
    const place = (el: HTMLElement, p: ClipPlacement) =>
      Object.assign(el.style, {
        display: "block",
        left: `${p.cx * k}px`,
        top: `${p.cy * k}px`,
        width: `${p.width * k}px`,
        height: `${p.height * k}px`,
        transform: `translate(-50%, -50%) rotate(${p.rotation}deg)`,
      });
    if (hit && crop) {
      this.box.style.display = "none";
      place(this.cropBox, hit.placement);
      place(this.cropFull, crop.full);
    } else {
      this.cropBox.style.display = this.cropFull.style.display = "none";
    }
    if (hit && !crop) {
      const p = hit.placement;
      Object.assign(this.box.style, {
        display: "block",
        left: `${p.cx * k}px`,
        top: `${p.cy * k}px`,
        width: `${p.width * k}px`,
        height: `${p.height * k}px`,
        transform: `translate(-50%, -50%) rotate(${p.rotation}deg)`,
      });
    } else this.box.style.display = "none";

    const subNode = sel?.kind === "subtitle" ? this.subtitleNode(sel.index) : null;
    if (subNode && subNode.style.visibility !== "hidden" && !this.editor) {
      const o = this.overlay.getBoundingClientRect();
      const r = this.subtitleRect(subNode);
      Object.assign(this.subBox.style, { display: "block", left: `${r.left - o.left - 4}px`, top: `${r.top - o.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      // While resizing, the size in px next to it.
      const sizing = this.drag?.kind === "subSize" || this.drag?.kind === "subWidth";
      Object.assign(this.subSize.style, { display: sizing ? "block" : "none", left: `${r.left - o.left}px`, top: `${r.bottom - o.top + 8}px` });
    } else this.subBox.style.display = this.subSize.style.display = "none";
  }

  // ------------------------------------------------------------ inline text edit

  editSubtitleInline(index: number): void {
    const node = this.subtitleNode(index);
    const it = this.store.project.subtitles.items[index];
    if (!node || !it) return;
    this.store.select({ kind: "subtitle", index });
    this.engine.pause();
    const o = this.overlay.getBoundingClientRect();
    const r = this.subtitleRect(node);
    const ta = document.createElement("textarea");
    ta.className = "inline-edit";
    ta.value = it.text;
    // The whole subtitle is edited (an animated one shows a phrase at a time): as wide as
    // the text needs within the preview, growing down from the phrase's top.
    const width = Math.min(o.width - 8, Math.max(220, r.width + 16));
    const left = Math.min(Math.max(4, r.left - o.left + r.width / 2 - width / 2), o.width - width - 4);
    Object.assign(ta.style, { left: `${left}px`, top: `${Math.max(4, r.top - o.top - 8)}px`, width: `${width}px` });
    this.overlay.appendChild(ta);
    const grow = () => {
      ta.style.height = "auto";
      ta.style.height = `${Math.min(o.height - 8, ta.scrollHeight + 4)}px`;
    };
    grow();
    ta.addEventListener("input", grow);
    this.editor = ta;
    this.refresh();
    ta.focus();
    ta.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      this.editor = null;
      this.refresh();
      ta.remove();
      const text = ta.value.replace(/\s+$/g, "");
      if (save && text && text !== it.text) this.store.apply(updateSubtitle(this.store.project, index, { text }));
    };
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") finish(false);
    });
    ta.addEventListener("blur", () => finish(true));
  }
}
