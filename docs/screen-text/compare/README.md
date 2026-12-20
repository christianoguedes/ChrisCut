# The text on screen: the comparison behind the one score

The scripts behind sections 2 and 6 of `docs/PLAN-SCREEN-TEXT.md`. They were run by hand on five real videos (about 21 minutes, Portuguese and English) with the real models; the videos, their transcripts, the frames and the judges' raw answers are not in the repository.

| File | What it does |
|---|---|
| `ocr-score.py` | Scores an OCR run against the hand-written ground truth of 63 frames: main and small text found, precision, accented words. |
| `reader-vs-rapidocr.mts` | Runs ChrisCut's reader (`src/core/ocr.ts` + ONNX Runtime) on the same frames and writes them in the format `ocr-score.py` reads, to compare with rapidocr 3.10.1. |
| `queries-new.json` | The 113 queries (kinds T, S, B, W, M) and the 20 about nothing. |
| `rank2.mts` | Every system of section 6 on every query: the pictures (SigLIP 2), the words, the meaning (gte-multilingual-base) and the text on screen, merged each way; also runs ChrisCut's own `mergeHits` as a row. |
| `sheets.py` | The pool for the judges: every item in the first five of any system, with its frames, transcript and read text. |
| `score2.mts` | nDCG@5, first right, in first 3, MRR, wrong in first 3, repeated moments and the queries about nothing, from the judges' median grades. |
| `score.txt` | Its output, the numbers quoted in the plan. |

To run again: index the videos with the editor (the footage index, the meaning index and the text on screen), point `rank2.mts` at the project's `.chris-cache`, judge the pool `sheets.py` writes (three judges, 0/1/2, blind to the system), then `score2.mts`.

The paths at the top of each script point at the working folders of that run; change them to yours.
