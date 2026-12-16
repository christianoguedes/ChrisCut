/**
 * Translated captions (the Text screen's "Translate"): the project's captions
 * rewritten in another language, kept in the project (`subtitles.language`).
 *
 * The model translates each caption whole; its words then get timings of their
 * own, spread over the time the original words were said (by their length), so
 * the animations that follow the word being said ("Highlight", karaoke…) keep
 * working in the new language. A key-word caption (one word, `lines: "word"`)
 * stays one word entry: the translated word or short expression, at the time
 * the original word is said.
 *
 * Pure: also runs in the browser (no Node).
 */
import type { Project, SubtitleItem } from "../schema/project.js";

const round = (x: number) => Math.round(x * 1e6) / 1e6;

/** What the translator gets for one caption: its text, and for a key word the sentence it was said in. */
export interface CaptionToTranslate {
  text: string;
  context?: string;
}

/**
 * The words of `text` with timings spread over `start`..`end` by their length
 * (a word's share counts its letters plus one, for the space after it).
 */
export function spreadWords(text: string, start: number, end: number): NonNullable<SubtitleItem["words"]> {
  const parts = text.split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const span = Math.max(0, end - start);
  const weights = parts.map((w) => [...w].length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const out: NonNullable<SubtitleItem["words"]> = [];
  let at = 0;
  parts.forEach((w, i) => {
    const a = start + (span * at) / total;
    at += weights[i];
    const b = i === parts.length - 1 ? end : start + (span * at) / total;
    out.push({ text: w, start: round(a), end: round(Math.max(a, b)) });
  });
  return out;
}

/** The time the words of an item are said (its words' first start to last end; else the item's own times). */
function spokenSpan(it: SubtitleItem): [number, number] {
  const w = it.words;
  if (!w?.length) return [it.start, it.end];
  const a = Math.min(Math.max(w[0].start, it.start), it.end);
  const b = Math.min(Math.max(w[w.length - 1].end, a), it.end);
  return b - a > 0.05 ? [a, b] : [it.start, it.end];
}

/**
 * The project with `texts` (one per caption, in `subtitles.items` order) in place
 * of its captions' text, in `language`: each caption keeps its times and clip; its
 * words are the translated ones, spread over the time the original words were
 * said (`spreadWords`); a one-word caption with `keyword` set keeps one word entry
 * (the whole translated text). An empty translation keeps the caption's text.
 */
export function applyCaptionTranslation(p: Project, texts: string[], language: string, o: { keyword?: boolean } = {}): Project {
  const next = structuredClone(p);
  next.subtitles.items = next.subtitles.items.map((it, i) => {
    const text = (texts[i] ?? "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    if (!text) return it;
    if (!it.words?.length) return { ...it, text };
    const [a, b] = spokenSpan(it);
    if (o.keyword && it.words.length === 1) {
      const one = text.replace(/\s+/g, " ");
      return { ...it, text: one, words: [{ text: one, start: it.words[0].start, end: it.words[0].end }] };
    }
    return { ...it, text, words: spreadWords(text, a, b) };
  });
  next.subtitles.language = language;
  return next;
}
