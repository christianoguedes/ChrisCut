/**
 * Direct manipulation on the preview:
 *  - click a clip on screen to select it (topmost visible clip under the pointer)
 *  - drag to move (snaps to the frame center; Shift locks the axis)
 *  - drag a corner to zoom (uniform), drag the top knob to rotate (Shift: 15° steps)
 *  - drag a subtitle to move ALL subtitles (or just this one if it has its own position)
 *  - drag a corner of the selected subtitle to change the text size, a side its width (px, live)
 *  - Text mode's S3 shows captions that exist only in the preview (`shown`, TextCtx.previewProject):
 *    the one on screen has the frame, and a drag or a corner changes the real project's
 *    `subtitles.style` (the look the preview shows, with the change: one undo step)
 *  - a preview of a draft (Edit with AI, `draft`): the picture is only looked at; a drag or a corner
 *    of the caption goes to the draft (its own undo), never to the project
 *  - double click a subtitle to edit its text in place
 *  - eyedropper mode: the next click picks the source color of the selected clip
 *  - crop mode (double click a clip, or Crop in the inspector), as in Canva: the
 *    whole picture shows faintly, the edge and corner handles crop, dragging
 *    the picture moves it under the crop; Enter or a click outside ends, Esc cancels
 */
import { cropAt, transformAt } from "../../../src/core/animation.js";
import { cropOf, uncroppedPlacement, type ClipPlacement, type CropRect } from "../../../src/core/layout.js";
import { setPropAt, updateSubtitle } from "../../../src/core/edit.js";
import type { Animatable, Project, SubtitleStyle } from "../../../src/schema/project.js";
import { t } from "../../../src/i18n/index.js";
import type { PreviewEngine } from "../engine/engine.js";
import type { EditorStore } from "../state/store.js";

const SNAP_SCREEN_PX = 8;

type Drag =
  | { kind: "move"; id: string; base: Project; px0: number; py0: number; x0: number; y0: number }
  | { kind: "scale"; id: string; base: Project; cx: number; cy: number; d0: number; s0: number }
  | { kind: "rotate"; id: string; base: Project; cx: number; cy: number; a0: number; r0: number }
  | { kind: "sub"; index: number; base: Project; look: SubtitleStyle; px0: number; py0: number; x0: number; y0: number; own: boolean }
  | { kind: "subSize"; base: Project; look: SubtitleStyle; cx: number; cy: number; d0: number; s0: number }
  | { kind: "subWidth"; base: Project; look: SubtitleStyle; cx: number }
  | { kind: "cropEdge"; id: string; base: Project; edges: string; full: ClipPlacement; crop: CropRect }
  | { kind: "cropPan"; id: string; base: Project; px0: number; py0: number; full: ClipPlacement; crop: CropRect; x0: number; y0: number };

/** What the handles may change while the preview shows a draft: the caption's look, live and then once at the end. */
export interface DraftHandles {
  caption?(patch: Partial<SubtitleStyle>, done: boolean): void;
}

const NO_CROP: CropRect = { left: 0, top: 0, right: 0, bottom: 0 };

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

  /** The project the preview draws: the store's, or (S3) a preview of it with captions of its own. */
  private readonly shown: () => Project;
  /** A draft is on the preview (Edit with AI): nothing here may touch the project. */
  private readonly draft: () => DraftHandles | null;
  /** The caption change a drag made on the draft so far. */
  private pending: Partial<SubtitleStyle> | null = null;

  constructor(
    private readonly overlay: HTMLElement,
    private readonly engine: PreviewEngine,
    private readonly store: EditorStore,
    opts: { shown?(): Project; draft?(): DraftHandles | null } = {},
  ) {
    this.shown = opts.shown ?? (() => store.project);
    this.draft = opts.draft ?? (() => null);
    this.layer.className = "handles";
    this.box.className = "sel-box";
    this.box.innerHTML = `<i data-h="scale" class="h tl"></i><i data-h="scale" class="h tr"></i><i data-h="scale" class="h bl"></i><i data-h="scale" class="h br"></i><i data-h="rotate" class="h rot"></i>`;
    this.subBox.className = "sub-box";
    // The corners come last, so they stay on top of the side handles when the caption is short (a small preview).
    this.subBox.innerHTML = ["l", "r"].map((c) => `<i data-sh="width" class="sh ${c}"></i>`).join("") + ["tl", "tr", "bl", "br"].map((c) => `<i data-sh="size" class="sh ${c}"></i>`).join("");
    this.subBox.dataset.tip = t("textShell.captionHandlesTip");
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
      if (this.draft()) return;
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
    const loop = () => {
      this.draw();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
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
  }

  /** Leaves crop mode, keeping the changes or (Esc) going back to how the clip was. */
  endCrop(keep: boolean): void {
    const c = this.cropping;
    if (!c) return;
    this.cropping = null;
    this.engine.cropGhost = null;
    this.layer.classList.remove("cropping");
    if (!keep && this.store.project !== c.entry) this.store.apply(c.entry);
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

  private setCrop(base: Project, id: string, cr: CropRect, pos?: { x: number; y: number }): Project {
    let p = base;
    if (pos) p = this.setAt(this.setAt(p, id, "x", Math.round(pos.x * 10) / 10), id, "y", Math.round(pos.y * 10) / 10);
    const r = (v: number) => Math.round(v * 10000) / 10000;
    p = this.setAt(p, id, "cropLeft", r(cr.left));
    p = this.setAt(p, id, "cropTop", r(cr.top));
    p = this.setAt(p, id, "cropRight", r(cr.right));
    return this.setAt(p, id, "cropBottom", r(cr.bottom));
  }

  // ------------------------------------------------------------ geometry

  private toFrame(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.overlay.getBoundingClientRect();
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
    const all = [...this.overlay.querySelectorAll<HTMLElement>(`.subtitle[data-index="${index}"]`)];
    return all.find((n) => n.style.visibility !== "hidden") ?? all[0] ?? null;
  }

  /** The box of a subtitle's text (an animated phrase's block is as wide as the caption area). */
  private subtitleRect(node: HTMLElement): DOMRect {
    return (node.querySelector<HTMLElement>(".line") ?? node).getBoundingClientRect();
  }

  /** The preview draws a project of its own (S3's captions that are not in the project yet). */
  private previewing(): boolean {
    return this.shown() !== this.store.project;
  }

  /** The caption with the frame: the selected one; while the preview has captions of its own, else the one on screen. */
  private framedIndex(): number | null {
    const draft = this.draft();
    if (draft && !draft.caption) return null;
    const sel = draft ? null : this.store.selection;
    if (sel?.kind === "subtitle") return sel.index;
    if (!draft && !this.previewing()) return null;
    const n = [...this.overlay.querySelectorAll<HTMLElement>(".subtitle")].find((x) => x.style.visibility !== "hidden");
    return n ? Number(n.dataset.index) : null;
  }

  /** A copy of the real project whose caption style is the look on show with `patch` (one undo step for both). */
  private styled(base: Project, look: SubtitleStyle, patch: Partial<SubtitleStyle>): Project {
    const next = structuredClone(base);
    next.subtitles.style = { ...structuredClone(look), ...patch };
    return next;
  }

  /** A change of the caption's look while dragging: to the draft on the preview, else to the project. */
  private styleTo(base: Project, look: SubtitleStyle, patch: Partial<SubtitleStyle>): void {
    const draft = this.draft();
    if (!draft) return this.store.transient(this.styled(base, look, patch));
    this.pending = patch;
    draft.caption?.(patch, false);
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
    const f = this.toFrame(e.clientX, e.clientY);
    const draft = this.draft();
    const sel = draft ? null : this.store.selection;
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
    const framed = this.framedIndex();
    const subNode = framed !== null ? this.overlay.querySelector<HTMLElement>(`.subtitle[data-index="${framed}"]`) : null;
    // The look on show (S3: the preview's, pending look included); the real project gets it with the change.
    const look = this.shown().subtitles.style;
    if (subHandle && subNode) {
      // The caption's look (every caption): size from the corners, width from the sides.
      const r = subNode.getBoundingClientRect();
      const c = this.toFrame(r.left + r.width / 2, r.top + r.height / 2);
      this.drag =
        subHandle === "size"
          ? { kind: "subSize", base: p, look, cx: c.x, cy: c.y, d0: Math.max(4, Math.hypot(f.x - c.x, f.y - c.y)), s0: look.fontSize }
          : { kind: "subWidth", base: p, look, cx: c.x };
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
      const si = draft && !draft.caption ? null : this.subtitleAt(e.clientX, e.clientY);
      const shown = this.shown();
      if (si !== null && shown.subtitles.items[si]) {
        // A caption only the preview has (S3) is not selected: the inspector knows only the project's.
        const real = draft ? undefined : p.subtitles.items[si];
        if (real) this.store.select({ kind: "subtitle", index: si });
        const it = shown.subtitles.items[si];
        const st = look;
        const own = !!real && (it.x !== undefined || it.y !== undefined);
        const W = this.frameW();
        const H = this.frameH();
        this.drag = {
          kind: "sub", index: si, base: p, look, px0: f.x, py0: f.y, own,
          x0: (own ? it.x : undefined) ?? st.x ?? W / 2,
          y0: (own ? it.y : undefined) ?? st.y ?? H * 0.8,
        };
      } else if (draft) {
        return;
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
    const d = this.drag;
    if (!d) {
      this.layer.style.cursor = this.picking ? "crosshair" : "";
      return;
    }
    const f = this.toFrame(e.clientX, e.clientY);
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

    if (d.kind === "subSize" || d.kind === "subWidth") {
      const st =
        d.kind === "subSize"
          ? { fontSize: Math.max(8, Math.min(600, Math.round(d.s0 * (Math.hypot(f.x - d.cx, f.y - d.cy) / d.d0)))) }
          : { maxWidth: Math.max(80, Math.min(W * 2, Math.round(Math.abs(f.x - d.cx) * 2))) };
      this.styleTo(d.base, d.look, st);
      this.subSize.textContent = d.kind === "subSize" ? `${st.fontSize} px` : `↔ ${st.maxWidth} px`;
      return;
    }
    if (d.kind === "move" || d.kind === "sub") {
      let dx = f.x - d.px0;
      let dy = f.y - d.py0;
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      let x = d.x0 + dx;
      let y = d.y0 + dy;
      if (!e.altKey && Math.abs(x - W / 2) < snap) (x = W / 2), (gv = true);
      if (d.kind === "move" && !e.altKey && Math.abs(y - H / 2) < snap) (y = H / 2), (gh = true);
      x = Math.round(x);
      y = Math.round(y);
      if (d.kind === "move") {
        this.store.transient(this.setAt(this.setAt(d.base, d.id, "x", x), d.id, "y", y));
      } else if (d.own) {
        this.store.transient(updateSubtitle(d.base, d.index, { x, y }));
      } else {
        this.styleTo(d.base, d.look, { x, y });
      }
    } else if (d.kind === "scale") {
      const dist = Math.hypot(f.x - d.cx, f.y - d.cy);
      const scale = Math.max(0.02, Math.round(d.s0 * (dist / Math.max(1, d.d0)) * 1000) / 1000);
      this.store.transient(this.setAt(d.base, d.id, "scale", scale));
    } else {
      let rot = d.r0 + ((Math.atan2(f.y - d.cy, f.x - d.cx) - d.a0) * 180) / Math.PI;
      rot = ((rot + 540) % 360) - 180;
      rot = e.shiftKey ? Math.round(rot / 15) * 15 : Math.round(rot * 10) / 10;
      this.store.transient(this.setAt(d.base, d.id, "rotation", rot));
    }
    this.guideV.style.display = gv ? "block" : "none";
    this.guideH.style.display = gh ? "block" : "none";
  }

  /** Sets a property at the playhead: a keyframe when the property is animated, else the static value. */
  private setAt(p: Project, id: string, prop: Parameters<typeof setPropAt>[2], v: number): Project {
    const c = p.clips.find((c) => c.id === id)!;
    return setPropAt(p, id, prop, this.engine.time - c.start, v);
  }

  private up(): void {
    if (!this.drag) return;
    this.drag = null;
    this.guideV.style.display = this.guideH.style.display = "none";
    const patch = this.pending;
    this.pending = null;
    if (this.draft()) {
      if (patch) this.draft()!.caption?.(patch, true);
      return;
    }
    this.store.commit();
  }

  private frameW(): number {
    return this.engine.timeline?.width ?? 1080;
  }
  private frameH(): number {
    return this.engine.timeline?.height ?? 1920;
  }

  // ------------------------------------------------------------ drawing

  private draw(): void {
    const sel = this.draft() ? null : this.store.selection;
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

    const framed = this.framedIndex();
    const subNode = framed !== null ? this.subtitleNode(framed) : null;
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
    ta.focus();
    ta.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      this.editor = null;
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
