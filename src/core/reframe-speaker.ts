/**
 * Auto reframe's "Who speaks" (docs/PLAN-SPEAKER-REFRAME.md, 3.5–3.8 and
 * 3.12), the pure part: no Node imports, the web interface may import it.
 *
 * The one rule: one clip follows one person. "Who speaks" cuts the clip at
 * every change of speaker and gives each piece the person who speaks in it.
 *
 * 1. `speechFromWords` / `speechFromSpans`: when someone speaks, from the
 *    transcript (with the speaker ids of an online one) or the voice detector.
 * 2. `speakerTurns`: who speaks in each span, from how much each person's
 *    mouth opening changes from frame to frame (the mouths are read by
 *    reframe-face.ts on the frames inside speech); with speaker ids, one vote
 *    per id and shot decides which person on screen each voice is.
 * 3. `speakerPieces`: where exactly the clip is cut (source seconds): before
 *    the new speaker's first word, never shorter than MIN_PIECE_S, at shot
 *    cuts when a shot has two people or more.
 * 4. `applySpeakerReframe`: the cuts (splitClip) and each piece reframed on its
 *    person (applyReframe), in one project: one undo.
 * 5. `speakerCheckBlock`: the `<speaker-check>` block that asks the assistant
 *    to decide the pieces whose reading was not clear.
 */
import { speedOf, splitClip, type Sources } from "./edit.js";
import { applyReframe, shotAt, trackPeople, type ReframeFraming, type ReframeFrame, type ReframeSpeech, type ReframeTarget, type ReframeTrack, type TrackedPerson } from "./reframe.js";
import type { TranscriptWord } from "./transcript.js";
import type { Project } from "../schema/project.js";

export { SMOOTH_S, trackPeople, type TrackedPerson } from "./reframe.js";

// ------------------------------------------------------------------ 3.5 speech

/** A span is at most this long (s). */
export const SPAN_MAX_S = 2;
/** A silence this long between two words ends a span (s). */
export const SPAN_GAP_S = 0.35;
/** Shorter spans are joined to a neighbour of the same speaker, else dropped (s). */
export const SPAN_MIN_S = 0.3;

type Range = { start: number; end: number };

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Speech spans from transcript words (source seconds): a new span at a change
 * of speaker, after a silence of SPAN_GAP_S, or when the span would pass
 * SPAN_MAX_S; spans shorter than SPAN_MIN_S joined to a close neighbour of the
 * same speaker, else dropped; everything clipped to `range`. Sound events
 * (laughter, noise) are not speech.
 */
export function speechFromWords(words: readonly TranscriptWord[], range: Range): ReframeSpeech[] {
  const ws = words
    .filter((w) => w.type !== "event" && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > range.start && w.start < range.end)
    .sort((a, b) => a.start - b.start);
  type Open = { start: number; end: number; speaker?: string; words: string[] };
  const spans: Open[] = [];
  let cur: Open | null = null;
  let prevEnd = -Infinity;
  for (const w of ws) {
    const newSpan =
      !cur ||
      (w.speaker !== undefined && cur.speaker !== undefined && w.speaker !== cur.speaker) ||
      w.start - prevEnd >= SPAN_GAP_S ||
      w.end - cur.start > SPAN_MAX_S;
    if (newSpan) {
      cur = { start: w.start, end: w.end, ...(w.speaker !== undefined ? { speaker: w.speaker } : {}), words: [w.text] };
      spans.push(cur);
    } else {
      cur!.end = Math.max(cur!.end, w.end);
      cur!.words.push(w.text);
      if (cur!.speaker === undefined && w.speaker !== undefined) cur!.speaker = w.speaker;
    }
    prevEnd = Math.max(prevEnd, w.end);
  }
  // Short spans: to the previous one (same speaker, close), else the next one, else dropped.
  const same = (a: Open, b: Open) => a.speaker === b.speaker;
  for (let i = 0; i < spans.length; ) {
    const s = spans[i];
    if (s.end - s.start >= SPAN_MIN_S) {
      i++;
      continue;
    }
    const prev = spans[i - 1];
    const next = spans[i + 1];
    if (prev && same(prev, s) && s.start - prev.end < SPAN_GAP_S) {
      prev.end = Math.max(prev.end, s.end);
      prev.words.push(...s.words);
    } else if (next && same(next, s) && next.start - s.end < SPAN_GAP_S) {
      next.start = s.start;
      next.words.unshift(...s.words);
    }
    spans.splice(i, 1);
  }
  const out: ReframeSpeech[] = [];
  for (const s of spans) {
    const start = Math.max(range.start, s.start);
    const end = Math.min(range.end, s.end);
    if (end <= start) continue;
    out.push({ start: r3(start), end: r3(end), ...(s.speaker !== undefined ? { speaker: s.speaker } : {}), text: s.words.join(" ") });
  }
  return out;
}

/** Speech spans from voice-detector spans: each clipped to `range` and chopped into equal parts of at most SPAN_MAX_S; parts under SPAN_MIN_S dropped. */
export function speechFromSpans(spans: readonly [number, number][], range: Range): ReframeSpeech[] {
  const out: ReframeSpeech[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const start = Math.max(range.start, a);
    const end = Math.min(range.end, b);
    if (end <= start) continue;
    const n = Math.max(1, Math.ceil((end - start) / SPAN_MAX_S - 1e-9));
    const len = (end - start) / n;
    if (len < SPAN_MIN_S) continue;
    for (let k = 0; k < n; k++) out.push({ start: r3(start + k * len), end: r3(start + (k + 1) * len) });
  }
  return out;
}

// ------------------------------------------------------------------ 3.6 who speaks in each span

/** Differences needed to score a person in a span. */
export const MOUTH_MIN_SAMPLES = 4;
/** Activity under this is "mouth still" (not measured: check in P10). */
export const MOUTH_FLOOR = 0.004;
/** The winner's activity ÷ the runner-up's must be at least this. */
export const MOUTH_WIN_RATIO = 1.25;
/** Share of a speaker id's voted seconds one person needs. */
export const SPEAKER_VOTE = 0.7;
/** Voted seconds a speaker id needs in a shot. */
export const SPEAKER_VOTE_MIN_S = 3;
/** A span's own reading this clear may contradict the vote. */
export const STRONG_RATIO = 2;
/** …when the span lasts at least this long (s). */
const STRONG_MIN_S = 1.5;

export type SpeakerDoubt = "close" | "still" | "hidden" | "conflict";

export interface SpeakerTurn {
  /** Source seconds (the span's). */
  start: number;
  end: number;
  /** TrackedPerson.id */
  person: number;
  sure: boolean;
  /** Why not sure, for the assistant: "close" (two mouths move alike), "still" (no mouth moves), "hidden" (faces not read), "conflict" (the reading contradicts the transcript's speaker). */
  doubt?: SpeakerDoubt;
  text?: string;
}

/** The reading of one span by the mouths. */
interface Reading {
  person: number;
  sure: boolean;
  doubt?: SpeakerDoubt;
  /** Best ÷ runner-up (Infinity when the runner-up is 0; absent with one person). */
  ratio?: number;
}

/** Mouth activity of a person over a span: mean |Δ opening| between consecutive read frames; null when fewer than MOUTH_MIN_SAMPLES. */
export function mouthActivity(p: TrackedPerson, span: Range, fps: number): number | null {
  const fr = p.frames.filter((f) => f.t >= span.start - 0.1 && f.t <= span.end + 0.1 && (f.box[5] ?? -1) >= 0);
  const maxDt = 2.5 / (fps > 0 ? fps : 10);
  const diffs: number[] = [];
  for (let i = 1; i < fr.length; i++) if (fr[i].t - fr[i - 1].t <= maxDt + 1e-9) diffs.push(Math.abs(fr[i].box[5] - fr[i - 1].box[5]));
  if (diffs.length < MOUTH_MIN_SAMPLES) return null;
  return diffs.reduce((a, b) => a + b, 0) / diffs.length;
}

/** Mean box area of a person near a span (all their frames when none is near). */
function prominence(p: TrackedPerson, span: Range): number {
  const near = p.frames.filter((f) => f.t >= span.start - 0.5 && f.t <= span.end + 0.5);
  const fr = near.length ? near : p.frames;
  if (!fr.length) return 0;
  return fr.reduce((a, f) => a + Math.max(0, (f.box[2] - f.box[0]) * (f.box[3] - f.box[1])), 0) / fr.length;
}

/** The people of a shot who are there around a span (all of the shot's when none is). */
function candidates(people: readonly TrackedPerson[], shot: number, span: Range): TrackedPerson[] {
  const inShot = people.filter((p) => p.shot === shot);
  const near = inShot.filter((p) => p.frames.some((f) => f.t >= span.start - 0.5 && f.t <= span.end + 0.5));
  return near.length ? near : inShot;
}

function readSpan(people: readonly TrackedPerson[], span: Range, fps: number): Reading | null {
  if (!people.length) return null;
  if (people.length === 1) return { person: people[0].id, sure: true };
  const scored = people.map((p) => ({ p, a: mouthActivity(p, span, fps), area: prominence(p, span) }));
  const mostProminent = () => scored.reduce((b, x) => (x.area > b.area ? x : b)).p.id;
  if (scored.every((x) => x.a === null)) return { person: mostProminent(), sure: false, doubt: "hidden" };
  const ranked = [...scored].sort((x, y) => (y.a ?? -1) - (x.a ?? -1) || y.area - x.area);
  const best = ranked[0];
  const runner = ranked[1].a ?? 0;
  const ratio = runner > 0 ? best.a! / runner : Infinity;
  if (best.a! < MOUTH_FLOOR) {
    const tied = ranked.filter((x) => x.a === best.a);
    return { person: tied.length > 1 ? tied.reduce((b, x) => (x.area > b.area ? x : b)).p.id : best.p.id, sure: false, doubt: "still", ratio };
  }
  if (ratio >= MOUTH_WIN_RATIO) return { person: best.p.id, sure: true, ratio };
  return { person: best.p.id, sure: false, doubt: "close", ratio };
}

/** Splits spans at the shot cuts; parts shorter than SPAN_MIN_S are dropped. */
function splitAtCuts(speech: readonly ReframeSpeech[], cuts: readonly number[]): ReframeSpeech[] {
  const out: ReframeSpeech[] = [];
  for (const s of speech) {
    const inner = cuts.filter((c) => c > s.start + 1e-9 && c < s.end - 1e-9);
    if (!inner.length) {
      out.push(s);
      continue;
    }
    const edges = [s.start, ...inner, s.end];
    for (let i = 0; i < edges.length - 1; i++) if (edges[i + 1] - edges[i] >= SPAN_MIN_S) out.push({ ...s, start: edges[i], end: edges[i + 1] });
  }
  return out;
}

const firstFrame = (frames: readonly ReframeFrame[]) => (frames.length ? Math.min(...frames.map((f) => f.t)) : -Infinity);

/**
 * Who speaks in each span of `speech`. Path A (spans with a `speaker`, an
 * online transcript): per shot and speaker id, the people's sure readings vote
 * which person that voice is. Path B (no speaker ids): each span keeps its own
 * reading. `readable` is false when the shots with two people or more hold at
 * least 5 s of speech and more than half of it could not be read (faces
 * hidden): nothing should then be cut.
 */
export function speakerTurns(track: ReframeTrack, speech: readonly ReframeSpeech[]): { turns: SpeakerTurn[]; readable: boolean } {
  const people = trackPeople(track.frames, track.cuts);
  const first = firstFrame(track.frames);
  const shotOf = (s: Range) => shotAt(track.cuts, (s.start + s.end) / 2, first);
  const spans = splitAtCuts(speech, track.cuts);
  type Item = { span: ReframeSpeech; shot: number; reading: Reading };
  const items: Item[] = [];
  for (const span of spans) {
    const shot = shotOf(span);
    const reading = readSpan(candidates(people, shot, span), span, track.fps);
    if (reading) items.push({ span, shot, reading });
  }

  const turns: SpeakerTurn[] = items.map(({ span, reading }) => ({
    start: span.start,
    end: span.end,
    person: reading.person,
    sure: reading.sure,
    ...(reading.doubt ? { doubt: reading.doubt } : {}),
    ...(span.text ? { text: span.text } : {}),
  }));

  // Path A: one vote per shot and speaker id.
  const groups = new Map<string, number[]>();
  items.forEach((it, i) => {
    if (it.span.speaker === undefined) return;
    const k = `${it.shot}\u0000${it.span.speaker}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  for (const idx of groups.values()) {
    const votes = new Map<number, number>();
    let total = 0;
    for (const i of idx) {
      const r = items[i].reading;
      if (!r.sure) continue;
      const len = items[i].span.end - items[i].span.start;
      votes.set(r.person, (votes.get(r.person) ?? 0) + len);
      total += len;
    }
    if (total < SPEAKER_VOTE_MIN_S) continue;
    let winner = -1;
    for (const [person, secs] of votes) if (secs >= SPEAKER_VOTE * total) winner = person;
    if (winner < 0) continue;
    for (const i of idx) {
      const r = items[i].reading;
      const len = items[i].span.end - items[i].span.start;
      const t = turns[i];
      t.person = winner;
      if (r.sure && r.person !== winner && (r.ratio ?? 0) >= STRONG_RATIO && len >= STRONG_MIN_S) {
        t.sure = false;
        t.doubt = "conflict";
      } else {
        t.sure = true;
        delete t.doubt;
      }
    }
  }

  // Readable: the speech in shots with two people or more is mostly not hidden.
  const crowdedShots = new Set<number>();
  const count = new Map<number, number>();
  for (const p of people) count.set(p.shot, (count.get(p.shot) ?? 0) + 1);
  for (const [shot, n] of count) if (n >= 2) crowdedShots.add(shot);
  let speechS = 0;
  let hiddenS = 0;
  items.forEach((it, i) => {
    if (!crowdedShots.has(it.shot)) return;
    const len = it.span.end - it.span.start;
    speechS += len;
    if (turns[i].doubt === "hidden") hiddenS += len;
  });
  const readable = !(speechS >= 5 && hiddenS > speechS / 2);
  return { turns, readable };
}

// ------------------------------------------------------------------ 3.7 pieces

/** No piece shorter than this (source seconds). */
export const MIN_PIECE_S = 1.5;
/** The cut comes this long before the new speaker's first word. */
export const LEAD_S = 0.15;
/** …but never sooner than this after the previous speaker's last word. */
export const TAIL_S = 0.1;
/** With "smooth", the cut comes this much earlier, so the camera arrives with the voice. */
export const SMOOTH_LEAD_S = 0.25;

export interface SpeakerPiece {
  /** Source seconds; pieces cover the clip's range with no hole. */
  start: number;
  end: number;
  /** TrackedPerson.id */
  person: number;
  /** `{ t, box }` of that person: the frame of theirs nearest to the piece's middle. */
  target: ReframeTarget;
  sure: boolean;
  doubt?: SpeakerTurn["doubt"];
  /** True when the piece starts on a shot cut (never a smooth change there). */
  onCut: boolean;
  /** What is said in the piece (for the assistant). */
  text?: string;
}

/** Consecutive turns of one person in one shot. */
interface Run {
  start: number;
  end: number;
  person: number;
  shot: number;
  turns: SpeakerTurn[];
}

const seconds = (ts: readonly SpeakerTurn[]) => ts.reduce((a, t) => a + Math.max(0, t.end - t.start), 0);

/** Sure when the sure turns hold at least 70% of the speech; the doubt with most seconds. */
function verdict(ts: readonly SpeakerTurn[]): { sure: boolean; doubt?: SpeakerDoubt; text?: string } {
  const all = seconds(ts);
  const sure = all <= 0 ? ts.every((t) => t.sure) : seconds(ts.filter((t) => t.sure)) >= 0.7 * all - 1e-9;
  const text = ts.map((t) => t.text).filter(Boolean).join(" ");
  if (sure) return { sure, ...(text ? { text } : {}) };
  const by = new Map<SpeakerDoubt, number>();
  for (const t of ts) if (!t.sure && t.doubt) by.set(t.doubt, (by.get(t.doubt) ?? 0) + Math.max(1e-6, t.end - t.start));
  let doubt: SpeakerDoubt | undefined;
  let most = -1;
  for (const [d, s] of by) if (s > most) [doubt, most] = [d, s];
  return { sure, ...(doubt ? { doubt } : {}), ...(text ? { text } : {}) };
}

/** Where the clip is cut between run A and the next run B of the same shot (3.7 step 3). */
export function boundaryBetween(endA: number, startB: number, transition: "cut" | "smooth"): number {
  const gap = startB - endA;
  let b: number;
  if (gap >= LEAD_S + TAIL_S - 1e-9) b = Math.max(startB - LEAD_S, endA + TAIL_S);
  else if (gap > 0) b = endA + gap / 2;
  else b = startB;
  if (transition === "smooth") b = Math.max(endA, b - SMOOTH_LEAD_S);
  return b;
}

/**
 * Where the clip is cut and who each piece follows (source seconds; see the
 * plan, 3.7). Shots are grouped into blocks: a shot cut starts a new block
 * when the shot before or after it has two people or more (the person must
 * be given again); between shots of one person each the camera path handles
 * the cut. In a block the runs of speech (short ones absorbed) give the
 * pieces; silence belongs to the piece before it; a block without speech is
 * one piece on its most prominent person.
 */
export function speakerPieces(track: ReframeTrack, turns: readonly SpeakerTurn[], range: Range, opts: { transition: "cut" | "smooth" }): SpeakerPiece[] {
  const people = trackPeople(track.frames, track.cuts);
  const first = firstFrame(track.frames);
  const shotOfT = (t: number) => shotAt(track.cuts, t, first);
  const cuts = [...track.cuts].filter((c) => c > range.start + 1e-6 && c < range.end - 1e-6).sort((a, b) => a - b);
  const count = new Map<number, number>();
  for (const p of people) count.set(p.shot, (count.get(p.shot) ?? 0) + 1);
  const crowded = (shot: number) => (count.get(shot) ?? 0) >= 2;

  // Blocks of shots.
  const blocks: { start: number; end: number; onCut: boolean }[] = [];
  let bStart = range.start;
  let bOnCut = false;
  for (const c of cuts) {
    const s = shotOfT(c);
    if (crowded(s - 1) || crowded(s)) {
      blocks.push({ start: bStart, end: c, onCut: bOnCut });
      bStart = c;
      bOnCut = true;
    }
  }
  blocks.push({ start: bStart, end: range.end, onCut: bOnCut });

  const sorted = [...turns].filter((t) => t.end > range.start && t.start < range.end).sort((a, b) => a.start - b.start);
  const personById = new Map(people.map((p) => [p.id, p]));

  type Draft = { start: number; end: number; person: number; turns: SpeakerTurn[]; onCut: boolean };
  const drafts: Draft[] = [];
  for (const block of blocks) {
    const inBlock = sorted.filter((t) => (t.start + t.end) / 2 >= block.start - 1e-9 && (t.start + t.end) / 2 < block.end - 1e-9);
    // 1. Runs.
    let runs: Run[] = [];
    for (const t of inBlock) {
      const shot = shotOfT((t.start + t.end) / 2);
      const last = runs[runs.length - 1];
      if (last && last.person === t.person && last.shot === shot) {
        last.end = Math.max(last.end, t.end);
        last.turns.push(t);
      } else runs.push({ start: t.start, end: t.end, person: t.person, shot, turns: [t] });
    }
    const rejoin = (rs: Run[]) => {
      const out: Run[] = [];
      for (const r of rs) {
        const last = out[out.length - 1];
        if (last && last.person === r.person && last.shot === r.shot) {
          last.end = Math.max(last.end, r.end);
          last.turns.push(...r.turns);
        } else out.push(r);
      }
      return out;
    };
    // 2. Short runs go to the run before (or after, for the first), shortest first.
    for (;;) {
      if (runs.length < 2) break;
      const len = (i: number) => (i + 1 < runs.length ? runs[i + 1].start : block.end) - runs[i].start;
      let k = -1;
      for (let i = 0; i < runs.length; i++) if (len(i) < MIN_PIECE_S - 1e-9 && (k < 0 || len(i) < len(k))) k = i;
      if (k < 0) break;
      const r = runs[k];
      if (k > 0) {
        const prev = runs[k - 1];
        prev.end = Math.max(prev.end, r.end);
        prev.turns.push(...r.turns.map((t) => ({ ...t, person: prev.person })));
      } else {
        const next = runs[k + 1];
        next.start = r.start;
        next.turns.unshift(...r.turns.map((t) => ({ ...t, person: next.person })));
      }
      runs.splice(k, 1);
      runs = rejoin(runs);
    }
    if (!runs.length) {
      // 5. A block without speech: its most prominent person.
      const shot = shotOfT(block.start + 1e-6);
      const inShot = people.filter((p) => p.shot >= shot && p.shot <= shotOfT(block.end - 1e-6));
      const best = inShot.reduce<TrackedPerson | undefined>((b, p) => (!b || prominence(p, block) * p.frames.length > prominence(b, block) * b.frames.length ? p : b), undefined);
      drafts.push({ start: block.start, end: block.end, person: best?.id ?? -1, turns: [], onCut: block.onCut });
      continue;
    }
    // 3. Boundaries: inside one shot by the table; runs of different shots in one block are one piece.
    let cur: Draft = { start: block.start, end: block.end, person: runs[0].person, turns: [...runs[0].turns], onCut: block.onCut };
    for (let i = 1; i < runs.length; i++) {
      const a = runs[i - 1];
      const b = runs[i];
      if (a.shot !== b.shot) {
        cur.turns.push(...b.turns.map((t) => ({ ...t, person: cur.person })));
        continue;
      }
      const at = Math.min(block.end, Math.max(cur.start, boundaryBetween(a.end, b.start, opts.transition)));
      cur.end = at;
      drafts.push(cur);
      cur = { start: at, end: block.end, person: b.person, turns: [...b.turns], onCut: false };
    }
    cur.end = block.end;
    drafts.push(cur);
  }

  // A piece with nobody takes its neighbour's person.
  for (let i = 0; i < drafts.length; i++) {
    if (drafts[i].person >= 0) continue;
    const near = drafts[i - 1]?.person >= 0 ? drafts[i - 1] : drafts.slice(i + 1).find((d) => d.person >= 0);
    if (near) drafts[i].person = near.person;
  }
  // 6. Neighbours with the same person, not separated by a shot cut, are one piece; empty pieces go.
  const joined: Draft[] = [];
  for (const d of drafts) {
    if (d.end - d.start <= 1e-6) continue;
    const last = joined[joined.length - 1];
    if (last && last.person === d.person && !d.onCut) {
      last.end = d.end;
      last.turns.push(...d.turns);
    } else joined.push({ ...d, turns: [...d.turns] });
  }

  return joined.map((d): SpeakerPiece => {
    const mid = (d.start + d.end) / 2;
    const p = personById.get(d.person);
    let target: ReframeTarget = { t: r3(mid), box: [0, 0, 1, 1] };
    if (p?.frames.length) {
      const f = p.frames.reduce((b, x) => (Math.abs(x.t - mid) < Math.abs(b.t - mid) ? x : b));
      target = { t: f.t, box: [f.box[0], f.box[1], f.box[2], f.box[3]] };
    }
    const v = d.turns.length ? verdict(d.turns) : { sure: true };
    return { start: r3(d.start), end: r3(d.end), person: d.person, target, ...v, onCut: d.onCut };
  });
}

// ------------------------------------------------------------------ 3.8 cutting the clip

export interface SpeakerApplied {
  project: Project;
  /** Piece clip ids in timeline order (the first is the clip itself). */
  pieces: string[];
  /** The piece clip ids whose person is not sure. */
  unsure: string[];
  /** The piece of each clip id (by id), for the assistant's check (`Reframes.pieceInfo`). */
  info: Record<string, SpeakerPiece>;
}

/**
 * The clip cut at the pieces' boundaries (splitClip, from the last boundary
 * to the first, so the left clip keeps its id) and each piece reframed on its
 * person (`by: "speaker"`, `enter: "smooth"` between pieces of one shot when
 * asked, `unsure` when not sure; `autoZoom` removed). One project: the server
 * writes it with one edit (one undo restores the uncut clip).
 */
export function applySpeakerReframe(
  project: Project,
  sources: Sources,
  clipId: string,
  track: ReframeTrack,
  pieces: readonly SpeakerPiece[],
  settings: { smoothness: number; framing: ReframeFraming; transition: "cut" | "smooth"; center?: boolean; offset?: { x: number; y: number } },
): SpeakerApplied {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`applySpeakerReframe: unknown clip "${clipId}"`);
  const speed = speedOf(clip, project.assets);
  const tl = (src: number) => clip.start + (src - clip.in) / speed;
  const ordered = [...pieces].sort((a, b) => a.start - b.start);
  // Which piece starts at each split that worked; a refused split merges its piece into the one before.
  let p = project;
  const rightOf: (string | null)[] = new Array(ordered.length).fill(null);
  for (let k = ordered.length - 1; k >= 1; k--) {
    const r = splitClip(p, sources, clipId, tl(ordered[k].start));
    if (r.newId) {
      p = r.project;
      rightOf[k] = r.newId;
    }
  }
  const ids: string[] = [clipId];
  const info: Record<string, SpeakerPiece> = { [clipId]: ordered[0] };
  // The pieces whose split was refused belong to the clip before them: that clip keeps the first one's person.
  for (let k = 1; k < ordered.length; k++) {
    const id = rightOf[k];
    if (!id) continue;
    ids.push(id);
    info[id] = ordered[k];
  }
  const unsure: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const piece = info[id];
    const c = p.clips.find((x) => x.id === id)!;
    if (c.autoZoom !== undefined) {
      const { autoZoom: _drop, ...rest } = c;
      p = { ...p, clips: p.clips.map((x) => (x.id === id ? (rest as typeof c) : x)) };
    }
    const smooth = settings.transition === "smooth" && i > 0 && !piece.onCut;
    p = applyReframe(p, id, track, {
      target: piece.target,
      smoothness: settings.smoothness,
      framing: settings.framing,
      center: settings.center,
      offset: settings.offset,
      by: "speaker",
      ...(smooth ? { enter: "smooth" as const } : {}),
      ...(piece.sure ? {} : { unsure: true as const }),
    });
    if (!piece.sure) unsure.push(id);
  }
  return { project: p, pieces: ids, unsure, info };
}

// ------------------------------------------------------------------ 3.12 the assistant's check

/** Most pieces one check sends to the assistant (the others keep their "?"). */
export const SPEAKER_CHECK_MAX = 12;

/** One unsure piece, as the `<speaker-check>` block lists it. */
export interface SpeakerCheckLine {
  clip: string;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** The current target (its side is written). */
  target?: ReframeTarget;
  doubt?: SpeakerDoubt;
  text?: string;
}

const DOUBT_WORDS: Record<SpeakerDoubt, string> = {
  close: "both mouths move",
  still: "no mouth moves",
  hidden: "the faces could not be read",
  conflict: "the transcript's speaker and the mouths disagree",
};

/** Side of a target by its horizontal centre: under 0.4, 0.4–0.6, over 0.6. */
export function targetSide(target: ReframeTarget): "left" | "centre" | "right" {
  const cx = (target.box[0] + target.box[2]) / 2;
  return cx < 0.4 ? "left" : cx > 0.6 ? "right" : "centre";
}

/** The `<speaker-check>` block (plan, 3.12) for the unsure pieces. */
export function speakerCheckBlock(lines: readonly SpeakerCheckLine[]): string {
  const f2 = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
  const out = [
    "<speaker-check>",
    "The editor cut a clip so each piece frames the person who speaks. For the pieces below the mouth reading was not clear. Decide who speaks in each one.",
    "For each piece: call reframe_people({ clip, spread: 4 }) and look at the frames (who has the mouth open and moving, who gestures, who the others look at; the words said are given). Then call auto_reframe({ clip, target }) with the `target` of the person who speaks: it is instant and it marks the piece as checked. Call it also when the current person is right (same target).",
    "When two people speak in one piece and each for more than about 2 seconds, say so instead of choosing: the person can cut the piece.",
    "Do not change anything else in the project. At the end say in one or two sentences what you changed.",
  ];
  for (const l of lines) {
    const parts = [`- clip "${l.clip}"`, `timeline ${f2(l.start)}–${f2(l.end)} s`];
    if (l.target) parts.push(`now follows the person on the ${targetSide(l.target)}`.replace("on the centre", "in the centre"));
    if (l.doubt) parts.push(`doubt: ${l.doubt} (${DOUBT_WORDS[l.doubt]})`);
    if (l.text) parts.push(`said: "${l.text.length > 200 ? `${l.text.slice(0, 200)}…` : l.text}"`);
    out.push(parts.join(" · "));
  }
  out.push("</speaker-check>");
  return out.join("\n");
}
