# The ordering comparison (section 14.7 of `docs/PLAN-MEANING-SEARCH.md`)

How the list order of the footage search was chosen: six ways to order the hits of pictures, words and meaning, run with the real models on real videos, every result judged blind. Run by hand; never part of `npm test`. The videos, their transcripts, the frames and the judgments are not in the repository (some videos are the user's).

## What is here

| File | Stage |
|---|---|
| `queries.json` | The 94 queries of the comparison, each with its type: `S` seen, `B` seen and said, `W` said word for word, `M` said in other words, `A` about nothing in the videos. Write your own for other material. |
| `index.mts` | Picture indexes with the app's own code (`indexMedia`, `frameSource`, the SigLIP 2 vision tower): `work/<name>.ccfi`. |
| `transcribe.py` | Word-timed transcripts with faster-whisper large-v3-turbo (int8, CPU): `work/<name>.words.json`. |
| `lib-meaning.mjs` | Passages and `searchMeaning`, as in `../bench.mjs`. |
| `run.mts` | Stage 1: the raw hits of each way for every query (`work/raw.json`). Edit its list of assets for your videos. |
| `rank.mts` | Stage 2: the orderings compared, and `pool` mode: the first five rows of every ordering, pooled per query (`work/pool.json`). |
| `sheets.py` | One contact sheet (`qNNN.jpg`, one frame per pooled moment, lettered) and one text (`qNNN.txt`, the words said there) per query, for the judges. |
| `score.mts` | Stage 3: reads the judgments (`work/judge/out-*.json`: query number → letter → 2, 1 or 0) and prints nDCG@5, first row right, a right row in the first three, wrong rows, repeats, per query type, and the rows shown for queries about nothing. |
| `calib.mts` | How often a picture or meaning hit of a given cosine was judged right (the curves). |
| `fit.mts` | A small grid of scale variants (curves, joins, a floor for the best picture), chosen with a two-fold check. |
| `choose.mts` | The chosen ordering: its numbers, the weak line, and what each relevance band means. |

## Running it

1. Videos in `videos/`, named after their asset (`natal.mp4`, …). A `work/` folder next to them. Run every script from that folder.
2. The SigLIP 2 files in a folder (`SIGLIP=`), the gte-multilingual-base int8 model and its `sentencepiece.bpe.model` in another (`GTE=`); the repository's dependencies installed (`onnxruntime-node`, `tsx`). `CHRISCUT_REPO` if the scripts are not run from this repository.
3. `npx tsx <repo>/docs/meaning-search/compare/index.mts videos/*` and `python3 transcribe.py videos/*` (set `HF_HUB_DISABLE_XET=1` when the Xet host is blocked).
4. `npx tsx run.mts`, then `npx tsx rank.mts pool`, then `python3 sheets.py`.
5. Judge every `qNNN` (frame and words, without knowing which ordering brought it) and write `work/judge/out-1.json`, `out-2.json`, `out-3.json` (any split of the queries).
6. `npx tsx score.mts score`, `npx tsx calib.mts`, `npx tsx fit.mts`, `npx tsx choose.mts`.

A new ordering added to `rank.mts` after the judging brings rows nobody judged: `score.mts` counts them as wrong and prints how many there were ("unjudged"). Judge them before trusting a small difference.
