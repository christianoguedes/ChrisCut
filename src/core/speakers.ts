/**
 * The people who speak in a transcribed file (pure, also in the browser).
 *
 * An online transcript says who says each word (`TranscriptWord.speaker`,
 * "speaker_0", "speaker_1"…). The project keeps only their NAMES
 * (`assets[].speakers`: speaker id → name). Two ids with the same name are the
 * same person, which is how a voice the transcription split in two is joined.
 * An id with no name shows as "Person N" (N counted from 1).
 *
 * A turn is a stretch of the script said by one person. Turns are read from
 * the script's tokens (cut ones too: a struck question still has its speaker).
 */
import type { Project } from "../schema/project.js";
import { t } from "../i18n/index.js";
import type { ScriptDoc } from "./script.js";

type Asset = Project["assets"][number];

/** "speaker_0" → 1 (people are counted from 1 on screen); an id of another shape → null. */
export function speakerNumber(id: string): number | null {
  const m = /^speaker_?(\d+)$/i.exec(id.trim());
  return m ? Number(m[1]) + 1 : null;
}

/** What a speaker id shows as: the name the person gave, else "Person N" (else the id itself). */
export function speakerLabel(asset: Pick<Asset, "speakers"> | undefined, id: string): string {
  const own = asset?.speakers?.[id]?.trim();
  if (own) return own;
  const n = speakerNumber(id);
  return n === null ? id : t("script.person", { n });
}

/**
 * Who a speaker id is, to compare two of them: a named person is the same in
 * every file ("Ana" recorded in two files), an unnamed one only inside its file.
 */
export function personKey(asset: Pick<Asset, "id" | "speakers"> | undefined, assetId: string, id: string): string {
  const own = asset?.speakers?.[id]?.trim();
  return own ? `n:${own.toLocaleLowerCase()}` : `a:${assetId}:${speakerLabel(asset, id)}`;
}

export interface SpeakerTurn {
  /** Index of the paragraph in `doc.blocks`. */
  block: number;
  /** First and last token of the turn, as indices in `doc.tokens` (a word or a sound, never a pause). */
  first: number;
  last: number;
  assetId: string;
  /** The speaker id of the turn's first word. */
  speaker: string;
  label: string;
  person: string;
}

/**
 * The turns of the script, in reading order: inside each paragraph, a new turn
 * at every word whose person differs from the one before. Words with no
 * speaker (a local transcript) make no turns.
 */
export function scriptTurns(p: Project, doc: ScriptDoc): SpeakerTurn[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const turns: SpeakerTurn[] = [];
  let n = 0;
  doc.blocks.forEach((b, block) => {
    let cur: SpeakerTurn | null = null;
    for (const k of b.tokens) {
      const i = n++;
      if (k.kind === "pause" || !k.speaker) continue;
      const asset = assets.get(k.assetId);
      const person = personKey(asset, k.assetId, k.speaker);
      if (cur && cur.person === person) cur.last = i;
      else turns.push((cur = { block, first: i, last: i, assetId: k.assetId, speaker: k.speaker, label: speakerLabel(asset, k.speaker), person }));
    }
  });
  return turns;
}

export interface PersonSpeech {
  /** Keys of everything the person says that is still in the video (the silences inside each turn too). */
  keys: string[];
  /** Turns with something still in the video. */
  turns: number;
  /** Timeline seconds those turns take. */
  seconds: number;
}

/** Everything one person says that plays in the edit: what "select all they say" selects. */
export function personSpeech(doc: ScriptDoc, turns: readonly SpeakerTurn[], person: string): PersonSpeech {
  const out: PersonSpeech = { keys: [], turns: 0, seconds: 0 };
  for (const turn of turns) {
    if (turn.person !== person) continue;
    const played = doc.tokens.slice(turn.first, turn.last + 1).filter((k) => !k.cut);
    if (!played.some((k) => k.kind !== "pause")) continue;
    out.turns++;
    out.seconds += Math.max(0, Math.max(...played.map((k) => k.end)) - Math.min(...played.map((k) => k.start)));
    out.keys.push(...played.map((k) => k.key));
  }
  return out;
}

/** The speaker ids of a file that show with the same label as `id` (itself included), among `ids`. */
function sameLabel(asset: Asset, id: string, ids: readonly string[]): string[] {
  const label = speakerLabel(asset, id);
  return [...new Set([id, ...ids.filter((x) => speakerLabel(asset, x) === label)])];
}

function withSpeakers(p: Project, assetId: string, change: (names: Record<string, string>, asset: Asset) => void): Project {
  const asset = p.assets.find((a) => a.id === assetId);
  if (!asset) return p;
  const names = { ...(asset.speakers ?? {}) };
  change(names, asset);
  if (JSON.stringify(names) === JSON.stringify(asset.speakers ?? {})) return p;
  const next: Asset = { ...asset };
  if (Object.keys(names).length) next.speakers = names;
  else delete next.speakers;
  return { ...p, assets: p.assets.map((a) => (a === asset ? next : a)) };
}

/**
 * Names a person of a file: `id` and every id of the file shown with the same
 * label (`ids`: the file's speaker ids) get the name. An empty name takes it
 * away (back to "Person N"). The same project when nothing changes.
 */
export function renameSpeaker(p: Project, assetId: string, id: string, name: string, ids: readonly string[] = []): Project {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  return withSpeakers(p, assetId, (names, asset) => {
    for (const x of sameLabel(asset, id, [...ids, ...Object.keys(names)])) {
      if (clean) names[x] = clean;
      else delete names[x];
    }
  });
}

/**
 * Joins two people of a file the transcription heard as different: `id` (and
 * the ids shown like it) take the label of `into`, which becomes a name.
 */
export function mergeSpeakers(p: Project, assetId: string, id: string, into: string, ids: readonly string[] = []): Project {
  return withSpeakers(p, assetId, (names, asset) => {
    const label = speakerLabel(asset, into).slice(0, 60);
    if (!label || speakerLabel(asset, id) === label) return;
    const all = [...ids, ...Object.keys(names)];
    for (const x of [...sameLabel(asset, id, all), ...sameLabel(asset, into, all)]) names[x] = label;
  });
}
