# Plan: search what is said by its meaning

Status: **implemented** (packages 1 to 8, 10 and A). Package 9, the same measurement on the user's own projects on Windows and an Apple Silicon Mac, is by hand and still to do. This document was the work order and stays as the record of the decisions and measurements.

Built differently from the text below, or beyond it:
- The search field's offer rows carry `data-offer` (`footage-offer`, `meaning-offer`) so each can be found; the meaning offer shows only when the pictures' offer is not visible and the scope has transcripts.
- Equal scores: what is said first, then the hit with the better picture (a described scene or a joined row), then the input order.
- `also` is set on a described scene joined with its frame too, not only on speech.
- `find_similar`'s description says its score is relative to the best hit of that search (it keeps `pictures: "relative"`).
- `test/footage-ui.test.ts`: with the fake embedder every clear picture sits at the top of the curve, so "a hit outside the edit above a weaker one inside" is checked as the server's order being kept, not by building that exact case.

Two adjustments asked for after the first version of this plan are sections 13 (the search field always open) and 14 (one relevance scale for words, meaning and pictures, and one list on screen). Section 13 does not depend on the model and can be built first.

**Section 14 is settled by a comparison on real footage** (section 14.7): six ways to order the list, run with the real models on five real videos (Portuguese and English, 21 minutes, 94 queries), every result judged blind. The scale with the measured curves and one row for a moment found two ways won; its curves and the meaning thresholds below are the ones measured there, not the first guesses.

Companion files, already in the repository:

| File | What it is |
|---|---|
| `docs/meaning-search/xlmr-reference.mjs` | The tokenizer, working and checked (plain JavaScript). Port it to TypeScript; do not rewrite it from the description. |
| `docs/meaning-search/bench.mjs` | The measurement behind every number below, and the reference for the passage and search functions (`chunkWords`, `searchMeaning`). Run by hand with the real model. |
| `docs/meaning-search/bench-data.json` | Six made-up transcripts (Portuguese, English, Spanish) and 109 queries with the passage that answers each one (23 of them about things nobody says). |
| `test/fixtures/xlmr-tokens.json` | 408 texts with the normalized text and the token ids the real tokenizer gives (made with Python `sentencepiece`). |
| `test/fixtures/nmt-nfkc.charsmap.bin` | The tokenizer's character map (237,539 bytes), taken out of the tokenizer file, so the normalization is tested without downloading anything. |
| `test/fixtures/meaning-model-vectors.json` | Six texts with their input ids, the start of the vector the real model gives and the 6×6 cosine table. |
| `docs/meaning-search/compare/` | The comparison of section 14.7: the queries, the scripts that index, search, pool, score and fit, and how to run them again. The videos, their transcripts and the frames are not in the repository. |

---

## 1. What this is

Today the search field of the timeline (Ctrl/Cmd+F), the media window and the assistant's `search_footage` find a moment in two ways:

1. **by picture** (SigLIP 2, optional model): "dog running on the beach";
2. **by the words** that were said or written in a visual log: the query's words must be there (accents and case ignored, plurals tolerated).

Way 2 fails when the person does not remember the exact words. "where I talk about the price" finds nothing when what was said is "the full course is four hundred and ninety-seven reais".

This feature adds a third way: **by the meaning of what is said**. A small text model that runs on this computer turns each passage of every transcript into a vector, and the query into another; passages whose vector is close to the query's are hits, even with no word in common, even when the query is in another language.

It is called **meaning** everywhere in the code (`meaning-search.ts`, `Meaning`, `meaningModel`). Never call it "speech": `src/core/speech.ts`, `src/server/speech.ts` and the server's `speechIndex` already exist and are something else (where a voice sounds, for ducking).

### What it is not (out of scope; do not build)

- It does not replace the word search or the picture search. All three answer into the same list.
- Visual-log captions are not searched by meaning (follow-up, section 12).
- No new screen, no new tool for the assistant, no change to Text mode, to the project file, to the render or to the preview.
- No "find repeated takes", no topics, no summaries (follow-ups).
- Nothing leaves the computer except the model download itself.

---

## 2. Decisions already made (do not reopen without measuring)

### 2.1 The model

**`gte-multilingual-base`, int8 ONNX** (Alibaba-NLP, Apache-2.0), plus the XLM-RoBERTa tokenizer file (MIT).

| File on disk | From (pinned) | Bytes | SHA-256 |
|---|---|---|---|
| `sentencepiece.bpe.model` | `https://huggingface.co/FacebookAI/xlm-roberta-base/resolve/e73636d4f797dec63c3081bb6ed5c7b0bb3f2089/sentencepiece.bpe.model` | 5,069,051 | `cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865` |
| `model_quantized.onnx` | `https://huggingface.co/onnx-community/gte-multilingual-base/resolve/2edbf5e672aab465f9ed4c154a8b61791c082c69/onnx/model_quantized.onnx` | 340,318,797 | `ab2bd164ebd8ca9003dc49a981b611e849b5d326f504c8873ba76e07fa6c0082` |

Total: 345,387,848 bytes, shown to the person as about 345 MB.

Why two repositories: the ONNX repository has only `tokenizer.json`; ChrisCut reads the original SentencePiece file with its own pure code (as it does for SigLIP). The model's vocabulary is XLM-RoBERTa's (250,002 entries, checked equal), so the XLM-RoBERTa file is the tokenizer.

Facts about the model file, checked with `onnxruntime-node` 1.31.1:

- inputs: `input_ids` and `attention_mask`, both int64, shape `[1, n]`. There is **no** `token_type_ids`.
- outputs: `token_embeddings` `[1, n, 768]` and `sentence_embedding` `[1, 768]`. **Use `sentence_embedding`**: it is the first token's vector already at unit length (it differs from the normalized first row of `token_embeddings` by at most 7e-9). Normalize it again anyway (cheap, and exact unit length is what the search assumes).
- **no prefixes**: query and passage go in as they are (unlike the e5 models).
- at most 512 tokens: `[0, ...ids.slice(0, 510), 2]`.
- quantization: per channel, `reduce_range: true` (safe on processors without VNNI).

Why not the model first talked about (`multilingual-e5-small`, about 120 to 235 MB): it was measured and it is not good enough. Same test, same passages, "the right passage is among the rows shown" at no more than half a wrong row per query about nothing:

| Model | Download | Right passage shown (same language / all) | Time per 40-word passage (2 threads) |
|---|---|---|---|
| multilingual-e5-small fp16 | 235 MB | 67% / 56% | 19 ms |
| multilingual-e5-small int8 | 118 MB | 63% / 52% | 9 ms |
| paraphrase-multilingual-MiniLM fp16 | 235 MB | 74% / 71% | 20 ms |
| granite-embedding-107m fp32 | 428 MB | 77% / 78% | 7 ms |
| multilingual-e5-base fp16 | 555 MB | 71% / 60% | 48 ms |
| granite-embedding-278m fp32 | 1.1 GB | 87% / 87% | 58 ms |
| snowflake-arctic-embed-m-v2 int8 | 311 MB | 86% / 86% | 21 ms |
| **gte-multilingual-base int8** | **340 MB** | **89% / 87%** | **25 ms** |
| gte-multilingual-base fp16 | 628 MB | 90% / 87% | 64 ms |
| bge-m3 fp16 | 1.13 GB | 91% / 92% | 155 ms |

e5-small's real problem is not the hit rate alone: its cosines for "it is there" and "nobody says that" overlap almost fully, so it cannot stay silent when nothing matches, and across languages it finds 3 of 16. gte int8 is the smallest model that both finds the passage and can say "not there".

### 2.2 The numbers of the search

All measured with `docs/meaning-search/bench.mjs` (run it to see them again):

```
the plan (min 0.545, sure 0.575)   right passage shown: 90% same language (63/70), 81% other language (13/16) | rows for a query about nothing: 0.43 | wrong rows next to a right answer: 0.62
only sure hits (min 0.575)         right passage shown: 84% same language (59/70), 69% other language (11/16) | rows for a query about nothing: 0.26
min 0.5                            90% / 81% | rows for a query about nothing: 1.00
min 0.6                            74% / 56% | rows for a query about nothing: 0.13
no relative rule                   91% / 81% | wrong rows next to a right answer: 1.70
```

The constants (all in `src/core/meaning-search.ts`, with these numbers in the file's header comment, as `WEAK_SIMILARITY` has in `footage-search.ts`):

| Constant | Value | Meaning |
|---|---|---|
| `CHUNK_WORDS` | 60 | A passage: sentences in a row, up to this many words. (24 / 40 / 60 / 80 words gave 76 / 77 / 84 / 81% at a stricter noise limit.) |
| `SENTENCE_WORDS` | 40 | A sentence with no end in sight is cut here. |
| `SENTENCE_PAUSE` | 0.8 | Seconds of silence that end a sentence. |
| `MEANING_MIN` | 0.6 | Under this cosine a passage is never shown. Real transcripts (section 14.7): 2 right of 31 hits under 0.6. |
| `MEANING_SURE` | 0.632 | Under this one it is shown as `weak`: where `meaningRelevance` crosses `RELEVANCE_WEAK` (section 14.2). Real transcripts: 2 right of 43 hits under 0.625, 5 of 10 from 0.625 to 0.65. |
| `MEANING_REL` | 0.8 | A hit's lift over the median cosine must be at least this much of the best hit's lift. |
| `MEANING_HITS` | 3 | At most this many hits by meaning in one answer. |
| `MEANING_REL_MIN_CHUNKS` | 20 | With fewer passages than this in the search, the relative rule is skipped (a median of a handful says nothing). Not measured: a safeguard. |
| `MEANING_MAX_TOKENS` | 512 | The model's limit. |
| `MEANING_MODEL_VERSION` | `"gte-mb-int8-1"` | Goes in every index; change it when the model, the passages or the tokenizer change, and every index is made again. |

Cosines seen in the bench: first hit when it is right 0.549 / 0.663 / 0.779 (lowest / middle / highest); first hit of a query about nothing 0.432 / 0.517 / 0.641.

**Real transcripts sit higher than the made-up ones.** The block above is the made-up bench, which first set `MEANING_MIN` at 0.545 and `MEANING_SURE` at 0.575. On real speech (Whisper transcripts with hesitations and no clean sentences; section 14.7) the hits a judge called right start at about 0.625:

```
cosine        hits judged   right   right or partly
0.545–0.600        31          2         5
0.600–0.625        12          0         5
0.625–0.650        10          5         6
0.650–0.700        26         14        20
0.700 and up        7          6         7
```

So the two thresholds moved up to 0.6 and 0.632. Raising `MEANING_MIN` to 0.6 changed no ranking in the comparison (those passages were already at the bottom); it only removes rows that are almost never right.

### 2.3 Costs, measured on one x86-64 machine (4 cores, AVX-512 VNNI)

| | 1 thread | 2 threads | 4 threads |
|---|---|---|---|
| Loading the model | 750 ms | 490 ms | 510 ms |
| A short query | 14 ms | 7 ms | 6 ms |
| A 60-word passage | 41 ms | 23 to 31 ms | 20 ms |
| 512 tokens | 374 ms | 201 ms | 112 ms |

- Memory while the model is loaded: about 310 to 510 MB more.
- One hour of speech is about 700 to 800 passages: **about 20 to 30 seconds** to index, once, and about **1.2 MB** of index (768 half-floats per passage).
- Tokenizer: about 180 ms to load, well under 1 ms per text.

### 2.4 What was not measured (say so in the code comments; do not claim otherwise)

- The model choice and the passage size come from **made-up transcripts**; the thresholds and the curves were measured again on **real transcripts** (five videos, two languages, about 21 minutes; section 14.7). That is a small sample from one processor: package 9 re-runs the same measurement on the user's own projects and on the two platforms.
- int8 speed and exact cosines on **Apple Silicon** and on processors with only AVX2. Quantized models give slightly different numbers per processor family; that is why the real-model test uses a tolerance.
- **Chinese and Japanese**: the tokenizer is checked on them, the passages rule for scripts without spaces (`wordWeight`, `joinWords`) is reasoned, not measured.

---

## 3. How it works, end to end

```
transcript (already cached) ──► passages (chunkWords) ──► model ──► <hash>.ccmi   (once per transcript, background lane)
                                                                        │
query ──► model ──► vector ──► cosine against every passage in scope ──┘──► up to 3 hits ──► merged with the word hits ──► one list
```

1. A file has a transcript (any engine: ElevenLabs, local Whisper, a narration made by the assistant).
2. When the meaning model is downloaded, the background lane reads the transcript's words, makes the passages and writes the index file. A transcript that changes gets a new index (the old file is just no longer used).
3. A search with a text query runs as today, and also asks the meaning service. The service embeds the query, compares it with the passages of the files in scope and returns at most three hits.
4. A meaning hit over the same stretch as a word hit is the same moment: the word hit stays (it shows the matched words) and takes the better rank. A meaning hit alone becomes a row of its own: source "speech", marked `match: "meaning"`.
5. No model, no index yet, the model failing to load: the search answers exactly as it does today. The meaning side never makes a search fail and never makes it wait for an index.

---

## 4. The journey

### 4.1 Getting the model (three doors, same download)

| Where | What the person sees | Behaviour |
|---|---|---|
| **First-run setup** (`web/onboarding.html`) | One more row in the local models list, under the footage search model: "Search what is said by meaning", size about 345 MB, **unticked**. | Setting `downloadMeaningModel` (default `false`). When the setup ends with it on, the download starts by itself, as `downloadFootageModel` does. |
| **Settings › Performance › Local models** | One more model row (name, size, download / pause / resume / remove, a warning mark with the error in its tooltip). | New panel `web/src/ui/meaning-model-panel.ts`, a copy of the model row of `footage-model-panel.ts` without the switch. |
| **The search field** | A discreet row under the results: "Search by meaning: download the model, 345 MB", with download, pause and dismiss. | Shown only when: the answer says the meaning model is not ready, **and** at least one file in the scope has a transcript, **and** the person has not dismissed it (`localStorage` `chrisCut.meaningOfferDismissed`), **and** the picture model's offer is not on screen (one offer row at a time; the picture one first, as today). |

The download is the existing machinery (`src/server/model-download.ts`): resumable, each file checked against its SHA-256, pausable, removable. The tokenizer file first (small), then the model.

### 4.2 Without the model

Nothing changes from today: words and pictures are searched, hits come as they do now. No error, no blocked state, no banner. The only signs are the offer row above (dismissible forever) and, for the assistant, one sentence in the tool's `note` (section 7.4). The capability catalog tells the assistant that this way exists and what it needs.

### 4.3 With the model, before the indexes exist

- Right after the download ends, the service queues every transcribed file: the ones on the timeline first, in playing order, then the rest, shortest transcript first.
- The work runs in the **background lane**: it waits while the person is working, while one of their jobs runs, on battery (unless `backgroundOnBattery`), and when the lane is paused from the top bar's mark. The mark shows "Reading what is said: <file> (40%)".
- A search does not wait for it. It answers from the indexes that are complete, **moves the files in its scope to the front of the queue**, and when one of them is done the open result list is asked again by itself (the list already does that on every `project` event; the service sends one with reason `"meaning"`).
- The quiet line under the list gets a tooltip sentence while some transcribed file in scope is not read yet: "What is said in {n} files is still being read for the search by meaning."

### 4.4 Settings that govern it

- `footageIndexAuto` (exists; "Index in the background" in Settings › Performance): when off, nothing is indexed by itself; a file is indexed when a search has it in scope. The same switch governs both indexes; its tooltip gets one sentence about what is said. No new switch.
- `backgroundOnBattery` (exists): as for the picture index.
- `downloadMeaningModel` (new): only read when the first-run setup ends.

### 4.5 When things go wrong

| Situation | What happens |
|---|---|
| Download fails or the checksum is wrong | The model's row shows the warning mark with the reason in its tooltip (`meaning.downloadFailed`, `meaning.badChecksum`); a new download resumes from the part kept. |
| `onnxruntime-node` cannot load, or the model file is damaged | The index task fails; the file's state is `error` with the message; no retry by itself (a new sync after the model changes clears the errors). Searches keep answering by words and pictures. |
| The query cannot be embedded (the session fails) | `Meaning.search` catches, returns no hits; the search goes on. Logged once with `console.warn`, not per keystroke. |
| The transcript changes while its index is being made | The task's source hash no longer matches at the next sync: the lane task is cancelled and the new one queued. |
| The person cleans the cache (Settings › Performance) | `meaning.forget()`: indexes are made again in the background. Cheap (seconds per hour of speech), so the cache kind is **not** `costly`. |
| The model is removed | Indexes stay on disk (they are valid if the model comes back); nothing is searched by meaning; the offer may show again unless dismissed. |
| The project folder changes | Everything the service holds in memory is dropped (as `Footage.syncNow` does). |

### 4.6 What is told to the person, and what is not

Following the standing rule (no text clutter): no new fixed sentence anywhere. A meaning hit looks like a speech hit with the same icon and a different tooltip ("Found by the meaning of what is said"); a weak one is dimmed as weak hits already are. No toast when the model finishes downloading or an index is done: the list simply gets better.

---

## 5. New files

| File | Kind | Holds |
|---|---|---|
| `src/core/xlmr-tokenizer.ts` | pure, no Node | `XlmrTokenizer`, `CharsMap` |
| `src/core/meaning-search.ts` | pure, no Node | constants, `chunkWords`, the index format, `searchMeaning`, `withMeaning` |
| `src/server/meaning-model.ts` | Node | the downloadable model and its routes |
| `src/server/meaning-index.ts` | Node | the embedder over ONNX Runtime, reading and writing index files, `indexTranscript` |
| `src/server/meaning.ts` | Node | `Meaning`: the service (queue, lane tasks, search, forget) |
| `src/i18n/messages/meaning.ts` | texts | every new text, four languages (register it in `src/i18n/messages/index.ts`) |
| `web/src/ui/meaning-model-panel.ts` | web | the model's row in Settings |
| `test/xlmr-tokenizer.test.ts`, `test/meaning-core.test.ts`, `test/meaning-model.test.ts`, `test/meaning.test.ts`, `test/meaning-ui.test.ts` | tests | section 9 |

Add `src/core/xlmr-tokenizer.ts` and `src/core/meaning-search.ts` to the list of files that must not import Node modules in `CLAUDE.md`.

---

## 6. The pure code

### 6.1 `src/core/siglip-tokenizer.ts`: one small change

`parseSentencePieceModel` reads the normalizer's precompiled character map (field 2 of the normalizer message) but keeps only its size. Make it also return the bytes, without changing anything existing:

- add `precompiled: Uint8Array | null` to the returned `normalizer` object (a `subarray` of the model's bytes; `null` when the field is absent or empty). Keep the existing size field as it is.
- export `parseSentencePieceModel` and `PieceType` if they are not exported already.
- `SentencePieceBpe` keeps refusing a model with a character map. `test/siglip-tokenizer.test.ts` must still pass untouched.

### 6.2 `src/core/xlmr-tokenizer.ts`

A port of `docs/meaning-search/xlmr-reference.mjs` to TypeScript, reusing `parseSentencePieceModel` instead of the reference's own `parseModel`. Keep the behaviour byte for byte; these details are what make it match the real tokenizer (the reference got 408 of 408 fixture texts and 4000 of 4000 random Unicode strings right):

```ts
/** SentencePiece's precompiled character map: a Darts-clone double array, then the replacement strings. */
export class CharsMap {
  constructor(blob: Uint8Array);                       // u32 LE trie byte size | trie (u32 LE units) | NUL-terminated UTF-8 replacements
  longest(bytes: Uint8Array, at: number): [length: number, offset: number] | null;
  replacement(offset: number): Uint8Array;             // up to its NUL
}

export class XlmrTokenizer {
  constructor(model: Uint8Array);                      // throws when the model is not Unigram, or has byte fallback
  normalize(text: string): string;                     // sentencepiece's Normalizer::Normalize
  encode(text: string): number[];                      // SentencePiece ids
  ids(text: string): number[];                         // the model's ids: sentencepiece id + 1; unknown → 3   (the reference calls it hfIds)
  input(text: string, max = MEANING_MAX_TOKENS): number[]; // [0, ...ids(text).slice(0, max - 2), 2]
}
```

The rules that are easy to get wrong:

1. **Trie walk** (`longest`): `node = 0; unit = units[0]; node ^= offset(unit)`; then for each byte `c` (stop at a 0 byte): `node ^= c; unit = units[node]`; stop when `unit` is undefined or `(unit & 0x800000ff) >>> 0 !== c`; `node ^= offset(unit)`; when `(unit >>> 8) & 1`, a rule ends here: remember `length` and `value = units[node] & 0x7fffffff`. `offset(unit) = (unit >>> 10) << ((unit & 0x200) >>> 6)`. Use `>>> 0` after every XOR.
2. **Normalize**: work on UTF-8 bytes of the text with lone surrogates replaced by U+FFFD. At each position take the longest rule's replacement, else one UTF-8 character as it is. Skip leading pieces that normalize to exactly one space. Emit the dummy prefix `▁` (U+2581) first. Drop spaces that follow a space. Every space becomes `▁`. Strip trailing `▁`. An input that is only spaces gives `""`.
3. **Pieces map**: only pieces of type 1 (normal) go in the text→id map. Type 2 is the unknown piece (id 0 in this file). Control pieces (`<s>`, `</s>`) are never produced from text, so a transcript that literally contains `<s>` is tokenized as ordinary characters.
4. **Viterbi** over the characters (`Array.from(normalized)`, so a surrogate pair is one position): for each start `i`, try pieces of up to the longest piece's length (16 characters in this model; compute it from the file). Candidate score `Math.fround(scores[id] + best[i])`; it replaces the best at its end only when the end was not reached yet or the candidate is **strictly greater**. When no single-character piece exists at `i`, add the unknown candidate with score `Math.fround(unkScore + best[i])`, where `unkScore = Math.fround(lowest normal piece score − 10)`. Scores are `Float32Array` and every sum goes through `Math.fround`: with doubles, a few ties break the other way.
5. After backtracking, a run of unknown ids is one unknown id.
6. The model's ids: `spId + 1`, and the unknown piece maps to 3 (`<s>` = 0, `<pad>` = 1, `</s>` = 2, `<unk>` = 3, `<mask>` = 250001).

### 6.3 `src/core/meaning-search.ts`

Port `chunkWords`, `sentences`, `wordWeight`, `joinWords` and `searchMeaning` from `docs/meaning-search/bench.mjs` (they are the functions the numbers were measured with) and add the index format and `withMeaning`.

```ts
export interface SpokenWord { text: string; start: number; end: number }

/** A passage of a transcript: words `first..last` (indexes in the words list). */
export interface Passage { first: number; last: number; start: number; end: number; text: string }

export function chunkWords(words: SpokenWord[]): Passage[];

/** What identifies a transcript's text for the index: changes when a word's text changes, not when times do. */
export function sourceText(words: SpokenWord[]): string;   // MEANING_MODEL_VERSION + "\n" + words.map((w) => w.text.trim()).join("\n")
```

Passages:

- A **sentence** ends at a word that ends in `. ? ! … 。 ？ ！` (closing quotes and brackets after it allowed), before a pause of `SENTENCE_PAUSE` seconds or more, when it reaches `SENTENCE_WORDS`, or at the last word.
- **One passage per sentence**: that sentence plus the following ones while the total stays within `CHUNK_WORDS`. Passages overlap on purpose: wherever a subject starts, some passage starts there.
- `wordWeight`: a word counts 1; a word written only in Chinese/Japanese characters counts half a word per character (at least 0.5), because those transcripts come one or two characters per "word".
- `joinWords`: words joined with one space, none between two characters of a script written without spaces.
- Empty words (only spaces) are skipped in the text but keep their index.

The index (one file per transcript):

```ts
export interface MeaningIndex {
  model: string;          // MEANING_MODEL_VERSION
  dim: number;            // 768
  source: string;         // hex SHA-256 of sourceText(words): the server computes it, the core only carries it
  words: number;          // how many words the transcript had (a cheap sanity check)
  total: number;          // passages the whole transcript has
  complete: boolean;
  spans: Uint32Array;     // 2 per passage: first, last
  vectors: Uint16Array;   // dim per passage, half floats (toFloat16 of footage-search.ts)
}
export function encodeMeaningIndex(index: MeaningIndex): Uint8Array;
export function decodeMeaningHeader(bytes: Uint8Array): MeaningIndexHeader | null;   // from the first bytes only
export function decodeMeaningIndex(bytes: Uint8Array): MeaningIndex | null;          // null: not one, another version, cut short
```

File layout, same conventions as `encodeIndex` in `footage-search.ts` (copy its code shape):

```
0   4 bytes   "CCMI"
4   u32 LE    MEANING_INDEX_VERSION (1)
8   u32 LE    header length, a multiple of 4
12  header    JSON { model, dim, count, total, words, source, complete }, padded with spaces
…   count × 2 × u32 LE    first, last
…   count × dim × u16 LE  the vectors
```

`decodeMeaningIndex` returns null when the file's size is not exactly what the header says. Reuse `toFloat16`, `float16Table` and `unit` from `footage-search.ts` (import them; do not copy them).

The search:

```ts
export interface MeaningFile {
  asset: string;
  index: MeaningIndex;
  words: SpokenWord[];        // the transcript's words now (times come from here)
  ranges?: TimeRange[];       // search only passages that touch one of these (the timeline scope)
}
export interface MeaningHit {
  asset: string; start: number; end: number;
  similarity: number;         // the cosine, 4 decimals
  lift: number;               // 0..1: its lift over the median as a fraction of the best hit's
  weak: boolean;              // similarity < MEANING_SURE
  text: string;               // the passage's words, cut at 240 characters with " …"
}
export function searchMeaning(files: MeaningFile[], query: ArrayLike<number>, opts?: { min?: number; sure?: number; rel?: number; limit?: number }): MeaningHit[];
```

Exactly as the bench's function:

1. Score every passage of every file whose index is valid for its words (`index.words === words.length`; every `last < words.length`; otherwise skip the file) and, with `ranges`, that overlaps a range.
2. Sort by cosine, highest first. `median` = the cosine in the middle of that list; `top` = the first.
3. Walk the list: stop at `MEANING_HITS` picks or at the first cosine under `MEANING_MIN`. Skip a passage that overlaps in time a pick of the same file. `lift = (cos − median) / (top − median)` (1 when `top − median` is tiny). When at least `MEANING_REL_MIN_CHUNKS` passages were scored and `lift < MEANING_REL`, stop.
4. `start = words[first].start`, `end = words[last].end`, rounded to 3 decimals.

Two assets of the same file have the same transcript and would give every hit twice: the caller passes only the first asset in scope for each `index.source` (as `Footage.search` does with fingerprints).

One list:

```ts
/** The word hits with the meaning hits in: a moment found both ways is one row. */
export function withMeaning(text: TextHit[], meaning: MeaningHit[]): TextHit[];
```

- `rank(m) = meaningRelevance(m.similarity) × m.lift`, rounded to 3 decimals (`meaningRelevance` is in section 14.2: drawn from how often a passage with that cosine was judged right on real transcripts). So the clearest meaning hits rank up to 0.97, just under the query said word for word (1); a passage at 0.65 ranks about 0.55, a weak one (under 0.632) under 0.3. The lift factor was measured: without it the comparison's score fell from 0.878 to 0.874 (0.856 to 0.848 on the queries answered by meaning).
- For each meaning hit, best first: when a `speech` hit of the same asset overlaps it in time, that hit's `score` becomes `max(score, rank(m))` and the meaning hit is dropped. Otherwise append `{ asset, start, end, peak: start, score: rank(m), source: "speech", text, match: "meaning", similarity, ...(weak ? { weak: true } : {}) }`.
- Input arrays are not mutated; the order of the word hits is kept; meaning hits come after them (so on equal rank the word hit is first in `mergeHits`, which keeps input order on ties).

In `src/core/footage-search.ts`, the only changes: `TextHit` gets optional `match?: "meaning"`, `weak?: boolean`, `similarity?: number`; `FootageHit` gets optional `match?: "meaning"`. `mergeHits` needs no change (it spreads the text hit and ranks it by `score`).

---

## 7. The server

### 7.1 `src/server/meaning-model.ts`

A copy of `src/server/footage-model.ts` with these differences (read that file first; `src/server/face-model.ts` is the same pattern with two files):

- `MeaningModelPart = "tokenizer" | "model"`; the spec's files carry a full `url` each (two repositories) instead of `base + path`:

```ts
export const MEANING_MODEL: MeaningModelSpec = {
  name: "gte-multilingual-base",
  files: [
    { part: "tokenizer", name: "sentencepiece.bpe.model", url: "https://huggingface.co/FacebookAI/xlm-roberta-base/resolve/e73636d4f797dec63c3081bb6ed5c7b0bb3f2089/sentencepiece.bpe.model", size: 5069051, sha256: "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865" },
    { part: "model", name: "model_quantized.onnx", url: "https://huggingface.co/onnx-community/gte-multilingual-base/resolve/2edbf5e672aab465f9ed4c154a8b61791c082c69/onnx/model_quantized.onnx", size: 340318797, sha256: "ab2bd164ebd8ca9003dc49a981b611e849b5d326f504c8873ba76e07fa6c0082" },
  ],
};
```

- folder: `<settings folder>/meaning` (`meaningModelDir(settingsFile)`).
- override: `CHRIS_MEANING` = a folder with the two files under those names (development and the real-model tests); never downloaded over, never removed.
- `meaningModelFor(options)`: one instance per folder in the process.
- routes (`registerMeaningModelRoutes`), same answers as the footage ones:

```
GET    /api/settings/meaning-model            MeaningModelStatus
POST   /api/settings/meaning-model/download   starts or resumes → 202 MeaningModelStatus
DELETE /api/settings/meaning-model/download   pauses (parts kept) → MeaningModelStatus
DELETE /api/settings/meaning-model            removes the model → MeaningModelStatus
```

- error texts: `meaning.downloadFailed`, `meaning.badChecksum`.
- the file's header comment states the source, licences (Apache-2.0 for the model, MIT for the tokenizer file), inputs and outputs as in section 2.1.

`src/server/types.ts` (no Node imports there): `export interface MeaningModelStatus extends ModelDownloadStatus { state: "missing" | "downloading" | "paused" | "ready" | "error" }`.

Register the routes and create the model in **both** servers, next to the footage model: `src/server/server.ts` (about line 1633) and `src/server/setup-server.ts` (about line 74). Server option for tests: `meaningModel?: Partial<MeaningModelOptions>` in both.

Settings (`src/server/settings.ts`, `src/server/settings-routes.ts`, `web/src/api.ts`): `downloadMeaningModel: boolean`, default `false`; returned by `GET /api/settings`, accepted by the patch, and when a patch sets `onboarded: true` with it on, `meaningModel.download()` starts (copy each line that mentions `downloadFootageModel`).

### 7.2 `src/server/meaning-index.ts`

```ts
export interface MeaningEmbedder {
  readonly dim: number;
  /** A text → its vector (any length; the caller makes it unit length). Calls never run at the same time. */
  embed(text: string): Promise<Float32Array>;
  /** Frees the model (it loads again at the next call). */
  release?(): Promise<void>;
}
export function gteEmbedder(files: MeaningModelFiles): MeaningEmbedder;

export const meaningFolder = (dir: string) => localizedPath(path.join(dir, CACHE_DIR), "meaningIndex");
export const sourceHash = (words: SpokenWord[]) => createHash("sha256").update(sourceText(words)).digest("hex");
export const indexFileName = (source: string) => `${source.slice(0, 32)}.ccmi`;

export async function readMeaningIndex(file: string): Promise<MeaningIndex | null>;
export async function indexTranscript(o: {
  file: string; words: SpokenWord[]; source: string; embedder: MeaningEmbedder;
  signal: AbortSignal; turn(): Promise<void>; saveEvery?: number;      // default 64
  onProgress?(fraction: number): void;
}): Promise<MeaningIndex>;
```

`gteEmbedder`:

- loads lazily on the first call: the tokenizer (`new XlmrTokenizer(await readFile(files.tokenizer))`) and the session, the same way `siglipEmbedder` in `footage-index.ts` does (`loadOrt()`, `InferenceSession.create(files.model, { executionProviders: ["cpu"], intraOpNumThreads: footageThreads(), interOpNumThreads: 1 })`; export `footageThreads` and `loadOrt` from `footage-index.ts` if they are private);
- one text per run, no batching, no padding:

```ts
const ids = tokenizer.input(text);                       // [0, …, 2], at most 512
const n = ids.length;
const out = await session.run({
  input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, (v) => BigInt(v)), [1, n]),
  attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
});
return Float32Array.from(out.sentence_embedding.data as Float32Array);
```

- runs are chained on one promise so that an index task and a query never run in the session at the same time;
- an empty text (no ids) is embedded as the two special tokens alone;
- `release()` awaits the chain, then `session.release()`.

`indexTranscript`:

1. `passages = chunkWords(words)`. No passages: write a complete index with `count: 0`.
2. Read the file if it exists; when its `source`, `model` and `dim` match and it is not complete, go on after its last passage; when they do not match, start over.
3. For each passage: `await turn()` (throws when the lane cancels); when `signal.aborted`, stop; `vector = unit(await embedder.embed(passage.text))`; append span and half floats; `onProgress(done / total)`.
4. Every `saveEvery` passages and at the end, write the file **atomically** (write `<file>.tmp`, then `rename`), as `footage-index.ts` does. `complete: true` only at the end.

### 7.3 `src/server/meaning.ts`

```ts
export interface MeaningHost {
  dir(): string;
  project(): Project;
  lane: BackgroundLane;
  /** The footageIndexAuto setting. */
  auto(): boolean;
  model: { files(): MeaningModelFiles | null; status(): MeaningModelStatus };
  /** Tests: a fake one. Default: gteEmbedder. */
  embedder?: (files: MeaningModelFiles) => MeaningEmbedder;
  /** The words said in a file (its transcript), when it has one. The same function Footage gets. */
  words(assetId: string): Promise<SpokenWord[] | null>;
  /** An index was finished or failed: the snapshot should go out. */
  changed(): void;
  tuning?: { saveEvery?: number; idleMs?: number };
}

export class Meaning {
  sync(): Promise<void>;                          // chained, as Footage.sync
  /** A transcript was written, replaced or removed. */
  transcriptChanged(assetId: string): void;       // drops what is remembered for the asset, then sync()
  forget(): Promise<void>;                        // the cache folder was cleaned
  snapshot(): Record<string, MeaningFileStatus>;  // by asset id: queued | running (+progress) | ready | error
  search(q: string, sources: TextSource[]): Promise<{ hits: MeaningHit[]; model: MeaningModelStatus["state"]; files: number; indexed: number }>;
  dispose(): void;
}
```

Model it on `Footage` in `src/server/footage.ts` (same shape: `syncNow`, `queue`, `schedule`, one task at a time, errors by key, `wanted`, `disposed`), with these specifics:

- **What it remembers per asset**: `{ source, words: number }` or `null` (no transcript), read once through `host.words` and kept until `transcriptChanged(assetId)`, `forget()` or another project folder. `sync()` runs on every project change, so it must not read every transcript file each time: only assets it has nothing remembered for.
- **Queue**: files whose index is missing or not complete, without an error. First the ones a search asked for (`wanted`, `front: true`); then, only when `host.auto()`, the ones on the timeline in the order the edit plays them, then the rest with fewer words first. Empty when the model's files are not there.
- **Lane task**: `host.lane.add("meaning:" + source, "meaning", path.basename(asset.path), task, { front })`; the task calls `indexTranscript` with `ctx.signal`, `ctx.turn`, `ctx.progress`. On success or failure: as `Footage.schedule` (`LaneCanceled` is not an error; a failure stores the message; `finally` syncs again). When a task ends or fails, call `host.changed()`.
- **Cancel** the running task when its file left the project, its transcript changed, the model was removed, or a `front` file waits behind a task that is not `front`.
- **Idle release**: when nothing is queued and no query was embedded for `tuning.idleMs ?? MEANING_IDLE_MS` (5 minutes), `embedder.release()`. A new embedder is made when the model's files change (key: the two paths).
- **`search(q, sources)`**:
  1. `files` = the sources that have `words`. No model files, no such source, or a query shorter than 3 characters (2 when it has Chinese/Japanese characters): return `{ hits: [], model, files, indexed: 0 }` at once.
  2. `await this.sync()`. For each such source: its remembered `source` hash; the index from memory or disk (keep decoded indexes in a map by source hash, dropped by `forget()`); complete → use it; missing or partial → add the hash to `wanted`, and `schedule()`.
  3. Keep one file per source hash (two assets of one file).
  4. The query's vector: a small LRU of 32 by query text, as `Footage.textVector`.
  5. `searchMeaning(files with ranges, vector)`.
  6. Everything inside a `try`: any failure returns no hits (and one `console.warn` per kind of failure, not per query).
- **`forget()`**: await the sync chain, drop decoded indexes and what is remembered, sync.
- **Another project folder** (`host.dir()` changed): cancel the task, drop everything.

`MeaningFileStatus` in `types.ts`: `{ state: "queued" | "running" | "ready" | "error"; progress?: number; error?: string }`.

### 7.4 Wiring (`src/server/server.ts`, `src/server/footage.ts`, `src/server/types.ts`)

- Create the model next to the footage model and the service right **before** `footage = new Footage(...)` (about line 1699), giving it the same `words` function `Footage` gets (move that arrow function into a `const spokenWords = …` and pass it to both).
- `FootageHost` gets `meaning?: { search(q: string, sources: TextSource[]): Promise<{ hits: MeaningHit[]; model: MeaningModelStatus["state"]; files: number; indexed: number }> }`; pass `meaning` there.
- In `Footage.search`, replace the line that computes `text`:

```ts
const lexical = q ? searchText(sources, q, { limit: Infinity }) : [];
const meant = q && this.host.meaning ? await this.host.meaning.search(q, sources).catch(() => null) : null;
const text = meant?.hits.length ? withMeaning(lexical, meant.hits) : lexical;
```

  and in the mapping of the hits add `...(h.match ? { match: h.match } : {})`. For a meaning hit `weak` and `similarity` already flow through the existing lines. The answer gets `...(meant ? { meaning: { model: meant.model, files: meant.files, indexed: meant.indexed } } : {})`. A `like` search (find similar) is untouched.
- `types.ts`: `FootageSearchHit.match?: "meaning"` ("found by the meaning of what is said, not by its words"); `FootageSearchResponse.meaning?: { model: MeaningModelStatus["state"]; files: number; indexed: number }` (`files`: files in the scope with a transcript; `indexed`: how many of them were searched by meaning).
- Snapshot: `meaning?: Record<string, MeaningFileStatus>` next to `footage` (about line 766), only when not empty. Add it to the snapshot's type.
- `changed: () => broadcast({ type: "project", reason: "meaning", snapshot: snapshot() })`.
- Call `meaning.sync()` wherever `footage?.sync()` is called after a project change (about line 524), and on `meaningModel.onChange` and `settings.on` (as lines 1718 to 1719 do for footage). Unsubscribe and `meaning.dispose()` in the server's dispose (about line 2312).
- Transcripts: in the `Transcripts` `emit` (about line 1657), where a non-partial `transcript` event already calls `speechIndex.sync()`, also call `meaning?.transcriptChanged(ev.assetId)`. `meaning` is created later in the file: declare `let meaning: Meaning | undefined` near `let footage` (about line 381).
- Cache cleaned (about line 1422): `if (kinds.includes("meaningIndex")) await meaning?.forget();`.
- Server options for tests: `meaningModel`, `meaningEmbedder?: MeaningHost["embedder"]`, `meaningTuning?: MeaningHost["tuning"]`.

The assistant (`footageChatExtension` and `hitsForModel` in `footage.ts`):

- each hit gets `...(h.match ? { match: h.match } : {})`;
- `search_footage`'s description: after the sentence about what is SAID add: `With the speech meaning model (optional), what is said is also found by its meaning: a query like "where the price is explained" finds the passage even when none of its words were used, in any language; such a hit has by "speech" and match "meaning", its text is the passage, and its range is the whole passage (several sentences), so read the script there before cutting.`
- `note`: when `res.meaning && res.meaning.model !== "ready" && res.meaning.files > 0`, add `What is said was searched by its words only: the model that finds it by meaning is not downloaded (the person can download it in Settings › Performance).`; when it is ready and `indexed < files`, add `What is said in ${files - indexed} of ${files} transcribed files has not been read for the search by meaning yet (it is being done in the background): try again shortly.`
- the prompt section gets one sentence: `What is said is found by its words and, when the meaning model is there, by its meaning: ask in plain words what the passage is about.`

Other registrations:

| Where | What |
|---|---|
| `src/core/folder-names.ts` | new `FolderKind` `"meaningIndex"` with four names: en `meaning index`, pt `índice de significado`, es `índice de significado`, zh `语义索引` (follow the spelling style of the `footageIndex` entry; `test/folder-names.test.ts` covers every kind) |
| `src/server/cache-usage.ts` | `{ id: "meaningIndex", folder: "meaningIndex", writers: ["meaning"] }` (not `costly`) |
| `web/src/ui/cache-panel.ts`, `src/i18n/messages/importing.ts` | the kind's label `cache.kindMeaningIndex` ("Search by meaning index" / "Índice da busca por significado" / "Índice de búsqueda por significado" / "语义搜索索引") |
| `src/core/capabilities.ts` | `Requirement` gets `"meaningModel"`: `{ kind: "model", needs: "the speech meaning model (gte-multilingual-base, about 345 MB: the person downloads it in Settings › Performance, or from the search field)" }`; `footageSearch.ways` gets `{ name: "by the meaning of what is said", needs: ["meaningModel"], cost: "local; a transcript is read once in the background (about half a minute per hour of speech), then instant" }`; its `what` gets "or where something is talked about, in the person's own words" |
| `src/server/capabilities.ts` | `CapabilitiesHost.meaningModel?(): boolean \| undefined` and its two lines in `requirementState`; `server.ts` passes `meaningModel: () => meaningModel.ready` |
| `test/setup-env.ts` | hide a real model from every test server: `if (process.env.CHRIS_MEANING) { process.env.CHRIS_MEANING_REAL = process.env.CHRIS_MEANING; delete process.env.CHRIS_MEANING; }` |
| `.gitattributes` | `*.bin binary` (done with this plan) |

---

## 8. The interface

All texts through `t()`, four languages, in the new `src/i18n/messages/meaning.ts`. Proposed texts (en / pt; write es and zh in the same register as the neighbouring `footageUi` texts):

| Key | en | pt |
|---|---|---|
| `meaning.title` | Search what is said by meaning | Busca pelo sentido do que é dito |
| `meaning.onboardingTip` | Finds where something is talked about even when you don't remember the words ("where I explain the price"). Runs on this computer; nothing is sent anywhere. | Encontra onde se fala de um assunto mesmo sem lembrar as palavras ("onde eu explico o preço"). Roda neste computador; nada é enviado. |
| `meaning.byMeaning` | Found by the meaning of what is said | Encontrado pelo sentido do que é dito |
| `meaning.offer` | Search by meaning: download the model, {size} | Busca pelo sentido: baixar o modelo, {size} |
| `meaning.offerTip` | same as `meaning.onboardingTip` | |
| `meaning.offerProgress` | Downloading the meaning model: {pct}% | Baixando o modelo de sentido: {pct}% |
| `meaning.offerPaused` | Meaning model: download paused at {pct}% | Modelo de sentido: download pausado em {pct}% |
| `meaning.lookedTip.one` / `.other` | What is said in {n} file(s) is still being read for the search by meaning. | O que é dito em {n} arquivo(s) ainda está sendo lido para a busca pelo sentido. |
| `meaning.bg` | Reading what is said: {label} ({pct}%) | Lendo o que é dito: {label} ({pct}%) |
| `meaning.downloadFailed` | The meaning model could not be downloaded (error {status}). | Não foi possível baixar o modelo de sentido (erro {status}). |
| `meaning.badChecksum` | The downloaded meaning model is damaged. Download it again. | O modelo de sentido baixado está corrompido. Baixe de novo. |

(Check `footage.downloadFailed` / `footage.badChecksum` for the exact parameters those messages take and mirror them.)

### 8.1 The search field (`web/src/ui/footage-search.ts`)

1. **How a hit was found**: `howIcon` takes `match` too. For `source: "speech"` with `match: "meaning"`: the same icon, tooltip `meaning.byMeaning` (plus the weak line when weak), and `el.dataset.how = "meaning"` (tests and CSS can tell them apart). Nothing else about the row changes: time, file name, the passage as its text (single line, ellipsis, as today).
2. **The offer row**: `ModelOffer` is tied to the footage model's API. Give its constructor one more object instead of copying the class:

```ts
interface OfferKind {
  icon: IconName; tip: string; dismissKey: string; act: string;             // data-act prefix: "footage-offer" | "meaning-offer"
  status(): Promise<ModelDownloadStatus & { state: string }>;
  download(): Promise<…>; cancel(): Promise<…>;
  text: { offer: string; progress: string; paused: string };                 // i18n keys
}
```

   The existing offer becomes `new ModelOffer(FOOTAGE_OFFER, …)` with exactly today's values (same `data-act` names: `footage-offer-download`, `-pause`, `-dismiss`; existing tests must pass untouched). `wasDismissed` becomes an instance getter reading its own key.
3. A second instance for the meaning model, appended to the dropdown after the first. In the place where the answer arrives and `this.offer.show(res.model)` is called:

```ts
this.offer.show(res.model);
const meaningWanted = !!res.meaning && res.meaning.model !== "ready" && res.meaning.files > 0;
this.meaningOffer.show(meaningWanted && !this.offer.visible ? res.meaning!.model : "ready");
```

   (`visible`: a getter for the row being on screen.) `ready()` of both re-runs the query. `close()` hides both.
4. **The quiet line** (`lookedLine`): when `res.meaning?.model === "ready"` and `res.meaning.indexed < res.meaning.files`, add the `meaning.lookedTip` sentence to the line's tooltip (a second line of the tooltip when there is one already; when the line had no tooltip, it gets this one). No new visible text.
5. `web/src/api.ts`: `meaningModel()`, `meaningModelDownload()`, `meaningModelCancel()`, `meaningModelRemove()` and the `downloadMeaningModel` settings key, next to the footage ones.

The media window (`web/src/ui/media-window.ts`) uses the same API and `howIcon`: pass `match` where it builds its rows. No offer row there.

### 8.2 Settings and first run

- `web/src/ui/meaning-model-panel.ts`: copy the model row of `footage-model-panel.ts` (name `meaning.title`, tooltip `meaning.onboardingTip`, size, download / pause / resume / remove, state mark). No switch. Append it right after the footage panel in `web/src/ui/settings.ts` (about line 300).
- `footageUi.autoTip` (the tooltip of "index in the background"): add one sentence in the four languages: "It also reads the transcripts for the search by meaning."
- `web/src/onboarding.ts`, `localModels()`: one more row after the footage one: `act: "ob-meaning-model"`, `status: api.meaningModel`, `name: t("meaning.title")`, `tip: t("meaning.onboardingTip")`, the setting `downloadMeaningModel`, unticked by default.

### 8.3 The background mark (`web/src/ui/background-mark.ts`)

The lane kind `"meaning"` gets its label `meaning.bg` next to `footageUi.bgFootage` and `footageUi.bgVisualLog` (otherwise it would show as "other").

---

## 9. Tests

Rules of the house that apply: tests never download or run the real model (`CHRISCUT_MODEL_DOWNLOADS=off`; the real-model block runs only with `CHRIS_MEANING_REAL`); each file uses `freshDir("<file name>")`; a test waits for a state with `expect.poll`, never for a fixed time; texts are compared through `t()`.

### 9.1 `test/xlmr-tokenizer.test.ts` (pure)

- **The character map alone** (`test/fixtures/nmt-nfkc.charsmap.bin`): `new CharsMap(bytes)` has 44,288 trie units and 60,383 replacement bytes; `longest` on the UTF-8 of `"ﬁ"` gives the replacement `"fi"`, on `"Ａ"` (full width) gives `"A"`, on `"a"` gives null.
- **Normalization, all 408 fixture texts**: build a tiny Unigram model in the test with a protobuf writer (as `test/siglip-tokenizer.test.ts` does for BPE): pieces `<unk>` (type 2), `<s>`, `</s>` (type 3) and a handful of normal pieces; trainer `model_type = 1`; normalizer with `precompiled_charsmap` = the fixture's bytes and the three flags true. Then `tok.normalize(f.text) === f.norm` for every entry of `test/fixtures/xlmr-tokens.json`. This covers spaces, tabs, line breaks, no-break and zero-width spaces, ligatures, full-width forms, combining accents, control characters, a byte-order mark, emoji, right-to-left marks and lone surrogates, with no download.
- **Viterbi on the tiny model**: with pieces `▁a` (−1), `▁ab` (−1.5), `b` (−2), `▁` (−3), `a` (−3): `"ab"` → `[▁ab]`; with equal totals the first-found path stays (strict `>`); a character with no piece → one unknown id, and three such characters in a row → one unknown id; `ids()` maps `sp + 1` and unknown → 3; `input()` wraps with 0 and 2 and cuts at the maximum; `""` and `"   "` → `[0, 2]`.
- **Refusals**: a BPE model, and a model with byte fallback, throw.
- **The real file** (only when `CHRIS_MEANING_REAL` is set: `describe.skipIf(!process.env.CHRIS_MEANING_REAL)`): `tok.encode(f.text).map((i) => (i === 0 ? 3 : i + 1))` equals `f.ids` for all 408 entries; loading takes under 2 seconds.

### 9.2 `test/meaning-core.test.ts` (pure)

- `chunkWords`: sentences end at punctuation, at a pause of 0.8 s, at 40 words; one passage per sentence; no passage over 60 words unless a single sentence is; the last passage ends at the last word; `first`/`last` are indexes in the given list; empty list → `[]`; Chinese words are joined without spaces and weigh half per character.
- `sourceText` changes when a word's text changes and does not when only times change.
- The index: encode → decode gives the same spans and vectors; a header read from the first 256 bytes; a file cut short, another magic, another version → null.
- `searchMeaning` with hand-made vectors (dimension 4): a passage under `MEANING_MIN` is never returned; between `MEANING_MIN` and `MEANING_SURE` it is `weak`; at most 3; two overlapping passages of one file → the better one only; with 20 passages or more the relative rule drops a hit under 0.8 of the best one's lift, with fewer it does not; `ranges` leave out passages outside them; an index whose `words` count differs from the words given is skipped; times come from the words given (move the words' times, the hit moves).
- `withMeaning`: a meaning hit over a word hit of the same asset → no new row, the word hit's score raised to the meaning rank when higher, never lowered; a meaning hit alone → a `speech` hit with `match: "meaning"`, `peak === start`; its score is `meaningRelevance(similarity) × lift`; inputs not mutated; then through `mergeHits`: a sure meaning hit is above a weak picture hit and under an exact phrase.

### 9.3 `test/meaning-model.test.ts`

A copy of `test/footage-model.test.ts` for the two files, with its fake model server (Range requests, the `/slow` hold): missing → downloading → ready; pause keeps the part and resume continues from it; a wrong checksum is an error and the file is not kept; remove; the override folder is used and never removed; the routes' answers; in the setup server, `onboarded: true` with `downloadMeaningModel` on starts the download, off does not.

### 9.4 `test/meaning.test.ts` (the server, with fakes)

Helpers (put them in `test/helpers.ts`):

- `fakeMeaningModel(dir)`: writes two small files and returns `meaningModel` options whose `override` points at them (the model counts as downloaded).
- `fakeMeaningEmbedder(log?)`: a deterministic embedder of dimension 8: a small table of subjects (price: `preço, custa, reais, valor, price, cost, cuesta`; light: `luz, iluminação, softbox, light, lighting`; deadline: …), one dimension per subject, the count of that subject's words in the text, plus a small constant on the last dimension so no vector is zero. So "quanto custa" and "sai por quatrocentos reais" are close without sharing a word. It records every text it was given in `log`.
- transcripts through the server's existing test path (as `test/footage.test.ts` stores words for its speech hits).

Cases:

1. **Indexing**: a project with one transcribed file, the model present → the index file appears in `.chris-cache/<meaning index>/`, the snapshot says `ready`, the embedder saw one text per passage.
2. **Search by meaning**: a query with no word of the passage finds it: `source: "speech"`, `match: "meaning"`, the passage's start and end, its `timeline` place; the answer's `meaning` is `{ model: "ready", files: 1, indexed: 1 }`.
3. **Both ways**: a query whose words are in the transcript → one row, not two, without `match`.
4. **No model**: the answer has the word hits as before and `meaning: { model: "missing", files: 1, indexed: 0 }`; nothing is indexed; the embedder is never called.
5. **Not indexed yet** (`footageIndexAuto` off): the first search answers without meaning hits and puts the file in front; `expect.poll` until a new search has the hit; a `project` event with reason `"meaning"` was broadcast.
6. **Transcript replaced**: store other words for the asset → a new index file is made, the old hit is gone, the new one is found.
7. **Timeline scope**: a passage whose words are outside every used range is not a hit in scope `timeline`, and is in scope `library`.
8. **Two assets of one file**: one hit, not two.
9. **Cache cleaned**: `POST /api/cache/clean` with the kind → the file is gone, then made again; `GET /api/cache` lists the kind with its size.
10. **The lane**: the task is of kind `"meaning"`, holds while the lane is paused and goes on after; a search's file passes one that waits.
11. **Failure**: an embedder that throws → the file's state is `error` with the message, the search still answers by words, no retry until the model changes.
12. **The assistant** (through `test/tool-caller.ts`): `search_footage` returns the hit with `match: "meaning"`; without the model its `note` has the sentence about the meaning model; `get_capabilities` (or the prompt section) lists the way "by the meaning of what is said" with `needs` when the model is missing.
13. **Real model** (`describe.skipIf(!process.env.CHRIS_MEANING_REAL)`): `gteEmbedder` on the six texts of `test/fixtures/meaning-model-vectors.json`: the ids equal the fixture's; each cosine of the 6×6 table within **0.02** of the fixture's (quantized models differ a little between processor families); the query "onde eu falo de preço" is closer to the price passage than to the deadline one.

### 9.5 `test/meaning-ui.test.ts` (Playwright, same fakes)

- A meaning hit's row: the speech icon with `data-how="meaning"` and the `meaning.byMeaning` tooltip; Enter goes to its start on the timeline.
- Without the meaning model, with the picture model's offer dismissed (set `localStorage`), a search in a project with a transcript shows the meaning offer; its download button starts the download (fake server holding at half), the row shows the progress and pause; when the download ends the row goes away and the list is asked again.
- With the picture offer on screen, the meaning offer is not.
- No transcript in scope → no meaning offer.
- Dismissed → never again (`chrisCut.meaningOfferDismissed`).
- Settings › Performance shows the model's row and its states; the first-run setup shows the unticked row and finishing with it ticked starts the download.
- The background mark shows `meaning.bg` while an index is made (a fake embedder that waits on a promise the test resolves).

### 9.6 Existing tests that will need a look

- `test/footage.test.ts`, `test/footage-ui.test.ts`: any exact comparison of a whole search answer now also has `meaning` when the service is wired (it is always wired; with no model it says `missing`). Update those expectations; do not drop the field to keep them green.
- `test/capabilities.test.ts`: fails until the new requirement has its check and the catalog names only things that exist.
- `test/cache-usage.test.ts`, `test/folder-names.test.ts`: the new kind.
- `test/siglip-tokenizer.test.ts`: must pass untouched.
- `test/packaged.test.ts`: nothing new ships; no change expected.

Run before finishing: `npm run typecheck`, `npm test` (on Linux `xvfb-run -a npm test`), `npm run build`.

---

## 10. Impact on the rest of the system

| Area | Impact |
|---|---|
| Project file (`.chris`), schema, `DOC_VERSION` | **None.** Nothing is stored in the project. |
| Render, preview | **None.** |
| Installers, `app.asar`, `asar-unpack` | **None.** The model is downloaded on demand into the settings folder; `onnxruntime-node` already ships and is already unpacked. CI's check that no model ships still holds. |
| Terms and privacy (`assets/terms/terms.txt`) | **No change needed**: the text already says models are downloaded from Hugging Face, and the feature sends nothing out. No change to the public site. |
| Network | Two more URLs on `huggingface.co` (and its file hosts), only when the person asks for the download. |
| Disk | 345 MB in the settings folder (once per machine); about 1.2 MB per hour of speech in each project's `.chris-cache`. |
| Memory | About 0.3 to 0.5 GB while the model is loaded (released after 5 idle minutes). With the picture model also loaded the app can hold over 1 GB of models: the release timers matter; do not keep the session alive "to be fast". |
| Processor | Index: 20 to 30 s per hour of speech, in the background lane, a passage at a time (`ctx.turn()` between passages). Query: one short run per search (the field already waits 250 ms after typing). |
| Search answers | A new optional field on hits (`match`) and on the answer (`meaning`). Old clients ignore them. |
| The assistant | Same tools; one more sentence in a description, a note, a capability way. Update the `chriscut-footage` skill (package 8). |
| Background lane | A new kind, `"meaning"`. Its tasks are short; they wait their turn behind whatever runs. |
| Other features reading transcripts | None changed. The service only reads. |

---

## 11. Work packages, in order

Each package ends with its tests green and `npm run typecheck` clean. Commit after each one with a clear title (titles become release notes).

**Package 1: the tokenizer.** Section 6.1 and 6.2, test 9.1. Done when the 408 normalizations match and the tiny-model cases pass. If the real file is at hand (`CHRIS_MEANING` pointing at a folder with it), also run the real block.

**Package 2: the pure search.** Section 6.3, test 9.2, the small additions to `TextHit`/`FootageHit`.

**Package 3: the model download.** Section 7.1, settings key, both servers, `web/src/api.ts`, test 9.3.

**Package 4: embedder and index files.** Section 7.2. Tested through package 5's tests with the fake embedder; the real block (9.4, case 13) when the model is at hand.

**Package 5: the service.** Section 7.3, folder name, cache kind, lane kind, snapshot, wiring to transcripts and cache cleaning; test 9.4 cases 1, 4 (indexing side), 6, 9, 10, 11.

**Package 6: the search and the assistant.** Section 7.4 (`Footage.search`, types, tool texts, capabilities); test 9.4 cases 2, 3, 5, 7, 8, 12; fix the existing tests of 9.6.

**Package 7: the interface.** Section 8, test 9.5, the four languages.

**Package A: the search field always open.** Section 13. **Done.** Built as written, plus two details: the tooltip with the shortcut is on the lens (on the whole box it would cover the field while typing), and the box has a neutral border at rest, the accent only while the keys are in it.

**Package 10: one relevance scale, one list.** Section 14, after package 6 (it changes `mergeHits`, which package 6 feeds). Its tests are in 14.6.

**Package 8: documentation and skills.**
- `CLAUDE.md`: a bullet "Search by meaning" after "Footage search" (files, the model and its override, constants and where their numbers come from, the fakes, the tests), and the two new core files in the no-Node list.
- `docs/ARCHITECTURE.md`: the footage search sections (about lines 53, 114 and 315) get the third way.
- `docs/PLAN-SEMANTIC-SEARCH.md`: in the models table, the "Speech meaning" line points here and names the model chosen.
- `docs/guide/settings.md`: the new model row.
- `assets/agent-skills/chriscut-footage/SKILL.md`, search section: the third way, what a `match: "meaning"` hit is (a passage of several sentences: read the script there with `get_script` before cutting), that `weak` means "may not be about that", and to ask in plain words. Check `chriscut` and `chriscut-auto-edit` where they describe `search_footage`. `test/agent-skills.test.ts` must pass.
- This file: change the status line at the top to "implemented" and note anything built differently.

**Package 9: the same measurement on the user's projects (by hand, with the user).** The comparison of section 14.7 was run on five videos; `docs/meaning-search/compare/` holds its scripts and says how to run them on any folder of videos with a file of queries. Run it on one or two of the user's own projects, on a Windows machine and on an Apple Silicon Mac (also note the time per passage there). If the thresholds or the curves move, change the constants and the numbers in the headers of `meaning-search.ts` and `footage-search.ts` and in sections 2.2 and 14 here. Never part of `npm test`.

---

## 12. Risks and follow-ups

Risks:

- **Thresholds on real speech.** Measured on five real videos (section 14.7): real cosines sit higher than made-up ones, so `MEANING_MIN` and `MEANING_SURE` moved up. A small sample: package 9 re-measures them on the user's projects. The relative rule (`MEANING_REL`) was not varied there.
- **Pictures ranked lower than today.** On queries about what is seen, the first row is right less often than today (64% against 81%, section 14.7); the whole list is much better. If users miss it, the measured fix is not a floor for the best picture (rejected there) but better pictures: more frames per second around strong hits, or the visual log.
- **Quantized model on other processors.** If Apple Silicon turns out slow or its cosines sit elsewhere, the fallback is the fp16 file of the same repository (`onnx/model_fp16.onnx`, 628 MB, 3 times slower here, same quality): a one-line spec change plus `MEANING_MODEL_VERSION`.
- **Long passages as hits.** A meaning hit spans up to 60 words (20 to 30 seconds). Good for finding, wide for "Add to timeline". Accepted for now; narrowing a hit to its best sentence is a follow-up.
- **A model that always answers.** Without the thresholds every query would show three rows. Never raise `MEANING_HITS` or lower `MEANING_MIN` without the bench.

Follow-ups (not part of this work):

1. Visual-log captions by meaning (same model, same index format).
2. Repeated takes: passages of one file that say the same thing (cosine between passages), for "keep the best take".
3. Text mode: "find where I talk about…" inside the editor, and jumping from a hit to its words.
4. Narrowing a hit to its best sentence.
5. Cutting by subject for the assistant ("remove everything about the sponsor").

---

## 13. The search field always open

Today the timeline's toolbar shows a magnifier button; pressing it (or Ctrl/Cmd+F) turns it into the field, and closing the search turns it back into the button. Asked for: **the field is always there, expanded.**

Everything is in `web/src/ui/footage-search.ts` and `web/src/styles/footage.css`.

Behaviour:

| Action | Today | After |
|---|---|---|
| The toolbar at rest | a magnifier button | the field: lens, input with its placeholder, the scope toggle, and a clear button (×) that shows only while there is text |
| Ctrl/Cmd+F | shows the field, focus, text selected | focus, text selected; the list comes back when the text on show was already answered |
| Esc in the field | field back to a button | the list is put away and the focus leaves the field (the keys go back to the timeline); the text stays |
| × | closes the field | clears the text, puts the list away, keeps the focus in the field |
| Going to a hit (Enter, click) | the field closes | the list is put away, the focus leaves the field, the text stays (Ctrl/Cmd+F shows the same list with that hit marked, as today) |
| A press outside | list away; an empty field goes back to the button | list away; nothing else |

Code:

1. Remove the magnifier button (`this.button`, `[data-act="footage-search"]`). `this.el` holds only the box, which is never hidden. Put the search tooltip with its shortcut on the box (`data-tip` = `footageUi.searchTip`, the key hint `Ctrl+F` the button had).
2. `open()`: keep the guard for a toolbar that is not on screen, then focus, select, `showDrop()`, and the first-time `api.footage()` call.
3. `close()` becomes "put the search away": clear the timer, `seq++`, not busy, `goWhenReady = false`, hide the list and the offers, remove the dropdown from the page, blur the input. It no longer hides the box or shows a button.
4. A new `clear()` for the × button: empty the input, call `changed()`, focus the input. The × button has `data-act="footage-clear"` and is `hidden` while the input is empty (toggle it in the `input` listener and in `clear()`).
5. Every `this.box.hidden` test goes away (`run`, `showDrop`, `place`, `onEvent`, the outside `pointerdown` handler, the click handler that returns the focus). The outside press only hides the list.
6. `isOpen`: true while the list is on screen or the input has the focus. Check its callers before changing it.
7. CSS: `.fq-box { width: clamp(170px, 26vw, 340px); }` in place of the fixed 340 px (the list under it already takes at least 440 px). `.fq { flex: 0 1 auto; min-width: 0; }`. Look at the toolbar in a 1024 px wide window with every tool showing, in Timeline mode: nothing may wrap or be clipped; lower the 170 px if it does.
8. `web/src/ui/shortcuts.ts` and the shortcut's label: it now "goes to the search field" (four languages). `web/src/main.ts` keeps calling `footageSearch.open()`.
9. The header comment of `footage-search.ts` (its first lines describe the button) and the user guide page that describes the search (look for it in `docs/guide/`).

Tests (`test/footage-ui.test.ts`): the helpers at about lines 239 to 252 click the button to open and `footage-close` to close: make them focus `.fq-input` (or press Ctrl+F) and press Esc. The tests at about lines 361 and 437 assert the button: assert instead that the field is visible before any search, after Esc, and after going to a hit, that the text is still in it, and that × empties it. Add: a 1024 px wide page shows the whole toolbar on one line with the field in it.

Nothing on the server changes.

---

## 14. One relevance scale, one list

### 14.1 What happens today, and why it looks segmented

- **Two scales that do not talk.** A word hit scores 1 when the query was said word for word and 0.9 × the fraction of its words otherwise. A picture hit scores its lift **as a fraction of the best picture hit of the same search**: the best picture is always 1.0, whatever it shows, and every other picture is measured against it. So the first picture hit ties with a word-for-word match even when the model is barely above its "may not be there" line, and a real second picture sinks under half-matches by words. The order comes out in blocks by kind rather than by how good a hit is.
- **Two blocks on screen.** The list shows "In the timeline" first and "In the media, not in the edit" after, whatever the scores: a clear hit in the library sits under a doubtful one in the edit.
- **The same moment twice.** A moment found by its picture and by what is said there is two rows (only described scenes of a visual log are joined with their picture).

### 14.2 The scale

One number per hit, 0 to 1: **how likely this hit is what was asked for**, drawn from how often hits of each way were judged right on real footage (section 14.7). `score` in the answer becomes that number (it is "relative" today; nothing reads it as an absolute value).

All in `src/core/footage-search.ts` (pure), except `meaningRelevance`, which lives in `src/core/meaning-search.ts`:

```ts
/** Straight lines between points, flat outside them. */
export function curve(points: [x: number, y: number][], x: number): number;

/** A passage's cosine → how likely it is the right one (measured, section 14.7). */
export const MEANING_CURVE: [number, number][] = [[0.6, 0.08], [0.625, 0.2], [0.65, 0.55], [0.7, 0.68], [0.75, 0.92], [0.8, 0.97]];
export const meaningRelevance = (cosine: number) => curve(MEANING_CURVE, cosine);

/** A frame's cosine against a text query → how likely it shows that (measured, section 14.7). */
export const PICTURE_CURVE: [number, number][] = [[0.07, 0.1], [0.1, 0.2], [0.12, 0.35], [0.135, 0.56], [0.15, 0.8], [0.17, 0.9]];
export const pictureRelevance = (cosine: number) => curve(PICTURE_CURVE, cosine);

/** A row under this is shown as `weak` (dimmed), whatever found it. */
export const RELEVANCE_WEAK = 0.3;
```

| Way | Relevance | Where the numbers come from |
|---|---|---|
| Words, said word for word | 1 | judged right 14 of 14 |
| Words, all of them close together | 0.9 | as today; judged right 11 of 12 from 0.7 to 0.95 |
| Words, a fraction f of them | 0.9 × f (never under half) | as today; under 0.5: right 11 of 41, partly 14 more (gain 0.44, close to its score) |
| Meaning | `meaningRelevance(cosine) × lift` | the table in section 2.2; the lift factor was measured (section 6.3) |
| Picture | `pictureRelevance(cosine)` | right / partly / judged: under 0.1, 26 / 21 / 182; 0.10 to 0.12, 21 / 20 / 98; 0.12 to 0.14, 32 / 9 / 65; 0.14 and up, 14 / 8 / 22. Being the best picture of its search, or its lift over the others, added nothing reliable once the cosine is known (tried: `× (0.7 + 0.3 × lift)` and a floor for the best picture; section 14.7). |
| Visual log caption | words relevance of the caption, joined with its best frame's picture relevance (below) | **not measured**: the material had no visual logs. Same rule as speech with a picture. |

What changes for `weak`: a row is weak when its relevance is under `RELEVANCE_WEAK`. For a picture that is a cosine under about 0.113 (today: under `WEAK_SIMILARITY`, 0.075, which the comparison found too low: 42 right of 243 picture hits from 0.075 to 0.12). For meaning it is `MEANING_SURE`. `WEAK_SIMILARITY` keeps two jobs: a picture under it never joins another row (14.3), and "find similar" keeps using it as today.

"Find similar" (`like`) compares pictures with pictures, whose cosines sit much higher: it keeps today's relative score and weak rule. `mergeHits` gets a last parameter `{ pictures?: "calibrated" | "relative" }` (default `"calibrated"`); `Footage.search` passes `"relative"` for a `like` search.

### 14.3 The same moment found in more than one way is one row

Two findings that agree are stronger than either: `join(a, b) = 1 − (1 − a) × (1 − b)`. Measured: joining a picture with **any** speech hit (words or meaning) is better than joining it only with word hits, which is better than not joining (section 14.7; it also removes most rows that showed the same moment twice: 6 left in the first five rows of 78 queries, against 21 without joining). `max(a, b) + 0.25 × min(a, b)` in place of `join` gave the same score: keep `join`.

In `mergeHits`:

1. Text hits as today. A described scene shown at its best frame (`seen`): its relevance is `join(words relevance, pictureRelevance(that frame's cosine))` when the frame's cosine is at least `WEAK_SIMILARITY`, else the words relevance alone. (This replaces `SEEN_BONUS`.)
2. A picture hit whose peak is inside a described scene that matched: it is that scene, as today; the scene's relevance is `join` of the two. (This replaces the `floor` map.)
3. **New:** a picture hit whose cosine is at least `WEAK_SIMILARITY` and whose peak is within a speech hit of the same asset (from 1 second before its start to 1 second after its end; a word hit or a meaning hit alike): one row. When several speech hits qualify, the one with the highest relevance takes it; a speech hit takes at most one picture (the first, which is the best). The row keeps the speech hit's range and text, takes the picture's peak (the frame that matched is where the person lands), gets `also: ["visual"]`, and its relevance is the `join`.
4. Everything else is a row of its own.
5. Sort by relevance, highest first; on a tie a text hit before a picture hit, then input order. Cut at `limit`. `score` = the relevance rounded to 3 decimals; `weak` = relevance under `RELEVANCE_WEAK`.

`FootageHit` and `FootageSearchHit` get `also?: ("visual" | "speech" | "log")[]` (the other ways that found the same moment). `Footage.search` passes it through; `hitsForModel` gives it to the assistant as `also`.

### 14.4 On screen

In `web/src/ui/footage-search.ts`, `render()`:

- **No groups.** Remove the two headings and the split: `this.rows = rows`, in the server's order. A hit that is not in the edit already looks different (the `out` class, the file's time with its tooltip) and still opens the media window. The texts `footageUi.groupTimeline` and `footageUi.groupMedia` go away when nothing else uses them (the media window's scene list has its own heading; leave it).
- **How it was found:** `howIcon` draws one small icon per way: the hit's own, then one for each entry of `also`, each with its tooltip.
- Weak rows stay dimmed, as today (now: relevance under 0.3). No number, bar or percentage is drawn: the order is the message.

The scope toggle is unchanged: "only what is in the timeline" is still one click away for someone who wants only that.

### 14.5 The assistant

`search_footage`'s description: replace "score (0..1, relative to the best hit of this search)" with "score (0..1: how likely the hit is what was asked, comparable between hits found by picture, by words and by meaning; under 0.3 it is marked weak and is usually not it; `also` lists the other ways that found the same moment)". `find_similar` keeps its sentence. The `chriscut-footage` skill gets the same sentence.

### 14.6 Tests

`test/footage-core.test.ts` (several `mergeHits` cases there assert today's order: rewrite them for the scale, do not delete them):

- `curve`: the points themselves, between two points, flat outside; `MEANING_CURVE` and `PICTURE_CURVE` rise (never fall) from point to point.
- A picture hit at 0.09 (0.167) ranks under "half of the words" (0.45) and is `weak`; a picture hit at 0.15 (0.8) ranks under "all the words close together" (0.9), above a word hit with 80% of the words (0.72) and above a meaning hit at 0.7 (0.68 × lift).
- The best picture hit of a search is no longer 1.0 by itself: two searches whose best frames have cosines 0.08 and 0.13 give different scores (0.133 and about 0.49), and the first is `weak`.
- A picture hit at 0.12 or more inside a speech hit (word hit, then meaning hit): one row, `also: ["visual"]`, score = `join` of the two, the speech hit's text and range, the picture's peak. A picture under 0.075 inside a speech hit stays its own row and the speech row is unchanged.
- Two picture hits inside the same speech hit: the first joins, the second is its own row.
- A described scene with its picture: `join`, one row (the cases that used `SEEN_BONUS` and the floor).
- `pictures: "relative"`: today's order and weak rule for "find similar".
- Ties: text first.

`test/meaning-core.test.ts`: `meaningRelevance` at 0.6, 0.632 (about 0.3) and 0.8; a meaning hit's row is weak under `MEANING_SURE`.

`test/footage.test.ts`: the answer's `score` values and order where asserted; `also` reaches the assistant's tool answer.

`test/footage-ui.test.ts` (about line 530 asserts the two headings): assert there are no headings, that the rows are in the server's order with a hit outside the edit above a weaker one inside it, and that a row found two ways shows two icons.

### 14.7 The comparison that settled it

**Material.** Five real videos, 21 minutes in all: three the user shared (a Christmas decoration video in Portuguese, 84 s, vertical; a skateboard video with no speech, 121 s; an English Q&A of a couple, 13.8 min) and two from Wikimedia Commons in Portuguese (a campus visit to a stingless-bee house, 177 s; a talking head on balloons and aircraft, 68 s). Picture indexes made with the app's own `indexMedia` and the real SigLIP 2; transcripts by Whisper large-v3-turbo with word times; meaning by gte-multilingual-base int8 with the passages and search of `docs/meaning-search/bench.mjs`.

**Queries.** 94, written before looking at any result: 36 about what is seen (4 of them also said), 12 said word for word, 30 said in other words (some in the other language: Portuguese queries for the English video), and 16 about things in none of the videos.

**Judging.** The first five rows of every ordering, pooled per query: 558 moments for the 78 answerable queries. Each moment was shown as its best frame and the words said there, without saying which ordering or which way found it, and graded 2 (it), 1 (related, not it) or 0 (wrong) by three independent AI judges, a third of the queries each. A moment shown twice in the first five counts once.

**Result** (nDCG@5: 1 is the best order possible from what was judged; "first" = the first row is right; "in 3" = a right row in the first three):

```
                                          all 78 queries              seen 36   said 12   meaning 30
                                          nDCG@5  first   in 3        nDCG@5    nDCG@5    nDCG@5
today (words + pictures)                  0.671    51%    60%         0.927     0.780     0.329
plan v1 (meaning added, today's order)    0.768    51%    77%         0.877     0.854     0.607
rank fusion (RRF, k = 60)                 0.815    55%    81%         0.745     0.954     0.841
scale, first-guess curves, no join        0.850    67%    77%         0.887     0.944     0.769
scale, first-guess curves, join words     0.860    68%    78%         0.890     0.946     0.790
scale, first-guess curves, join all       0.866    71%    79%         0.882     0.946     0.816
scale, measured curves, join all (CHOSEN) 0.878    68%    79%         0.871     0.952     0.856
  same (without the lift factor), plus a
  floor of 0.6 for the best picture
  of a search (rejected, below)           0.881    69%    79%         0.901     0.962     0.825
```

Two-fold check of the curve fitting (curves and options chosen on half the queries, measured on the other half): 0.862 and 0.883, against 0.860 and 0.872 for the first-guess curves. **Most of the gain is the scale and the join, not the fine shape of the curves.**

What the chosen relevance means, from the same judgments (queries about nothing count as wrong):

```
relevance     rows   right   right or partly
under 0.3     247     10%        21%
0.3 to 0.5     94     23%        36%
0.5 to 0.7     66     53%        82%
0.7 and up     63     68%        98%
```

Queries about nothing: today the first row always scores 1.0. With the scale, 12 of the 16 have every row under 0.3 (all dimmed); on the 78 real queries, 10 have a first row under 0.3.

**Decisions taken from it:**

- The scale of 14.2 with the measured curves, joining a picture with any speech hit (14.3). Done: not to be reopened without a new comparison.
- Not rank fusion: best on meaning queries, but it puts a weak first picture on top of what is seen (first row right 36% of the time on those queries, against 64% to 81%) and its numbers mean nothing to show or to tell the assistant.
- Not a floor for the best picture of a search: it helps queries about what is seen (0.901) but gives 10 of the 16 queries about nothing a row at 0.6 that looks sure, which breaks what the number means. The difference on all queries (0.881 against 0.878) is within noise.
- **The cost, said plainly:** on queries about what is seen, the first row is right 64% of the time, against 81% today. Today the best picture of every search scores 1.0, which puts the right picture first on those queries, and is also why a query about nothing shows a "sure" picture and why an answer by speech is almost never first (3% on the meaning queries, 60% now). The rows lost are modest pictures (cosine 0.10 to 0.12) under a half match of the words or a meaning passage around 0.6.

**Limits:** AI judges, not the person editing; one judge per query; 21 minutes of footage from five videos; one x86 processor; no visual logs in the material (the caption path is unmeasured); the curves were fitted on the same judgments they are reported on (the two-fold check above is the honest number). Package 9 repeats the same measurement on the user's own projects; if the scale loses there, change the curves, not the idea.

---

## Appendix A: how the numbers were made

1. Tokenizer: Python `sentencepiece` on `sentencepiece.bpe.model` against Hugging Face's fast tokenizer on 408 texts: they differ on 10 (the fast one keeps an extra `▁` for trailing white space, and treats the literal text `<s>` as a special token). The reference here follows `sentencepiece`, which is what a transcript needs. The JavaScript reference against Python `sentencepiece`: 408 of 408, and 4000 of 4000 random Unicode strings.
2. Pipeline: the same text through Python (tokenizers + onnxruntime) and through the JavaScript reference + `onnxruntime-node` gave the same similarity table for the e5 model card's example.
3. Models: every row of the table in 2.1 is the same script with another model file, passages of 40 words, the best threshold for each model at no more than 0.5 wrong rows per query about nothing.
4. Passage size and the first thresholds: `docs/meaning-search/bench.mjs` as committed (made-up transcripts).
5. The final thresholds, both curves and the choice of ordering: the comparison of section 14.7, `docs/meaning-search/compare/` (real videos, real models, judged results).

To run the bench: put the two files of section 2.1 in a folder, `npm install`, then `node docs/meaning-search/bench.mjs <folder>` (add `v` for every query).

## Appendix B: checklist of the places touched

```
src/core/siglip-tokenizer.ts        precompiled bytes in the parsed model
src/core/xlmr-tokenizer.ts          new
src/core/meaning-search.ts          new
src/core/footage-search.ts          TextHit.match/weak/similarity, FootageHit.match; section 14 (curve, pictureRelevance, mergeHits, also)
src/core/folder-names.ts            meaningIndex
src/core/capabilities.ts            meaningModel requirement, the new way
src/server/types.ts                 MeaningModelStatus, MeaningFileStatus, hit.match, response.meaning, snapshot.meaning, settings key
src/server/meaning-model.ts         new
src/server/meaning-index.ts         new
src/server/meaning.ts               new
src/server/footage.ts               host.meaning, search(), hitsForModel, tool description, prompt
src/server/footage-index.ts         export footageThreads / loadOrt if private
src/server/server.ts                options, model, service, snapshot, transcript hook, cache hook, capabilities, dispose
src/server/setup-server.ts          model + routes + option
src/server/settings.ts              downloadMeaningModel
src/server/settings-routes.ts       downloadMeaningModel (view, patch, onboarded)
src/server/cache-usage.ts           CACHE_KINDS
src/server/capabilities.ts          meaningModel lookup
src/i18n/messages/meaning.ts        new (+ index.ts), importing.ts (cache label), footageUi.ts (autoTip)
web/src/api.ts                      model API, settings key
web/src/ui/footage-search.ts        howIcon, ModelOffer kinds, second offer, lookedLine; section 13 (always open); section 14 (no groups, `also` icons)
web/src/styles/footage.css          section 13 (the field's width)
web/src/ui/shortcuts.ts             section 13 (the shortcut's label)
web/src/ui/media-window.ts          match on its rows
web/src/ui/meaning-model-panel.ts   new (+ settings.ts)
web/src/ui/background-mark.ts       the "meaning" kind
web/src/ui/cache-panel.ts           the kind's label
web/src/onboarding.ts               the row
test/setup-env.ts                   CHRIS_MEANING → CHRIS_MEANING_REAL
test/helpers.ts                     fakeMeaningModel, fakeMeaningEmbedder
test/*.test.ts                      section 9
CLAUDE.md, docs/ARCHITECTURE.md, docs/PLAN-SEMANTIC-SEARCH.md, docs/guide/settings.md, assets/agent-skills/chriscut-footage/SKILL.md
```
