/**
 * Handles on the sequence editor's preview (Remotion: each <Sequence> whose
 * `style` the code holds as literals):
 *  - click the picture to select the sequence drawn there (the innermost one)
 *  - drag the box to move it (CSS translate; Shift locks the axis)
 *  - drag a corner to scale it, the top knob to rotate it (Shift: 15° steps)
 * While dragging, the node on the live page gets the values in its inline style
 * (nothing is written); the release writes them at the playhead (a `props` op).
 */
import type { SequenceElement } from "../../../src/core/hf-edit.js";

export type HandleProp = "x" | "y" | "scale" | "rotation";
export type HandleValues = Record<HandleProp, number>;

export interface SeqHandlesHost {
  /** The live page's document (null while it loads). */
  doc(): Document | null;
  /** Page pixels → screen pixels (the preview's scale). */
  scale(): number;
  /** Sequences that can be picked on the page now (on screen at the playhead, with a node). */
  candidates(): SequenceElement[];
  selected(): SequenceElement | null;
  select(id: string): void;
  /** Values at the playhead, and which of them the code lets the handles write. */
  values(e: SequenceElement): HandleValues;
  editable(e: SequenceElement, p: HandleProp): boolean;
  /** The release: writes the changed values at the playhead. */
  commit(e: SequenceElement, values: Partial<HandleValues>, kind: "move" | "scale" | "rotate"): Promise<boolean>;
}

type Pt = { x: number; y: number };
type Drag = {
  kind: "move" | "scale" | "rotate";
  e: SequenceElement;
  node: HTMLElement;
  /** Inline style the node had, put back when the edit is not written. */
  saved: { translate: string; scale: string; rotate: string };
  v0: HandleValues;
  p0: Pt;
  /** Transformed origin (page px): the pivot of scale and rotation. */
  pivot: Pt;
  values: Partial<HandleValues>;
  moved: boolean;
};

const ROT_STEP = 15;

export class SeqHandles {
  private layer = document.createElement("div");
  private box = document.createElement("div");
  private drag: Drag | null = null;
  private raf = 0;

  constructor(
    private readonly frame: HTMLElement,
    private readonly host: SeqHandlesHost,
  ) {
    this.layer.className = "handles seq-handles";
    this.box.className = "sel-box";
    this.box.innerHTML = `<i data-h="scale" class="h tl"></i><i data-h="scale" class="h tr"></i><i data-h="scale" class="h bl"></i><i data-h="scale" class="h br"></i><i data-h="rotate" class="h rot"></i>`;
    this.layer.appendChild(this.box);
    frame.appendChild(this.layer);
    this.layer.addEventListener("pointerdown", (e) => this.down(e));
    this.layer.addEventListener("pointermove", (e) => this.move(e));
    this.layer.addEventListener("pointerup", () => void this.up());
    this.layer.addEventListener("pointercancel", () => this.cancel());
  }

  /** Redraws the box on the next frame (after a seek, a selection or a new version of the page). */
  refresh(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  /** Whether a drag is in progress (the editor holds its reloads meanwhile). */
  get dragging(): boolean {
    return this.drag !== null;
  }

  cancel(): void {
    const d = this.drag;
    this.drag = null;
    if (d) this.restore(d);
    this.refresh();
  }

  // ------------------------------------------------------------ geometry (page pixels)

  private nodeOf(e: SequenceElement | null): HTMLElement | null {
    if (!e?.pageNode) return null;
    try {
      return (this.host.doc()?.querySelector(e.pageNode) as HTMLElement | null) ?? null;
    } catch {
      return null;
    }
  }

  private toPage(clientX: number, clientY: number): Pt {
    const r = this.frame.getBoundingClientRect();
    const s = this.host.scale() || 1;
    return { x: (clientX - r.left) / s, y: (clientY - r.top) / s };
  }

  /**
   * The node's box without its own translate/scale/rotate (what it draws, when it is a full-size
   * layer: the union of its children) and its transform origin, in page pixels.
   */
  private untransformed(node: HTMLElement): { rect: DOMRect; origin: Pt } {
    const st = node.style;
    const saved = [st.translate, st.scale, st.rotate];
    st.translate = st.scale = st.rotate = "none";
    try {
      const own = node.getBoundingClientRect();
      let l = Infinity;
      let t = Infinity;
      let r = -Infinity;
      let b = -Infinity;
      const kids = node.querySelectorAll("*");
      for (let i = 0; i < kids.length && i < 400; i++) {
        const k = kids[i].getBoundingClientRect();
        if (k.width < 1 || k.height < 1) continue;
        l = Math.min(l, k.left);
        t = Math.min(t, k.top);
        r = Math.max(r, k.right);
        b = Math.max(b, k.bottom);
      }
      const rect = Number.isFinite(l) ? new DOMRect(Math.max(l, own.left), Math.max(t, own.top), Math.min(r, own.right) - Math.max(l, own.left), Math.min(b, own.bottom) - Math.max(t, own.top)) : own;
      const [ox, oy] = (node.ownerDocument.defaultView?.getComputedStyle(node).transformOrigin ?? "").split(" ").map((v) => Number.parseFloat(v));
      const origin = { x: own.left + (Number.isFinite(ox) ? ox : own.width / 2), y: own.top + (Number.isFinite(oy) ? oy : own.height / 2) };
      return { rect: rect.width > 0 && rect.height > 0 ? rect : own, origin };
    } finally {
      [st.translate, st.scale, st.rotate] = saved;
    }
  }

  /** A point of the untransformed box, where translate, rotate and scale (CSS order) take it. */
  private static place(p: Pt, origin: Pt, v: HandleValues): Pt {
    const a = (v.rotation * Math.PI) / 180;
    const dx = (p.x - origin.x) * v.scale;
    const dy = (p.y - origin.y) * v.scale;
    return { x: origin.x + v.x + dx * Math.cos(a) - dy * Math.sin(a), y: origin.y + v.y + dx * Math.sin(a) + dy * Math.cos(a) };
  }

  private draw(): void {
    const e = this.host.selected();
    const node = this.nodeOf(e);
    if (!e || !node || !e.codeStyle || !this.host.candidates().some((c) => c.id === e.id)) {
      this.box.style.display = "none";
      return;
    }
    const d = this.drag;
    const v = d ? { ...d.v0, ...d.values } : this.host.values(e);
    const { rect, origin } = this.untransformed(node);
    const center = SeqHandles.place({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, origin, v);
    const s = this.host.scale() || 1;
    const w = Math.abs(rect.width * v.scale) * s;
    const hgt = Math.abs(rect.height * v.scale) * s;
    Object.assign(this.box.style, {
      display: "block",
      left: `${center.x * s - w / 2}px`,
      top: `${center.y * s - hgt / 2}px`,
      width: `${w}px`,
      height: `${hgt}px`,
      transform: `rotate(${v.rotation}deg)`,
    });
    this.box.classList.toggle("no-scale", !this.host.editable(e, "scale"));
    this.box.classList.toggle("no-rotate", !this.host.editable(e, "rotation"));
    // A box at the top of the frame: the knob goes inside (the frame clips what is outside).
    this.box.classList.toggle("rot-in", center.y * s - hgt / 2 < 28);
  }

  // ------------------------------------------------------------ pointer

  /** The innermost pickable sequence drawn under the point (the page's own hit test). */
  private pick(p: Pt): SequenceElement | null {
    const doc = this.host.doc();
    if (!doc) return null;
    const list = this.host.candidates().filter((c) => c.pageNode);
    for (const hit of doc.elementsFromPoint(p.x, p.y)) {
      for (let n: Element | null = hit; n; n = n.parentElement) {
        const c = list.find((x) => n!.matches(x.pageNode!));
        if (c) return c;
      }
    }
    return null;
  }

  private down(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    const p = this.toPage(ev.clientX, ev.clientY);
    const handle = (ev.target as HTMLElement).dataset?.h as "scale" | "rotate" | undefined;
    let e = this.host.selected();
    if (!handle) {
      const hit = this.pick(p);
      // A click outside every sequence keeps the selection (the timeline clears it).
      if (!hit) return;
      if (hit.id !== e?.id) {
        this.host.select(hit.id);
        e = hit;
      }
    }
    const node = this.nodeOf(e);
    if (!e || !node || !e.codeStyle) return;
    const kind = handle ?? "move";
    if (kind === "move" && !this.host.editable(e, "x") && !this.host.editable(e, "y")) return;
    if (kind === "scale" && !this.host.editable(e, "scale")) return;
    if (kind === "rotate" && !this.host.editable(e, "rotation")) return;
    ev.preventDefault();
    this.layer.setPointerCapture(ev.pointerId);
    const v0 = this.host.values(e);
    const { origin } = this.untransformed(node);
    this.drag = {
      kind,
      e,
      node,
      saved: { translate: node.style.translate, scale: node.style.scale, rotate: node.style.rotate },
      v0,
      p0: p,
      pivot: { x: origin.x + v0.x, y: origin.y + v0.y },
      values: {},
      moved: false,
    };
  }

  private move(ev: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const p = this.toPage(ev.clientX, ev.clientY);
    const dx = p.x - d.p0.x;
    const dy = p.y - d.p0.y;
    if (!d.moved && Math.hypot(dx, dy) * (this.host.scale() || 1) < 3) return;
    d.moved = true;
    const r = (n: number, k = 1000) => Math.round(n * k) / k;
    if (d.kind === "move") {
      const lock = ev.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? "x" : "y") : null;
      d.values = {};
      if (this.host.editable(d.e, "x")) d.values.x = r(d.v0.x + (lock === "y" ? 0 : dx), 1);
      if (this.host.editable(d.e, "y")) d.values.y = r(d.v0.y + (lock === "x" ? 0 : dy), 1);
    } else if (d.kind === "scale") {
      const d0 = Math.hypot(d.p0.x - d.pivot.x, d.p0.y - d.pivot.y) || 1;
      d.values = { scale: r(Math.max(0.01, (d.v0.scale * Math.hypot(p.x - d.pivot.x, p.y - d.pivot.y)) / d0)) };
    } else {
      const a0 = Math.atan2(d.p0.y - d.pivot.y, d.p0.x - d.pivot.x);
      const a = Math.atan2(p.y - d.pivot.y, p.x - d.pivot.x);
      let deg = d.v0.rotation + ((a - a0) * 180) / Math.PI;
      if (ev.shiftKey) deg = Math.round(deg / ROT_STEP) * ROT_STEP;
      d.values = { rotation: r(deg, 10) };
    }
    // The page shows it at once (inline style, in memory).
    const v = { ...d.v0, ...d.values };
    d.node.style.translate = `${v.x}px ${v.y}px`;
    d.node.style.scale = String(v.scale);
    d.node.style.rotate = `${v.rotation}deg`;
    // The box follows once per frame: measuring the node (and its children) on every move would force a layout each time.
    this.refresh();
  }

  private async up(): Promise<void> {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const changed = Object.fromEntries(Object.entries(d.values).filter(([k, v]) => Math.abs(v - d.v0[k as HandleProp]) > 1e-6)) as Partial<HandleValues>;
    if (!d.moved || !Object.keys(changed).length) {
      this.restore(d);
      return;
    }
    // Written: the new version of the module replaces the node; not written: back to what the code says.
    const ok = await this.host.commit(d.e, changed, d.kind).catch(() => false);
    if (!ok) this.restore(d);
    this.refresh();
  }

  private restore(d: Drag): void {
    d.node.style.translate = d.saved.translate;
    d.node.style.scale = d.saved.scale;
    d.node.style.rotate = d.saved.rotate;
    this.draw();
  }
}
