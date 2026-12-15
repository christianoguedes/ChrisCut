/**
 * S1 Sources (docs/TEXT-JOURNEY.md, section 5): which files go into the edit and in
 * which order. Package P8.
 *
 * The list is a draft kept in the journey (`ctx.journey.sources`): nothing changes in
 * the project until the next button, which applies the whole draft as ONE edit
 * (`applySources`, one undo), then sends the checked files without a transcript to
 * transcription and goes to S1c (or straight to S2 when nothing needs it).
 *
 * This module also holds the small helpers the other screens of this package share
 * (the draft, the transcription jobs started by the journey, the language, times).
 */
import type { JobSummary, ServerEvent, TranscribeEngine, TranscribeEngines } from "../../../../src/server/types.js";
import type { Project } from "../../../../src/schema/project.js";
import { applySources, sourceRows, type SourceRow } from "../../../../src/core/text-journey.js";
import { lengthOf } from "../../../../src/core/edit.js";
import { getLocale, t, tn } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { openMenu } from "../menu.js";
import { pickFiles } from "../filebrowser.js";
import { player } from "../player.js";
import { fmtClock } from "../script-view.js";
import { engineChooser, openTranscriptionSettings, preferredEngine, rememberEngine } from "../transcribe-engine.js";
import { registerTextScreen, setTextPrefs, textPrefs, type TextCtx, type TextScreenModule } from "../text-mode.js";
import type { JourneyState } from "../../../../src/core/text-journey.js";
import { aloneBack, aloneOf, aloneParams, toEditor } from "./alone.js";

// ------------------------------------------------------------ shared helpers (P8 screens)

/** m:ss (h:mm:ss past an hour). */
export const mss = (sec: number): string => fmtClock(sec);

/** The project's files that have a transcript (the cached bundles of the shell). */
export function transcribedSet(ctx: TextCtx): Set<string> {
  return new Set([...ctx.scripts().keys(), ...gotTranscript]);
}

/** The display name of an asset (its file name). */
export function assetName(ctx: TextCtx, assetId: string): string {
  const a = ctx.store.project?.assets.find((x) => x.id === assetId);
  const path = a?.name ?? a?.path ?? assetId;
  return path.split(/[\\/]/).pop() || assetId;
}

/** Source duration of a file (s). */
export function assetDuration(ctx: TextCtx, assetId: string): number {
  return ctx.store.media?.[assetId]?.duration ?? 0;
}

/** The URL that plays a file whole (not the proxy). */
export function assetUrl(ctx: TextCtx, assetId: string): string {
  const base = ctx.store.media?.[assetId]?.url ?? `/media/${encodeURIComponent(assetId)}`;
  return `${base}${base.includes("?") ? "&" : "?"}variant=original`;
}

/**
 * Seconds the speech clips of the timeline last (files with audio, audible, on tracks that are not muted);
 * with `only`, the clips of those files alone (Automatic: its files, W1).
 */
export function speechSeconds(p: Project, media: TextCtx["store"]["media"], only?: ReadonlySet<string>): number {
  const tracks = new Map(p.tracks.map((tr) => [tr.id, tr]));
  let sum = 0;
  for (const c of p.clips) {
    if (only && !only.has(c.asset)) continue;
    const a = p.assets.find((x) => x.id === c.asset);
    const tr = tracks.get(c.track);
    if (!a || (a.type !== "video" && a.type !== "audio") || !tr || tr.muted || c.audio.muted) continue;
    const info = media?.[a.id];
    if (info && info.kind !== "audio" && info.hasAudio === false) continue;
    sum += lengthOf(c, media ?? {}, p.assets);
  }
  return sum;
}

/** The transcription language chosen in S1 ("" = automatic), remembered in the Text preferences. */
export function transcribeLanguage(): string {
  return textPrefs().language ?? "";
}
function setTranscribeLanguage(lang: string): void {
  setTextPrefs({ language: lang });
}

/**
 * The languages offered by the Language menu: the common ones both engines
 * (ElevenLabs Scribe, Whisper) transcribe. Their names come from the browser
 * (`Intl.DisplayNames`) in the interface language.
 */
const LANGUAGES = ["pt", "en", "es", "fr", "de", "it", "nl", "pl", "ru", "uk", "tr", "ar", "hi", "ja", "ko", "zh", "id", "vi", "sv", "da", "no", "fi", "cs", "el", "he", "ro", "hu"];
export function languageName(code: string): string {
  if (!code) return t("textStart.languageAuto");
  try {
    const n = new Intl.DisplayNames([getLocale()], { type: "language" }).of(code);
    return n ? n.charAt(0).toLocaleUpperCase(getLocale()) + n.slice(1) : code;
  } catch {
    return code;
  }
}

/** Every transcribe job this journey knows of, by asset (kept across screens: the job events go to the screen on show). */
const jobs = new Map<string, JobSummary>();
/** A start that failed before any job existed (no key, a server error): its reason, by asset. */
const startErrors = new Map<string, string>();
/** Files whose transcript event arrived (their bundle may still be loading in the shell). */
const gotTranscript = new Set<string>();
/** When each job was first seen running (ms), for the time left. */
const seen = new Map<string, number>();
/** Files whose last job kept the transcript but whose AI pass failed, with the server's reason (`analysisError`). */
const passErrors = new Map<string, string>();

export const isRunning = (j: JobSummary | undefined): boolean => !!j && (j.status === "queued" || j.status === "running");

/** The journey's view of the transcription of one file. */
export function fileJob(assetId: string): { job?: JobSummary; error?: string; since?: number } {
  const job = jobs.get(assetId);
  const error = job?.status === "error" ? (job.error ?? t("transcription.failed")) : startErrors.get(assetId);
  return { job, error, since: seen.get(assetId) };
}

/** Why the file's last AI pass failed (its transcript is kept), or undefined. */
export const passError = (assetId: string): string | undefined => passErrors.get(assetId);

function track(assetId: string, job: JobSummary): void {
  const prev = jobs.get(assetId);
  // An older job's late event never replaces the newer one (a stopped job ends after the one started
  // in its place; when the start times cannot tell, a running job is not replaced by another one's end).
  if (prev && prev.id !== job.id && (job.createdAt < prev.createdAt || (!(job.createdAt > prev.createdAt) && isRunning(prev) && !isRunning(job)))) return;
  // A job's end is final: its POST answer ("running") or an older copy from the job list can
  // arrive after its end event (an AI pass that fails or answers at once), and must not bring it back.
  if (prev && prev.id === job.id && !isRunning(prev) && isRunning(job)) return;
  jobs.set(assetId, job);
  const why = (job.result as { analysisError?: unknown } | undefined)?.analysisError;
  if (isRunning(job)) passErrors.delete(assetId);
  else if (job.status === "done") {
    if (typeof why === "string") passErrors.set(assetId, why);
    else passErrors.delete(assetId);
  }
  if (isRunning(job) && !seen.has(assetId)) seen.set(assetId, job.createdAt > 0 && job.createdAt <= Date.now() ? Math.max(job.createdAt, Date.now() - 3_600_000) : Date.now());
  if (!isRunning(job)) seen.delete(assetId);
}

/** The server's transcribe jobs (after a reload, or jobs started elsewhere). */
export async function loadJobs(): Promise<void> {
  try {
    for (const j of await api.jobs()) if (j.type === "transcribe" && j.assetId && (isRunning(j) || !jobs.has(j.assetId))) track(j.assetId, j);
  } catch {
    /* no job list: what the journey started is still known */
  }
}

/** Feeds a server event to the jobs view; true when it changed something this package shows. */
export function noteEvent(e: ServerEvent): boolean {
  if (e.type === "job" && e.job.type === "transcribe") {
    const id = e.job.assetId ?? [...jobs].find(([, j]) => j.id === e.job.id)?.[0];
    if (!id) return false;
    track(id, e.job);
    return true;
  }
  if (e.type === "transcript" && !e.partial) {
    gotTranscript.add(e.assetId);
    return true;
  }
  return false;
}

/** Starts transcribing files (one POST each; a file already being transcribed is left alone). */
export async function startTranscriptions(ids: string[], o: { engine?: TranscribeEngine; language?: string }): Promise<void> {
  for (const id of ids) {
    if (isRunning(jobs.get(id))) continue;
    startErrors.delete(id);
    gotTranscript.delete(id);
    try {
      const job = await api.transcribe(id, { ...(o.engine ? { engine: o.engine } : {}), ...(o.language ? { language: o.language } : {}) });
      track(id, { ...job, assetId: job.assetId ?? id });
    } catch (e) {
      jobs.delete(id);
      startErrors.set(id, (e as Error).message);
    }
  }
}

/** Stops a file's transcription (DELETE /api/transcripts/:assetId/job). */
export async function cancelTranscription(assetId: string): Promise<void> {
  const j = jobs.get(assetId);
  if (j) jobs.set(assetId, { ...j, status: "canceled" });
  seen.delete(assetId);
  try {
    await api.cancelTranscribe(assetId);
  } catch {
    /* nothing was running */
  }
}

/**
 * Calls `fn` whenever the shell's script doc or cached bundles change (they load
 * after the transcript events reach the screen). Returns the stop function.
 */
export function watchDoc(ctx: TextCtx, fn: () => void): () => void {
  let doc = ctx.doc();
  let n = ctx.scripts().size;
  const id = window.setInterval(() => {
    const d = ctx.doc();
    const m = ctx.scripts().size;
    if (d === doc && m === n) return;
    doc = d;
    n = m;
    fn();
  }, 250);
  return () => clearInterval(id);
}

/**
 * The Sources draft, reconciled with the project: rows keep their place, check and
 * passages; their facts (on the timeline, transcribed, audio, duration) come fresh
 * from `sourceRows`. New files go at the end (checked when they were added from
 * here); files that left the project go. Checked rows come first.
 */
export function ensureDraft(ctx: TextCtx): SourceRow[] {
  const p = ctx.store.project;
  const fresh = sourceRows(p, ctx.store.media ?? {}, transcribedSet(ctx));
  const j = ctx.journey;
  if (!j.sources) {
    j.sources = fresh.map((r) => ({ ...r, checked: r.checked || added.has(r.assetId) }));
    added.clear();
    return j.sources;
  }
  const byId = new Map(fresh.map((r) => [r.assetId, r]));
  const out: SourceRow[] = [];
  for (const r of j.sources) {
    const f = byId.get(r.assetId);
    if (!f) continue;
    byId.delete(r.assetId);
    // Whether the row started checked is fixed when the draft is built (W1): a music bed transcribed
    // meanwhile (Timeline mode, the assistant) still never leaves the timeline unless the person unchecks it.
    const row: SourceRow = { ...f, checked: r.checked && f.hasAudio, startChecked: r.startChecked ?? f.startChecked };
    if (r.picks?.length) row.picks = r.picks;
    else delete row.picks;
    out.push(row);
  }
  // A file that reached the timeline meanwhile was never offered checked: like a row that started unchecked, it is never removed.
  for (const f of byId.values()) {
    const checked = added.has(f.assetId) && f.hasAudio;
    out.push({ ...f, checked, startChecked: checked });
  }
  for (const f of byId.keys()) added.delete(f);
  j.sources = [...out.filter((r) => r.checked), ...out.filter((r) => !r.checked)];
  return j.sources;
}
/** Files imported with "Add files" that are not in the project yet: they arrive checked. */
const added = new Set<string>();

/** Passages chosen in S1 / S1b and applied, by file (the draft is gone once applied): the editor's "· N passages" (9.3 X15). */
const appliedPassages = new WeakMap<JourneyState, Map<string, number>>();

/** Applies the draft as ONE edit (nothing when it equals the timeline) and ends it; false when the edit failed. */
export function applyDraft(ctx: TextCtx, rows: SourceRow[]): boolean {
  const p = ctx.store.project;
  const nextP = applySources(p, ctx.store.media ?? {}, rows);
  if (nextP !== p && !ctx.store.apply(nextP)) return false;
  const used = new Map<string, number>();
  for (const r of rows) if (r.checked && r.picks?.length) used.set(r.assetId, r.picks.length);
  appliedPassages.set(ctx.journey, used);
  ctx.journey.sources = null;
  return true;
}

/** How many passages of a file this journey uses: the S1 draft's, else the ones S1 applied (9.3 X15). */
export function filePassages(j: JourneyState, assetId: string): number {
  if (j.sources) return j.sources.find((r) => r.assetId === assetId && r.checked)?.picks?.length ?? 0;
  return appliedPassages.get(j)?.get(assetId) ?? 0;
}

/** Checked rows without a transcript (they are sent to transcription by S1's next). */
export function toTranscribe(ctx: TextCtx, rows: SourceRow[]): SourceRow[] {
  const have = transcribedSet(ctx);
  return rows.filter((r) => r.checked && r.hasAudio && !have.has(r.assetId));
}

// ------------------------------------------------------------ the screen

function mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void {
  // Opened alone (More actions): a fresh draft of the timeline (unless back from its own S1b), no step bar,
  // "Back to the text", and next ends in the editor (through S1c when something must be transcribed).
  const alone = aloneOf(params);
  if (alone && !params?.keep) ctx.journey.sources = null;
  const root = h("div", { class: "tsa tsa-sources" });
  host.append(root);
  let engines: TranscribeEngines | null = null;
  let chosen: TranscribeEngine | null = null;
  let playing: string | null = null;
  let drag: { id: string; overIndex: number; moved: boolean; y: number } | null = null;
  let focusAfter: string | null = null;
  let destroyed = false;

  ctx.setStep(alone ? null : 1);
  ctx.timeline.setRows(["clips", "speech"]);

  // Header: title and line, Language and Add files.
  const langBtn = h("button", { type: "button", class: "tsa-btn", "data-act": "src-language" }, inlineIcon("globe", 15), h("span", {}));
  const paintLang = () => (langBtn.querySelector("span:last-child")!.textContent = t("textStart.language", { name: languageName(transcribeLanguage()) }));
  langBtn.onclick = () => {
    const r = langBtn.getBoundingClientRect();
    const cur = transcribeLanguage();
    openMenu(r.left, r.bottom + 4, [
      { label: t("textStart.languageAutoItem"), icon: cur === "" ? "check" : undefined, run: () => (setTranscribeLanguage(""), paintLang()) },
      "-",
      ...LANGUAGES.map((code) => ({ label: languageName(code), icon: cur === code ? "check" : undefined, run: () => (setTranscribeLanguage(code), paintLang()) })),
    ]);
  };
  paintLang();
  const addBtn = h("button", { type: "button", class: "tsa-btn", "data-act": "src-add" }, inlineIcon("plus", 15), h("span", {}, t("textStart.add")));
  addBtn.onclick = () => void addFiles();
  const list = h("div", { class: "tsa-list", role: "list" });
  const engineHost = h("div", { class: "tsa-engines" });
  root.append(
    h("div", { class: "tsa-head" }, h("div", { class: "tsa-titles" }, h("h1", {}, t("textStart.srcTitle")), h("p", {}, t("textStart.srcSub"))), langBtn, addBtn),
    list,
    h("h2", { class: "tsa-h2" }, t("textStart.howTranscribe")),
    engineHost,
  );

  async function addFiles(): Promise<void> {
    const paths = await pickFiles({ title: t("library.importTitle"), ok: t("library.importOk") });
    if (!paths.length) return;
    await ctx.store.flush();
    try {
      const r = await api.importPaths(paths);
      for (const id of r.ids) added.add(id);
      // The project event brings the new assets; until then nothing to draw.
      if (ctx.journey.sources) for (const row of ctx.journey.sources) if (added.has(row.assetId)) (row.checked = true, added.delete(row.assetId));
      paint();
    } catch (e) {
      ctx.message((e as Error).message, "error");
    }
  }

  // ---- engines
  const loadEngines = async () => {
    try {
      engines = await api.transcribeEngines();
    } catch {
      engines = null;
    }
    if (destroyed) return;
    paintEngines();
    paintFooter();
  };
  const paintEngines = () => {
    if (!engines) return void engineHost.replaceChildren();
    chosen = preferredEngine(engines);
    const el = engineChooser(engines, {
      onChoose: (e) => (chosen = e),
      onSettings: () => void openTranscriptionSettings(ctx.message, () => void loadEngines()),
    });
    // The cards only: S1's next button transcribes (no "Transcribe" button here), each card with its line.
    for (const card of el.querySelectorAll<HTMLElement>(".te-card")) {
      const line = card.dataset.engine === "local" ? t("textStart.lineLocal") : t("textStart.lineEleven");
      card.querySelector(".set-choice-text")?.append(h("span", { class: "tsa-engine-line" }, line));
      const input = card.querySelector<HTMLInputElement>("input[type=radio]");
      input?.addEventListener("change", () => {
        if (!input.checked) return;
        chosen = input.value as TranscribeEngine;
        rememberEngine(chosen);
      });
    }
    engineHost.replaceChildren(el);
  };

  // ---- the rows
  const rows = () => ensureDraft(ctx);
  const checkedOf = (rs: SourceRow[]) => rs.filter((r) => r.checked);

  function stateOf(r: SourceRow, transcribed: boolean): { text: string; cls: string } {
    if (!r.hasAudio) return { text: t("textStart.stNoAudio"), cls: "muted" };
    if (r.kind === "audio" && !transcribed && !r.checked) return { text: t("textStart.stAudio"), cls: "muted" };
    if (r.onTimeline) return transcribed ? { text: t("textStart.stOnTranscribed"), cls: "ok" } : { text: t("textStart.stOn"), cls: "muted" };
    if (r.checked) return { text: t("textStart.stNew"), cls: "new" };
    if (r.kind === "audio") return { text: t("textStart.stAudio"), cls: "muted" };
    return { text: "", cls: "muted" };
  }

  function rowEl(r: SourceRow, n: number, transcribed: boolean): HTMLElement {
    const name = assetName(ctx, r.assetId);
    const el = h("div", { class: `tsa-row${r.checked ? " on" : ""}`, role: "listitem", "data-asset": r.assetId });
    // Handle (checked rows only).
    let handle: HTMLElement;
    if (r.checked) {
      handle = h("button", { type: "button", class: "tsa-drag", "data-act": "src-drag", "data-tip": r.movable ? t("textStart.dragTip") : t("textStart.noMove"), "aria-label": t("textStart.dragTip"), disabled: !r.movable }, inlineIcon("grip", 16));
      if (r.movable) {
        handle.addEventListener("pointerdown", (e) => startDrag(e, r.assetId));
        handle.addEventListener("keydown", (e) => {
          if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          e.stopPropagation();
          moveBy(r.assetId, e.key === "ArrowUp" ? -1 : 1);
        });
      }
    } else handle = h("span", { class: "tsa-drag none", "aria-hidden": "true" });
    const num = h("span", { class: "tsa-num" }, r.checked ? String(n) : "");
    const box = h("input", { type: "checkbox", class: "tsa-check", "data-act": "src-check", checked: r.checked, disabled: !r.hasAudio, "aria-label": name });
    box.onchange = () => toggle(r.assetId, box.checked);
    const label = h(
      "label",
      { class: "tsa-file", "data-tip": r.hasAudio ? undefined : t("textStart.noAudioTip") },
      box,
      h("span", { class: "tsa-thumb" }, inlineIcon(r.kind === "audio" ? "audio" : "film", 18)),
      h("span", { class: "tsa-name" }, name),
    );
    const picks = r.picks ?? [];
    const pickLen = picks.reduce((a, x) => a + Math.max(0, x.to - x.from), 0);
    const dur = h("span", { class: "tsa-dur" }, picks.length ? t("textStart.of", { a: mss(pickLen), b: mss(r.duration) }) : mss(r.duration));
    const st = stateOf(r, transcribed);
    const state = h(
      "span",
      { class: `tsa-state ${st.cls}` },
      st.cls === "ok" ? inlineIcon("check", 13) : null,
      h("span", {}, st.text),
      picks.length && r.checked ? h("span", { class: "tsa-picks" }, ` · ${tn("textStart.passagesN", picks.length)}`) : null,
    );
    const isPlaying = playing === r.assetId;
    const play = iconButton(isPlaying ? "pause" : "play", isPlaying ? t("textStart.stop") : t("textStart.listen"), () => togglePlay(r), { cls: "tsa-play", data: { act: "src-play" } });
    const pas = h("div", { class: "tsa-pas-slot" });
    if (r.checked) {
      const b = h("button", { type: "button", class: "tsa-btn", "data-act": "src-passages" }, inlineIcon("razor", 15), h("span", {}, t("textStart.onlyPassages")));
      b.onclick = () => ctx.go("passages", alone ? aloneParams(alone, { assetId: r.assetId, from: "sources" }) : { assetId: r.assetId });
      pas.append(b);
    }
    el.append(handle, num, label, dur, state, play, pas);
    return el;
  }

  /** What the rows drew last: a repaint that would draw the same is skipped (media and proxy updates arrive often). */
  let drawn = "";
  function paint(): void {
    if (destroyed) return;
    const rs = rows();
    const have = transcribedSet(ctx);
    const key = JSON.stringify([rs.map((r) => [r, assetName(ctx, r.assetId), have.has(r.assetId)]), playing, getLocale()]);
    if (key !== drawn || focusAfter) {
      drawn = key;
      // A repaint keeps the focus where it was (a handle, a checkbox), so the keyboard goes on working.
      const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
      const keep = had ? { asset: had.closest<HTMLElement>(".tsa-row")?.dataset.asset, act: had.dataset.act } : null;
      let n = 0;
      list.replaceChildren(...rs.map((r) => rowEl(r, r.checked ? ++n : 0, have.has(r.assetId))));
      const again = focusAfter ?? keep?.asset ?? null;
      const act = focusAfter ? "src-drag" : keep?.act;
      if (again && act) list.querySelector<HTMLElement>(`.tsa-row[data-asset="${CSS.escape(again)}"] [data-act="${CSS.escape(act)}"]`)?.focus();
      focusAfter = null;
    }
    if (drag) markDrop();
    paintFooter();
    paintChips(rs);
  }

  function paintChips(rs: SourceRow[]): void {
    const longest = [...rs].filter((r) => r.hasAudio).sort((a, b) => b.duration - a.duration)[0];
    ctx.setChips(
      [
        { title: t("textStart.chipSpeech"), prompt: t("textStart.chipSpeech") },
        { title: t("textStart.chipOrder"), prompt: t("textStart.chipOrder") },
        ...(longest ? [{ title: t("textStart.chipBest", { name: assetName(ctx, longest.assetId) }), prompt: t("textStart.chipBest", { name: assetName(ctx, longest.assetId) }) }] : []),
      ],
      "sources",
    );
  }

  function paintFooter(): void {
    const rs = ctx.journey.sources ?? [];
    const checked = checkedOf(rs);
    const need = toTranscribe(ctx, rs);
    const secs = need.reduce((a, r) => a + r.duration, 0);
    ctx.setFooter({
      back: alone ? aloneBack(ctx, alone) : { label: t("textShell.back"), onClick: () => ctx.go("start") },
      next: {
        step: need.length ? t("textStart.nextTranscription") : alone ? t("textStart.nextEditor") : t("textStart.nextCuts"),
        what: need.length ? tn("textStart.transcribesN", need.length, { time: mss(secs) }) : t("textStart.nothingToTranscribe"),
        disabled: !checked.length,
        tip: checked.length ? undefined : t("textStart.checkOne"),
        onClick: () => void next(),
      },
    });
  }

  // ---- changes to the draft (never to the project)
  function toggle(id: string, on: boolean): void {
    const rs = rows();
    const r = rs.find((x) => x.assetId === id);
    if (!r) return;
    const rest = rs.filter((x) => x !== r);
    const checked = rest.filter((x) => x.checked);
    const others = rest.filter((x) => !x.checked);
    r.checked = on && r.hasAudio;
    // Checked: last of the edit; unchecked: first of the others (the same place in the list).
    ctx.journey.sources = [...checked, r, ...others];
    paint();
  }

  function moveTo(id: string, index: number): void {
    const rs = rows();
    const checked = checkedOf(rs);
    const from = checked.findIndex((x) => x.assetId === id);
    if (from < 0) return;
    const to = Math.max(0, Math.min(checked.length - 1, index));
    if (to === from) return;
    const [r] = checked.splice(from, 1);
    checked.splice(to, 0, r);
    ctx.journey.sources = [...checked, ...rs.filter((x) => !x.checked)];
    paint();
  }
  function moveBy(id: string, d: number): void {
    const i = checkedOf(rows()).findIndex((x) => x.assetId === id);
    focusAfter = id;
    moveTo(id, i + d);
    if (focusAfter) paint();
  }

  // Drag with the handle: a line shows where the row lands; it moves on release.
  function startDrag(e: PointerEvent, id: string): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const i = checkedOf(rows()).findIndex((x) => x.assetId === id);
    drag = { id, overIndex: i, moved: false, y: e.clientY };
    document.addEventListener("pointermove", onDragMove);
    document.addEventListener("pointerup", onDragEnd);
    list.classList.add("dragging");
  }
  function targetIndex(y: number): number {
    const els = [...list.querySelectorAll<HTMLElement>(".tsa-row.on")];
    let i = 0;
    for (const el of els) {
      const b = el.getBoundingClientRect();
      if (y > b.top + b.height / 2) i++;
    }
    return i; // insertion point among the checked rows (0..n)
  }
  function markDrop(): void {
    for (const el of list.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
    if (!drag?.moved) return;
    const els = [...list.querySelectorAll<HTMLElement>(".tsa-row.on")];
    const i = drag.overIndex;
    if (i < els.length) els[i].classList.add("drop-before");
    else els[els.length - 1]?.classList.add("drop-after");
    list.querySelector(`.tsa-row[data-asset="${CSS.escape(drag.id)}"]`)?.classList.add("lifted");
  }
  const onDragMove = (e: PointerEvent) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientY - drag.y) < 4) return;
    drag.moved = true;
    drag.overIndex = targetIndex(e.clientY);
    markDrop();
  };
  const onDragEnd = () => {
    document.removeEventListener("pointermove", onDragMove);
    document.removeEventListener("pointerup", onDragEnd);
    list.classList.remove("dragging");
    const d = drag;
    drag = null;
    for (const el of list.querySelectorAll(".drop-before, .drop-after, .lifted")) el.classList.remove("drop-before", "drop-after", "lifted");
    if (!d?.moved) return;
    const from = checkedOf(rows()).findIndex((x) => x.assetId === d.id);
    // The insertion point counts the row itself while it is still in place.
    moveTo(d.id, d.overIndex > from ? d.overIndex - 1 : d.overIndex);
  };

  // ---- play
  function togglePlay(r: SourceRow): void {
    const p = ctx.store.project;
    const first = p.clips.filter((c) => c.asset === r.assetId).sort((a, b) => a.start - b.start)[0];
    if (playing === r.assetId) {
      if (first && r.onTimeline) ctx.playback.pause();
      else player.stop();
      playing = null;
      return paint();
    }
    player.stop();
    if (ctx.playback.playing()) ctx.playback.pause();
    playing = r.assetId;
    if (first && r.onTimeline) {
      ctx.playback.seek(first.start);
      ctx.playback.play();
    } else player.toggle(`src:${r.assetId}`, assetUrl(ctx, r.assetId), assetName(ctx, r.assetId));
    paint();
  }
  const offPlayer = player.on(() => {
    if (playing && !ctx.journey.sources?.find((r) => r.assetId === playing)?.onTimeline && !player.playing(`src:${playing}`) && !player.loading(`src:${playing}`) && player.key !== `src:${playing}`) {
      playing = null;
      paint();
    }
  });

  // ---- next: one edit, then transcription
  async function next(): Promise<void> {
    const rs = ensureDraft(ctx);
    if (!checkedOf(rs).length) return;
    const need = toTranscribe(ctx, rs);
    if (need.length && !engines) await loadEngines();
    const engine = chosen ?? (engines ? preferredEngine(engines) : null);
    if (need.length && !engine) {
      void openTranscriptionSettings(ctx.message, () => void loadEngines());
      return;
    }
    if (!applyDraft(ctx, rs)) return;
    if (engine) rememberEngine(engine);
    const ids = need.map((r) => r.assetId);
    if (!ids.length) return alone ? toEditor(ctx, alone) : ctx.go("cuts");
    await startTranscriptions(ids, { engine: engine ?? undefined, language: transcribeLanguage() || undefined });
    ctx.go("transcribing", alone ? aloneParams(alone, { assetIds: ids }) : { assetIds: ids });
  }

  // ---- live
  const offStore = ctx.store.on((r) => {
    if (r === "project" || r === "media") paint();
  });
  ctx.onEvent((e) => {
    if (e.type === "transcript" && !e.partial) setTimeout(paint, 300);
  });
  const offDoc = watchDoc(ctx, () => paint());

  paint();
  void loadEngines();
  return () => {
    destroyed = true;
    offStore();
    offPlayer();
    offDoc();
    if (playing) {
      player.stop();
      playing = null;
    }
    document.removeEventListener("pointermove", onDragMove);
    document.removeEventListener("pointerup", onDragEnd);
    root.remove();
  };
}

export const sourcesScreen: TextScreenModule = { id: "sources", mount };
registerTextScreen(sourcesScreen);
