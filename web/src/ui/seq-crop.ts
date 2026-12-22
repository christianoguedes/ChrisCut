/**
 * Crop mode on the sequence editor's preview, as in Canva, for an element of a
 * HyperFrames or Remotion animation:
 *  - the element shows whole (its crop mask is lifted while the mode is on) and
 *    what the crop cuts away is shaded;
 *  - the edge and corner handles crop, dragging inside the frame moves the crop;
 *  - Enter, a double click or a click outside writes it (one `props` op with
 *    the edges that changed: one undo step); Esc leaves without writing.
 * The element's box is mapped through its transforms (and its ancestors') by
 * measuring three empty probes put at its corners for an instant, so rotated
 * and scaled elements get handles that follow them.
 */
import type { SequenceElement } from "../../../src/core/hf-edit.js";

export type CropEdges = { left: number; top: number; right: number; bottom: number };
type Pt = { x: number; y: number };
/** The element's box on the page: corner (0,0) and the vectors to (width,0) and (0,height). */
type Box = { o: Pt; ux: Pt; uy: Pt };

export interface SeqCropHost {
  /** The live page's document (null while it loads). */
  doc(): Document | null;
  /** Page pixels → screen pixels (the preview's scale). */
  scale(): number;
  /** The element's node on the live page. */
  node(e: SequenceElement): HTMLElement | null;
  /** The crop at the playhead, in percent of the element's box. */
  values(e: SequenceElement): CropEdges;
  /** Still the element to crop (selected, on screen, at the same time)? */
  current(e: SequenceElement): boolean;
  /** Writes the edges that changed (percent) at the playhead. */
  commit(e: SequenceElement, changed: Partial<CropEdges>): Promise<boolean>;
  /** The mode started or ended (the inspector shows it). */
  changed(on: boolean): void;
}

const MIN = 1; // percent left between two opposite edges

type Drag =
  | { kind: "edge"; edges: string }
  | { kind: "move"; p0: Pt; c0: CropEdges };

export class SeqCrop {
  private layer = document.createElement("div");
  private full = document.createElement("div");
  private hole = document.createElement("div");
  private box = document.createElement("div");
  private state: { e: SequenceElement; c0: CropEdges; crop: CropEdges; node: HTMLElement | null; mask: string; at: Box | null } | null = null;
  private drag: Drag | null = null;
  private raf = 0;

  constructor(
    private readonly frame: HTMLElement,
    private readonly host: SeqCropHost,
  ) {
    this.layer.className = "seq-crop-layer";
    this.full.className = "sc-full";
    const shade = document.createElement("div");
    shade.className = "sc-shade";
    this.hole.className = "sc-hole";
    shade.appendChild(this.hole);
    this.box.className = "sc-box";
    this.box.innerHTML = ["tl", "t", "tr", "r", "br", "b", "bl", "l"].map((c) => `<i data-c="${c}" class="ch ${c}"></i>`).join("");
    this.full.append(shade, this.box);
    this.layer.appendChild(this.full);
    frame.appendChild(this.layer);
    this.layer.addEventListener("pointerdown", (ev) => this.down(ev));
    this.layer.addEventListener("pointermove", (ev) => this.move(ev));
    this.layer.addEventListener("pointerup", () => (this.drag = null));
    this.layer.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      void this.end(true);
    });
    window.addEventListener(
      "keydown",
      (ev) => {
        if (!this.state || (ev.key !== "Enter" && ev.key !== "Escape")) return;
        const el = ev.target as HTMLElement | null;
        if (el?.closest?.("input, textarea, [contenteditable]")) return;
        ev.preventDefault();
        ev.stopPropagation();
        void this.end(ev.key === "Enter");
      },
      true,
    );
    // A click anywhere else (timeline, panels) ends the mode, keeping the crop.
    document.addEventListener(
      "pointerdown",
      (ev) => {
        if (this.state && !this.layer.contains(ev.target as Node) && !(ev.target as HTMLElement).closest?.(".seq-crop")) void this.end(true);
      },
      true,
    );
  }

  get active(): SequenceElement | null {
    return this.state?.e ?? null;
  }

  /** The crop being edited (percent), while the mode is on. */
  get crop(): CropEdges | null {
    return this.state ? { ...this.state.crop } : null;
  }

  start(e: SequenceElement): boolean {
    if (this.state?.e.id === e.id) return true;
    if (this.state) void this.end(true);
    const node = this.host.node(e);
    if (!node) return false;
    const c0 = this.host.values(e);
    this.state = { e, c0, crop: { ...c0 }, node: null, mask: "", at: null };
    this.layer.classList.add("on");
    this.host.changed(true);
    // Now, not a frame later: the box is where it was last time and the picture still cropped until then.
    this.draw();
    if (this.state) this.loop();
    return true;
  }

  /** Leaves the mode: writes the crop (keep) or drops it. */
  async end(keep: boolean): Promise<boolean> {
    const s = this.state;
    if (!s) return false;
    this.state = null;
    this.drag = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.unmask(s);
    this.layer.classList.remove("on");
    this.host.changed(false);
    if (!keep) return false;
    const r = (v: number) => Math.round(v * 10) / 10;
    const changed = Object.fromEntries(
      (Object.keys(s.crop) as (keyof CropEdges)[]).filter((k) => Math.abs(s.crop[k] - s.c0[k]) > 0.05).map((k) => [k, r(s.crop[k])]),
    ) as Partial<CropEdges>;
    if (!Object.keys(changed).length) return false;
    return this.host.commit(s.e, changed).catch(() => false);
  }

  // ------------------------------------------------------------ the page

  /** Lifts the crop mask of the element's node (the current one: the page may have rebuilt it). */
  private lift(s: NonNullable<SeqCrop["state"]>): HTMLElement | null {
    const node = this.host.node(s.e);
    if (node !== s.node) {
      this.unmask(s);
      s.node = node;
      s.mask = node?.style.getPropertyValue("mask-image") ?? "";
    }
    if (node && node.style.getPropertyValue("mask-image") !== "none") node.style.setProperty("mask-image", "none");
    return node;
  }

  private unmask(s: NonNullable<SeqCrop["state"]>): void {
    if (!s.node) return;
    if (s.mask) s.node.style.setProperty("mask-image", s.mask);
    else s.node.style.removeProperty("mask-image");
    s.node = null;
  }

  /** The node's border box through every transform, from three probes at its corners. */
  private static measure(node: HTMLElement): Box | null {
    const doc = node.ownerDocument;
    const win = doc.defaultView;
    if (!win) return null;
    const cs = win.getComputedStyle(node);
    const replaced = /^(IMG|VIDEO|CANVAS|IFRAME|INPUT|SELECT|TEXTAREA|svg)$/i.test(node.tagName) || !(node instanceof win.HTMLElement);
    if (replaced) {
      const r = node.getBoundingClientRect();
      return { o: { x: r.left, y: r.top }, ux: { x: r.width, y: 0 }, uy: { x: 0, y: r.height } };
    }
    const w = node.offsetWidth;
    const hh = node.offsetHeight;
    if (!w || !hh) return null;
    const bl = Number.parseFloat(cs.borderLeftWidth) || 0;
    const bt = Number.parseFloat(cs.borderTopWidth) || 0;
    const pos = node.style.position;
    if (cs.position === "static") node.style.position = "relative";
    const probes = [
      [0, 0],
      [w, 0],
      [0, hh],
    ].map(([x, y]) => {
      const p = doc.createElement("div");
      p.style.cssText = `position:absolute;left:${x - bl}px;top:${y - bt}px;width:0;height:0;margin:0;padding:0;border:0;`;
      node.appendChild(p);
      return p;
    });
    const pts = probes.map((p) => {
      const r = p.getBoundingClientRect();
      return { x: r.left, y: r.top };
    });
    for (const p of probes) p.remove();
    node.style.position = pos;
    return { o: pts[0], ux: { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y }, uy: { x: pts[2].x - pts[0].x, y: pts[2].y - pts[0].y } };
  }

  private loop(): void {
    this.raf = requestAnimationFrame(() => {
      if (!this.state) return;
      this.draw();
      this.loop();
    });
  }

  private draw(): void {
    const s = this.state;
    if (!s) return;
    if (!this.drag && !this.host.current(s.e)) {
      void this.end(true);
      return;
    }
    const node = this.lift(s);
    const at = node ? SeqCrop.measure(node) : null;
    if (!at) {
      this.full.style.display = "none";
      return;
    }
    s.at = at;
    const k = this.host.scale() || 1;
    const w = Math.hypot(at.ux.x, at.ux.y);
    const hh = Math.hypot(at.uy.x, at.uy.y);
    const cx = at.o.x + (at.ux.x + at.uy.x) / 2;
    const cy = at.o.y + (at.ux.y + at.uy.y) / 2;
    Object.assign(this.full.style, {
      display: "block",
      left: `${(cx - w / 2) * k}px`,
      top: `${(cy - hh / 2) * k}px`,
      width: `${w * k}px`,
      height: `${hh * k}px`,
      transform: `rotate(${(Math.atan2(at.ux.y, at.ux.x) * 180) / Math.PI}deg)`,
    });
    const c = s.crop;
    for (const el of [this.box, this.hole])
      Object.assign(el.style, { left: `${c.left}%`, top: `${c.top}%`, width: `${Math.max(0, 100 - c.left - c.right)}%`, height: `${Math.max(0, 100 - c.top - c.bottom)}%` });
  }

  // ------------------------------------------------------------ pointer

  /** A screen point in the element's box: u, v in percent (may fall outside 0–100). */
  private local(ev: PointerEvent): Pt | null {
    const at = this.state?.at;
    if (!at) return null;
    const r = this.frame.getBoundingClientRect();
    const k = this.host.scale() || 1;
    const px = (ev.clientX - r.left) / k - at.o.x;
    const py = (ev.clientY - r.top) / k - at.o.y;
    const det = at.ux.x * at.uy.y - at.ux.y * at.uy.x;
    if (!det) return null;
    return { x: ((px * at.uy.y - py * at.uy.x) / det) * 100, y: ((py * at.ux.x - px * at.ux.y) / det) * 100 };
  }

  private down(ev: PointerEvent): void {
    const s = this.state;
    if (!s || ev.button !== 0) return;
    ev.preventDefault();
    const edges = (ev.target as HTMLElement).dataset?.c;
    const p = this.local(ev);
    const inside = p && p.x >= s.crop.left && p.x <= 100 - s.crop.right && p.y >= s.crop.top && p.y <= 100 - s.crop.bottom;
    if (!edges && !inside) {
      // Outside what is kept: done.
      void this.end(true);
      return;
    }
    this.layer.setPointerCapture(ev.pointerId);
    this.drag = edges ? { kind: "edge", edges } : { kind: "move", p0: p!, c0: { ...s.crop } };
  }

  private move(ev: PointerEvent): void {
    const s = this.state;
    const d = this.drag;
    const p = this.local(ev);
    if (!s || !d || !p) return;
    const c = s.crop;
    const cl = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
    if (d.kind === "edge") {
      if (/l/.test(d.edges)) c.left = cl(p.x, 100 - MIN - c.right);
      if (/r/.test(d.edges)) c.right = cl(100 - p.x, 100 - MIN - c.left);
      if (/t/.test(d.edges)) c.top = cl(p.y, 100 - MIN - c.bottom);
      if (/b/.test(d.edges)) c.bottom = cl(100 - p.y, 100 - MIN - c.top);
    } else {
      // The frame moves over the picture, same size, stopping at its edges.
      const dx = Math.max(-d.c0.left, Math.min(d.c0.right, p.x - d.p0.x));
      const dy = Math.max(-d.c0.top, Math.min(d.c0.bottom, p.y - d.p0.y));
      Object.assign(c, { left: d.c0.left + dx, right: d.c0.right - dx, top: d.c0.top + dy, bottom: d.c0.bottom - dy });
    }
    this.draw();
  }
}
