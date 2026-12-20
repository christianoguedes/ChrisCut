# Text on screen (OCR)

Status: **implemented**. This document is the record of the decisions and the measurements behind them. What remains for the person: the same check on their own projects, on Windows and an Apple Silicon Mac (speed above all: every number here is from one Linux x86-64 machine).

## 1. What it is

ChrisCut reads the text written in the picture of each video, photo and rendered animation: titles, lower thirds and name tags, captions burnt into the picture, slides, signs, credits. One frame per second, on this computer, with a small optional model. What is read serves three places:

1. **The footage search** (the timeline's field, the media window, the assistant's `search_footage`): a fourth way next to the picture, the words said and their meaning. A hit says where it was found (`source: "screen"`, or `also: ["screen"]` on a speech hit), where the text is in the frame (`box`), and takes its place on the one relevance scale (section 6).
2. **The visual log** ("decupagem"): each scene sent to the assistant to describe, and each scene of `read_visual_log`, carries `— written: "…"` next to `— said: "…"`. The describer quotes on-screen text from there (fixed by what the frames show) instead of squinting at a 3×3 contact sheet.
3. **The assistant's own tool** `read_screen_text` (asset, from, to): every line that stays on screen, with its times and place. For who is on screen (name tags), what a slide says, not putting a title over text that is already there, describing a moment.

Nothing leaves the computer: the model runs locally (the terms already cover the visual log's frames, which are unchanged).

## 2. The model

**PaddleOCR PP-OCRv6 small** (PaddlePaddle, Apache-2.0), the official ONNX exports, about 31 MB, never shipped: downloaded on demand into `<settings folder>/screen-text/` (Settings › Performance, the search field's offer, the first-run setup, ticked by default because it is small). `CHRIS_OCR` = a folder with the three files.

| Part | Repository @ commit | File → on disk | Bytes | SHA-256 |
|---|---|---|---|---|
| detector | `PaddlePaddle/PP-OCRv6_small_det_onnx` @ `28fe5895c24fd108c19eb3e8479f4ab385fbfc62` | `inference.onnx` → `det.onnx` | 9,880,512 | `d73e0058…9410e` |
| recogniser | `PaddlePaddle/PP-OCRv6_small_rec_onnx` @ `b8f84f0b80c529de40b4fbb3544b84fa7233a513` | `inference.onnx` → `rec.onnx` | 21,159,378 | `5435fd74…24634` |
| characters | same repository and commit | `inference.yml` → `rec.yml` | 150,579 | `ab078671…c77d1` |

### 2.1 The choice, measured

Five real videos (Portuguese and English: a Christmas campaign, two institutional pieces, a skate video, an interview; 63 frames with every word on them written down by hand: "main" is the text meant to be read, "small" the rest). Each variant read the same frames with rapidocr 3.10.1:

| Variant | Main text | Small text | Precision | Accented words | ms / frame |
|---|---|---|---|---|---|
| PP-OCRv6 tiny | 92% | 36% | 70% | 18/26 | 127 |
| **PP-OCRv6 small** | 92% | 48% | 76% | 22/26 | 243 |
| PP-OCRv6 medium | 92% | 57% | 80% | 22/26 | 1037 |
| PP-OCRv5 mobile, latin recogniser | 96% | 42% | 81% | 22/26 | 361 |
| **ChrisCut's reader** (small, TypeScript) | 93% | 56% | 78% | 22/26 | ~210 (2 threads) |

Small reads the text that matters as well as medium at a quarter of the time; tiny loses accents (a Portuguese "INSCRIÇÕES" becomes "INSCRICOES") and small text; the v5 latin recogniser reads no Chinese and is slower. The tiny models do not list Portuguese among their languages.

### 2.2 The reader

`src/core/ocr.ts` (pure) and `src/server/screen-text-reader.ts` (ONNX Runtime) do what rapidocr does, checked against it on the same frames (`docs/screen-text/compare/reader-vs-rapidocr.mts`): frame with its short side at 736 and both sides multiples of 32, BGR, the detector's map over 0.2 dilated by 2×2, 8-connected regions, the rotated rectangle of least area (hull + rotating calipers), box score ≥ 0.45, unclipped by w·h·1.4 / (2(w+h)), rows then left to right; each box straightened straight to 48 px high (bilinear, a tall box turned), batches of 6 sorted by width, CTC greedy decoding, lines under 0.5 dropped. Its numbers are the last row of the table: as good or better than rapidocr's, because the crop is sampled once instead of warped then resized.

A frame whose 48×27 brightness grid is the same as the last one read (`SAME_FRAME`) is not read again: it never changed a score, and skips a still title card.

## 3. On the server

- `src/server/screen-text-index.ts`: one frame a second through `FrameReader` (the footage index's, at the reader's size), written as JSON every 30 frames and at the end (`.chris-cache/<screen text>/<file fingerprint>.json`, atomic), a partial index resumed. An image is read once.
- `src/server/screen-text.ts` (`ScreenText`): the background lane's kind `"screen-text"`, one file at a time; asked for first (a search, the tool, a visual log), then with `footageIndexAuto` the timeline in the order the edit plays it, then the rest, shortest first. The model is released after `SCREEN_TEXT_IDLE_MS` idle. Snapshot `screenText` by asset. `search()` never throws and never waits: it answers from what was read so far and puts the files of its scope at the front.
- Cache: `CACHE_KINDS` line `screenText`, `costly` like the footage index (about a quarter of an hour of work per hour of footage): only cleaned when named, asked first.
- Capabilities: requirement `screenTextModel`, the footage search's way "by the text written on screen", the capability `screenText` with its tool.

## 4. The lines that stay

`screenSegments` turns the frames' lines into lines that stay on screen: the same place (overlap at least half of the smaller box) and text at least 0.6 alike (`SAME_LINE`) continue a line, a missed second is forgiven (`GAP`), every different reading is kept (the most seen first). The assistant's text (`screenTextForModel`, `shownSegments`) drops noise: one or two characters for under 3 s, a line seen for under 2 s read with a score under 0.8.

## 5. The search of what is written

`searchScreen`, per moment (the times the same set of lines is on screen together, read top to bottom, left to right, so a title over two lines is found):
- the whole query in a row, in any reading, in the moment's joined text, or with the spaces lost (at least 6 characters: "PREVENIRPARAPROGREDIR"): score 1;
- else each query word against the read words: the same or its start 1, one letter off in a word of 5 letters or more (two in 10 or more) 0.8, a long word glued inside a read word 0.9; the mean × 0.9, with at least half of the words found.
A hit is the longest time the same match stays; its `peak` is its middle second.

## 6. One score for every way: the comparison

The question: how to put a screen hit on the same scale as the picture, the words said and their meaning, so that the list's order is right, and what to do when two ways find the same moment.

**The material.** The five videos of 2.1, whole (21 minutes), with their real transcripts, the real SigLIP 2 index, the real meaning index and the text read by ChrisCut's reader. 113 queries in five kinds: written on screen (T, 35), seen (S and B, 36), said in the words (W, 12), said in other words (M, 30), and 20 about things that are nowhere (on top of the 113). Every result in the first five of every system was pooled and judged blind by three AI judges (0 wrong, 1 related, 2 right; frames, transcript and read text shown; the median kept). 896 graded items, none left unjudged in the systems compared.

**The systems** (`docs/screen-text/compare/rank2.mts`):

| System | nDCG@5 | First right | Wrong in first 3 | Repeated moments | T: nDCG@5 / first right |
|---|---|---|---|---|---|
| Today (no screen text) | 0.811 | 65% | 1.10 | 12 | 0.687 / 60% |
| Screen rows on the words' scale, no joins | 0.869 | 78% | 1.12 | 47 | 0.885 / 97% |
| Words' scale, joins | 0.887 | 77% | 0.99 | 21 | 0.935 / 94% |
| × 0.85 for every screen hit, joins | 0.885 | 76% | 1.00 | 22 | 0.930 / 91% |
| × the read confidence, joins | 0.886 | 77% | 0.99 | 21 | 0.932 / 94% |
| × the text's size, joins | 0.885 | 76% | 1.00 | 22 | 0.928 / 91% |
| **Partial × 0.8, joins (chosen)** | **0.887** | **77%** | 1.00 | **21** | **0.936 / 94%** |
| Words' scale, joins by the larger score | 0.888 | 76% | 0.98 | 23 | 0.930 / 94% |
| Partial × 0.8, joined to speech only | 0.883 | 77% | 1.05 | 30 | 0.925 / 94% |
| Rank fusion (RRF) | 0.759 | 54% | 1.17 | 18 | 0.776 / 60% |

On the queries about nothing, rows not marked weak in the first five: 0.80 today, 0.90 on the words' scale, **0.85 with the partial discount**. The seen, said and meaning queries barely move (0.851 vs 0.862 on S/B: a screen row now and then where a picture was).

**The decision** (`mergeHits` in `src/core/footage-search.ts`, which reproduces the chosen row exactly: "ChrisCut's mergeHits (implemented)" in `score.txt`):
- a screen hit's relevance is 1 when the whole query is written there, else its score × `SCREEN_PARTIAL` (0.8): a partial match on screen is wrong more often than in a transcript (a letter misread makes another word);
- a screen hit whose time touches a speech hit of the same file (a second either side) joins the best one: one row, the speech's, `also: ["screen"]`, relevance `joinRelevance` (1 − (1−a)(1−b));
- a picture hit whose peak is inside a screen hit joins it, `also: ["visual"]`; the screen row keeps its own frame (the text is on it: taking the picture's frame lost 0.06 of nDCG and showed frames without the text);
- each row takes one picture.
Scaling by confidence or size, or joining by the larger score, did not help; rank fusion lost everywhere because it throws away how sure each way is.

## 7. The interface

- The result list: a screen hit's icon is `textTool` with the tooltip "Found in the text on screen"; `also` shows the second icon as for the other ways.
- The search field's third offer row (`data-offer="screen-text-offer"`), shown only when neither the pictures' nor the meaning offer is, and only when a file in scope could be read; dismissed for good.
- Settings › Performance: the model's row next to the meaning model's. The first-run setup: a ticked row. The background mark names the file being read.
- No new text on screen (the person's rule).

## 8. Tests

`test/screen-text-core.test.ts` (pure: geometry, CTC, characters, lines, search, the assistant's text, the visual log's lines, the merge), `test/screen-text-model.test.ts` (fake model server), `test/screen-text.test.ts` (the server with a fake reader that knows a frame's second by its brightness; the real-model block only with `CHRIS_OCR_REAL`, which `test/setup-env.ts` sets from `CHRIS_OCR`), `test/screen-text-ui.test.ts` (Playwright, the same fakes).

## 9. Not done, and why

- **No index of text in the timeline's own titles and captions**: ChrisCut knows those already (they are in the project); the reader is for what is burnt into the media.
- **No per-word boxes or handwriting**: lines are enough for search, the log and the assistant.
- **A frame a second**: text on screen for less than a second is usually not meant to be read; reading more frames would double the time for little.
- **Speed on the person's machines is not measured** (Windows, Apple Silicon): the reader uses at most half the cores and works in the background lane, one frame per step.
