/**
 * The frame markup window (docs/PLAN-FRAME-MARKUP.md, 3.4): a floating modal
 * over the editor where the person draws on a picture (arrow, line,
 * rectangle, ellipse, pen, highlighter, text). Marks are objects: selected,
 * moved, resized by their handles, recoloured, deleted; undo and redo are
 * the window's own. It knows nothing about the chat: it resolves with the
 * flattened picture and the marks, or null when cancelled.
 *
 * Marks are stored in picture pixels; every pointer position is converted on
 * the way in and every draw scaled on the way out (one renderer: draw.ts).
 */
import {
  MARK_COLORS,
  MARK_WIDTHS,
  commit as commitDoc,
  defaultTextSize,
  handlesOf,
  isBoxMark,
  isLineKind,
  markBox,
  markId,
  moveMark,
  newDoc,
  redo as redoDoc,
  resizeMark,
  stepTextSize,
  strokeFor,
  thinPoints,
  topMarkAt,
  undo as undoDoc,
  widthIndexOf,
  type HandleId,
  type Mark,
  type MarkKind,
  type MarkupDoc,
  type Point,
  type Size,
  type TextMark,
} from "../../../../src/core/markup.js";
import { t, tn } from "../../../../src/i18n/index.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { drawMarks, flatten, markFont, measureText } from "./draw.js";
import "../../styles/markup.css";

export type MarkupTool = "select" | MarkKind;
export interface MarkupResult {
  marked: Blob;
  marks: Mark[];
  size: Size;
}
export interface MarkupOptions {
  /** The picture: a Blob, a URL, or a function that fetches it (the window opens at once with a spinner). */
  base: Blob | string | (() => Promise<Blob>);
  /** The frame's time (the title says it); absent for a picture that is not a frame. */
  time?: number;
  marks?: Mark[];
  /** Title when there is no time (the file's name). */
  name: string;
  /** The confirm button: "attach" (a new picture) or "save" (reopened from a pending attachment). */
  confirm?: "attach" | "save";
}

const TOOLS: { id: MarkupTool; icon: string; key: string }[] = [
  { id: "select", icon: "select", key: "V" },
  { id: "arrow", icon: "shapeArrow", key: "A" },
  { id: "line", icon: "shapeLine", key: "L" },
  { id: "rect", icon: "shapeRect", key: "R" },
  { id: "ellipse", icon: "shapeEllipse", key: "O" },
  { id: "pen", icon: "pencil", key: "B" },
  { id: "highlight", icon: "highlighter", key: "H" },
  { id: "text", icon: "textTool", key: "T" },
];
const COLOR_KEYS = ["red", "yellow", "green", "blue", "white"] as const;
/** Pointer tolerance in screen pixels. */
const TOL = 8;

/** "00:02:27" (hours:minutes:seconds) of a time. */
function hms(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  await img.decode();
  return img;
}

type Drag =
  | { mode: "draw"; mark: Mark; start: Point }
  | { mode: "move" | "resize"; index: number; handle?: HandleId; start: Point; orig: Mark; before: Mark[]; moved: boolean };

/** Opens the window. Resolves with the marked picture, or null on cancel; rejects when the picture cannot be read. */
export function openMarkup(o: MarkupOptions): Promise<MarkupResult | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (r: MarkupResult | null, err?: Error) => {
      if (settled) return;
      settled = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
      delete (window as unknown as Record<string, unknown>).__chrisMarkup;
      window.removeEventListener("resize", layout);
      document.removeEventListener("keydown", onKey, true);
      if (err) reject(err);
      else resolve(r);
    };

    // ------------------------------------------------------------ state
    let img: HTMLImageElement | null = null;
    let size: Size = { width: 1, height: 1 };
    let scale = 1;
    let tool: MarkupTool = o.marks?.length ? "select" : "arrow";
    let color: string = MARK_COLORS[0];
    let widthIndex = 1;
    let textSize = 0;
    let doc: MarkupDoc = newDoc(o.marks ?? []);
    let live: Mark[] | null = null;
    let selected: number | null = null;
    let drag: Drag | null = null;
    let editing: { index: number | null; x: number; y: number; size: number; color: string } | null = null;
    let urlToRevoke: string | null = null;
    const marks = () => live ?? doc.marks;
    const sel = () => (selected !== null ? (marks()[selected] ?? null) : null);

    // ------------------------------------------------------------ DOM
    const title = h("h2", {}, typeof o.time === "number" ? t("markup.frameTitle", { time: hms(o.time) }) : o.name);
    const toolBtns = TOOLS.map((d) =>
      iconButton(d.icon, t(`markup.tool.${d.id}` as never), () => pickTool(d.id), { cls: "flat mk-tool", key: d.key, data: { tool: d.id } }),
    );
    const colorBtns = MARK_COLORS.map((c, i) =>
      h("button", { type: "button", class: "mk-color", "data-color": c, "data-tip": t(`markup.color.${COLOR_KEYS[i]}` as never), "aria-label": t(`markup.color.${COLOR_KEYS[i]}` as never), onclick: () => pickColor(c) }, h("span", { style: `background:${c}` })),
    );
    const widthBtns = MARK_WIDTHS.map((_, i) =>
      h("button", { type: "button", class: "mk-width", "data-act": `width-${i}`, "data-tip": t(`markup.width.${i}` as never), "aria-label": t(`markup.width.${i}` as never), onclick: () => pickWidth(i) }, h("span", { style: `width:${4 + i * 4}px;height:${4 + i * 4}px` })),
    );
    const widthGroup = h("div", { class: "mk-group" }, ...widthBtns);
    const sizeLabel = h("span", { class: "mk-size", "aria-label": t("markup.textSize") });
    const textGroup = h(
      "div",
      { class: "mk-group", hidden: true },
      h("button", { type: "button", class: "mk-a small", "data-act": "text-smaller", "data-tip": t("markup.textSmaller"), "aria-label": t("markup.textSmaller"), onclick: () => stepSize(-1) }, "A−"),
      sizeLabel,
      h("button", { type: "button", class: "mk-a big", "data-act": "text-bigger", "data-tip": t("markup.textBigger"), "aria-label": t("markup.textBigger"), onclick: () => stepSize(1) }, "A+"),
    );
    const undoBtn = iconButton("undo", t("markup.undo"), () => doUndo(), { cls: "flat", key: "Ctrl+Z", data: { act: "undo" } });
    const redoBtn = iconButton("redo", t("markup.redo"), () => doRedo(), { cls: "flat", key: "Ctrl+Shift+Z", data: { act: "redo" } });
    const delBtn = iconButton("trash", t("markup.delete"), () => deleteSelected(), { cls: "flat", key: "Delete", data: { act: "delete" } });
    const sep = () => h("span", { class: "mk-sep" });
    const toolbar = h("div", { class: "mk-tools" }, ...toolBtns, sep(), ...colorBtns, sep(), widthGroup, textGroup, sep(), undoBtn, redoBtn, delBtn);

    const pic = h("canvas", { class: "mk-pic" });
    const ink = h("canvas", { class: "mk-ink" });
    const selBox = h("div", { class: "mk-sel", hidden: true });
    const spin = h("div", { class: "mk-spin" }, inlineIcon("refresh", 22));
    const stage = h("div", { class: "mk-stage loading", role: "img", "aria-label": t("markup.stage") }, pic, ink, selBox, spin);
    const stageWrap = h("div", { class: "mk-stage-wrap" }, stage);

    const count = h("span", { class: "mk-count" });
    const resetBtn = h("button", { type: "button", class: "btn mk-reset", "data-act": "reset", "data-tip": t("markup.resetTip"), onclick: () => resetAll() }, inlineIcon("restore", 15), t("markup.reset"));
    const confirmBtn = h("button", { type: "button", class: "btn primary", "data-act": "confirm", disabled: true, onclick: () => void confirm() }, t(o.confirm === "save" ? "markup.save" : "markup.attach"));
    const footer = h(
      "footer",
      {},
      count,
      resetBtn,
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn", "data-act": "cancel", onclick: () => finish(null) }, t("markup.cancel")),
      confirmBtn,
    );
    const dlg = h(
      "dialog",
      { class: "mk-dlg", "aria-label": t("markup.dialog"), "data-marks": "0", "data-selected": "" },
      h("header", {}, h("span", { class: "mk-head-ico" }, inlineIcon("markFrame", 16)), title, h("span", { class: "spacer" }), iconButton("close", t("markup.close"), () => finish(null), { cls: "flat", key: "Esc", data: { act: "close" } })),
      toolbar,
      stageWrap,
      footer,
    );
    const input = h("input", { type: "text", class: "mk-text", maxlength: 200, "aria-label": t("markup.textInput") });

    // ------------------------------------------------------------ drawing
    function layout(): void {
      if (!img) return;
      const maxW = Math.min(1180, window.innerWidth * 0.94) - 32;
      const maxH = window.innerHeight * 0.92 - 190;
      scale = Math.max(0.05, Math.min(maxW / size.width, maxH / size.height));
      const w = Math.round(size.width * scale);
      const hh = Math.round(size.height * scale);
      stage.style.width = `${w}px`;
      stage.style.height = `${hh}px`;
      const dpr = window.devicePixelRatio || 1;
      for (const c of [pic, ink]) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(hh * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${hh}px`;
      }
      const pctx = pic.getContext("2d")!;
      pctx.setTransform(1, 0, 0, 1, 0, 0);
      pctx.clearRect(0, 0, pic.width, pic.height);
      pctx.drawImage(img, 0, 0, pic.width, pic.height);
      render();
    }

    function render(): void {
      const ctx = ink.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ink.width, ink.height);
      const dpr = window.devicePixelRatio || 1;
      const list = drag?.mode === "draw" ? [...marks(), drag.mark] : marks();
      drawMarks(ctx, list, scale * dpr, size, { hide: editing?.index ?? undefined });
      renderSelection();
      renderToolbar();
      const n = marks().length;
      dlg.dataset.marks = String(n);
      dlg.dataset.selected = selected === null ? "" : String(selected);
      count.textContent = tn("markup.count", n);
      resetBtn.disabled = n === 0;
      undoBtn.disabled = !doc.past.length;
      redoBtn.disabled = !doc.future.length;
      delBtn.disabled = !sel();
    }

    function renderSelection(): void {
      const m = sel();
      if (!m || editing || drag?.mode === "draw") {
        selBox.hidden = true;
        selBox.replaceChildren();
        return;
      }
      selBox.hidden = false;
      const line = isLineKind(m.kind);
      const b = markBox(m, measureText);
      const pad = 5;
      selBox.classList.toggle("line", line);
      Object.assign(selBox.style, line
        ? { left: "0px", top: "0px", width: "0px", height: "0px" }
        : { left: `${b.left * scale - pad}px`, top: `${b.top * scale - pad}px`, width: `${(b.right - b.left) * scale + 2 * pad}px`, height: `${(b.bottom - b.top) * scale + 2 * pad}px` });
      const ox = line ? 0 : b.left * scale - pad;
      const oy = line ? 0 : b.top * scale - pad;
      selBox.replaceChildren(
        ...handlesOf(m, measureText).map((hd) => h("span", { class: `mk-handle h-${hd.id}`, "data-handle": hd.id, style: `left:${hd.x * scale - ox}px;top:${hd.y * scale - oy}px` })),
      );
    }

    function currentWidthIndex(): number {
      const m = sel();
      return m ? widthIndexOf(size, m.width) : widthIndex;
    }

    function renderToolbar(): void {
      const m = sel();
      for (const b of toolBtns) {
        const on = b.dataset.tool === tool;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      const c = m ? m.color : color;
      for (const b of colorBtns) {
        const on = b.dataset.color === c;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      const textual = tool === "text" || m?.kind === "text";
      widthGroup.hidden = textual;
      textGroup.hidden = !textual;
      const wi = currentWidthIndex();
      widthBtns.forEach((b, i) => b.classList.toggle("on", i === wi));
      const ts = m?.kind === "text" ? m.size : textSize;
      sizeLabel.textContent = String(Math.round(ts));
    }

    // ------------------------------------------------------------ edits
    function apply(next: Mark[]): void {
      doc = commitDoc(doc, next);
      render();
    }
    function patchSelected(p: Partial<Mark>): boolean {
      const m = sel();
      if (selected === null || !m) return false;
      const next = marks().slice();
      next[selected] = { ...m, ...p } as Mark;
      apply(next);
      return true;
    }
    function pickTool(id: MarkupTool): void {
      commitText();
      tool = id;
      if (id !== "select" && sel() && !(id === "text" && sel()?.kind === "text")) selected = null;
      render();
    }
    function pickColor(c: string): void {
      color = c;
      if (editing) {
        editing.color = c;
        input.style.color = c;
        if (editing.index !== null) patchSelected({ color: c });
        return;
      }
      if (!patchSelected({ color: c })) render();
    }
    function pickWidth(i: number): void {
      widthIndex = i;
      if (!patchSelected({ width: strokeFor(size, i) })) render();
    }
    function stepSize(dir: number): void {
      const m = sel();
      if (m?.kind === "text") {
        const s = stepTextSize(size, m.size, dir);
        textSize = s;
        patchSelected({ size: s } as Partial<TextMark>);
        return;
      }
      textSize = stepTextSize(size, textSize, dir);
      if (editing) {
        editing.size = textSize;
        placeInput();
      }
      render();
    }
    function deleteSelected(): void {
      if (selected === null || !sel()) return;
      const next = marks().filter((_, i) => i !== selected);
      selected = null;
      apply(next);
    }
    function resetAll(): void {
      commitText();
      if (!marks().length) return;
      selected = null;
      apply([]);
    }
    function doUndo(): void {
      commitText();
      doc = undoDoc(doc);
      selected = null;
      render();
    }
    function doRedo(): void {
      commitText();
      doc = redoDoc(doc);
      selected = null;
      render();
    }
    function nudge(dx: number, dy: number): void {
      const m = sel();
      if (selected === null || !m) return;
      const next = marks().slice();
      next[selected] = moveMark(m, dx, dy);
      apply(next);
    }

    // ------------------------------------------------------------ text box
    function placeInput(): void {
      if (!editing) return;
      Object.assign(input.style, {
        left: `${editing.x * scale}px`,
        top: `${(editing.y - editing.size) * scale}px`,
        fontSize: `${editing.size * scale}px`,
        lineHeight: `${editing.size * 1.25 * scale}px`,
        font: markFont(editing.size * scale),
        color: editing.color,
        width: `${Math.max(140, measureText(input.value || "M", editing.size) * scale + 40)}px`,
      });
    }
    function openText(index: number | null, p: Point): void {
      const m = index !== null ? marks()[index] : null;
      if (m && m.kind === "text") {
        editing = { index, x: m.x, y: m.y, size: m.size, color: m.color };
        input.value = m.text;
        selected = index;
      } else {
        editing = { index: null, x: p[0], y: p[1], size: textSize, color };
        input.value = "";
        selected = null;
      }
      stage.appendChild(input);
      placeInput();
      render();
      input.focus();
      input.select();
    }
    function closeInput(): void {
      editing = null;
      input.remove();
    }
    /** The open text box goes into the marks (an empty one deletes its mark). */
    function commitText(): void {
      if (!editing) return;
      const e = editing;
      const value = input.value.trim().slice(0, 200);
      closeInput();
      const list = marks();
      if (e.index !== null && list[e.index]) {
        if (!value) {
          selected = null;
          apply(list.filter((_, i) => i !== e.index));
        } else if (value !== (list[e.index] as TextMark).text) {
          const next = list.slice();
          next[e.index] = { ...(list[e.index] as TextMark), text: value };
          selected = e.index;
          apply(next);
        } else render();
        return;
      }
      if (!value) return render();
      const m: TextMark = { id: markId(), kind: "text", color: e.color, width: strokeFor(size, widthIndex), x: e.x, y: e.y, size: e.size, text: value };
      selected = list.length;
      apply([...list, m]);
    }
    function cancelText(): void {
      if (!editing) return;
      closeInput();
      render();
    }
    input.addEventListener("input", () => placeInput());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        commitText();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelText();
      } else e.stopPropagation();
    });
    input.addEventListener("blur", () => {
      // Clicking a toolbar button or elsewhere in the window keeps what was written.
      if (editing) commitText();
    });

    // ------------------------------------------------------------ pointer
    const toPic = (e: PointerEvent | MouseEvent): Point => {
      const r = stage.getBoundingClientRect();
      return [Math.round(((e.clientX - r.left) / scale) * 10) / 10, Math.round(((e.clientY - r.top) / scale) * 10) / 10];
    };
    const handleAt = (m: Mark, p: Point): HandleId | null => {
      const tol = TOL / scale;
      const hd = handlesOf(m, measureText).find((x) => Math.abs(x.x - p[0]) <= tol && Math.abs(x.y - p[1]) <= tol);
      return hd?.id ?? null;
    };
    stage.addEventListener("mousedown", (e) => {
      // The stage takes no focus (the text box keeps it).
      if (e.target !== input) e.preventDefault();
    });
    stage.addEventListener("pointerdown", (e) => {
      if (!img || e.button !== 0 || e.target === input) return;
      const p = toPic(e);
      const tol = TOL / scale;
      // 1. A text box is open: it is committed first.
      const hadText = !!editing;
      commitText();
      const list = marks();
      // 2. The Text tool on a text mark: rewrite it.
      if (tool === "text") {
        const i = topMarkAt(list, p, tol, measureText);
        if (i >= 0 && list[i].kind === "text") {
          e.preventDefault();
          openText(i, p);
          return;
        }
      }
      const m = sel();
      const startDrag = (mode: "move" | "resize", index: number, handle?: HandleId) => {
        drag = { mode, index, handle, start: p, orig: list[index], before: list, moved: false };
        selected = index;
        stage.setPointerCapture(e.pointerId);
        render();
      };
      // 3. A handle of the selected mark: resize.
      const onHandle = (e.target as HTMLElement).closest?.("[data-handle]") as HTMLElement | null;
      if (m && selected !== null) {
        const hd = (onHandle?.dataset.handle as HandleId | undefined) ?? handleAt(m, p);
        if (hd) return startDrag("resize", selected, hd);
        // 4. Its body: move.
        if (topMarkAt([m], p, tol, measureText) === 0) return startDrag("move", selected);
      }
      // 5. Select tool: the mark on top under the pointer, or nothing.
      if (tool === "select") {
        const i = topMarkAt(list, p, tol, measureText);
        if (i >= 0) return startDrag("move", i);
        selected = null;
        render();
        return;
      }
      // 6. Text tool: a new text box here (a click that only closed one does not open another).
      if (tool === "text") {
        if (hadText) return;
        openText(null, p);
        return;
      }
      // 7. A drawing tool: a new mark.
      selected = null;
      const base = { id: markId(), color, width: strokeFor(size, widthIndex) };
      const mark: Mark =
        tool === "pen" || tool === "highlight"
          ? { ...base, kind: tool, points: [p] }
          : { ...base, kind: tool as "arrow" | "line" | "rect" | "ellipse", x1: p[0], y1: p[1], x2: p[0], y2: p[1] };
      drag = { mode: "draw", mark, start: p };
      stage.setPointerCapture(e.pointerId);
      render();
    });
    stage.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const p = toPic(e);
      if (drag.mode === "draw") {
        const m = drag.mark;
        if (m.kind === "pen" || m.kind === "highlight") {
          const last = m.points[m.points.length - 1];
          if (Math.hypot(p[0] - last[0], p[1] - last[1]) * scale < 1) return;
          drag.mark = { ...m, points: [...m.points, p] };
        } else if (isBoxMark(m)) drag.mark = { ...m, x2: p[0], y2: p[1] };
        render();
        return;
      }
      // From the mark as it was at pointer down plus the whole delta (never accumulated).
      const next = drag.before.slice();
      next[drag.index] = drag.mode === "resize" && drag.handle ? resizeMark(drag.orig, drag.handle, p, measureText, size) : moveMark(drag.orig, p[0] - drag.start[0], p[1] - drag.start[1]);
      drag.moved = true;
      live = next;
      render();
    });
    const endDrag = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.mode === "draw") {
        let m = d.mark;
        const b = markBox(m);
        const small = isBoxMark(m) ? Math.hypot(m.x2 - m.x1, m.y2 - m.y1) * scale < 4 : Math.hypot(b.right - b.left, b.bottom - b.top) * scale < 4;
        if (small) return render();
        if (m.kind === "pen" || m.kind === "highlight") m = { ...m, points: thinPoints(m.points) };
        selected = marks().length;
        apply([...marks(), m]);
        return;
      }
      const next = live;
      live = null;
      if (d.moved && next) apply(next);
      else render();
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    stage.addEventListener("dblclick", (e) => {
      if (!img || e.target === input) return;
      const p = toPic(e);
      const i = topMarkAt(marks(), p, TOL / scale, measureText);
      if (i >= 0 && marks()[i].kind === "text") openText(i, p);
    });

    // ------------------------------------------------------------ keys
    dlg.addEventListener("cancel", (e) => {
      // Esc with a text box open closes only the box.
      if (editing) {
        e.preventDefault();
        cancelText();
      }
    });
    dlg.addEventListener("close", () => finish(null));
    // On the document while open: a button that went disabled (Delete, Back to original) drops the focus out of the dialog.
    const onKey = (e: KeyboardEvent) => {
      if (e.target === input || !dlg.open) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.altKey) {
        if (k === "z" && !e.shiftKey) doUndo();
        else if ((k === "z" && e.shiftKey) || k === "y") doRedo();
        else return;
      } else if (e.altKey) return;
      else if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
      else if (e.key.startsWith("Arrow")) {
        const n = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -n : e.key === "ArrowRight" ? n : 0;
        const dy = e.key === "ArrowUp" ? -n : e.key === "ArrowDown" ? n : 0;
        nudge(dx / scale, dy / scale);
      } else if (e.key === "Enter") {
        if ((e.target as HTMLElement).closest("button")) return;
        void confirm();
      } else {
        const tl = TOOLS.find((d) => d.key === e.key.toUpperCase() && e.key.length === 1);
        if (!tl) return;
        pickTool(tl.id);
      }
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);

    // ------------------------------------------------------------ confirm
    async function confirm(): Promise<void> {
      if (!img || confirmBtn.disabled) return;
      commitText();
      confirmBtn.disabled = true;
      try {
        const marked = await flatten(img, size, doc.marks);
        finish({ marked, marks: doc.marks, size });
      } catch (e) {
        confirmBtn.disabled = false;
        finish(null, e as Error);
      }
    }

    (window as unknown as Record<string, unknown>).__chrisMarkup = () => structuredClone(marks());
    document.body.appendChild(dlg);
    dlg.showModal();
    render();

    // ------------------------------------------------------------ the picture
    void (async () => {
      try {
        let src: string;
        if (typeof o.base === "string") src = o.base;
        else {
          const blob = o.base instanceof Blob ? o.base : await o.base();
          src = urlToRevoke = URL.createObjectURL(blob);
        }
        if (settled) return;
        const im = await loadImage(src);
        if (settled) return;
        img = im;
        size = { width: im.naturalWidth, height: im.naturalHeight };
        textSize = defaultTextSize(size);
        stage.classList.remove("loading");
        confirmBtn.disabled = false;
        window.addEventListener("resize", layout);
        layout();
      } catch (e) {
        finish(null, e as Error);
      }
    })();
  });
}
