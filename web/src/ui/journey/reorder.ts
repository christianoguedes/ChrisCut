/**
 * Changing the order of the script's lines by dragging their grips (docs/AI-JOURNEY.md 12.4).
 * Pointer events with capture, as the app's other draggable things: never HTML5 drag and drop.
 */
import { h } from "../dom.js";

const START_PX = 4;
const EDGE_PX = 40;
const SCROLL_PX = 12;

/** Makes the rows of `list` draggable by their grips. Returns the function that removes the listeners. */
export function reorderRows(
  list: HTMLElement,
  o: {
    row: string;
    grip: string;
    scroller: HTMLElement;
    enabled(): boolean;
    drop(id: string, to: number): void;
  },
): () => void {
  let drag: {
    pointer: number;
    grip: HTMLElement;
    row: HTMLElement;
    y0: number;
    scroll0: number;
    started: boolean;
    rows: HTMLElement[];
    mids: number[];
    tops: number[];
    height: number;
    from: number;
    to: number;
    line: HTMLElement;
    raf: number;
    lastY: number;
  } | null = null;

  const rowsOf = () => [...list.querySelectorAll<HTMLElement>(o.row)].filter((r) => r.querySelector(o.grip));

  const place = () => {
    if (!drag) return;
    const dy = drag.lastY - drag.y0 + (o.scroller.scrollTop - drag.scroll0);
    drag.row.style.transform = `translateY(${dy}px)`;
    // The position is the count of the other rows whose middle is above the pointer.
    const y = drag.lastY + (o.scroller.scrollTop - drag.scroll0);
    let to = 0;
    drag.rows.forEach((r, i) => {
      if (r !== drag!.row && drag!.mids[i] < y) to++;
    });
    drag.to = to;
    let k = 0;
    drag.rows.forEach((r, i) => {
      if (r === drag!.row) return;
      // k = the index of r among the other rows.
      const shift = i < drag!.from && k >= to ? drag!.height : i > drag!.from && k < to ? -drag!.height : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : "";
      k++;
    });
    drag.line.style.top = `${(drag.tops[to] ?? drag.tops[drag.tops.length - 1] + drag.height) - 1}px`;
  };

  const tick = () => {
    if (!drag?.started) return;
    const r = o.scroller.getBoundingClientRect();
    if (drag.lastY < r.top + EDGE_PX) o.scroller.scrollTop -= SCROLL_PX;
    else if (drag.lastY > r.bottom - EDGE_PX) o.scroller.scrollTop += SCROLL_PX;
    place();
    drag.raf = requestAnimationFrame(tick);
  };

  const clear = () => {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    for (const r of drag.rows) r.style.transform = "";
    drag.row.classList.remove("jm-dragging");
    list.classList.remove("jm-reordering");
    drag.line.remove();
    try {
      drag.grip.releasePointerCapture(drag.pointer);
    } catch {
      /* already released */
    }
    window.removeEventListener("keydown", onKey, true);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    clear();
    drag = null;
  };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const grip = (e.target as HTMLElement).closest<HTMLElement>(o.grip);
    if (!grip || !list.contains(grip) || !o.enabled()) return;
    const row = grip.closest<HTMLElement>(o.row);
    if (!row) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const rows = rowsOf();
    drag = {
      pointer: e.pointerId,
      grip,
      row,
      y0: e.clientY,
      scroll0: o.scroller.scrollTop,
      started: false,
      rows,
      mids: [],
      tops: [],
      height: 0,
      from: rows.indexOf(row),
      to: rows.indexOf(row),
      line: h("div", { class: "jm-drop-line" }),
      raf: 0,
      lastY: e.clientY,
    };
  };

  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.lastY = e.clientY;
    if (!drag.started) {
      if (Math.abs(e.clientY - drag.y0) < START_PX) return;
      drag.started = true;
      const sc = o.scroller.scrollTop;
      drag.mids = drag.rows.map((r) => {
        const b = r.getBoundingClientRect();
        return b.top + b.height / 2;
      });
      drag.scroll0 = sc;
      const lr = list.getBoundingClientRect();
      drag.tops = drag.rows.map((r) => r.getBoundingClientRect().top - lr.top);
      const rb = drag.row.getBoundingClientRect();
      const next = drag.rows[drag.from + 1]?.getBoundingClientRect();
      drag.height = next ? next.top - rb.top : rb.height;
      drag.row.classList.add("jm-dragging");
      list.classList.add("jm-reordering");
      if (getComputedStyle(list).position === "static") list.style.position = "relative";
      list.append(drag.line);
      window.addEventListener("keydown", onKey, true);
      drag.raf = requestAnimationFrame(tick);
    }
    place();
  };

  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    clear();
    drag = null;
    if (e.type === "pointercancel" || !d.started) return;
    const id = d.row.dataset.beat;
    if (id && d.to !== d.from) o.drop(id, d.to);
  };

  list.addEventListener("pointerdown", down);
  list.addEventListener("pointermove", move);
  list.addEventListener("pointerup", up);
  list.addEventListener("pointercancel", up);
  return () => {
    clear();
    drag = null;
    list.removeEventListener("pointerdown", down);
    list.removeEventListener("pointermove", move);
    list.removeEventListener("pointerup", up);
    list.removeEventListener("pointercancel", up);
  };
}
