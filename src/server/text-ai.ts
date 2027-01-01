/**
 * The AI jobs of the Text workspace (docs/TEXT-JOURNEY.md, 6.4): passages of a
 * file, summary to a target length, key words, highlights and translated captions.
 * Each is a one-shot Agent SDK query with no tools and a JSON answer (the same
 * pattern as transcript-analysis.ts: structured output, validated with zod, an
 * invalid answer sent back once with the problem), runs as a cancellable job and
 * reports its progress with the `text-ai` server event.
 *
 * The jobs that read the edit get the script as `scriptForModel` (the chat's
 * get_script) and answer with script indices; `revision` (`scriptRevision`)
 * refuses a request about an old script, and an answer that arrives after the
 * script changed is refused too (its indices would point at other words).
 * Nothing here changes the project: the browser applies the answers.
 *
 * HTTP API:
 *   POST   /api/text-ai/passages   {assetId, instructions?, job?}            → {job, ranges: [{from, to, why}]}  (word ids of the file's transcript)
 *   POST   /api/text-ai/summary    {targetSeconds, instructions?, revision?, pauseMin?, job?} → {job, revision, cuts: [{from, to, note}]}  (script indices to remove)
 *   POST   /api/text-ai/keywords   {revision?, job?}                         → {job, revision, words: number[]}  (script indices)
 *   POST   /api/text-ai/highlights {revision?, count?, avoid?, job?}         → {job, revision, items: [{title, from, to, quote, score?, reason?}]} (best first; `avoid`: ranges already found)
 *   POST   /api/text-ai/translate  {language, items?: [{text, context?}], job?} → {job, language, texts}  (one text per caption: `items`, else the project's captions)
 *   GET    /api/text-ai/revision                                             → {revision}  (of the script as it is now)
 *   GET    /api/text-ai/:job                                                 → {job, kind, state, progress, error?, result?}
 *   DELETE /api/text-ai/:job                                                 → {canceled: n}  (`:job` is a job id, or a kind: every running job of it; an unknown id is {canceled: 0})
 *
 * The POST answers when the job ends. `job` (optional, 1 to 64 letters, digits,
 * - and _; not a kind name nor "revision") is the id the browser picks so it can
 * cancel before the answer comes; an id that is still running is refused (409
 * `running`). Errors answer `{error, code?}`: 400 bad request, 404 nothing to
 * read, 409 `stale` (the script changed) or `canceled`, 413 `too_long` (more than
 * `MAX_WORDS` words for passages, summary or highlights, which read the whole
 * text in one request), 502 the AI failed or answered badly.
 *
 * Summary (W4, spec 9.2): `targetSeconds` is the length the person wants in the
 * end. The other cuts the review proposes by default (pauses from `pauseMin`,
 * default `PAUSE_CUT_DEFAULT`; fillers, sounds, repeats, mistakes) also shorten
 * what stays, so the model is asked for a longer stretch, discounted by them.
 */
import { structuredSchema } from "./structured-schema.js";
import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Express, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sources } from "../core/edit.js";
import { buildScript, type ScriptDoc, type ScriptSources } from "../core/script.js";
import type { CaptionToTranslate } from "../core/caption-translate.js";
import { PAUSE_CUT_DEFAULT, reviewCuts, reviewSavings } from "../core/text-journey.js";
import type { Transcript, TranscriptBundle } from "../core/transcript.js";
import type { Project } from "../schema/project.js";
import { friendlyError, scriptForModel, scriptRevision, snapRangeToPauses, type AgentQuery } from "./chat.js";
import type { JobQueue } from "./jobs.js";
import type { UserSettings } from "./settings.js";
import type { AgentId, AgentManager } from "./agents.js";
import { askAcpWithImages, NoJson as AcpNoJson, type AcpVision } from "./visual-log-ai.js";
import type { ServerEvent, TextAiKind, TextAiState } from "./types.js";
import { fmtNumber, localeEnglishName, t } from "../i18n/index.js";

/** What the Text AI jobs get from the server. */
export interface TextAiHost {
  /** The project folder. */
  dir(): string;
  project(): Project;
  /** Probe info of the project's files (the `sources` of buildScript). */
  sources(): Sources;
  /** The cached transcript bundles of the files on the timeline (as the chat's get_script reads them). */
  scripts(): Promise<ScriptSources>;
  /** One file's cached bundle (null: not transcribed). */
  transcript(assetId: string): Promise<TranscriptBundle | null>;
  settings: UserSettings;
  jobs: JobQueue;
  agent: {
    query?: AgentQuery;
    executable?: () => string | undefined;
    env?: () => Record<string, string>;
    /** The assistant chosen in Settings: Codex, Gemini and OpenCode answer over ACP, as the journey's planner does. */
    chosen?: () => string;
    agents?: AgentManager;
    agentModel?: (agent: AgentId) => string | undefined;
  };
  emit(ev: ServerEvent): void;
}

/** Script entries per keywords request. */
export const KEYWORD_CHUNK = 1500;
/** Captions per translate request. */
export const TRANSLATE_CHUNK = 60;
/** Requests per chunk: the whole chunk, then what is still missing. */
const TRANSLATE_ROUNDS = 3;
/** Length of a highlight (s). */
export const HIGHLIGHT_MIN = 15;
export const HIGHLIGHT_MAX = 60;
/** Most highlights one request answers, and most ranges it is told to keep away from. */
export const HIGHLIGHTS_AT_ONCE = 10;
const HIGHLIGHTS_AVOID = 30;
/** Longest reason kept for a highlight's score. */
const HIGHLIGHT_REASON = 160;
/**
 * Most words passages, summary and highlights send in their one request (W11):
 * above it they answer `textAi.tooLong` instead of sending a text the model would
 * read only in part.
 */
export const MAX_WORDS = 40_000;
/** Finished jobs kept for GET /api/text-ai/:job. */
const KEEP_FINISHED = 20;

const KINDS = ["passages", "summary", "keywords", "highlights", "translate"] as const satisfies readonly TextAiKind[];

/** An error with the HTTP status (and code) the routes answer with. */
export class TextAiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const canceled = () => new TextAiError(409, t("textAi.canceled"), "canceled");
/** W11: refuses a text longer than one request can carry whole. */
function guardLength(words: number): void {
  if (words > MAX_WORDS) throw new TextAiError(413, t("textAi.tooLong", { words: fmtNumber(words), max: fmtNumber(MAX_WORDS) }), "too_long");
}
const stale = () => new TextAiError(409, t("textAi.stale"), "stale");

// ------------------------------------------------------------------ one request to the model

interface Runtime {
  /** Another assistant than Claude (over ACP); absent: Claude through the Agent SDK. */
  acp?: AcpVision;
  query?: AgentQuery;
  executable?: () => string | undefined;
  env?: () => Record<string, string>;
  model: string;
  effort: UserSettings["value"]["effort"];
  cwd: string;
}

class NoJson extends Error {}

/** JSON in a text answer (with or without a ```json fence). */
function jsonFromText(s: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  const body = fenced ? fenced[1] : s;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b <= a) throw new NoJson("the answer has no JSON");
  try {
    return JSON.parse(body.slice(a, b + 1));
  } catch (e) {
    throw new NoJson((e as Error).message);
  }
}

/** One request; returns the raw answer (structured output, or JSON found in the text). */
async function ask(rt: Runtime, system: string, schema: object, prompt: string, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) throw canceled();
  if (rt.acp) {
    try {
      return await askAcpWithImages(rt.acp, { system, prompt, images: [], schema, signal });
    } catch (e) {
      if (signal.aborted) throw canceled();
      if (e instanceof AcpNoJson) throw new NoJson(e.message);
      throw new TextAiError(502, friendlyError(e, ""));
    }
  }
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  let stderr = "";
  const options: Options = {
    cwd: rt.cwd,
    model: rt.model,
    effort: rt.effort,
    abortController,
    tools: [],
    allowedTools: [],
    permissionMode: "default",
    canUseTool: async () => ({ behavior: "deny", message: "No tools in this task: answer only with the JSON." }),
    systemPrompt: system,
    outputFormat: { type: "json_schema", schema: structuredSchema(schema) },
    maxTurns: 6,
    persistSession: false,
    settingSources: [],
    pathToClaudeCodeExecutable: rt.executable?.(),
    env: rt.env?.(),
    stderr: (d) => (stderr = (stderr + d).slice(-4000)),
  };
  const run = rt.query ?? ((p) => sdkQuery(p));
  const helpers = { callTool: async () => ({ isError: true, content: [{ type: "text" as const, text: "no tools" }] }) };
  try {
    let text = "";
    for await (const m of run({ prompt, options }, helpers) as AsyncIterable<SDKMessage>) {
      if (signal.aborted) throw canceled();
      if (m.type === "assistant") {
        if (m.error === "authentication_failed" || m.error === "oauth_org_not_allowed") throw new Error("auth: " + m.error);
        for (const b of m.message.content) if (b.type === "text") text += b.text;
      }
      if (m.type === "result") {
        if (m.subtype !== "success") {
          const errs = "errors" in m && Array.isArray(m.errors) ? m.errors.join("\n") : "";
          throw new Error(errs || m.subtype);
        }
        if (m.is_error) throw new Error(m.result || t("textAi.aiError"));
        if (m.structured_output !== undefined && m.structured_output !== null) return m.structured_output;
        return jsonFromText(m.result || text);
      }
    }
    if (signal.aborted) throw canceled();
    return jsonFromText(text);
  } catch (e) {
    if (signal.aborted) throw canceled();
    if (e instanceof NoJson || e instanceof TextAiError) throw e;
    throw new TextAiError(502, friendlyError(e, stderr));
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function issuesText(e: z.ZodError): string {
  return e.issues
    .slice(0, 12)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
}

/**
 * Asks and validates, sending an invalid answer back once with the problem.
 * `check` finds problems zod cannot see (returns them as lines; empty: fine).
 * On the second answer `lenient` decides: true keeps what `check` would refuse
 * (the caller drops it), false fails.
 */
async function askValid<S extends z.ZodTypeAny>(
  rt: Runtime,
  system: string,
  jsonSchema: object,
  zodSchema: S,
  prompt: string,
  signal: AbortSignal,
  o: { check?: (a: z.output<S>) => string[]; lenient?: boolean } = {},
): Promise<z.output<S>> {
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = attempt === 0 ? prompt : `${prompt}\n\nYour previous answer was invalid:\n${problem}\nAnswer again, only with the JSON in the requested format.`;
    let raw: unknown;
    try {
      raw = await ask(rt, system, jsonSchema, p, signal);
    } catch (e) {
      if (!(e instanceof NoJson)) throw e;
      problem = `it was not valid JSON (${e.message})`;
      continue;
    }
    const r = zodSchema.safeParse(raw);
    if (!r.success) {
      problem = issuesText(r.error);
      continue;
    }
    const extra = o.check?.(r.data) ?? [];
    if (!extra.length || (attempt === 1 && o.lenient)) return r.data;
    problem = extra.slice(0, 12).join("\n");
  }
  throw new TextAiError(502, t("textAi.badAnswer", { detail: problem.split("\n")[0] }), "bad_answer");
}

const intIn = (lo: number, hi: number) => z.number().int().min(lo, `index outside ${lo}–${hi}`).max(hi, `index outside ${lo}–${hi}`);

/** Sorted, overlapping or touching ranges joined (the first note is kept, the others appended). */
function joinRanges<R extends { from: number; to: number }>(list: R[], note?: keyof R): R[] {
  const sorted = list.map((r) => ({ ...r })).sort((a, b) => a.from - b.from || b.to - a.to);
  const out: R[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to + 1) {
      if (r.to > last.to) {
        last.to = r.to;
        if (note) {
          const a = String(last[note] ?? "");
          const b = String(r[note] ?? "");
          if (b && !a.includes(b)) (last as Record<keyof R, unknown>)[note] = a ? `${a}; ${b}` : b;
        }
      }
      continue;
    }
    out.push(r);
  }
  return out;
}

function interfaceLanguage(): string {
  return `Interface language (for every text you write for the person): ${localeEnglishName()}.`;
}

function instructionsLine(instructions?: string): string {
  return instructions ? `\nThe person's instructions for this request: ${instructions}\n` : "";
}

// ------------------------------------------------------------------ passages

export const PASSAGES_SYSTEM = `You are an experienced video editor. You receive the VERBATIM transcript of ONE recorded file, made by speech recognition: one word per line, with id, start and end in seconds in the file. Lines marked [sound] are sounds that are not speech. The file can be in any language.

Choose the passages of this file worth putting in the edit: the strongest stretches, complete and understandable on their own, without false starts, repeated takes, talk to whoever is filming, off-topic talk or dead air.

Rules:
- from and to are the ids of the first and last word of a passage (inclusive).
- A passage starts at the beginning of a sentence and ends at the end of one: what is kept must sound natural.
- Passages do not overlap; list them in the order of the file. Prefer a few longer passages to many fragments.
- why: one short sentence, in the interface language (given in the request), saying why the passage is worth keeping.
- When the person gives instructions, follow them.

Answer only with the requested JSON.`;

const PASSAGES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ranges"],
  properties: {
    ranges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "why"],
        properties: { from: { type: "integer" }, to: { type: "integer" }, why: { type: "string" } },
      },
    },
  },
} as const;

/** Numbered words of a transcript, one per line (the analysis' readable text when there is one). */
function transcriptLines(b: TranscriptBundle): string {
  const display = b.analysis?.display ?? {};
  return b.transcript.words
    .map((w) => {
      const shown = display[w.id] !== undefined && display[w.id] !== "" ? display[w.id] : w.text;
      return `${w.id} ${w.start.toFixed(2)}-${w.end.toFixed(2)} ${w.type === "event" ? `[sound] ${w.text}` : shown}`;
    })
    .join("\n");
}

async function passages(host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal) {
  const assetId = typeof body.assetId === "string" ? body.assetId : "";
  const asset = host.project().assets.find((a) => a.id === assetId);
  if (!asset) throw new TextAiError(404, t("server.assetMissing", { assetId }));
  const bundle = await host.transcript(assetId);
  if (!bundle) throw new TextAiError(404, t("textAi.notTranscribed"));
  const tt: Transcript = bundle.transcript;
  if (!tt.words.length) return { ranges: [] as { from: number; to: number; why: string }[] };
  const n = tt.words.length;
  guardLength(n);
  const schema = z.object({
    ranges: z.array(
      z.object({ from: intIn(0, n - 1), to: intIn(0, n - 1), why: z.string().default("") }).refine((r) => r.from <= r.to, "from must be less than or equal to to"),
    ),
  });
  const prompt = `File: ${asset.name ?? asset.path}. Detected language: ${tt.language || "unknown"}. Duration: ${tt.duration.toFixed(1)} s. ${interfaceLanguage()}${instructionsLine(str(body.instructions))}\n<transcript>\n${transcriptLines(bundle)}\n</transcript>`;
  const a = await askValid(rt, PASSAGES_SYSTEM, PASSAGES_SCHEMA, schema, prompt, signal);
  return { ranges: joinRanges(a.ranges, "why").map((r) => ({ from: r.from, to: r.to, why: r.why })) };
}

// ------------------------------------------------------------------ the script (summary, key words, highlights)

interface Script {
  doc: ScriptDoc;
  sources: Sources;
  scripts: ScriptSources;
  revision: string;
}

async function readScript(host: TextAiHost): Promise<Script> {
  const sources = host.sources();
  const scripts = await host.scripts();
  const doc = buildScript(host.project(), sources, scripts);
  return { doc, sources, scripts, revision: scriptRevision(doc) };
}

/** The script as it is now, refused when it has no words or is not the revision the browser read. */
async function scriptFor(host: TextAiHost, revision: unknown): Promise<Script> {
  const s = await readScript(host);
  if (!s.doc.tokens.length) throw new TextAiError(404, t("textAi.noScript"));
  if (typeof revision === "string" && revision && revision !== s.revision) throw stale();
  return s;
}

/** Refuses an answer about a script that changed while the model read it. */
async function stillSame(host: TextAiHost, s: Script): Promise<void> {
  if ((await readScript(host)).revision !== s.revision) throw stale();
}

/** Words of the script (played or already cut: both are sent), pauses left out. */
const scriptWords = (doc: ScriptDoc) => doc.tokens.reduce((n, k) => n + (k.kind === "pause" ? 0 : 1), 0);

const isPlayedWord = (doc: ScriptDoc, i: number) => {
  const k = doc.tokens[i];
  return !!k && !k.cut && k.kind !== "pause";
};

/** Timeline seconds from the first to the last played entry of `from..to`. */
function spanSeconds(doc: ScriptDoc, from: number, to: number): number {
  let a = Infinity;
  let b = -Infinity;
  for (let i = from; i <= to; i++) {
    const k = doc.tokens[i];
    if (!k || k.cut) continue;
    a = Math.min(a, k.start);
    b = Math.max(b, k.end);
  }
  return b > a ? b - a : 0;
}

/** Seconds of the edit from the first to the last played entry. */
function scriptSeconds(doc: ScriptDoc): number {
  return spanSeconds(doc, 0, doc.tokens.length - 1);
}

const SCRIPT_INTRO = `You receive the SCRIPT of an edited video: every word the edit plays, in timeline order, numbered (index@start text, timeline seconds). [pause N s] marks a silence; ~~text~~ is a word already cut from the video (not played); {caption: "x"} is what the caption shows when it differs; entries are two spaces apart. A mark right after a word tells how a cut after it sounds: word‖ a clear pause follows, word| a short pause (the best places to start or end a range); word= it runs straight into the next word, so a cut between the two is audible. The video can be in any language: work in its language.`;

// ---------- summary

export const SUMMARY_SYSTEM = `You are an experienced video editor. ${SCRIPT_INTRO}

The person wants a shorter version of the video that lasts about a target length. Choose what to REMOVE so that what stays tells the same story, in about that time.

Rules:
- Each cut is a range of script indices (from and to inclusive) to remove from the video.
- Remove whole sentences or whole clauses: what stays must sound natural when joined.
- Start and end every range at a ‖ or | mark (start right after a marked word, end on one) whenever one is within two words of where the meaning would put it; never at a = mark when another join is possible.
- Keep the opening hook and the conclusion. Remove first repetitions, digressions, asides, weak or secondary passages and examples that repeat a point.
- Ignore the ~~cut~~ words (already out of the video). A pause inside or next to a removed stretch can go with it.
- Aim for a remaining length within about 10% of the target: the remaining length is the edit's length minus the stretches you remove.
- Cuts do not overlap; list them in order.
- note: one short sentence, in the interface language (given in the request), saying what the cut removes (e.g. "second example of the same point").
- When the person gives instructions, follow them.

Answer only with the requested JSON.`;

const SUMMARY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["cuts"],
  properties: {
    cuts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "note"],
        properties: { from: { type: "integer" }, to: { type: "integer" }, note: { type: "string" } },
      },
    },
  },
} as const;

async function summary(host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal) {
  const target = Number(body.targetSeconds);
  if (!Number.isFinite(target) || target <= 0 || target > 24 * 3600) throw new TextAiError(400, t("textAi.badTarget"));
  // The review's shortest pause cut (D1: the person's last choice); optional, else the default.
  const pm = Number(body.pauseMin);
  const pauseMin = body.pauseMin !== undefined && Number.isFinite(pm) && pm > 0 ? pm : PAUSE_CUT_DEFAULT;
  const s = await scriptFor(host, body.revision);
  const n = s.doc.tokens.length;
  guardLength(scriptWords(s.doc));
  const length = scriptSeconds(s.doc);
  const { aim, other } = summaryAim(s, target, length, pauseMin);
  // Already as short as wanted (with the other cuts): nothing to remove, no need to ask.
  if (length <= aim) return { revision: s.revision, cuts: [] as { from: number; to: number; note: string }[] };
  const schema = z.object({
    cuts: z.array(
      z.object({ from: intIn(0, n - 1), to: intIn(0, n - 1), note: z.string().default("") }).refine((r) => r.from <= r.to, "from must be less than or equal to to"),
    ),
  });
  const discount =
    other > 0
      ? ` The person wants about ${Math.round(target)} s in the end; the other cuts already proposed (pauses, fillers, sounds, repeats, mistakes) will remove about ${other.toFixed(1)} s more, spread over the video, so what stays after your cuts should be about ${Math.round(aim)} s.`
      : "";
  const prompt = `Target length: about ${Math.round(aim)} s (the edit's words now span ${length.toFixed(1)} s).${discount} ${interfaceLanguage()}${instructionsLine(str(body.instructions))}\n<script>\n${scriptForModel(host.project(), s)}\n</script>`;
  const a = await askValid(rt, SUMMARY_SYSTEM, SUMMARY_SCHEMA, schema, prompt, signal);
  await stillSame(host, s);
  // Each limit moves to a pause of the voice at most two words away (the person reviews the proposal); `asked` keeps the model's range.
  return {
    revision: s.revision,
    cuts: joinRanges(a.cuts, "note").map((c) => {
      const r = snapRangeToPauses(s, c.from, c.to, "removed");
      return { from: r.from, to: r.to, note: c.note, ...(r.from !== c.from || r.to !== c.to ? { asked: { from: c.from, to: c.to } } : {}) };
    }),
  };
}

/**
 * W4: the length to ask the model for so that, once the review's other cuts are
 * applied too, about `target` seconds stay. The other cuts are the ones the summary
 * level proposes on by default except the off-topic ones (which the summary
 * replaces); they are taken as spread evenly, so the part the summary keeps loses
 * the same share of its length: aim = target × length ÷ (length − other).
 */
function summaryAim(s: Script, target: number, length: number, pauseMin: number): { aim: number; other: number } {
  const others = reviewCuts(s.doc, s.scripts, { level: "summary", pauseMin }).filter((c) => c.enabled && c.kind !== "fora");
  const other = Math.min(reviewSavings(s.doc, others), length);
  if (!(other > 0.05) || !(length > 0)) return { aim: target, other: 0 };
  const share = Math.min(0.9, other / length);
  return { aim: target / (1 - share), other };
}

// ---------- key words

export const KEYWORDS_SYSTEM = `You are an experienced video editor and caption designer. ${SCRIPT_INTRO}

Choose the KEY WORDS of the video: the words that carry the story and make sense shown alone, one at a time, as big animated captions. Prefer names, numbers, nouns, strong verbs and adjectives; never articles, prepositions, conjunctions or fillers.

Rules:
- words: the script indices of the chosen words, in order. Only played words: never a ~~cut~~ word, never a [pause] entry.
- About one key word every 2 to 4 seconds of speech, spread over the whole stretch you receive.
- When you receive only part of the script, choose only among the indices of that part.

Answer only with the requested JSON.`;

const KEYWORDS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["words"],
  properties: { words: { type: "array", items: { type: "integer" } } },
} as const;

async function keywords(host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal, progress: (f: number) => void) {
  const s = await scriptFor(host, body.revision);
  const n = s.doc.tokens.length;
  const chosen = new Set<number>();
  const chunks = Math.ceil(n / KEYWORD_CHUNK);
  for (let c = 0; c < chunks; c++) {
    const lo = c * KEYWORD_CHUNK;
    const hi = Math.min(n - 1, lo + KEYWORD_CHUNK - 1);
    const speech = s.doc.tokens.slice(lo, hi + 1).reduce((a, k) => a + (!k.cut && k.kind !== "pause" ? k.end - k.start : 0), 0);
    if (speech <= 0) {
      progress((c + 1) / chunks);
      continue;
    }
    const part = chunks > 1 ? `This is part ${c + 1} of ${chunks} of the script (indices ${lo} to ${hi}); choose only among these indices.\n` : "";
    const want = Math.max(1, Math.round(speech / 3));
    const prompt = `${part}Words spoken in this stretch: ${speech.toFixed(1)} s, so about ${want} key word(s).\n<script>\n${scriptForModel(host.project(), s, lo, hi)}\n</script>`;
    const a = await askValid(rt, KEYWORDS_SYSTEM, KEYWORDS_SCHEMA, z.object({ words: z.array(intIn(lo, hi)) }), prompt, signal);
    // Cut words and pauses are not key words: dropped, not refused.
    for (const i of a.words) if (isPlayedWord(s.doc, i)) chosen.add(i);
    progress((c + 1) / chunks);
  }
  await stillSame(host, s);
  return { revision: s.revision, words: [...chosen].sort((a, b) => a - b) };
}

// ---------- highlights

export const HIGHLIGHTS_SYSTEM = `You are an experienced video editor of short vertical videos (Reels, Shorts, TikTok). ${SCRIPT_INTRO}

Find the best HIGHLIGHTS of this video: stretches that work alone as a short video.

Rules:
- Each highlight lasts ${HIGHLIGHT_MIN} to ${HIGHLIGHT_MAX} seconds of the edit (timeline seconds of its first and last word).
- It starts with a hook (a strong first sentence), is understandable without the rest of the video and ends on a complete thought.
- Start and end every range at a ‖ or | mark (start right after a marked word, end on one) whenever one is within two words of where the meaning would put it; never at a = mark when another join is possible.
- from and to: the script indices of its first and last word (inclusive), both played words.
- title: a short title for the short video, at most 60 characters, in the interface language (given in the request).
- quote: the first sentence of the stretch, as the script says it.
- score: 0 to 100, how well this stretch would hold a viewer as a short video on its own: the strength of its first sentence, one complete idea, something felt or learned, a clear ending. Be strict and use the whole scale: 85 or more only for a stretch that needs nothing else, 50 to 70 for one that works but is ordinary, under 50 for one that leans on the rest of the video.
- reason: one short sentence (at most 120 characters) that says what makes it work or what holds it back, in the interface language.
- Highlights do not overlap each other, nor a range the request lists as already found. List them best first, at most the number asked; fewer when the video has fewer.

Answer only with the requested JSON.`;

const HIGHLIGHTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "from", "to", "quote", "score", "reason"],
        properties: { title: { type: "string" }, from: { type: "integer" }, to: { type: "integer" }, quote: { type: "string" }, score: { type: "integer" }, reason: { type: "string" } },
      },
    },
  },
} as const;

async function highlights(host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal) {
  const count = Math.max(1, Math.min(HIGHLIGHTS_AT_ONCE, Math.round(Number(body.count ?? 3)) || 3));
  const s = await scriptFor(host, body.revision);
  const n = s.doc.tokens.length;
  guardLength(scriptWords(s.doc));
  type Item = { title: string; from: number; to: number; quote: string; score?: number; reason?: string; asked?: { from: number; to: number } };
  // Ranges already found (the screen's "more"): what comes back never overlaps one.
  const avoid = z
    .array(z.object({ from: intIn(0, n - 1), to: intIn(0, n - 1) }))
    .max(HIGHLIGHTS_AVOID)
    .catch([])
    .parse(body.avoid ?? []);
  // Too short for even one highlight: nothing to ask.
  if (scriptSeconds(s.doc) < HIGHLIGHT_MIN) return { revision: s.revision, items: [] as Item[] };
  const schema = z.object({
    items: z.array(
      z
        .object({ title: z.string(), from: intIn(0, n - 1), to: intIn(0, n - 1), quote: z.string().default(""), score: z.number().optional().catch(undefined), reason: z.string().optional().catch(undefined) })
        .refine((r) => r.from <= r.to, "from must be less than or equal to to"),
    ),
  });
  const badLength = (it: Item) => {
    const len = spanSeconds(s.doc, it.from, it.to);
    return len < HIGHLIGHT_MIN || len > HIGHLIGHT_MAX ? len : null;
  };
  const check = (a: { items: Item[] }) =>
    a.items.flatMap((it, i) => {
      const len = badLength(it);
      return len === null ? [] : [`items.${i}: lasts ${len.toFixed(1)} s; a highlight lasts ${HIGHLIGHT_MIN} to ${HIGHLIGHT_MAX} s`];
    });
  const found = avoid.length ? ` Already found (script indices, first-last): ${avoid.map((r) => `${r.from}-${r.to}`).join(", ")}.` : "";
  const prompt = `Highlights wanted: up to ${count}.${found} The edit's words span ${scriptSeconds(s.doc).toFixed(1)} s. ${interfaceLanguage()}\n<script>\n${scriptForModel(host.project(), s)}\n</script>`;
  const a = await askValid(rt, HIGHLIGHTS_SYSTEM, HIGHLIGHTS_SCHEMA, schema, prompt, signal, { check, lenient: true });
  await stillSame(host, s);
  const items: Item[] = [];
  for (const it0 of a.items) {
    if (items.length >= count) break;
    if (badLength(it0) !== null) continue;
    // Its limits at pauses of the voice at most two words away, when that keeps a valid length.
    const r = snapRangeToPauses(s, it0.from, it0.to, "kept");
    const moved = (r.from !== it0.from || r.to !== it0.to) && badLength({ ...it0, ...r }) === null;
    const it = moved ? { ...it0, ...r } : it0;
    if ([...items, ...avoid].some((o) => it.from <= o.to && o.from <= it.to)) continue;
    const score = typeof it.score === "number" && Number.isFinite(it.score) ? Math.max(0, Math.min(100, Math.round(it.score))) : undefined;
    const reason = it.reason?.trim().slice(0, HIGHLIGHT_REASON);
    items.push({
      title: it.title.trim().slice(0, 60),
      from: it.from,
      to: it.to,
      quote: it.quote.trim(),
      ...(score !== undefined ? { score } : {}),
      ...(reason ? { reason } : {}),
      ...(moved ? { asked: { from: it0.from, to: it0.to } } : {}),
    });
  }
  // Best first: by the score when the model gave one (its own order otherwise, and between equals).
  const order = items.map((it, i) => ({ it, i })).sort((a, b) => (b.it.score ?? -1) - (a.it.score ?? -1) || a.i - b.i);
  return { revision: s.revision, items: order.map((o) => o.it) };
}

// ------------------------------------------------------------------ translated captions

export const TRANSLATE_SYSTEM = `You are a professional subtitle translator. You receive the numbered captions of a video, one per entry ("i: text"; a caption can have line breaks, written as \\n). The translation replaces the captions on the video.

Translate each caption into the target language given in the request:
- keep the meaning, the tone and the register of the speech; natural, idiomatic captions, short enough to read in the same time;
- names, brands and numbers as they are written in the target language;
- one item per caption, with the same i: never merge, split, skip or reorder captions; keep a line break where the caption has one when it still reads well;
- an entry followed by «in: …» is a single key word shown alone, taken from that sentence: answer with the word or short expression (at most three words) that carries its meaning there, in the target language, without the rest of the sentence.

Answer only with the requested JSON.`;

const TRANSLATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["i", "text"],
        properties: { i: { type: "integer" }, text: { type: "string" } },
      },
    },
  },
} as const;

/** A BCP 47 language tag ("en", "pt-BR", "zh-Hans"), or null. */
function languageTag(v: unknown): string | null {
  if (typeof v !== "string" || !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,2}$/.test(v.trim())) return null;
  try {
    return Intl.getCanonicalLocales(v.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function languageName(tag: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(tag);
    return name && name !== tag ? `${name} (${tag})` : tag;
  } catch {
    return tag;
  }
}

/** Most captions one translate request may send (`items`). */
const MAX_TRANSLATE_ITEMS = 20_000;

/** The captions to translate: the request's `items` ({text, context?}), else the project's captions. */
function captionsToTranslate(host: TextAiHost, body: Record<string, unknown>): CaptionToTranslate[] {
  if (body.items === undefined) return host.project().subtitles.items.map((it) => ({ text: it.text }));
  const bad = () => new TextAiError(400, t("textAi.badCaptions"));
  if (!Array.isArray(body.items) || body.items.length > MAX_TRANSLATE_ITEMS) throw bad();
  return body.items.map((x: unknown) => {
    const o = x as { text?: unknown; context?: unknown };
    if (!o || typeof o.text !== "string" || o.text.length > 2000 || (o.context !== undefined && (typeof o.context !== "string" || o.context.length > 2000))) throw bad();
    return { text: o.text, ...(typeof o.context === "string" && o.context.trim() ? { context: o.context } : {}) };
  });
}

async function translate(host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal, progress: (f: number) => void) {
  const language = languageTag(body.language);
  if (!language) throw new TextAiError(400, t("textAi.badLanguage", { language: String(body.language ?? "") }));
  const items = captionsToTranslate(host, body);
  if (!items.length) throw new TextAiError(404, t("textAi.noCaptions"));
  const texts = items.map((it) => it.text);
  const flat = (s: string) => s.replace(/\r?\n/g, "\\n");
  const chunks = Math.ceil(items.length / TRANSLATE_CHUNK);
  const line = (i: number) => `${i}: ${flat(items[i].text)}${items[i].context ? `  «in: ${flat(items[i].context!)}»` : ""}`;
  const schema = z.object({ items: z.array(z.object({ i: z.number().int(), text: z.string() })) });
  for (let c = 0; c < chunks; c++) {
    const lo = c * TRANSLATE_CHUNK;
    const hi = Math.min(items.length - 1, lo + TRANSLATE_CHUNK - 1);
    // What the model answered for this chunk; an entry it skipped, merged or numbered wrong is
    // asked again alone (a long list rarely comes back whole, and one miss must not lose the rest).
    let todo = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    for (let round = 0; todo.length && round < TRANSLATE_ROUNDS; round++) {
      const all = todo.length === hi - lo + 1;
      const part = all ? (chunks > 1 ? `These are captions ${lo} to ${hi} of ${items.length}.\n` : "") : `These are only some captions of the video (${todo.length} of ${items.length}): translate each of them.\n`;
      const prompt = `${part}Target language: ${languageName(language)}.\n<captions>\n${todo.map(line).join("\n")}\n</captions>`;
      const want = new Set(todo);
      const check = (a: { items: { i: number }[] }) => {
        const got = new Set(a.items.map((x) => x.i).filter((i) => want.has(i)));
        return got.size === want.size ? [] : [`items: expected exactly one item for each caption given (${want.size} items, with their own i), got ${got.size}`];
      };
      const a = await askValid(rt, TRANSLATE_SYSTEM, TRANSLATE_SCHEMA, schema, prompt, signal, { check, lenient: true });
      for (const x of a.items) {
        if (!want.has(x.i)) continue;
        want.delete(x.i);
        texts[x.i] = x.text.replace(/\\n/g, "\n").trim() || items[x.i].text;
      }
      todo = [...want];
    }
    if (todo.length) throw new TextAiError(502, t("textAi.badAnswer", { detail: `${todo.length} captions were not translated` }), "bad_answer");
    progress((c + 1) / chunks);
  }
  return { language, texts };
}

// ------------------------------------------------------------------ jobs and routes

const str = (v: unknown, max = 2000) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

interface TextAiJob {
  id: string;
  kind: TextAiKind;
  state: TextAiState;
  progress: number;
  error?: string;
  result?: unknown;
  ctl: AbortController;
  finishedAt?: number;
}

type Runner = (host: TextAiHost, rt: Runtime, body: Record<string, unknown>, signal: AbortSignal, progress: (f: number) => void) => Promise<object>;

const RUNNERS: Record<TextAiKind, Runner> = {
  passages: (h, rt, b, s) => passages(h, rt, b, s),
  summary: (h, rt, b, s) => summary(h, rt, b, s),
  keywords,
  highlights: (h, rt, b, s) => highlights(h, rt, b, s),
  translate,
};

/** Mounts the /api/text-ai routes. `close()` aborts the jobs still running (server shutdown). */
export function registerTextAiRoutes(app: Express, host: TextAiHost): { close(): void } {
  const jobs = new Map<string, TextAiJob>();

  const emit = (j: TextAiJob) =>
    host.emit({ type: "text-ai", job: j.id, kind: j.kind, progress: j.progress, state: j.state, ...(j.error ? { error: j.error } : {}) });

  const forget = () => {
    const done = [...jobs.values()].filter((j) => j.finishedAt !== undefined).sort((a, b) => a.finishedAt! - b.finishedAt!);
    for (const j of done.slice(0, Math.max(0, done.length - KEEP_FINISHED))) jobs.delete(j.id);
  };

  const run = async (kind: TextAiKind, req: Request, res: Response) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    let id: string = randomUUID();
    if (body.job !== undefined) {
      if (typeof body.job !== "string" || !/^[\w-]{1,64}$/.test(body.job) || (KINDS as readonly string[]).includes(body.job) || body.job === "revision") {
        res.status(400).json({ error: t("textAi.badJob") });
        return;
      }
      if (jobs.get(body.job)?.state === "running") {
        res.status(409).json({ error: t("textAi.jobRunning"), code: "running" });
        return;
      }
      id = body.job;
    }
    const job: TextAiJob = { id, kind, state: "running", progress: 0, ctl: new AbortController() };
    jobs.set(id, job);
    emit(job);
    const s = host.settings.value;
    const chosen = host.agent.chosen?.();
    // Tests script Claude (`query`); the person's choice otherwise, as in the chat.
    const acp: AcpVision | undefined =
      chosen && chosen !== "claude" && !host.agent.query && host.agent.agents ? { agents: host.agent.agents, agent: chosen as AgentId, env: host.agent.env?.() ?? {}, cwd: host.dir(), model: host.agent.agentModel?.(chosen as AgentId) } : undefined;
    const rt: Runtime = { ...host.agent, ...(acp ? { acp } : {}), model: s.model, effort: s.effort, cwd: host.dir() };
    let last = 0;
    const progress = (f: number) => {
      if (job.state !== "running") return;
      job.progress = Math.max(0, Math.min(1, f));
      const now = Date.now();
      if (now - last > 200 || job.progress >= 1) {
        last = now;
        emit(job);
      }
    };
    // Cancel answers at once, even while a request to the model is still closing.
    const aborted = new Promise<never>((_, reject) => job.ctl.signal.addEventListener("abort", () => reject(canceled()), { once: true }));
    aborted.catch(() => {});
    try {
      const result = await Promise.race([RUNNERS[kind](host, rt, body, job.ctl.signal, progress), aborted]);
      if (job.ctl.signal.aborted) throw canceled();
      Object.assign(job, { state: "done", progress: 1, result: { job: id, ...result } });
      res.json(job.result);
    } catch (e) {
      const err =
        job.ctl.signal.aborted ? canceled() : e instanceof TextAiError ? e : new TextAiError(500, (e as Error)?.message || t("textAi.aiError"));
      Object.assign(job, err.code === "canceled" ? { state: "canceled" } : { state: "error", error: err.message });
      res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}), job: id });
    } finally {
      job.finishedAt = Date.now();
      emit(job);
      forget();
    }
  };

  for (const kind of KINDS) app.post(`/api/text-ai/${kind}`, (req, res) => void run(kind, req, res));

  app.get("/api/text-ai/revision", (_req, res) => {
    readScript(host).then(
      (s) => res.json({ revision: s.revision }),
      (e: Error) => res.status(500).json({ error: e.message }),
    );
  });

  app.get("/api/text-ai/:job", (req, res) => {
    const j = jobs.get(String(req.params.job));
    if (!j) {
      res.status(404).json({ error: t("textAi.unknownJob") });
      return;
    }
    res.json({ job: j.id, kind: j.kind, state: j.state, progress: j.progress, ...(j.error ? { error: j.error } : {}), ...(j.result ? { result: j.result } : {}) });
  });

  app.delete("/api/text-ai/:job", (req, res) => {
    const key = String(req.params.job);
    const hit = (KINDS as readonly string[]).includes(key) ? [...jobs.values()].filter((j) => j.kind === key) : [jobs.get(key)].filter((j): j is TextAiJob => !!j);
    const running = hit.filter((j) => j.state === "running");
    // An unknown id (already forgotten, or a Cancel that crossed the POST) is not an error (W9): nothing to stop.
    for (const j of running) j.ctl.abort();
    res.json({ canceled: running.length });
  });

  return {
    close() {
      for (const j of jobs.values()) if (j.state === "running") j.ctl.abort();
    },
  };
}
