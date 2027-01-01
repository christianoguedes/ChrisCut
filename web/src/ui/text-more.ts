/**
 * The editor's "More actions" panel and Highlights (docs/TEXT-JOURNEY.md, E3): four
 * groups of items, each opening one step alone ("Back to the text"), and the
 * highlights for short videos (pattern 3 while the AI looks; each card can play its
 * stretch or become a project of its own).
 *
 * The panel covers the editor's text in the content column; the editor (text-screen.ts)
 * owns it and opens it from its toolbar.
 */
import { buildScript, deleteTokens, type ScriptDoc, type ScriptSources } from "../../../src/core/script.js";
import { applyJumpZoom, removeJumpZoom } from "../../../src/core/text-journey.js";
import { deleteClip, lengthOf, trimEnd, trimStart } from "../../../src/core/edit.js";
import { toSrt } from "../../../src/core/srt.js";
import { folderName } from "../../../src/core/folder-names.js";
import type { Project } from "../../../src/schema/project.js";
import type { SourceInfo } from "../../../src/core/timeline.js";
import { t, tn } from "../../../src/i18n/index.js";
import { api, textAiFailure } from "../api.js";
import { desktop } from "../desktop.js";
import { skeletonCards, topJobs, type SkeletonCards } from "./ai-busy.js";
import { fmtDuration, h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { openMenu } from "./menu.js";
import { cutsHidden, setTextPrefs, type FooterSpec, type TextCtx, type TextPlayback } from "./text-mode.js";

/** What the panel needs from the editor around it. */
export interface TextMoreEnv {
  /** The editor's Captions tab; with `act`, that button of its line row is pressed too (E2 actions). */
  captions(act?: string): void;
  /** The panel closed (back to the text). */
  closed(): void;
  /** The highlights view opened or closed (the editor changes its assistant chips). */
  viewChanged?(view: "menu" | "highlights" | null): void;
}

interface MoreGroup {
  group: string;
  /** One of the kind colours of 3.8 for the heading. */
  color: string;
  items: { act: string; icon: string; label: string; tip: string }[];
}
/** The ten items of E3, in their four groups (spec table, in order). */
function groups(): MoreGroup[] {
  return [
    {
      group: t("textMore.groupBuild"),
      color: "pausa",
      items: [
        { act: "more-sources", icon: "film", label: t("textMore.sources"), tip: t("textMore.sourcesTip") },
        { act: "more-passages", icon: "split", label: t("textMore.passages"), tip: t("textMore.passagesTip") },
      ],
    },
    {
      group: t("textMore.groupTrim"),
      color: "hesitacao",
      items: [
        { act: "more-cuts", icon: "bulb", label: t("textMore.cuts"), tip: t("textMore.cutsTip") },
        { act: "more-fit", icon: "stopwatch", label: t("textMore.fit"), tip: t("textMore.fitTip") },
        { act: "more-jumps", icon: "zoomIn", label: t("textMore.jumps"), tip: t("textMore.jumpsTip") },
      ],
    },
    {
      group: t("textMore.groupCaption"),
      color: "som",
      items: [
        { act: "more-style", icon: "caption", label: t("textMore.style"), tip: t("textMore.styleTip") },
        { act: "more-keywords", icon: "star", label: t("textMore.keywords"), tip: t("textMore.keywordsTip") },
        { act: "more-languages", icon: "globe", label: t("textMore.languages"), tip: t("textMore.languagesTip") },
      ],
    },
    {
      group: t("textMore.groupAfter"),
      color: "repeticao",
      items: [
        { act: "more-highlights", icon: "star", label: t("textMore.highlights"), tip: t("textMore.highlightsTip") },
        { act: "more-srt", icon: "download", label: t("textMore.srt"), tip: t("textMore.srtTip") },
      ],
    },
  ];
}

/** "Back to the text" for a step opened alone from More actions (params `{ alone: true }`): the footer's Back. */
export function backToText(ctx: Pick<TextCtx, "go">): NonNullable<FooterSpec["back"]> {
  return { label: t("textMore.back"), onClick: () => ctx.go("editor") };
}

// ------------------------------------------------------------ playing a stretch

let listening: (() => void) | null = null;

/**
 * Plays `[a, b)` and stops at `b` ("Listen"); with `skip`, jumps over that part
 * ("Listen without it"). A new call, or the person moving the playhead elsewhere,
 * ends the previous one. Returns its stop.
 */
export function playStretch(pb: TextPlayback, a: number, b: number, skip?: [number, number]): () => void {
  listening?.();
  let started = false;
  let gap = skip;
  const off = pb.onTime((tt) => {
    if (!started) {
      // A time from before the seek may still arrive.
      if (tt >= a - 0.3 && tt < b) started = true;
      else return;
    }
    if (gap && tt >= gap[0] - 0.02 && tt < gap[1]) {
      const to = gap[1];
      gap = undefined;
      // A seek pauses the preview: it goes on after the skipped passage.
      pb.seek(to);
      pb.play();
      return;
    }
    if (tt >= b - 0.02) {
      stop();
      pb.pause();
    }
  });
  const stop = () => {
    off();
    if (listening === stop) listening = null;
  };
  listening = stop;
  pb.pause();
  pb.seek(Math.max(0, a));
  pb.play();
  return stop;
}

// ------------------------------------------------------------ highlights (one job per project)

/** Highlights asked for at a time, and the most kept on the screen. */
const HIGHLIGHTS_STEP = 3;
const HIGHLIGHTS_MOST = 12;

interface Highlight {
  title: string;
  quote: string;
  /** 0–100: how well it holds alone, the AI's estimate, with its reason. */
  score?: number;
  reason?: string;
  /** Token keys of the first and last entry (stable while those words play). */
  fromKey: string;
  toKey: string;
}
interface HighlightState {
  job: string | null;
  /** The running job looks for more (the ones found stay on screen). */
  more: boolean;
  startedAt: number;
  usual: number;
  items: Highlight[] | null;
  error: string | null;
  /** Created project files, by highlight (`fromKey`). */
  made: Map<string, string>;
}
const states = new Map<string, HighlightState>();
const watchers = new Set<() => void>();

function stateOf(file: string): HighlightState {
  let s = states.get(file);
  if (!s) {
    s = { job: null, more: false, startedAt: 0, usual: 20, items: null, error: null, made: new Map() };
    states.set(file, s);
  }
  return s;
}
function changed(): void {
  for (const fn of [...watchers]) fn();
}
/** Highlights found for the project (E1.4's offer); refreshes `fn` when that changes. */
export function foundHighlights(file: string): number {
  return states.get(file)?.items?.length ?? 0;
}
export function onHighlights(fn: () => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

/** The score's mark on a card: the number, its reason in the tooltip; nothing when the AI gave none. */
function scoreMark(hl: Highlight): HTMLElement | null {
  if (hl.score === undefined) return null;
  const level = hl.score >= 80 ? "high" : hl.score >= 55 ? "mid" : "low";
  const tip = hl.reason ? t("textMore.scoreWhy", { reason: hl.reason }) : t("textMore.scoreTip");
  return h("span", { class: `tmo-score ${level}`, "data-score": String(hl.score), "data-tip": tip, "aria-label": `${t("textMore.score")} ${hl.score}. ${tip}`, tabindex: 0 }, String(hl.score));
}

/** Where a highlight is in a doc now (indices into `doc.tokens`), or null when its words no longer play. */
function locate(doc: ScriptDoc, hl: Highlight): { from: number; to: number; a: number; b: number } | null {
  const from = doc.tokens.findIndex((k) => k.key === hl.fromKey);
  const to = doc.tokens.findIndex((k) => k.key === hl.toKey);
  if (from < 0 || to < from || doc.tokens[from].cut || doc.tokens[to].cut) return null;
  return { from, to, a: doc.tokens[from].start, b: doc.tokens[to].end };
}

// ------------------------------------------------------------ the new project of a highlight

const EPS = 1e-6;
const round = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * A project with only the stretch `[from, to]` of the doc (indices into `doc.tokens`):
 * the words outside it are cut as the text cuts them (every track closes up, linked
 * captions follow), then whatever is left before or after the stretch is dropped and
 * the stretch starts at 0. The cuts already made inside it and its captions stay.
 */
export function stretchProject(p: Project, sources: Map<string, SourceInfo>, scripts: ScriptSources, doc: ScriptDoc, from: number, to: number, name?: string): Project {
  const inside = new Set(doc.tokens.slice(from, to + 1).map((k) => k.key));
  const outside = doc.tokens.filter((k) => !k.cut && !inside.has(k.key)).map((k) => k.key);
  let q: Project = outside.length ? deleteTokens(p, sources, doc, outside, scripts) : structuredClone(p);
  const left = buildScript(q, sources, scripts).tokens.filter((k) => !k.cut);
  const ids = new Set(left.map((k) => k.clipId));
  const speech = q.clips.filter((c) => ids.has(c.id));
  if (speech.length) {
    // From just before the first word to just after the last (not the silence around them).
    const words = left.filter((k) => k.kind !== "pause");
    const margin = 0.15;
    let a = Math.min(...speech.map((c) => c.start));
    let b = Math.max(...speech.map((c) => c.start + lengthOf(c, sources, q.assets)));
    if (words.length) {
      a = Math.max(a, Math.min(...words.map((k) => k.start)) - margin);
      b = Math.min(b, Math.max(...words.map((k) => k.end)) + margin);
    }
    for (const c of [...q.clips]) {
      const s = c.start;
      const e = s + lengthOf(c, sources, q.assets);
      if (e <= a + EPS || s >= b - EPS) q = deleteClip(q, c.id);
      else {
        if (s < a - EPS) q = trimStart(q, sources, c.id, a);
        if (e > b + EPS) q = trimEnd(q, sources, c.id, b);
      }
    }
    q = structuredClone(q);
    // Trims snap to frames: the stretch starts where its first clip now starts.
    if (q.clips.length) a = Math.min(...q.clips.map((c) => c.start));
    for (const c of q.clips) c.start = round(Math.max(0, c.start - a));
    const clipIds = new Set(q.clips.map((c) => c.id));
    q.subtitles.items = q.subtitles.items
      .filter((it) => it.end > a + EPS && it.start < b - EPS && (!it.clip || clipIds.has(it.clip)))
      .map((it) => {
        const out = { ...it, start: round(Math.max(a, it.start) - a), end: round(Math.min(b, it.end) - a) };
        if (it.words) out.words = it.words.filter((w) => w.end > a + EPS && w.start < b - EPS).map((w) => ({ ...w, start: round(Math.max(a, w.start) - a), end: round(Math.min(b, w.end) - a) }));
        return out;
      })
      .filter((it) => it.end - it.start > EPS);
  } else q = structuredClone(q);
  delete q.duration;
  delete q.editor;
  if (name) q.name = name;
  return q;
}

/** Writes a project file next to this one (POST /api/project/derive { name, project } → { file }; it is not opened). */
async function deriveProject(name: string, project: Project): Promise<{ file: string }> {
  let file: string | undefined;
  try {
    ({ file } = await api.deriveProject(name, project));
  } catch (e) {
    // The server's reason is already in the interface's language; without one, a localised reason, never "HTTP 500".
    const msg = (e as Error).message;
    throw new Error(msg && !/^HTTP \d+$/.test(msg) ? msg : t("textMore.writeFailed"));
  }
  if (!file) throw new Error(t("textMore.writeFailed"));
  return { file };
}

/** Highlight jobs canceled while the request was still being prepared (saved edit, revision). */
const canceledEarly = new Set<string>();

// ------------------------------------------------------------ the panel

export class TextMore {
  readonly el = h("div", { class: "tmo", hidden: true });
  private readonly menu = h("div", { class: "tmo-groups", role: "menu" });
  private readonly hl = h("section", { class: "tmo-hl", hidden: true });
  private readonly foot = h("div", { class: "tmo-foot" });
  private view: "menu" | "highlights" | null = null;
  private skeleton: SkeletonCards | null = null;
  /** The skeleton of a failed search (Retry draws a fresh one). */
  private failed: SkeletonCards | null = null;
  private offWatch: () => void;

  constructor(
    host: HTMLElement,
    private readonly ctx: TextCtx,
    private readonly env: TextMoreEnv,
  ) {
    const back = h("button", { type: "button", class: "btn tmo-back", "data-act": "more-back" }, inlineIcon("arrowLeft", 16), h("span", {}, t("textMore.back")));
    back.onclick = () => this.close();
    const finish = h("button", { type: "button", class: "btn tmo-finish", "data-act": "more-finish" }, inlineIcon("check", 16), h("span", {}, t("textShell.finish")));
    finish.onclick = () => ctx.finish();
    this.foot.append(back, h("div", { class: "spacer" }), finish);
    this.el.append(h("div", { class: "tmo-scroll" }, this.menu, this.hl), this.foot);
    host.append(this.el);
    this.offWatch = onHighlights(() => this.view === "highlights" && this.paintHighlights());
  }

  get isOpen(): boolean {
    return this.view !== null;
  }
  get current(): "menu" | "highlights" | null {
    return this.view;
  }

  /** Opens the panel (the four groups). */
  open(): void {
    this.show("menu");
  }

  /** Opens the Highlights (and looks for them when there are none yet). */
  highlights(): void {
    this.show("highlights");
    const s = this.state();
    if (!s.items && !s.job) this.find();
  }

  close(): void {
    if (!this.view) return;
    this.view = null;
    this.el.hidden = true;
    this.dropSkeleton();
    this.ctx.timeline.clearSelection();
    this.env.viewChanged?.(null);
    this.env.closed();
  }

  /** The editor goes away: the panel closes; a running job goes on as a top chip. */
  destroy(): void {
    const s = this.state();
    if (s.job && this.view === "highlights") this.toTopChip(s);
    this.view = null;
    this.dropSkeleton();
    this.offWatch();
    this.el.remove();
  }

  private file(): string {
    return this.ctx.store.snapshot?.file ?? "";
  }
  private state(): HighlightState {
    return stateOf(this.file());
  }

  private show(view: "menu" | "highlights"): void {
    const was = this.view;
    this.view = view;
    this.el.hidden = false;
    this.paintMenu();
    this.hl.hidden = view !== "highlights";
    if (view === "highlights") this.paintHighlights();
    else this.dropSkeleton();
    if (was !== view) this.env.viewChanged?.(view);
  }

  private paintMenu(): void {
    const proj = this.ctx.store.project;
    const jumpsOn = !!proj && cutsHidden(proj, new Map(Object.entries(this.ctx.store.media ?? {})) as Map<string, SourceInfo>);
    this.menu.replaceChildren(
      ...groups().map((g) =>
        h(
          "div",
          { class: "tmo-group" },
          h("div", { class: `tmo-head k-${g.color}` }, g.group),
          ...g.items.map((it) => {
            const on = (it.act === "more-highlights" && this.view === "highlights") || (it.act === "more-jumps" && jumpsOn);
            const b = h(
              "button",
              { type: "button", role: "menuitem", class: `tmo-item${on ? " on" : ""}`, "data-act": it.act, "data-tip": it.tip },
              inlineIcon(it.icon, 15),
              h("span", { class: "tmo-label" }, it.label),
              it.act === "more-jumps" && jumpsOn ? inlineIcon("check", 14) : null,
            );
            if (it.act === "more-jumps") b.setAttribute("aria-checked", String(jumpsOn));
            b.onclick = (e) => this.run(it.act, e);
            return b;
          }),
        ),
      ),
    );
  }

  private run(act: string, e: MouseEvent): void {
    const ctx = this.ctx;
    switch (act) {
      case "more-sources":
        return ctx.go("sources", { alone: true });
      case "more-passages":
        return this.passages(e);
      case "more-cuts":
        return ctx.go("cuts", { alone: true });
      case "more-fit":
        return ctx.go("cuts", { alone: true, level: "summary" });
      case "more-jumps":
        return this.toggleJumps();
      case "more-style":
        return ctx.go("captions", { alone: true });
      case "more-keywords":
        this.close();
        return this.env.captions("capl-keywords");
      case "more-languages":
        this.close();
        return this.env.captions("capl-translate");
      case "more-highlights":
        return this.highlights();
      case "more-srt":
        return this.exportSrt();
    }
  }

  /** S1b for one file: asks which when the edit has several. */
  private passages(e: MouseEvent): void {
    const p = this.ctx.store.project;
    const seen = new Set<string>();
    const files: string[] = [];
    for (const tok of this.ctx.doc().tokens) if (!seen.has(tok.assetId)) (seen.add(tok.assetId), files.push(tok.assetId));
    for (const id of this.ctx.doc().untranscribed) if (!seen.has(id)) (seen.add(id), files.push(id));
    const go = (assetId: string) => this.ctx.go("passages", { alone: true, assetId });
    if (files.length === 1) return go(files[0]);
    if (!files.length) return this.ctx.go("passages", { alone: true });
    const name = (id: string) => {
      const a = p.assets.find((x) => x.id === id);
      return a?.name ?? a?.path.split(/[\\/]/).pop() ?? id;
    };
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(r.left, r.bottom + 2, files.map((id) => ({ label: name(id), icon: "film", run: () => go(id) })));
  }

  /** "Hide the cuts": on (alternating zoom on the cuts made by text) or off, one undo. */
  private toggleJumps(): void {
    const store = this.ctx.store;
    const p = store.project;
    if (!p) return;
    const sources = new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
    const on = cutsHidden(p, sources);
    // Kept for the next cuts made by text (the editor's cuts follow it).
    setTextPrefs({ jumpZoom: !on });
    const next = on ? removeJumpZoom(p) : applyJumpZoom(p, sources);
    if (next !== p && !store.apply(next)) this.ctx.message(t("script.editFailed"), "error");
    this.paintMenu();
  }

  /** The existing subtitle export (as the inspector's): the captions as a .srt download. */
  private exportSrt(): void {
    const p = this.ctx.store.project;
    if (!p?.subtitles.items.length) return this.ctx.message(t("textMore.noCaptions"), "warn");
    const blob = new Blob([toSrt(p.subtitles.items)], { type: "text/plain" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `${p.name ?? folderName("subtitles")}.srt` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ------------------------------------------------------------ highlights

  /** Asks the AI for 3 highlights (pattern 3 while it looks); `more`: 3 others, next to the ones found. */
  private find(more = false): void {
    const s = this.state();
    if (s.job) return;
    const kept = more ? (s.items ?? []) : [];
    const file = this.file();
    const ctx = this.ctx;
    const job = `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const doc = ctx.doc();
    let speech = 0;
    for (const k of doc.tokens) if (!k.cut && k.kind !== "pause") speech += Math.max(0, k.end - k.start);
    Object.assign(s, { job, more, startedAt: Date.now(), usual: Math.max(20, 0.06 * speech), items: more ? kept : null, error: null });
    this.paintHighlights();
    // 6.4: the request names the script revision it is about. The edit is saved first, so the
    // server's script is this doc; the answer's indices are read against it (not against a doc
    // edited meanwhile) and a highlight whose words are gone since is dropped.
    let asked: ScriptDoc = doc;
    const ask = async () => {
      await ctx.store.flush().catch(() => {});
      asked = ctx.doc();
      const { revision } = await api.textAiRevision();
      // Canceled before the request left: the server never saw this job id.
      if (canceledEarly.delete(job)) throw Object.assign(new Error(""), { code: "canceled" });
      // The ones found, as the script the server reads has them: what comes back is none of those.
      const avoid = kept.flatMap((hl) => {
        const at = locate(asked, hl);
        return at ? [{ from: at.from, to: at.to }] : [];
      });
      const ans = await api.textAiHighlights({ revision, count: HIGHLIGHTS_STEP, job, ...(avoid.length ? { avoid } : {}) });
      if (ans.revision !== revision) throw Object.assign(new Error(t("textAi.stale")), { code: "stale" });
      return ans;
    };
    ask().then(
      (ans) => {
        canceledEarly.delete(job);
        if (s.job !== job) return;
        s.job = null;
        const now = new Map(ctx.doc().tokens.map((k) => [k.key, k]));
        const alive = (key: string | undefined) => !!key && now.get(key)?.cut === false;
        const got: Highlight[] = ans.items
          .map((it) => ({ it, fromKey: asked.tokens[it.from]?.key, toKey: asked.tokens[it.to]?.key }))
          .filter((x) => alive(x.fromKey) && alive(x.toKey))
          .map(({ it, fromKey, toKey }) => ({ title: it.title, quote: it.quote, score: it.score, reason: it.reason, fromKey: fromKey!, toKey: toKey! }));
        // Best first, the new ones among the old (a stable sort: without scores the order found stays).
        const all = [...kept.filter((o) => !got.some((g) => g.fromKey === o.fromKey)), ...got];
        s.items = all.map((hl, i) => ({ hl, i })).sort((a, b) => (b.hl.score ?? -1) - (a.hl.score ?? -1) || a.i - b.i).map((x) => x.hl);
        if (more && !got.length) ctx.message(t("textMore.noMore"), "info");
        if (topJobs.has(job)) topJobs.done(job);
        changed();
      },
      (e: unknown) => {
        canceledEarly.delete(job);
        if (s.job !== job) return;
        s.job = null;
        const kind = textAiFailure(e);
        if (kind === "canceled") {
          if (topJobs.has(job)) topJobs.remove(job);
        } else if (more) {
          // The ones found stay: the failure is said, the button asks again.
          if (topJobs.has(job)) topJobs.done(job, { error: (e as Error).message });
          ctx.message((e as Error).message, "error");
        } else {
          s.error = (e as Error).message;
          if (topJobs.has(job)) topJobs.done(job, { error: s.error });
        }
        changed();
        if (kind === "canceled" && !more && this.file() === file && this.view === "highlights") this.show("menu");
      },
    );
  }

  private cancel(): void {
    const s = this.state();
    const job = s.job;
    if (!job) return;
    canceledEarly.add(job);
    void api.textAiCancel(job).catch(() => {});
  }

  /** The job goes on after the screen closed: a top chip that brings the highlights back. */
  private toTopChip(s: HighlightState): void {
    const job = s.job!;
    const ctx = this.ctx;
    topJobs.add({
      id: job,
      label: t("textMore.job"),
      progress: null,
      startedAt: s.startedAt,
      onOpen: () => ctx.go("editor", { more: "highlights" }),
      onCancel: () => void api.textAiCancel(job).catch(() => {}),
    });
  }

  private dropSkeleton(): void {
    this.skeleton?.destroy();
    this.skeleton = null;
    this.failed?.destroy();
    this.failed = null;
  }

  private paintHighlights(): void {
    if (this.view !== "highlights") return;
    const s = this.state();
    const doc = this.ctx.doc();
    const found = (s.items ?? []).map((hl) => ({ hl, at: locate(doc, hl) })).filter((x): x is { hl: Highlight; at: NonNullable<ReturnType<typeof locate>> } => !!x.at);
    const n = s.items ? found.length : HIGHLIGHTS_STEP;
    // "More": others next to these, while there is room for them.
    const moreBtn =
      s.items && found.length && found.length < HIGHLIGHTS_MOST && !s.job
        ? iconButton("plus", t("textMore.moreTip"), () => this.find(true), { cls: "sm flat", data: { act: "hl-more" } })
        : null;
    const head = h(
      "div",
      { class: "tmo-hl-head" },
      h("div", { class: "tmo-hl-line" }, h("h2", { class: "tmo-title" }, tn("textMore.title", n)), moreBtn),
      h("p", { class: "tmo-sub" }, t("textMore.sub")),
    );
    const cards = () => h("div", { class: "tmo-cards" }, ...found.map(({ hl, at }, i) => this.card(hl, at, i)));
    if (s.job && s.more && found.length) {
      this.failed?.destroy();
      this.failed = null;
      if (!this.skeleton) this.skeleton = skeletonCards(HIGHLIGHTS_STEP, { label: t("textMore.looking"), usual: s.usual, startedAt: s.startedAt, onCancel: () => this.cancel() });
      this.hl.replaceChildren(head, cards(), this.skeleton.el);
      return;
    }
    if (s.job) {
      this.failed?.destroy();
      this.failed = null;
      if (!this.skeleton) {
        this.skeleton = skeletonCards(3, { label: t("textMore.looking"), usual: s.usual, startedAt: s.startedAt, onCancel: () => this.cancel() });
      }
      this.hl.replaceChildren(head, this.skeleton.el);
      return;
    }
    if (s.error) {
      this.dropSkeleton();
      const sk = skeletonCards(3, { label: t("textMore.looking"), startedAt: s.startedAt, onCancel: () => this.show("menu") });
      sk.fail({ reason: s.error, retry: () => this.find(), forward: { label: t("textMore.back"), act: "more-back-fail", onClick: () => this.close() } });
      this.failed = sk;
      this.hl.replaceChildren(head, sk.el);
      return;
    }
    this.dropSkeleton();
    if (!found.length) {
      this.hl.replaceChildren(head, h("p", { class: "hint tmo-none" }, t("textMore.none")));
      return;
    }
    this.hl.replaceChildren(head, cards());
  }

  private card(hl: Highlight, at: { from: number; to: number; a: number; b: number }, i: number): HTMLElement {
    const ctx = this.ctx;
    const s = this.state();
    const listen = h("button", { type: "button", class: "btn sm tmo-btn", "data-act": "hl-listen", "data-tip": t("textMore.listenTip") }, inlineIcon("play", 14), h("span", {}, t("textMore.listen")));
    listen.onclick = () => playStretch(ctx.playback, at.a, at.b);
    const made = s.made.get(hl.fromKey);
    const action = made
      ? h("button", { type: "button", class: "btn sm tmo-btn", "data-act": "hl-open", "data-tip": t("textMore.openTip") }, inlineIcon("folder", 14), h("span", {}, t("textMore.open")))
      : h("button", { type: "button", class: "btn sm tmo-btn", "data-act": "hl-new", "data-tip": t("textMore.newProjectTip") }, inlineIcon("plus", 14), h("span", {}, t("textMore.newProject")));
    action.onclick = () => void (made ? this.openProject(made) : this.newProject(hl, at, action));
    const card = h(
      "div",
      { class: "tmo-card", "data-hl": String(i) },
      h("div", { class: "tmo-card-head" }, h("span", { class: "tmo-card-title" }, hl.title), scoreMark(hl), h("span", { class: "tmo-card-dur" }, fmtDuration(at.b - at.a))),
      h("p", { class: "tmo-quote" }, `“${hl.quote}”`),
      h("div", { class: "tmo-card-acts" }, listen, action),
    );
    card.onmouseenter = () => ctx.timeline.setSelection(at.a, at.b);
    card.onmouseleave = () => ctx.timeline.clearSelection();
    return card;
  }

  private async newProject(hl: Highlight, at: { from: number; to: number }, btn: HTMLButtonElement): Promise<void> {
    const ctx = this.ctx;
    const store = ctx.store;
    const p = store.project;
    if (!p) return;
    btn.disabled = true;
    try {
      const sources = new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
      const doc = ctx.doc();
      const project = stretchProject(p, sources, ctx.scripts(), doc, at.from, at.to, hl.title);
      await store.flush().catch(() => {});
      const { file } = await deriveProject(hl.title, project);
      this.state().made.set(hl.fromKey, file);
      ctx.message(t("textMore.created", { name: hl.title }), "info");
      this.paintHighlights();
    } catch (e) {
      btn.disabled = false;
      ctx.message(t("textMore.createFailed", { reason: (e as Error).message }), "error");
    }
  }

  /** Opens the new project (as "Open project" does: this one is saved first). */
  private async openProject(file: string): Promise<void> {
    await this.ctx.store.flush().catch(() => {});
    try {
      if (desktop?.openRecent) return await desktop.openRecent(file);
      await api.openProject(file);
      location.reload();
    } catch (e) {
      this.ctx.message((e as Error).message, "error");
    }
  }
}
