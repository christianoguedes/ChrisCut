/**
 * The chips of Edit with AI's Request screen (docs/AI-JOURNEY.md 9.3b): what may go in the edit,
 * from what THIS person puts in their videos. Pure (also in the browser).
 *
 *   - Two sorts. A setting (`set:music`) is something the editor already has (its fields of
 *     `JOURNEY_FIELDS`), counted from the finished edits. A request (`ask:a1b2c3`) is anything
 *     else they asked for ("logo in the corner"), from `learning.asks`, written when an edit is
 *     exported, wherever it was asked. What is typed now makes chips too (`new:…`).
 *   - `startChips` picks the ones of a kind of video: the usual ones first (in USUAL_AT of the
 *     last RECENT edits of that kind), then the others by use. No history: only the basics.
 *   - `chipStates` says which are on: a click wins; then the request's words; then the edit
 *     picked as a model; then the usual. A request that names settings turns the usual off
 *     ("only what I named"), and says so with the star.
 *   - `chipsRequest` is what the plan is asked with.
 */
import type { EditKind } from "./edit-digest.js";
import { durationBucket, type MaterialFile } from "./journey.js";
import { asksUsual, readRequest, type RequestField } from "./journey-request.js";
import { ASK_LABEL_MAX, askWords, sameAsk, styleKey, type AskType, type Learning } from "./learning.js";
import { lastValue, styleDefault } from "./style-profile.js";
import { cleanLine } from "./clean-line.js";
import { getLocale, t } from "../i18n/index.js";

/** Of the last RECENT edits of the kind, how many make a chip usual. */
export const RECENT_EDITS = 6;
export const USUAL_AT = 3;
/** A request not used in this many edits of the kind leaves the list. */
export const STALE_EDITS = 10;
/** Chips on the screen, besides what is typed. */
export const MAX_START_CHIPS = 12;
/** New requests read from the text or typed in "Other…". */
export const MAX_NEW_CHIPS = 6;
export const LENGTH_MIN = 3;
export const LENGTH_MAX = 7200;

export type SettingId = "text" | "length" | "framing" | "captions" | "music" | "beats" | "name" | "narration" | "language" | "voice" | "broll" | "animations" | "sounds";

/** One chip as the server sends it. */
export interface StartChip {
  /** `set:<setting>` or `ask:<id>`. */
  id: string;
  /** A request's label (a setting's comes from its id and value). */
  label?: string;
  type?: AskType;
  /** What it had the last times: a setting's value, or "own" for the file a request used. */
  value?: string;
  /** The name of that file. */
  file?: string;
  usual?: true;
  /** Edits of the kind that used it, and the newest one's title. */
  uses: number;
  last?: string;
}

type Fields = ReadonlyMap<string, string>;

interface Setting {
  id: SettingId;
  icon: string;
  kinds: readonly EditKind[];
  /** Shown to someone with no history. */
  basic: readonly EditKind[];
  /** The fields that make it: one of them asked for names the chip. */
  fields: readonly string[];
  /** Did an edit with these fields use it? */
  used(f: Fields): boolean;
  /** Its value in those fields. */
  value?(f: Fields): string | undefined;
  /** The value of the person's habit. */
  habit?: string;
  options?: readonly string[];
  /** The value when nothing says another. */
  fallback?: string;
  on(value: string | undefined): Record<string, string>;
  off: Record<string, string>;
  /** The style observation that says "used" (what "take off the list" forgets). */
  mark: { field: string; value: string };
}

const yes = (f: Fields, id: string) => f.get(id) === "yes";
const ALL: readonly EditKind[] = ["talk", "footage", "animated"];
const lengthOf = (f: Fields): string | undefined => (Number(f.get("text.target")) > 0 ? f.get("text.target") : undefined);
const lengthFields = (v: string) => ({ "text.target": v, duration: durationBucket(Number(v)) });
const isLength = (v: string | undefined): v is string => !!v && /^\d+$/.test(v) && Number(v) >= LENGTH_MIN && Number(v) <= LENGTH_MAX;

const SETTINGS: readonly Setting[] = [
  {
    // "clean": only take the bad out; "summary": as short as it asks for; a number: seconds.
    id: "text",
    icon: "transcript",
    kinds: ["talk"],
    basic: ["talk"],
    fields: ["text.on", "text.level", "text.target", "duration", "text.pause", "text.cut.pauses", "text.cut.fillers", "text.cut.sounds", "text.cut.repeats", "text.cut.mistakes", "text.cut.offtopic"],
    used: (f) => yes(f, "text.on"),
    value: (f) => lengthOf(f) ?? (f.get("text.level") === "summary" ? "summary" : f.get("text.on") === "no" ? undefined : "clean"),
    options: ["clean", "30", "45", "60", "90"],
    fallback: "clean",
    on: (v): Record<string, string> => (isLength(v) ? { "text.on": "yes", "text.level": "summary", ...lengthFields(v) } : v === "summary" ? { "text.on": "yes", "text.level": "summary" } : { "text.on": "yes" }),
    off: { "text.on": "no" },
    mark: { field: "text.on", value: "yes" },
  },
  {
    id: "length",
    icon: "stopwatch",
    kinds: ["footage", "animated"],
    basic: ["footage", "animated"],
    fields: ["text.target", "duration"],
    used: (f) => !!lengthOf(f),
    value: lengthOf,
    options: ["15", "30", "60", "90"],
    fallback: "30",
    on: (v): Record<string, string> => (isLength(v) ? lengthFields(v) : {}),
    off: {},
    mark: { field: "text.target", value: "" },
  },
  {
    id: "framing",
    icon: "fit",
    kinds: ["talk", "footage"],
    basic: ["talk", "footage"],
    fields: ["framing.on", "framing.framing", "framing.follow", "framing.smoothness", "framing.transition", "framing.position"],
    used: (f) => yes(f, "framing.on"),
    value: (f) => f.get("framing.framing"),
    habit: "framing.framing",
    options: ["tight", "medium", "wide"],
    on: (v) => ({ "framing.on": "yes", ...(v ? { "framing.framing": v } : {}) }),
    off: { "framing.on": "no" },
    mark: { field: "framing.on", value: "yes" },
  },
  {
    id: "captions",
    icon: "caption",
    kinds: ALL,
    basic: ["talk"],
    fields: ["captions.on", "captions.what", "captions.look", "captions.lines", "captions.animation", "captions.uppercase", "captions.position", "captions.color", "captions.highlight", "captions.font"],
    used: (f) => yes(f, "captions.on"),
    value: (f) => f.get("captions.lines"),
    habit: "captions.lines",
    options: ["one", "two", "word"],
    on: (v) => ({ "captions.on": "yes", ...(v ? { "captions.lines": v } : {}) }),
    off: { "captions.on": "no" },
    mark: { field: "captions.on", value: "yes" },
  },
  {
    id: "music",
    icon: "audio",
    kinds: ALL,
    basic: ALL,
    fields: ["music.on", "music.mood", "music.source", "music.track", "music.duck", "music.level", "music.fadeOut"],
    used: (f) => yes(f, "music.on"),
    value: (f) => f.get("music.mood"),
    habit: "music.mood",
    options: ["calm", "upbeat"],
    on: (v) => ({ "music.on": "yes", ...(v ? { "music.mood": v } : {}) }),
    off: { "music.on": "no" },
    mark: { field: "music.on", value: "yes" },
  },
  {
    id: "beats",
    icon: "split",
    kinds: ["footage", "animated"],
    basic: [],
    fields: ["music.beatCuts"],
    used: (f) => yes(f, "music.beatCuts"),
    on: () => ({ "music.on": "yes", "music.beatCuts": "yes" }),
    off: { "music.beatCuts": "no" },
    mark: { field: "music.beatCuts", value: "yes" },
  },
  {
    id: "name",
    icon: "motion",
    kinds: ALL,
    basic: [],
    fields: ["animations.lowerThird"],
    used: (f) => yes(f, "animations.lowerThird"),
    on: () => ({ "animations.on": "yes", "animations.lowerThird": "yes" }),
    off: { "animations.lowerThird": "no" },
    mark: { field: "animations.lowerThird", value: "yes" },
  },
  {
    id: "narration",
    icon: "volume",
    kinds: ALL,
    basic: ["animated"],
    fields: ["narration.on", "narration.voice", "narration.model", "narration.speed"],
    used: (f) => yes(f, "narration.on"),
    value: (f) => f.get("narration.voice"),
    habit: "narration.voice",
    on: (v) => ({ "narration.on": "yes", ...(v ? { "narration.voice": v } : {}) }),
    off: { "narration.on": "no" },
    mark: { field: "narration.on", value: "yes" },
  },
  {
    id: "language",
    icon: "globe",
    kinds: ALL,
    basic: [],
    fields: ["captions.language"],
    used: (f) => !!f.get("captions.language") && f.get("captions.language") !== "spoken",
    value: (f) => f.get("captions.language"),
    on: (v) => ({ "captions.on": "yes", ...(v ? { "captions.language": v } : {}) }),
    off: { "captions.language": "spoken" },
    mark: { field: "captions.language", value: "" },
  },
  {
    id: "voice",
    icon: "sparkle",
    kinds: ["talk", "footage"],
    basic: [],
    fields: ["voice.improve"],
    used: (f) => yes(f, "voice.improve"),
    on: () => ({ "voice.improve": "yes" }),
    off: { "voice.improve": "no" },
    mark: { field: "voice.improve", value: "yes" },
  },
  {
    id: "broll",
    icon: "video",
    kinds: ["talk"],
    basic: [],
    fields: ["broll.on"],
    used: (f) => yes(f, "broll.on"),
    on: () => ({ "broll.on": "yes" }),
    off: { "broll.on": "no" },
    mark: { field: "broll.on", value: "yes" },
  },
  {
    id: "animations",
    icon: "layers",
    kinds: ["talk", "footage"],
    basic: [],
    fields: ["animations.on", "animations.style"],
    // A lower third alone is the "name" chip, not animations.
    used: (f) => yes(f, "animations.on") && !yes(f, "animations.lowerThird"),
    on: () => ({ "animations.on": "yes" }),
    off: { "animations.on": "no" },
    mark: { field: "animations.on", value: "yes" },
  },
  {
    id: "sounds",
    icon: "waves",
    kinds: ALL,
    basic: [],
    fields: ["sounds.on"],
    used: (f) => yes(f, "sounds.on"),
    on: () => ({ "sounds.on": "yes" }),
    off: { "sounds.on": "no" },
    mark: { field: "sounds.on", value: "yes" },
  },
];
const BY_ID = new Map(SETTINGS.map((s) => [`set:${s.id}`, s]));

/** The icon of each type of request. */
export const ASK_ICON: Record<AskType, string> = {
  logo: "image",
  opening: "film",
  ending: "film",
  name: "motion",
  title: "textTool",
  code: "square",
  link: "link",
  image: "image",
  video: "video",
  animation: "motion",
  effect: "wand",
  zoom: "zoomIn",
  color: "drop",
  music: "audio",
  sound: "waves",
  voice: "volume",
  caption: "caption",
  cut: "split",
  speed: "gauge",
  person: "person",
  other: "sparkle",
};
/** The files a request of a type may use. */
export const ASK_FILES: Partial<Record<AskType, readonly MaterialFile["type"][]>> = { logo: ["image"], image: ["image"], opening: ["video", "image"], ending: ["video", "image"] };

export const chipIcon = (c: { id: string; type?: AskType }): string => BY_ID.get(c.id)?.icon ?? ASK_ICON[c.type ?? "other"];

/** "45 s", "90 s", "2:00". */
const secs = (v: string) => (Number(v) <= 90 ? `${Number(v)} s` : `${Math.floor(Number(v) / 60)}:${String(Number(v) % 60).padStart(2, "0")}`);

/** The chip's name. Two settings change theirs with the value: "Summary 45 s", "Clean the speech". */
export function chipLabel(c: { id: string; label?: string; value?: string }): string {
  if (c.label) return c.label;
  if (c.id === "set:text" && c.value === "clean") return t("journey.chip.clean");
  if (c.id === "set:language" && c.value) {
    try {
      return t("journey.chip.language", { lang: new Intl.DisplayNames([getLocale()], { type: "language" }).of(c.value) ?? c.value });
    } catch {
      return t("journey.chip.language", { lang: c.value });
    }
  }
  return t(`journey.chip.${c.id.slice(4)}` as "journey.chip.text");
}

/** A value as the chip writes it; "" when the name says it all. */
export function chipValueLabel(c: { id: string; file?: string }, value: string | undefined, voices: readonly { id: string; name: string }[] = []): string {
  if (!value) return "";
  if (value === "own") return c.file ?? "";
  if (isLength(value)) return secs(value);
  if (c.id === "set:text" || c.id === "set:language") return "";
  if (c.id === "set:narration") return voices.find((v) => v.id === value)?.name ?? "";
  if (!BY_ID.has(c.id)) return "";
  return t(`journey.chipValue.${value === "one" ? "oneLine" : value}` as "journey.chipValue.tight");
}

/** What the ▾ offers for a setting; [] when there is nothing to choose. */
export function chipOptions(id: string, voices: readonly { id: string; usable: boolean }[] = []): { values: readonly string[]; length: boolean } {
  if (id === "set:narration") return { values: voices.filter((v) => v.usable).map((v) => v.id), length: false };
  const s = BY_ID.get(id);
  return { values: s?.options ?? [], length: id === "set:text" || id === "set:length" };
}

/** Seconds from what a person types as a length: "45", "45 s", "1:30", "1m30". */
export function parseLength(s: string): number | null {
  const m = /^\s*(?:(\d+)\s*(?::|m(?:in)?)\s*)?(\d+)?\s*(?:s(?:eg|ec)?)?\s*$/i.exec(s);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  const n = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return n >= LENGTH_MIN && n <= LENGTH_MAX ? n : null;
}

// ------------------------------------------------------------------ what the past says

type Past = Pick<Learning, "edits" | "style" | "asks" | "forgotten" | "autoEdit">;

/** The fields each edit ended with, by edit. */
function fieldsByEdit(l: Past): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const o of l.style.obs) {
    let f = out.get(o.edit);
    if (!f) out.set(o.edit, (f = new Map()));
    f.set(o.field, o.value);
  }
  return out;
}

/** The chips one edit used, with their values: what picking it as a model turns on. */
export function editChips(l: Past, edit: string): Record<string, string> {
  const e = l.edits.find((x) => x.id === edit);
  const f = fieldsByEdit(l).get(edit);
  const out: Record<string, string> = {};
  if (!e) return out;
  if (f) for (const s of SETTINGS) if (s.kinds.includes(e.kind) && s.used(f)) out[`set:${s.id}`] = s.value?.(f) ?? "";
  for (const a of l.asks) if (a.uses.some((u) => u.edit === edit)) out[`ask:${a.id}`] = a.file ? "own" : "";
  return out;
}

/** The name of a path, whatever the system it was written on. */
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** The chips of the Request screen for one kind of video. `project`: the open project's file (its own saved options). */
export function startChips(l: Past, kind: EditKind, o: { now: number; project?: string; fileExists?(f: string): boolean }): StartChip[] {
  const edits = l.edits.filter((e) => e.kind === kind).sort((a, b) => b.rendered - a.rendered);
  const rank = new Map(edits.map((e, i) => [e.id, i]));
  const recent = edits.slice(0, RECENT_EDITS);
  const byEdit = fieldsByEdit(l);
  const gone = new Set(l.forgotten.filter((f) => f.what === "style").map((f) => f.key));
  const score = (ids: string[]) => ids.reduce((n, id) => n + 0.8 ** (rank.get(id) ?? 99), 0);
  const isUsual = (ids: string[]) => recent.filter((e) => ids.includes(e.id)).length >= USUAL_AT;
  const title = (id: string | undefined) => edits.find((e) => e.id === id)?.title;
  const newest = (ids: string[]) => [...ids].sort((a, b) => rank.get(a)! - rank.get(b)!)[0];
  const list: { chip: StartChip; score: number; keep: boolean }[] = [];

  for (const s of SETTINGS) {
    if (!s.kinds.includes(kind)) continue;
    const basic = s.basic.includes(kind);
    const ids = edits.filter((e) => {
      const f = byEdit.get(e.id);
      return !!f && s.used(f) && !gone.has(styleKey(kind, s.mark.field, s.mark.value || (s.value?.(f) ?? "")));
    }).map((e) => e.id);
    if (!ids.length && !basic) continue;
    let value: string | undefined;
    if (s.habit) {
      const po = { crossKind: s.habit !== "music.mood", now: o.now, forgotten: l.forgotten };
      value = (styleDefault(l.style.obs, kind, s.habit, po) ?? lastValue(l.style.obs, kind, s.habit, po))?.value;
      if (value !== undefined && s.options && !s.options.includes(value)) value = undefined;
    } else if (s.value && ids.length) value = common(ids.map((id) => s.value!(byEdit.get(id)!)));
    value ??= s.fallback;
    const usual = isUsual(ids);
    const last = title(newest(ids));
    list.push({ chip: { id: `set:${s.id}`, ...(value ? { value } : {}), ...(usual ? { usual } : {}), uses: ids.length, ...(last ? { last } : {}) }, score: score(ids), keep: basic || usual });
  }

  for (const a of l.asks) {
    const ids = a.uses.filter((u) => rank.has(u.edit)).map((u) => u.edit);
    if (!ids.length || Math.min(...ids.map((id) => rank.get(id)!)) >= STALE_EDITS) continue;
    const usual = isUsual(ids);
    const file = a.file && (o.fileExists?.(a.file) ?? true) ? fileName(a.file) : undefined;
    const last = title(newest(ids));
    list.push({ chip: { id: `ask:${a.id}`, label: a.label, type: a.type, ...(file ? { value: "own", file } : {}), ...(usual ? { usual } : {}), uses: ids.length, ...(last ? { last } : {}) }, score: score(ids), keep: usual });
  }
  // The options the assistant saved when asked for a button.
  for (const c of l.autoEdit.chips) {
    if (c.scope === "project" && c.project !== o.project) continue;
    if (l.asks.some((a) => sameAsk(a.label, c.label))) continue;
    list.push({ chip: { id: `ask:${c.id}`, label: cleanLine(c.label, ASK_LABEL_MAX), type: askType(c.label), uses: 0 }, score: 0.01, keep: false });
  }

  const setting = (x: { chip: StartChip }) => (x.chip.id.startsWith("set:") ? 0 : 1);
  const usual = list.filter((x) => x.chip.usual).sort((a, b) => setting(a) - setting(b) || (setting(a) ? b.score - a.score : 0));
  const others = list.filter((x) => !x.chip.usual).sort((a, b) => Number(b.keep) - Number(a.keep) || b.score - a.score);
  const kept = [...usual, ...others].slice(0, Math.max(MAX_START_CHIPS, usual.length));
  return kept.map((x) => x.chip);
}

/** The value seen the most, the newest of them on a draw (`values` newest first). */
function common(values: (string | undefined)[]): string | undefined {
  const n = new Map<string, number>();
  for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  let top: string | undefined;
  for (const [v, c] of n) if (top === undefined || c > n.get(top)!) top = v;
  return top;
}

/** What taking a setting's chip off the list forgets (null for a basic one with no use). */
export function chipHabit(c: StartChip): { field: string; value: string } | null {
  const s = BY_ID.get(c.id);
  if (!s || !c.uses) return null;
  return { field: s.mark.field, value: s.mark.value || (c.value ?? "") };
}

// ------------------------------------------------------------------ what the text says

const TYPE_WORDS: [AskType, RegExp][] = [
  ["code", /\bqr\b|qr ?code|二维码/],
  ["logo", /\blogo(?:s|tipo|tipos|marca|marcas)?\b|\bmarca d.?agua\b|\bwatermark\b|标志|水印/],
  ["ending", /\bvinheta (?:no |de )?(?:fim|final|encerramento)\b|\bencerramento\b|\b(?:end ?(?:card|screen)|outro|cierre)\b|\btela final\b|\bpantalla final\b|片尾/],
  ["opening", /\bvinhetas?\b|\babertura\b|\bintro\b|\bopening\b|\bcaratula\b|\bapertura\b|片头/],
  ["title", /\btitulos?\b|\btitles?\b|\bheadline\b|\bmanchete\b|\bgancho\b|\bhook\b|\bchamada\b|\btexto na tela\b|\bon[- ]screen text\b|标题/],
  ["link", /\blinks?\b|\b@\w|\barroba\b|\bsite\b|\bcta\b|\bcall to action\b|\binscreva|\bsubscribe\b|\bsuscrib|链接/],
  ["zoom", /\bzooms?\b/],
  ["speed", /\bcamera lenta\b|\bslow[- ]?mo(?:tion)?\b|\bcamara lenta\b|\btime ?lapse\b|慢动作/],
  ["color", /\bcor(?:es)? (?:quente|fria|do video)|\bcolor(?:s|es| grad\w*)?\b|\bfiltro\b|\bpreto e branco\b|\bblack and white\b|\bblanco y negro\b|滤镜/],
  ["effect", /\btransic\w*|\btransitions?\b|\befeitos? visua|\beffects?\b|\bemojis?\b|\bconfet|转场|特效|表情/],
  ["animation", /\bbarra de progresso\b|\bprogress bar\b|\bcontador\b|\bcountdown\b|\bsetas?\b|\barrows?\b|\bicones?\b|\bicons?\b|\bgraficos?\b|\bcharts?\b|\bflechas?\b|进度条|箭头|倒计时/],
  ["image", /\bfotos?\b|\bimage(?:m|ns)\b|\bphotos?\b|\bimages?\b|\bimagen(?:es)?\b|\bcapa\b|\bthumbnail\b|\bportada\b|图片|照片|封面/],
];
const folded = (s: string) => s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

/** The type a request's words say. */
export function askType(label: string): AskType {
  const f = folded(label);
  return TYPE_WORDS.find(([, re]) => re.test(f))?.[0] ?? "other";
}

/** The parts of a request: "a 45 s summary with captions, the logo and a QR code" has three. */
const PARTS = /[,;.!?\n，。、；！]+|\s+(?:e|y|and|com|con|with|mais|plus|&|\+)\s+|(?:并且|以及|还有|和|加上)/giu;
const ADD = /^(?:(?:tamb[eé]m|also|please|por favor|depois|then|e|and|y)\s+)*(?:coloqu\w*|coloca\w*|p[oõ]e|ponha|bot[ae]\w*|adicion\w*|insir\w*|insert\w*|incl[uú]\w*|add|put|place|pon(?:er|ga)?|agreg\w*|a[nñ]ad\w*|mostr\w*|show|加|添加|放)\s*/iu;
const WANT = /^(?:(?:eu |yo )?(?:quero|queria|gostaria de|quiero|i want|i'd like)\s+)/iu;
const ARTICLE = /^(?:(?:um|uma|uns|umas|o|a|os|as|the|an|una|un|el|la|los|las|meu|minha|meus|minhas|nosso|nossa|my|our|mi|mis|nuestr[oa])\s+)+/iu;
/** "No" is "in the" in Portuguese and Spanish has it too: it only denies in front of one or two words. */
const NOT = /^(?:(?:.*\s)?(?:sem|without|sin|n[aã]o|don'?t|nada de)\s+|.*(?:不要|没有)|no\s+(?=\S+(?:\s\S+)?$))/iu;
const FILLER = /\s+(?:no|do|ao|to the|in the|of the|al|del)\s+(?:v[ií]deo|edi[cç][aã]o|edit)$/iu;

/** What the text asks for beyond the editor's own settings, and what it asks to leave out. */
export function readAsks(text: string): { add: { label: string; type: AskType }[]; not: string[] } {
  const add: { label: string; type: AskType }[] = [];
  const not: string[] = [];
  for (const raw of text.slice(0, 2000).split(PARTS)) {
    let part = (raw ?? "").trim();
    if (!part) continue;
    const no = NOT.exec(part);
    if (no) {
      const what = part.slice(no[0].length).replace(ADD, "").replace(ARTICLE, "").trim();
      if (what && askType(what) !== "other") not.push(what);
      continue;
    }
    part = part.replace(WANT, "");
    const led = ADD.test(part);
    part = part.replace(ADD, "").replace(ARTICLE, "").replace(FILLER, "").trim();
    const type = askType(part);
    if (!led && type === "other") continue;
    if (part.length < 2 || part.length > ASK_LABEL_MAX || part.split(/\s+/).length > 6) {
      // Too long for a chip: from the word that names the thing on, when it is one of the known.
      const at = type === "other" ? -1 : TYPE_WORDS.find(([x]) => x === type)![1].exec(folded(part))?.index ?? -1;
      if (at < 0) continue;
      part = part.slice(at).split(/\s+/).slice(0, 4).join(" ").slice(0, ASK_LABEL_MAX).trim();
    }
    // One of the editor's settings says it already.
    if (readRequest(part).length || !askWords(part).size) continue;
    const label = part.charAt(0).toUpperCase() + part.slice(1);
    if (add.some((a) => sameAsk(a.label, label))) continue;
    add.push({ label, type });
    if (add.length >= MAX_NEW_CHIPS) break;
  }
  return { add, not };
}

/** What the text says about a setting: on with a value, on, off, or nothing. */
function saidOf(s: Setting, said: Fields): { on: boolean; value?: string } | null {
  if (!s.fields.some((f) => said.has(f))) return null;
  const main = Object.keys(s.off)[0];
  if (main && said.get(main) === "no") return { on: false };
  // "Captions in English" is the captions' chip too, but a language alone never names "Beats".
  const value = s.value?.(said);
  return { on: s.id === "language" ? said.get("captions.language") !== "spoken" : true, ...(value ? { value } : {}) };
}

// ------------------------------------------------------------------ which ones are on

export interface ChipMark {
  on?: boolean;
  value?: string;
}

/** What the draft keeps of the chips. */
export interface ChipChoice {
  /** What the person set by hand, by chip id. */
  marks?: Record<string, ChipMark>;
  /** "My usual" by hand: on (true) or everything off (false); unset: automatic. */
  usual?: boolean;
  /** Requests typed in "Other…". */
  added?: string[];
}

export interface ChipState extends StartChip {
  on: boolean;
  /** Turned on by the words of the request only: they go to the plan by themselves. */
  said: boolean;
  /** Not one of the list: from the text, or typed in "Other…". */
  fresh?: true;
  /** The text asks for it, whatever was clicked since. */
  inText: boolean;
  /** The person's own value, whatever the text, a click or a picked edit set. */
  usualValue?: string;
}

/** The chips to draw, in their fixed order: a click or a word changes the marks, never the places. */
export function chipStates(o: { kind: EditKind; chips: readonly StartChip[]; choice: ChipChoice; text: string; example?: Record<string, string>; voices?: readonly { id: string; name: string }[] }): ChipState[] {
  const marks = o.choice.marks ?? {};
  const said: Fields = new Map(readRequest(o.text, { voices: o.voices }).map((f: RequestField) => [f.field, f.value]));
  const asks = readAsks(o.text);
  const list: StartChip[] = [...o.chips];
  // A setting the text or the picked edit names and the list does not have.
  for (const s of SETTINGS) {
    const id = `set:${s.id}`;
    if (!s.kinds.includes(o.kind) || list.some((c) => c.id === id)) continue;
    const by = saidOf(s, said);
    if ((by?.on || (o.example && id in o.example)) && list.length < 24) list.push({ id, ...(s.fallback ? { value: s.fallback } : {}), uses: 0 });
  }
  const named = SETTINGS.some((s) => s.kinds.includes(o.kind) && saidOf(s, said)?.on);
  const usual = o.choice.usual ?? (asksUsual(o.text) || (!named && !o.example));

  const out: ChipState[] = list.map((c) => {
    const m = marks[c.id];
    const s = BY_ID.get(c.id);
    let by: { on: boolean; value?: string } | null = null;
    if (s) by = saidOf(s, said);
    else if (c.label) {
      if (asks.not.some((x) => sameAsk(x, c.label!))) by = { on: false };
      else if (asks.add.some((x) => sameAsk(x.label, c.label!))) by = { on: true };
    }
    const ex = o.example?.[c.id];
    const model = ex !== undefined;
    const on = m?.on ?? (by ? by.on : model || (usual && !!c.usual));
    const value = m?.value ?? by?.value ?? (ex || c.value);
    return { ...c, ...(c.value ? { usualValue: c.value } : {}), ...(value ? { value } : {}), on, inText: !!by?.on, said: !!by?.on && m?.on === undefined && m?.value === undefined };
  });

  const typed = (o.choice.added ?? []).map((label) => ({ label, type: askType(label), said: false }));
  for (const a of [...asks.add.map((x) => ({ ...x, said: true })), ...typed]) {
    const there = out.find((x) => x.label && sameAsk(x.label, a.label));
    if (there) {
      // Typed in "Other…" with the words of one that is there: that one goes on.
      if (!a.said && marks[there.id]?.on === undefined) there.on = true;
      continue;
    }
    const id = `new:${[...askWords(a.label)].sort().join("-") || a.label.toLowerCase()}`;
    const m = marks[id];
    out.push({ id, label: a.label, type: a.type, uses: 0, on: m?.on ?? true, inText: a.said, said: a.said && m?.on === undefined, fresh: true, ...(m?.value ? { value: m.value } : {}) });
  }
  return out;
}

/** Is "My usual" on: does every usual chip have its mark? */
export function usualOn(states: readonly ChipState[]): boolean {
  const u = states.filter((c) => c.usual);
  return u.length > 0 && u.every((c) => c.on);
}

const without = (marks: Record<string, ChipMark>, id: string) => {
  const { on: _on, ...rest } = marks[id] ?? {};
  if (Object.keys(rest).length) marks[id] = rest;
  else delete marks[id];
};

/** The choice after "My usual" is clicked: its chips on, or back to what the text and the clicks on the others say. */
export function setUsual(states: readonly ChipState[], choice: ChipChoice, on: boolean): ChipChoice {
  const marks = { ...(choice.marks ?? {}) };
  const mine = states.filter((c) => c.usual);
  // Every one named in the text: taking the usual off takes them off, or the click would do nothing.
  const allSaid = mine.every((c) => c.inText);
  for (const c of mine) {
    if (on) marks[c.id] = { ...marks[c.id], on: true };
    else if (allSaid) marks[c.id] = { ...marks[c.id], on: false };
    else without(marks, c.id);
  }
  return { ...choice, marks, usual: on };
}

/** The choice after "Turn all off". A chip only the usual had on needs no mark: a word typed later turns it on again. */
export function allOff(states: readonly ChipState[], choice: ChipChoice): ChipChoice {
  const marks = { ...(choice.marks ?? {}) };
  for (const c of states) {
    if (c.on && (c.inText || c.fresh || !c.usual)) marks[c.id] = { ...marks[c.id], on: false };
    else if (marks[c.id]?.on) without(marks, c.id);
  }
  return { ...choice, marks, usual: false };
}

// ------------------------------------------------------------------ what the plan gets

export interface AskBody {
  /** A known request (its label and meaning are read on the server, never from the page). */
  id?: string;
  /** A new one: the person's words. */
  label?: string;
  /** "own": the file it used the last time; else an asset of the project. */
  file?: string;
}

export interface ChipsBody {
  /** Field values the marks fix. */
  chosen: Record<string, string>;
  asks: AskBody[];
  /** Requests the person turned off by hand. */
  not: string[];
  /** Only what is marked: nothing is added by the editor's own standards. */
  only: boolean;
}

/** What the marks ask of the plan. What only the text says is left to the text. */
export function chipsRequest(states: readonly ChipState[], choice: ChipChoice): ChipsBody {
  const chosen: Record<string, string> = {};
  const asks: AskBody[] = [];
  const not: string[] = [];
  for (const c of states) {
    const s = BY_ID.get(c.id);
    const off = !c.on && choice.marks?.[c.id]?.on === false;
    if (s) {
      if (c.on && !c.said) Object.assign(chosen, s.on(c.value));
      continue;
    }
    if (c.on) asks.push({ ...(c.id.startsWith("ask:") ? { id: c.id.slice(4) } : { label: c.label! }), ...(c.value ? { file: c.value } : {}) });
    else if (off) not.push(c.label!);
  }
  // Turned off by hand last: a "no" never loses to a field another chip brought in.
  for (const c of states) if (!c.on && choice.marks?.[c.id]?.on === false) for (const [k, v] of Object.entries(BY_ID.get(c.id)?.off ?? {})) if (!(k in chosen)) chosen[k] = v;
  const only = choice.usual === false || states.some((c) => c.on && !c.said);
  return { chosen, asks, not, only };
}

/** The usual in one line: "Summary 45 s · Framing tight · Captions 2 lines". */
export function usualLine(states: readonly ChipState[], voices: readonly { id: string; name: string }[] = []): string {
  return states
    .filter((c) => c.usual)
    .map((c) => ({ ...c, value: c.usualValue }))
    .map((c) => [chipLabel(c), c.value === "own" ? "" : chipValueLabel(c, c.value, voices)].filter(Boolean).join(" "))
    .join(" · ");
}
