/**
 * Footage search in the timeline: a field always open among the timeline's
 * tools (Ctrl/Cmd+F puts the keys in it, text selected); typing searches what
 * the footage shows and what is said in it (POST /api/footage/search), and the
 * hits drop down under the field:
 *
 *  - each hit: a picture of the moment, its time on the timeline (the file's
 *    time when that part is not in the edit), the file's name, an icon for how
 *    it was found (picture, speech, visual log) and the matched text; a weak
 *    hit is dimmed and says so in its tooltip;
 *  - Enter or a click moves the playhead there, selects the clip and puts the
 *    list away, the text staying in the field (the first place when the clip
 *    is used more than once: the other places are small chips on the hit);
 *    ↑/↓ walk the list, Esc puts it away and gives the keys back to the
 *    timeline, × empties the field; back in the field, the same list shows
 *    again, the hit gone to marked;
 *  - a hit that is not in the edit opens the media window at that moment
 *    (media-window.ts);
 *  - one quiet line under the list says how much was looked at;
 *  - without the model, what is said is still found and a discreet row offers
 *    the download (once dismissed, it stays in Settings only); the same for the
 *    model that finds what is said by its meaning (one offer row at a time, the
 *    pictures' first), shown only when a file in scope has a transcript.
 *
 * The scope is the timeline (what the clips play) unless the small toggle
 * says the whole project; remembered in this browser.
 */
import "../styles/footage.css";
import type { FootageFileStatus, FootageSearchHit, FootageSearchResponse, ModelDownloadStatus, ServerEvent } from "../../../src/server/types.js";
import { t, tn, type MessageKey } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { icon, iconButton, inlineIcon, setIcon } from "./icons.js";
import { fmtMB } from "./whisper-panel.js";

export interface FootageSearchEnv {
  store: EditorStore;
  /** Moves the playhead. */
  seek(time: number): void;
  /** Opens the media window of a file at a moment (a hit that is not in the edit). */
  openMedia(assetId: string, at: { time: number; range?: [number, number]; query?: string }): void;
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

const SCOPE_KEY = "chrisCut.footageScope";
const DEBOUNCE_MS = 250;
const HOW = { visual: ["image", "footageUi.byVisual"], speech: ["ask", "footageUi.bySpeech"], log: ["eye", "footageUi.byLog"], screen: ["textTool", "screenText.onScreen"] } as const;

/** 65.3 → "1:05", 3725 → "1:02:05". */
export function clock(s: number): string {
  const n = Math.max(0, Math.floor(s + 1e-6));
  const m = Math.floor(n / 60);
  const ss = String(n % 60).padStart(2, "0");
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The small icon that says how a hit was found (its tooltip also says when the hit is weak). */
export function howIcon(hit: Pick<FootageSearchHit, "source" | "weak" | "match" | "also">): HTMLElement {
  const [ico, key] = HOW[hit.source];
  const by = hit.match === "meaning" ? t("meaning.byMeaning") : t(key);
  const also = (hit.also ?? []).filter((w) => w !== hit.source);
  const ways = [by, ...also.map((w) => t(HOW[w][1]))];
  const tip = [...ways, ...(hit.weak ? [t("footageUi.weak")] : [])].join("\n");
  // One icon per way that found the moment: its own first, each with its tooltip.
  const el = also.length ? h("span", { class: "fq-hows", "data-tip": tip, "data-also": also.join(" ") }, inlineIcon(ico, 14, by), ...also.map((w) => inlineIcon(HOW[w][0], 14, t(HOW[w][1])))) : inlineIcon(ico, 14, tip);
  el.classList.add("fq-how");
  el.dataset.how = hit.match ?? hit.source;
  el.setAttribute("aria-label", tip);
  return el;
}

/** A hit's picture: the file at that moment (a sound has none: its icon instead). */
export function hitThumb(assetId: string, time: number, kind: string | undefined): HTMLElement {
  const box = h("span", { class: "fq-thumb" });
  if (kind !== "video" && kind !== "image") {
    box.append(inlineIcon(kind === "audio" ? "audio" : "video", 18));
    return box;
  }
  const img = h("img", { alt: "", loading: "lazy", draggable: false, src: api.footageThumbUrl(assetId, kind === "image" ? 0 : time) });
  img.addEventListener("error", () => box.replaceChildren(inlineIcon(kind, 18)));
  box.append(img);
  return box;
}

/** Every hit is a weak one: nothing that was asked for was really found. */
export const onlyWeak = (hits: readonly Pick<FootageSearchHit, "weak">[]): boolean => hits.length > 0 && hits.every((x) => !!x.weak);

/**
 * What a list shows when every hit is weak: "Nothing found", and one line that brings the weak
 * ones (a word that is nowhere in the footage listed twelve moments that "might" be it).
 */
export function weakMore(n: number, show: () => void): HTMLElement[] {
  const more = h("button", { type: "button", class: "fq-weak-more", "data-act": "fq-weak" }, tn("footageUi.weakMore", n));
  more.onclick = (e) => (e.stopPropagation(), show());
  return [h("div", { class: "fq-empty" }, t("footageUi.none")), more];
}

/** The line that says how much was looked at (nothing when there was nothing to look at). */
export function lookedLine(res: FootageSearchResponse): HTMLElement | null {
  const l = res.looked;
  if (!l.files) return null;
  if (res.model !== "ready" && !l.indexed) return h("div", { class: "fq-foot", "data-looked": "text" }, t("footageUi.lookedText"));
  const pct = l.total > 0 ? Math.min(100, Math.round((l.seconds / l.total) * 100)) : l.indexed >= l.files ? 100 : 0;
  const m = res.meaning;
  // What is said is still being read for the search by meaning: a second line of the tooltip.
  const reading = m && m.model === "ready" && m.indexed < m.files ? tn("meaning.lookedTip", m.files - m.indexed) : "";
  const w = res.screenText;
  // And the text on screen still being read.
  const screen = w && w.model === "ready" && w.indexed < w.files ? tn("screenText.lookedTip", w.files - w.indexed) : "";
  const tip = [l.indexed < l.files || pct < 100 ? t("footageUi.lookedTip", { pct }) : "", reading, screen].filter(Boolean).join("\n");
  return h("div", { class: "fq-foot", "data-looked": `${l.indexed}/${l.files}`, ...(tip ? { "data-tip": tip, "aria-label": tip } : {}) }, tn("footageUi.looked", l.files, { indexed: l.indexed }));
}

/**
 * The index being made, under the results: the file being indexed with its
 * progress bar, and how many wait (nothing when no file waits). The search
 * answers from what is already indexed meanwhile, so the person knows more is coming.
 */
export function indexProgress(files: Record<string, FootageFileStatus>, nameOf: (assetId: string) => string): HTMLElement | null {
  const all = Object.entries(files);
  const running = all.find(([, f]) => f.state === "running");
  const waiting = all.filter(([, f]) => f.state === "queued").length;
  if (!running && !waiting) return null;
  const pct = Math.round((running?.[1].progress ?? 0) * 100);
  const text = running ? t("footageUi.bgFootage", { label: nameOf(running[0]), pct }) : t("footageUi.indexWaiting");
  return h(
    "div",
    { class: "fq-prog", role: "status", "data-indexing": running ? running[0] : "", "data-pct": String(pct) },
    h("div", { class: "fq-prog-row" }, inlineIcon("refresh", 12), h("span", { class: "fq-prog-text" }, text), waiting ? h("span", { class: "fq-prog-wait" }, tn("footageUi.bgWaiting", waiting)) : null),
    h("div", { class: "fq-prog-bar" }, h("div", { style: `width:${running ? pct : 0}%` })),
  );
}

// ---------------------------------------------------------------------------
// The model's offer

/** Which model an offer row is for: its API, texts and names. */
export interface OfferKind {
  icon: string;
  tip: MessageKey;
  /** `localStorage` key of "dismissed". */
  dismissKey: string;
  /** `data-act` prefix of its buttons. */
  act: string;
  status(): Promise<ModelDownloadStatus>;
  download(): Promise<ModelDownloadStatus>;
  cancel(): Promise<ModelDownloadStatus>;
  text: { offer: MessageKey; progress: MessageKey; paused: MessageKey };
}

/** The footage search model (pictures). */
export const FOOTAGE_OFFER: OfferKind = {
  icon: "image",
  tip: "footageUi.offerTip",
  dismissKey: "chrisCut.footageOfferDismissed",
  act: "footage-offer",
  status: () => api.footageModel(),
  download: () => api.footageModelDownload(),
  cancel: () => api.footageModelCancel(),
  text: { offer: "footageUi.offer", progress: "footageUi.offerProgress", paused: "footageUi.offerPaused" },
};

/** The model that finds what is said by its meaning. */
export const MEANING_OFFER: OfferKind = {
  icon: "ask",
  tip: "meaning.onboardingTip",
  dismissKey: "chrisCut.meaningOfferDismissed",
  act: "meaning-offer",
  status: () => api.meaningModel(),
  download: () => api.meaningModelDownload(),
  cancel: () => api.meaningModelCancel(),
  text: { offer: "meaning.offer", progress: "meaning.offerProgress", paused: "meaning.offerPaused" },
};

/** The model that reads the text on screen. */
export const SCREEN_TEXT_OFFER: OfferKind = {
  icon: "textTool",
  tip: "screenText.onboardingTip",
  dismissKey: "chrisCut.screenTextOfferDismissed",
  act: "screen-text-offer",
  status: () => api.screenTextModel(),
  download: () => api.screenTextModelDownload(),
  cancel: () => api.screenTextModelCancel(),
  text: { offer: "screenText.offer", progress: "screenText.offerProgress", paused: "screenText.offerPaused" },
};

/**
 * The discreet row that offers a search model where the person reaches for
 * it: download (with the size), then the progress with a pause, resumable. It
 * shows nothing once the model is there, or after the person dismissed it.
 */
export class ModelOffer {
  readonly el = h("div", { class: "fq-offer", hidden: true });
  private st: ModelDownloadStatus | null = null;
  private timer = 0;
  private shown = false;
  private readonly text = h("span", { class: "fq-offer-text" });
  private readonly bar = h("div", { class: "rm-bar fq-offer-bar", hidden: true }, h("i", {}));
  private readonly download: HTMLButtonElement;
  private readonly pause: HTMLButtonElement;
  private readonly dismiss: HTMLButtonElement;
  private readonly warn = inlineIcon("warning", 13);

  /** `ready`: the model has just become usable (the search can use it now). */
  constructor(
    private readonly kind: OfferKind,
    private readonly o: { ready(): void; message(text: string, kind?: "error" | "warn" | "info"): void },
  ) {
    this.download = iconButton("download", "", () => void this.act(() => kind.download()), { cls: "sm flat", data: { act: `${kind.act}-download` } });
    this.pause = iconButton("pause", t("reframe.modelPause"), () => void this.act(() => kind.cancel()), { cls: "sm flat", data: { act: `${kind.act}-pause` } });
    this.dismiss = iconButton("close", t("footageUi.offerDismiss"), () => this.dismissed(), { cls: "sm flat", data: { act: `${kind.act}-dismiss` } });
    this.el.dataset.offer = kind.act;
    this.warn.classList.add("fq-offer-warn");
    this.warn.hidden = true;
    const ico = inlineIcon(kind.icon, 14, t(kind.tip));
    ico.classList.add("fq-offer-ico");
    this.el.append(ico, h("div", { class: "fq-offer-main" }, this.text, this.bar), this.warn, this.download, this.pause, this.dismiss);
  }

  get wasDismissed(): boolean {
    return localStorage.getItem(this.kind.dismissKey) === "1";
  }

  /** The row is on screen (or about to be: its state is being asked). */
  get visible(): boolean {
    return this.shown;
  }

  /** Called with every answer of the search: the model's state as the server sees it. */
  show(model: string): void {
    this.shown = model !== "ready" && !this.wasDismissed;
    if (!this.shown) return this.hide();
    void this.refresh();
  }

  hide(): void {
    this.shown = false;
    clearTimeout(this.timer);
    this.el.hidden = true;
  }

  private dismissed(): void {
    localStorage.setItem(this.kind.dismissKey, "1");
    this.hide();
  }

  private async act(fn: () => Promise<ModelDownloadStatus>): Promise<void> {
    try {
      this.st = await fn();
    } catch (e) {
      this.o.message((e as Error).message, "error");
    }
    this.render();
  }

  private async refresh(): Promise<void> {
    try {
      this.st = await this.kind.status();
    } catch {
      return; // the next search asks again
    }
    this.render();
  }

  private render(): void {
    clearTimeout(this.timer);
    const st = this.st;
    if (!st || !this.shown) return;
    if (st.installed) {
      this.hide();
      this.o.ready();
      return;
    }
    const size = fmtMB(st.size);
    const dl = st.downloading;
    const pct = Math.floor(((dl?.received ?? st.partial ?? 0) / Math.max(1, st.size)) * 100);
    const k = this.kind.text;
    this.text.textContent = dl ? t(k.progress, { pct }) : st.partial ? t(k.paused, { pct }) : t(k.offer, { size });
    this.el.dataset.state = (st as ModelDownloadStatus & { state?: string }).state ?? "";
    this.bar.hidden = !dl && !st.partial;
    (this.bar.firstChild as HTMLElement).style.width = `${pct}%`;
    // The buttons stay (shown, hidden, retitled): made again they would move under the mouse.
    const tip = st.partial ? t("reframe.modelResume", { pct }) : t("reframe.modelDownload", { size });
    this.download.dataset.tip = tip;
    this.download.setAttribute("aria-label", tip);
    this.download.hidden = !!dl;
    this.pause.hidden = !dl;
    this.dismiss.hidden = !!dl;
    this.warn.hidden = !st.error || !!dl;
    if (st.error) {
      this.warn.dataset.tip = st.error;
      this.warn.setAttribute("aria-label", st.error);
    }
    this.el.hidden = false;
    if (dl) this.timer = window.setTimeout(() => void this.refresh(), 400);
  }
}

// ---------------------------------------------------------------------------
// The field and its results

/** One line of the list: a hit and where Enter takes it (null: not in the edit). */
interface Row {
  hit: FootageSearchHit;
  place: { clip: string; time: number } | null;
  el: HTMLElement;
}

export class FootageSearch {
  /** The field, for the timeline's toolbar (always there). */
  readonly el: HTMLElement;
  private readonly box: HTMLElement;
  private readonly input: HTMLInputElement;
  /** Empties the field (shown only while there is text). */
  private readonly clearBtn: HTMLButtonElement;
  private readonly lens = inlineIcon("search", 15);
  private readonly scopeBtn: HTMLButtonElement;
  private readonly drop = h("div", { class: "fq-drop", role: "listbox", hidden: true });
  private readonly list = h("div", { class: "fq-list" });
  private readonly foot = h("div", { class: "fq-foot-slot" });
  /** The index being made (footage events), shown under the results. */
  private readonly progress = h("div", { class: "fq-prog-slot" });
  private indexFiles: Record<string, FootageFileStatus> = {};
  private indexLoaded = false;
  private readonly offer: ModelOffer;
  private readonly meaningOffer: ModelOffer;
  private readonly screenOffer: ModelOffer;
  private scope: "timeline" | "library" = localStorage.getItem(SCOPE_KEY) === "library" ? "library" : "timeline";
  private rows: Row[] = [];
  /** Weak hits kept back while they are all there is, and the query they were asked to show for. */
  private weakRows: Row[] = [];
  private weakShown = "";
  private active = -1;
  /** The query the list on show answers. */
  private answered = "";
  private timer = 0;
  private seq = 0;
  private busy = false;
  /** Enter was pressed before the answer came: go to the first hit when it does. */
  private goWhenReady = false;

  constructor(private readonly env: FootageSearchEnv) {
    this.input = h("input", { type: "text", class: "fq-input", placeholder: t("footageUi.placeholder"), "aria-label": t("footageUi.searchTip"), spellcheck: false, autocomplete: "off" });
    this.scopeBtn = iconButton("layers", "", () => this.toggleScope(), { cls: "sm flat fq-scope", data: { act: "footage-scope" } });
    this.clearBtn = iconButton("close", t("footageUi.clear"), () => this.clear(), { cls: "sm flat", data: { act: "footage-clear" } });
    this.clearBtn.hidden = true;
    this.lens.classList.add("fq-lens");
    this.lens.dataset.tip = t("footageUi.searchTip");
    this.lens.dataset.key = "Ctrl+F";
    this.box = h("div", { class: "fq-box", role: "search" }, this.lens, this.input, this.clearBtn, this.scopeBtn);
    this.el = h("div", { class: "fq" }, this.box);
    this.offer = new ModelOffer(FOOTAGE_OFFER, { ready: () => this.run(true), message: env.message });
    this.meaningOffer = new ModelOffer(MEANING_OFFER, { ready: () => this.run(true), message: env.message });
    this.screenOffer = new ModelOffer(SCREEN_TEXT_OFFER, { ready: () => this.run(true), message: env.message });
    this.drop.append(this.list, this.progress, this.offer.el, this.meaningOffer.el, this.screenOffer.el, this.foot);
    this.showScope();

    this.input.addEventListener("input", () => ((this.clearBtn.hidden = !this.input.value), this.changed()));
    this.input.addEventListener("focus", () => (this.loadIndex(), this.showDrop()));
    this.input.addEventListener("keydown", (e) => this.onKey(e));
    // The keys stay in the field after a press on one of the buttons around it (some of them go away when pressed);
    // not after going to a hit, which put the list away and gave the keys back to the timeline.
    this.box.addEventListener("click", () => this.input.focus());
    this.drop.addEventListener("click", () => void (this.drop.hidden || this.input.focus()));
    // A press elsewhere puts the list away; the field and its text stay.
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (this.drop.hidden) return;
        const tgt = e.target as Node;
        if (this.el.contains(tgt) || this.drop.contains(tgt)) return;
        this.drop.hidden = true;
      },
      true,
    );
    window.addEventListener("resize", () => this.place());
  }

  /** The list is on screen or the keys are in the field. */
  get isOpen(): boolean {
    return !this.drop.hidden || document.activeElement === this.input;
  }

  /** Puts the keys in the field (Ctrl/Cmd+F) with its text selected; the list on show comes back. */
  open(): void {
    // The toolbar is not on screen (a sequence is open, Text mode without the timeline): nothing to open.
    if (!this.el.offsetParent) return;
    this.input.focus();
    this.input.select();
    this.showDrop();
  }

  /** The index's state, the first time the field is used (the footage events keep it current after that). */
  private loadIndex(): void {
    if (this.indexLoaded) return;
    this.indexLoaded = true;
    void api.footage().then((st) => ((this.indexFiles = st.files), this.drawProgress())).catch(() => {});
  }

  private drawProgress(): void {
    const el = indexProgress(this.indexFiles, (id) => this.nameOf(id));
    this.progress.replaceChildren(...(el ? [el] : []));
  }

  /** Puts the search away: the list goes, the keys go back to the timeline, the field and its text stay. */
  close(): void {
    clearTimeout(this.timer);
    this.seq++;
    this.setBusy(false);
    this.goWhenReady = false;
    this.drop.hidden = true;
    this.offer.hide();
    this.meaningOffer.hide();
    this.screenOffer.hide();
    this.drop.remove();
    if (document.activeElement === this.input) this.input.blur();
  }

  /** The × of the field: empties it, the keys stay there. */
  clear(): void {
    this.input.value = "";
    this.clearBtn.hidden = true;
    this.changed();
    this.input.focus();
  }

  /** The project or an index changed: the list on show is asked for again (times move with the clips, hits come as the index grows). */
  onEvent(ev: ServerEvent): void {
    // The index's progress (each step of the file being indexed, and the queue with each project change).
    if (ev.type === "footage" || ev.type === "project") {
      this.indexFiles = ev.type === "footage" ? ev.state.files : (ev.snapshot.footage ?? {});
      this.indexLoaded = true;
      this.drawProgress();
    }
    if (ev.type !== "project" || this.drop.hidden || !this.answered) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.run(true), 600);
  }

  // ---------------------------------------------------------------- the query

  private toggleScope(): void {
    this.scope = this.scope === "timeline" ? "library" : "timeline";
    localStorage.setItem(SCOPE_KEY, this.scope);
    this.showScope();
    this.input.focus();
    if (this.input.value.trim()) this.run();
  }

  private showScope(): void {
    const timeline = this.scope === "timeline";
    setIcon(this.scopeBtn, timeline ? "layers" : "folder");
    const tip = timeline ? t("footageUi.scopeTimeline") : t("footageUi.scopeLibrary");
    this.scopeBtn.dataset.tip = tip;
    this.scopeBtn.dataset.scope = this.scope;
    this.scopeBtn.setAttribute("aria-label", tip.split("\n")[0]);
    this.scopeBtn.setAttribute("aria-pressed", String(!timeline));
    this.scopeBtn.classList.toggle("on", !timeline);
  }

  private changed(): void {
    clearTimeout(this.timer);
    this.goWhenReady = false;
    if (!this.input.value.trim()) {
      this.seq++;
      this.setBusy(false);
      this.answered = "";
      this.rows = [];
      this.weakRows = [];
      this.weakShown = "";
      this.drop.hidden = true;
      return;
    }
    this.timer = window.setTimeout(() => this.run(), DEBOUNCE_MS);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.lens.innerHTML = icon(busy ? "refresh" : "search", 15);
    this.lens.classList.toggle("working", busy);
  }

  /** Asks the server now. `quiet`: the same query again (the list keeps its place while the answer comes). */
  private run(quiet = false): void {
    clearTimeout(this.timer);
    const q = this.input.value.trim();
    if (!q || !this.el.offsetParent) return;
    const seq = ++this.seq;
    if (!quiet) this.setBusy(true);
    api.footageSearch({ q, scope: this.scope, limit: 12 }).then(
      (res) => {
        if (seq !== this.seq) return;
        this.setBusy(false);
        this.render(q, res, quiet);
      },
      (e: Error) => {
        if (seq !== this.seq) return;
        this.setBusy(false);
        this.goWhenReady = false;
        this.rows = [];
        this.weakRows = [];
        this.answered = q;
        this.drop.dataset.q = q;
        this.list.replaceChildren(h("div", { class: "fq-empty error", role: "alert" }, e.message));
        this.foot.replaceChildren();
        this.showDrop();
      },
    );
  }

  // ---------------------------------------------------------------- the list

  private nameOf(assetId: string): string {
    const a = this.env.store.project.assets.find((x) => x.id === assetId);
    return a?.name ?? a?.path.split(/[\\/]/).pop() ?? assetId;
  }

  private row(hit: FootageSearchHit): Row {
    const places = hit.timeline ?? [];
    const place = places[0] ?? null;
    const kind = this.env.store.media[hit.asset]?.kind;
    const fileTime = kind === "image" ? "" : clock(hit.peak);
    const el = h("div", { class: `fq-hit${hit.weak ? " weak" : ""}${place ? "" : " out"}`, role: "option", "data-asset": hit.asset, "data-source": hit.source, "data-peak": String(hit.peak) });
    const row: Row = { hit, place, el };
    const line = h("span", { class: "fq-line" });
    if (place) {
      line.append(h("b", { class: "fq-time" }, clock(place.time)));
      // The same moment shows again further on (the file is used more than once): each place is a chip.
      for (const p of places.slice(1, 4)) {
        const tip = t("footageUi.otherPlace", { time: clock(p.time) });
        line.append(h("button", { type: "button", class: "fq-alt", "data-tip": tip, "aria-label": tip, "data-time": String(p.time), onclick: (e: MouseEvent) => (e.stopPropagation(), this.goTo(row, p)) }, clock(p.time)));
      }
      line.append(h("span", { class: "fq-file" }, this.nameOf(hit.asset)));
      if (fileTime) line.append(h("span", { class: "fq-ftime" }, fileTime));
    } else {
      const tip = t("footageUi.fileTime", { time: fileTime || this.nameOf(hit.asset) });
      line.append(h("b", { class: "fq-time file", "data-tip": tip, "aria-label": tip }, fileTime || "·"), h("span", { class: "fq-file" }, this.nameOf(hit.asset)));
    }
    el.append(hitThumb(hit.asset, hit.peak, kind), h("span", { class: "fq-what" }, line, hit.text ? h("span", { class: "fq-text" }, hit.text) : null), howIcon(hit));
    if (hit.weak) {
      el.dataset.tip = t("footageUi.weak");
      el.dataset.weak = "1";
    }
    el.addEventListener("click", () => this.go(row));
    el.addEventListener("pointermove", () => this.setActive(this.rows.indexOf(row), false));
    return row;
  }

  private render(q: string, res: FootageSearchResponse, quiet: boolean): void {
    const was = quiet && this.answered === q ? this.rows[this.active]?.hit : undefined;
    this.answered = q;
    this.drop.dataset.q = q;
    this.drop.dataset.scope = this.scope;
    const rows = res.hits.map((hit) => this.row(hit));
    // One list, in the server's order (how likely each hit is what was asked): a hit outside the edit
    // looks different (the file's time) and opens the media window, but is not put apart.
    // Weak hits alone are kept back behind one line, until asked for (once per query).
    const back = onlyWeak(res.hits) && this.weakShown !== q;
    this.rows = back ? [] : rows;
    this.weakRows = back ? rows : [];
    this.list.replaceChildren(...(this.rows.length ? this.rows.map((r) => r.el) : back ? weakMore(rows.length, () => this.showWeak()) : [h("div", { class: "fq-empty" }, t("footageUi.none"))]));
    this.foot.replaceChildren(...[lookedLine(res)].filter((x): x is HTMLElement => !!x));
    this.offer.show(res.model);
    // One offer row at a time, the pictures' first; the meaning model's only where there is something said.
    const meaningWanted = !!res.meaning && res.meaning.model !== "ready" && res.meaning.files > 0;
    this.meaningOffer.show(meaningWanted && !this.offer.visible ? res.meaning!.model : "ready");
    // Then the text on screen's, where there are pictures to read.
    const screenWanted = !!res.screenText && res.screenText.model !== "ready" && res.screenText.files > 0;
    this.screenOffer.show(screenWanted && !this.offer.visible && !this.meaningOffer.visible ? res.screenText!.model : "ready");
    const same = was ? this.rows.findIndex((r) => r.hit.asset === was.asset && r.hit.peak === was.peak && r.hit.source === was.source) : -1;
    this.active = -1;
    this.setActive(same >= 0 ? same : this.rows.length ? 0 : -1, !quiet);
    this.showDrop();
    if (this.goWhenReady) {
      this.goWhenReady = false;
      if (this.rows[0]) this.go(this.rows[0]);
    }
  }

  /** Brings the weak hits that were kept back (the line under "Nothing found", or ↓ / Enter in the field). */
  private showWeak(): void {
    if (!this.weakRows.length) return;
    this.weakShown = this.answered;
    this.rows = this.weakRows;
    this.weakRows = [];
    this.list.replaceChildren(...this.rows.map((r) => r.el));
    this.active = -1;
    this.setActive(0);
  }

  private setActive(i: number, scroll = true): void {
    if (i === this.active) return;
    this.rows[this.active]?.el.classList.remove("on");
    this.rows[this.active]?.el.removeAttribute("aria-selected");
    this.active = i;
    const el = this.rows[i]?.el;
    if (!el) return;
    el.classList.add("on");
    el.setAttribute("aria-selected", "true");
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }

  private showDrop(): void {
    if (!this.el.offsetParent || !this.answered || this.answered !== this.input.value.trim()) return;
    if (!this.drop.isConnected) document.body.appendChild(this.drop);
    this.drop.hidden = false;
    this.place();
  }

  /** Under the field, as tall as the window allows; over it when the timeline is too short. */
  private place(): void {
    if (this.drop.hidden) return;
    const r = this.box.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 440), innerWidth - 16);
    const below = innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 200 && above > below;
    Object.assign(this.drop.style, {
      left: `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`,
      width: `${width}px`,
      top: up ? "" : `${r.bottom + 4}px`,
      bottom: up ? `${innerHeight - r.top + 4}px` : "",
      maxHeight: `${Math.max(120, Math.min(460, up ? above : below))}px`,
    });
  }

  // ---------------------------------------------------------------- going to a hit

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (this.drop.hidden) return this.showDrop();
      const n = this.rows.length;
      if (n) this.setActive((this.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
      else this.showWeak();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const q = this.input.value.trim();
      if (!q) return;
      if (this.busy || this.answered !== q) {
        // The answer is on its way (or the pause before asking is not over): ask now, go when it comes.
        this.goWhenReady = true;
        if (!this.busy) this.run();
        return;
      }
      const row = this.rows[this.active] ?? this.rows[0];
      if (row) this.go(row);
      else this.showWeak();
    }
  }

  private go(row: Row): void {
    if (row.place) return this.goTo(row, row.place);
    this.setActive(this.rows.indexOf(row));
    this.close();
    // Not in the edit: the file opens at that moment, with the hit's range ready to add.
    this.env.openMedia(row.hit.asset, { time: row.hit.peak, range: [row.hit.start, row.hit.end], query: this.answered });
  }

  private goTo(row: Row, place: { clip: string; time: number }): void {
    this.setActive(this.rows.indexOf(row));
    for (const r of this.rows) r.el.classList.toggle("went", r === row);
    this.env.seek(place.time);
    if (this.env.store.project.clips.some((c) => c.id === place.clip)) this.env.store.select({ kind: "clip", id: place.clip });
    // The person is where they wanted to be: the search gets out of the way, and the keys go back to the timeline.
    this.close();
  }
}
