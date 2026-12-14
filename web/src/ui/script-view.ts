/**
 * ScriptView: the read-only text of a script doc (docs/TEXT-JOURNEY.md, 6.5), used by
 * the journey screens (Automatic, Passages, Transcribing, Finding cuts, Review).
 * Marks (struck, dotted, wavy, pick, dim, reading), word clicks, mark clicks and
 * drag ranges; lazy paragraphs so 10 000 words stay fast. The editor keeps its own
 * renderer (text-screen.ts).
 *
 * Layout: the file name above its first paragraph, then paragraphs with their time in
 * the left margin. A block of the doc is one file run (one clip after another of the
 * same file), so a long file is one block: it is split into paragraphs of a few
 * sentences here, and each paragraph gets its words only when it comes near the
 * visible part of the scroller (an empty paragraph keeps an estimated height).
 */
import type { ScriptDoc, ScriptToken } from "../../../src/core/script.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";

export type MarkLook = "struck" | "dotted" | "wavy" | "pick" | "dim" | "reading";
export interface ScriptMark {
  look: MarkLook;
  color?: string;
  id?: string;
}
export interface ScriptViewOptions {
  doc: ScriptDoc;
  marks?: Map<string, ScriptMark>; // by token key
  times?: boolean; // time of each paragraph in the margin (default true)
  fileHeaders?: boolean; // file name above its first paragraph (default true)
  onWord?(key: string, ev: MouseEvent): void; // plain click
  onMark?(id: string, anchor: HTMLElement): void; // click on a marked stretch (S2c popover)
  onRange?(keys: string[]): void; // click-and-drag selection (S1b)
  /** Name (and type, for the icon) of a file, for the file headers. Without it the header shows the asset id. */
  asset?(assetId: string): { name: string; type?: string } | undefined;
}

/** A paragraph starts after a sentence end once it has this many words… */
const PARA_WORDS = 40;
/** …and is cut anyway at this many (a transcript with no punctuation). */
const PARA_MAX = 120;
/** Words drawn at once when the view opens, before any scrolling. */
const FIRST_WORDS = 600;
/** How far (px) outside the visible part paragraphs are filled ahead of the scroll. */
const AHEAD = 800;
/** Estimated line height (px) and characters per line of an empty paragraph. */
const LINE_PX = 34;
const LINE_CHARS = 70;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;

interface Para {
  block: number;
  tokens: ScriptToken[];
  start: number;
  /** The file name goes above it. */
  header: boolean;
  /** Same text and time: the element can be kept on a new doc. */
  sig: string;
}
interface ParaEl {
  para: Para;
  el: HTMLElement;
  text: HTMLElement;
  filled: boolean;
  /** Marks it was painted with. */
  marks: string;
}

const fmtS = (s: number) => `${fmtNumber(s, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

/** m:ss (h:mm:ss past an hour), seconds rounded down: the time a paragraph starts. */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec + 1e-6));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

function markSig(m: ScriptMark | undefined): string {
  return m ? `${m.look}\u0001${m.color ?? ""}\u0001${m.id ?? ""}` : "";
}

/** The nearest ancestor that scrolls vertically (null: the page). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") return p;
  }
  return null;
}

/** The doc's blocks split into paragraphs of a few sentences. */
function paragraphs(doc: ScriptDoc, headers: boolean): Para[] {
  const out: Para[] = [];
  let prevAsset: string | null = null;
  doc.blocks.forEach((b, bi) => {
    let cur: ScriptToken[] = [];
    let words = 0;
    let first = true;
    const flush = () => {
      if (!cur.length) return;
      const played = cur.find((k) => !k.cut);
      const start = first ? b.start : played ? played.start : (out[out.length - 1]?.start ?? b.start);
      const header = headers && first && b.assetId !== prevAsset;
      const sig = `${b.assetId}\u0002${header ? 1 : 0}\u0002${fmtClock(start)}\u0002${cur.map((k) => `${k.key}\u0001${k.kind}\u0001${k.cut ? 1 : 0}\u0001${k.text}`).join("\u0002")}`;
      out.push({ block: bi, tokens: cur, start, header, sig });
      first = false;
      cur = [];
      words = 0;
    };
    for (const k of b.tokens) {
      cur.push(k);
      if (k.kind === "word") words++;
      if ((words >= PARA_WORDS && k.kind === "word" && SENTENCE_END.test(k.text.trim())) || words >= PARA_MAX) flush();
    }
    flush();
    prevAsset = b.assetId;
  });
  return out;
}

export class ScriptView {
  private o: ScriptViewOptions;
  private root: HTMLElement;
  private paras: ParaEl[] = [];
  /** Token key → its paragraph (index in `paras`). */
  private where = new Map<string, number>();
  /** Token key → its place in `doc.tokens`. */
  private index = new Map<string, number>();
  /** Token key → its element (filled paragraphs only). */
  private els = new Map<string, HTMLElement>();
  private io: IntersectionObserver | null = null;
  private now: string | null = null;
  private current: string | null = null;
  private drag: { from: string; x: number; y: number; moved: boolean; to?: string } | null = null;
  private selEls: HTMLElement[] = [];
  private destroyed = false;

  constructor(host: HTMLElement, o: ScriptViewOptions) {
    this.o = { ...o };
    this.root = h("div", { class: "sv", role: "document", "aria-label": t("scriptView.label") });
    this.root.addEventListener("mousedown", this.onDown);
    host.append(this.root);
    this.build();
  }

  /** Repaints only what changed. */
  update(o: Partial<ScriptViewOptions>): void {
    if (this.destroyed) return;
    const layout = ("times" in o && (o.times ?? true) !== (this.o.times ?? true)) || ("fileHeaders" in o && (o.fileHeaders ?? true) !== (this.o.fileHeaders ?? true));
    const docChanged = "doc" in o && o.doc !== this.o.doc;
    Object.assign(this.o, o);
    if (layout) {
      for (const p of this.paras) p.el.remove();
      this.paras = [];
    }
    if (layout || docChanged) this.build();
    else if ("marks" in o) this.repaintMarks();
    else if ("asset" in o) for (const p of this.paras) if (p.para.header) this.paintHeader(p);
  }

  /** Highlights the word being played. */
  setPlayhead(tokenKey: string | null): void {
    if (tokenKey === this.now) return;
    if (this.now) this.els.get(this.now)?.classList.remove("now");
    this.now = tokenKey;
    if (tokenKey) this.els.get(tokenKey)?.classList.add("now");
  }

  /** Scrolls it into view. */
  reveal(tokenKey: string): void {
    const i = this.where.get(tokenKey);
    if (i === undefined) return;
    // The paragraph and its neighbours get their real height before the jump.
    for (let j = Math.max(0, i - 2); j <= Math.min(this.paras.length - 1, i + 2); j++) this.fill(this.paras[j]);
    const el = this.els.get(tokenKey);
    el?.scrollIntoView({ block: "center", inline: "nearest" });
  }

  /**
   * Outlines the marked stretch with this mark id (the current cut of S2c, from ◀ ▶ or a
   * click); null takes the outline away.
   */
  setCurrent(markId: string | null): void {
    this.current = markId;
    for (const el of this.root.querySelectorAll(".sv-mark.cur")) el.classList.remove("cur");
    if (markId === null) return;
    for (const el of this.root.querySelectorAll<HTMLElement>(".sv-mark[data-mark]")) if (el.dataset.mark === markId) el.classList.add("cur");
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.io?.disconnect();
    this.io = null;
    this.endDrag();
    this.root.removeEventListener("mousedown", this.onDown);
    this.root.remove();
    this.paras = [];
    this.els.clear();
    this.where.clear();
  }

  // ------------------------------------------------------------ layout

  /** Lays the paragraphs out again, keeping the elements of those whose text did not change. */
  private build(): void {
    const scroller = scrollParent(this.root);
    const scroll = scroller?.scrollTop ?? 0;
    const old = new Map<string, ParaEl[]>();
    for (const p of this.paras) {
      const list = old.get(p.para.sig) ?? [];
      list.push(p);
      old.set(p.para.sig, list);
    }
    if (!this.io || this.ioRoot !== scroller) this.observe(scroller);
    const next: ParaEl[] = [];
    this.where.clear();
    this.els.clear();
    this.index = new Map(this.o.doc.tokens.map((k, i) => [k.key, i]));
    for (const para of paragraphs(this.o.doc, this.o.fileHeaders ?? true)) {
      const kept = old.get(para.sig)?.shift();
      const pe = kept ? { ...kept, para } : this.paraEl(para);
      const i = next.length;
      pe.el.dataset.p = String(i);
      next.push(pe);
      for (const k of para.tokens) this.where.set(k.key, i);
      if (pe.filled) pe.text.querySelectorAll<HTMLElement>(".sv-w[data-k]").forEach((el) => this.els.set(el.dataset.k!, el));
    }
    for (const list of old.values()) for (const p of list) {
      this.io?.unobserve(p.el);
      p.el.remove();
    }
    // In order, moving only what is out of place.
    let prev: Element | null = null;
    for (const p of next) {
      const want: Element | null = prev ? prev.nextElementSibling : this.root.firstElementChild;
      if (want !== p.el) {
        if (prev) prev.after(p.el);
        else this.root.prepend(p.el);
      }
      prev = p.el;
    }
    this.paras = next;
    let words = 0;
    for (const p of next) {
      if (words >= FIRST_WORDS) break;
      this.fill(p);
      words += p.para.tokens.length;
    }
    this.repaintMarks();
    if (this.now) this.els.get(this.now)?.classList.add("now");
    if (scroller) scroller.scrollTop = scroll;
  }

  private ioRoot: HTMLElement | null | undefined = undefined;
  private observe(scroller: HTMLElement | null): void {
    this.io?.disconnect();
    this.ioRoot = scroller;
    if (typeof IntersectionObserver === "undefined") return;
    this.io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const p = this.paras[Number((e.target as HTMLElement).dataset.p)];
          if (p && p.el === e.target) this.fill(p);
        }
      },
      { root: scroller, rootMargin: `${AHEAD}px 0px ${AHEAD}px 0px` },
    );
    for (const p of this.paras) if (!p.filled) this.io.observe(p.el);
  }

  private paraEl(para: Para): ParaEl {
    const text = h("p", { class: "sv-text" });
    const row = h("div", { class: "sv-row" });
    if (this.o.times ?? true) row.append(h("div", { class: "sv-time" }, fmtClock(para.start)));
    row.append(text);
    const el = h("div", { class: "sv-para" });
    if (para.header) el.append(h("div", { class: "sv-file" }));
    el.append(row);
    const chars = para.tokens.reduce((n, k) => n + k.text.length + 1, 0);
    text.style.minHeight = `${Math.max(1, Math.ceil(chars / LINE_CHARS)) * LINE_PX}px`;
    const pe: ParaEl = { para, el, text, filled: false, marks: "" };
    if (para.header) this.paintHeader(pe);
    this.io?.observe(el);
    return pe;
  }

  private paintHeader(p: ParaEl): void {
    const head = p.el.querySelector<HTMLElement>(":scope > .sv-file");
    if (!head) return;
    const id = this.o.doc.blocks[p.para.block]?.assetId ?? "";
    const a = this.o.asset?.(id);
    head.replaceChildren(inlineIcon(a?.type === "audio" ? "audio" : "film", 13), h("span", { class: "sv-file-name" }, a?.name ?? id));
  }

  private marksOf(p: Para): string {
    const marks = this.o.marks;
    if (!marks?.size) return "";
    let s = "";
    for (const k of p.tokens) {
      const m = marks.get(k.key);
      if (m) s += `${k.key}\u0003${markSig(m)}\u0002`;
    }
    return s;
  }

  /** Puts the words of a paragraph in (once; marks repaint it). */
  private fill(p: ParaEl): void {
    if (p.filled) return;
    p.filled = true;
    this.io?.unobserve(p.el);
    this.paint(p);
    p.text.style.minHeight = "";
  }

  private repaintMarks(): void {
    for (const p of this.paras) if (p.filled && this.marksOf(p.para) !== p.marks) this.paint(p);
  }

  /** Draws the words of a paragraph, grouping each marked stretch in one element. */
  private paint(p: ParaEl): void {
    for (const k of p.para.tokens) this.els.delete(k.key);
    const marks = this.o.marks;
    const out: Node[] = [];
    let group: { sig: string; el: HTMLElement } | null = null;
    const space = () => document.createTextNode(" ");
    for (const k of p.para.tokens) {
      const m = marks?.get(k.key);
      const sig = markSig(m);
      const el = this.tokenEl(k);
      this.els.set(k.key, el);
      if (!m) {
        group = null;
        out.push(el, space());
        continue;
      }
      if (!group || group.sig !== sig) {
        const g = h("span", { class: `sv-mark sv-${m.look}` });
        if (m.color) g.style.setProperty("--mk", m.color);
        if (m.id !== undefined) {
          g.dataset.mark = m.id;
          if (m.id === this.current) g.classList.add("cur");
        }
        group = { sig, el: g };
        out.push(g, space());
      } else group.el.append(" ");
      group.el.append(el);
    }
    p.text.replaceChildren(...out);
    p.marks = this.marksOf(p.para);
    if (this.now && this.els.has(this.now)) this.els.get(this.now)!.classList.add("now");
  }

  private tokenEl(k: ScriptToken): HTMLElement {
    const empty = k.kind !== "pause" && !k.text.trim();
    const cls = ["sv-w", k.kind === "pause" ? "sv-pause" : k.kind === "event" ? "sv-event" : "", k.cut ? "cut" : "", empty ? "sv-hidden" : ""].filter(Boolean).join(" ");
    const el = h("span", { class: cls, "data-k": k.key });
    if (k.kind === "pause") {
      el.append(inlineIcon("pause", 10), fmtS(Number.parseFloat(k.text) || 0));
      el.dataset.tip = t("scriptView.pauseTip");
    } else {
      el.textContent = empty ? "·" : k.text;
      if (empty) el.dataset.tip = t("texto.hiddenWord");
    }
    if (k.cut) el.dataset.tip = t("scriptView.cutTip");
    return el;
  }

  // ------------------------------------------------------------ mouse

  private keyAt(e: MouseEvent): string | null {
    // From the point, not e.target: during a drag Chrome sends the moves to the element the press began in.
    const hit = document.elementFromPoint(e.clientX, e.clientY) ?? (e.target as Element | null);
    const el = hit?.closest<HTMLElement>(".sv-w[data-k]");
    return el && this.root.contains(el) ? (el.dataset.k ?? null) : null;
  }

  private onDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    const key = this.keyAt(e);
    if (!key) return;
    // Drags select words, never the page's text.
    if (this.o.onRange) e.preventDefault();
    this.drag = { from: key, x: e.clientX, y: e.clientY, moved: false };
    document.addEventListener("mousemove", this.onMove);
    document.addEventListener("mouseup", this.onUp);
  };

  private onMove = (e: MouseEvent): void => {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    // Without onRange a drag only selects the page's text (to copy it): no click, no range.
    if (!this.o.onRange) return;
    this.root.classList.add("dragging");
    const key = this.keyAt(e);
    if (key) d.to = key;
    this.paintSel(this.range(d.from, d.to ?? d.from));
  };

  private onUp = (e: MouseEvent): void => {
    const d = this.drag;
    this.endDrag();
    if (!d) return;
    if (d.moved) {
      const keys = this.o.onRange ? this.range(d.from, this.keyAt(e) ?? d.to ?? d.from) : [];
      if (keys.length) this.o.onRange?.(keys);
      return;
    }
    const key = this.keyAt(e) ?? d.from;
    const el = this.els.get(key);
    const mark = el?.closest<HTMLElement>(".sv-mark[data-mark]");
    if (mark && this.o.onMark) this.o.onMark(mark.dataset.mark!, mark);
    else this.o.onWord?.(key, e);
  };

  private endDrag(): void {
    this.drag = null;
    document.removeEventListener("mousemove", this.onMove);
    document.removeEventListener("mouseup", this.onUp);
    this.root.classList.remove("dragging");
    this.paintSel([]);
  }

  /** The keys from one token to another in reading order, starting and ending on a word. */
  private range(a: string, b: string): string[] {
    const toks = this.o.doc.tokens;
    let i = this.index.get(a) ?? -1;
    let j = this.index.get(b) ?? -1;
    if (i < 0 || j < 0) return [];
    if (i > j) [i, j] = [j, i];
    while (i <= j && toks[i].kind !== "word") i++;
    while (j >= i && toks[j].kind !== "word") j--;
    return i > j ? [] : toks.slice(i, j + 1).map((k) => k.key);
  }

  private paintSel(keys: string[]): void {
    for (const el of this.selEls) el.classList.remove("sel");
    this.selEls = [];
    for (const k of keys) {
      const el = this.els.get(k);
      if (!el) continue;
      el.classList.add("sel");
      this.selEls.push(el);
    }
  }
}
