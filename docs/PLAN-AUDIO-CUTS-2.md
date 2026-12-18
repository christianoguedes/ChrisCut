# Plan: cuts that respect the sound, round 2

Status: **done** (as built: section 6; bench numbers: section 7). Follows `docs/PLAN-AUDIO-CUTS.md` (done). Read that one first:
this file only says what to change in what it built (`src/core/audio-envelope.ts`,
`src/core/audio-envelope-node.ts`, `src/core/cut-refine.ts`, `src/server/envelope.ts`,
the cut functions of `src/core/script.ts`, `src/core/transcript.ts`,
`src/core/text-journey.ts`, the tools in `src/server/chat.ts`).

## 1. Why a second round

The owner tested a 30 s Summary on a real clip (an 84 s vertical short, a voice over
music and sound effects, already tightly edited). Result: the first cuts sounded fine,
later ones had no breathing room, a word was cut before it ended, another started
after its first syllable.

The clip was reproduced here with the local engine (whisper.cpp, the shipped model)
and the code as merged. **The numbers below are measurements on that one file**, not
estimates. One file is a small sample: W0 below makes the measurement repeatable so the
next agent can check on more files before and after each change.

### 1.1 What was measured

Test cut: every second sentence removed (26 to 29 removed ranges, 52 to 58 cut edges).
Each edge was judged against the **voice-only** loudness of the file (the sound after
DeepFilterNet, see W1), looking at the 30 ms of kept sound next to the cut.

| Variant | Edges | Cut in the middle of a syllable (< 6 dB under the speech level) | Cut in clear sound (< 12 dB) | Cut in quiet (>= 20 dB under) |
|---|---|---|---|---|
| Before round 1 (word times only) | 58 | 24 | 39 | 11 |
| Round 1 as merged | 58 | 24 | 39 | 11 |
| Same words, voice-only envelope, wide search (W1 + W2 + W4) | 58 | 6 | 20 | 25 |
| Words from a transcription of the cleaned sound, same placement | 52 | 4 | 13 | 25 |

**Round 1 changed nothing on this clip**: the refined edges are the same as the
unrefined ones.

### 1.2 The three causes

**C1. The search window is too small to matter.** `edgeLimits` lets a cut move
`WORD_SLACK` = 40 ms into each neighbouring word, and the cut must land on a frame
(33 ms at 30 fps). Between two words that touch, that is two or three candidates around
the reported boundary. The local engine reports words back to back (315 of 319 joins
have a gap of exactly 0), so nearly every cut stays where the word times put it.

**C2. The word times are wrong where there is music or an effect.** The voice detector
(`detectSpeech`, WebRTC VAD) returned **one** span for the whole file (0.03 s to
84.33 s): music counts as speech for it, so `trimWordsToSpeech` trims nothing and the
silences stay inside the words. Example from the file: "Gente," is reported at
26.14-26.49 s; the voice really starts at 26.44 s. "pra" is reported at 24.32-24.81 s,
entirely inside a silence of the voice (a sound effect plays there). 20 of 320 words sit
mostly in silence; 6 start more than 200 ms before their sound.

**C3. The envelope hears the music, not the voice.** The loudness of the whole mix has
only 20 dB between its floor (-33.5 dBFS, the music) and the speech (-13.5 dBFS). A
sound effect at -12 dBFS in a pause looks like speech. The floor is one number for the
whole file while the music gets louder later (the quietest 10 % is -35 dBFS in the first
half, -31 dBFS after 50 s), which fits "the later cuts are worse". After DeepFilterNet
the same file has 38.5 dB between floor (-53.5) and speech (-15), and the pauses of the
voice are plain to see.

And one limit that no algorithm removes:

**C4. Often there is no pause to cut in.** In this clip only 55 of 310 word joins have
60 ms or more of silence (22 have 100 ms). A cut between two words said in one breath
can be made less bad (W4) but never clean. The lasting fix is to **choose other places
to cut** (W5, W6): 28 of 52 sentence ends are at, or one word away from, a join with a
real pause.

## 2. Work packages

Order: W0, W1, W2, W4, W3, W5, W6. Each ends with `npm run typecheck` and `npm test`
green. Nothing here changes the project format (`DOC_VERSION` stays).

### W0. A bench that measures cuts on real files

Without it every later step is guesswork. It is a developer tool, not part of the app
and not part of `npm test`.

- New `scripts/cut-bench.mts`, run with `npx tsx scripts/cut-bench.mts <media file> [--transcript <bundle.json>]`.
- Steps: (1) the transcript: the given bundle, else run the local engine when
  `CHRIS_WHISPER` and a model path (`--model`) are given; (2) the envelope as the app
  makes it (`measureEnvelope`); (3) the **reference**: the voice-only envelope (W1's
  function; before W1 exists, run `deep-filter` by hand and measure its output);
  (4) the test cut: sentences from the words (a word ending in `.`, `!` or `?`), every
  second sentence removed, each range placed with the **app's own functions**
  (`refineRange` with `clipGrid`-style grid `{origin: 0, step: 1 / 30}`, `wanted` from
  the formulas of `cutStart` / `cutEnd`); (5) the table of 1.1 for the file.
- Edge level: `speech - max(reference dB over the 30 ms of kept sound next to the cut)`.
  Buckets: `< 6`, `< 12`, `>= 20`.
- Also print, for each edge, time, side and level, so a person can listen at those times.
- Put the numbers of 1.1 in a comment at the top as the baseline, with the file's
  description (not the file: it is the owner's).
- Real models and binaries are allowed here because it is run by hand. `npm test` never
  runs it.

### W1. The envelope of the voice, not of the mix

Goal: C3. Measured effect: the range between floor and speech goes from 20 dB to 38.5 dB
on the test file.

- `src/core/audio-envelope-node.ts`: `measureEnvelope(file, signal, o?: { voice?: (wav48: string, outDir: string, signal?) => Promise<string | null> })`.
  With `voice`, the file's sound is first written as mono 48 kHz PCM WAV to a temp
  folder inside the project cache, passed to `voice` (which returns the cleaned WAV's
  path, or null when it cannot), and the envelope is measured from the cleaned file.
  Temp files are removed in `finally`. Unique temp names (tests run in parallel).
- The cleaner is DeepFilterNet's `deep-filter`, already shipped for "Improve voice":
  reuse how `makeVoiceFile` in `src/core/voice.ts` calls it (`deepFilterPath()`,
  arguments `-D -o <outDir> <input>`; no `-a`: full attenuation is what we want here,
  the result is only measured, never played). Its path must go through
  `unpackedPath()` as it already does there.
- `AudioEnvelope` gets `voice?: true` (set when the cleaner ran) and `version: 2`.
  Bump `ENVELOPE_VERSION` to 2 so cached envelopes are made again.
- When `deep-filter` is missing or fails: measure the mix as today, `voice` absent.
  This is the normal case for someone running from source: the installers ship the
  binary, a checkout gets it only with `npm run deepfilter` (into `vendor/deep-filter/`).
  **Do not add the download to `npm install` / `prepare`** (the owner's decision). Say
  it in the README's development section, next to the ffmpeg and whisper commands, and
  log one line on the server the first time the mix envelope is used for want of it.
- **This never turns on "Improve voice".** The cleaned sound is a temp file that is
  measured and deleted: no clip's `audio.voice` changes, nothing is written to
  `.chris-cache/voice`, and what the preview and the export play is the original sound.
  Cover it in the test (the project is byte for byte the same after the envelope job).
  Never fail the cut because of it.
- Cost, measured: 11.5 s for an 84 s file on 4 cores (about 7x real time). So:
  - `src/server/envelope.ts` makes it as a **job** (`JobQueue.add`, type `"envelope"`,
    quiet) with progress, started at the end of a transcription and on the first
    request; add the job type to the `writers` of the `envelope` line in `CACHE_KINDS`.
  - `ChatHost.script` and the text-AI host **await** it (a cut by the assistant never
    runs on the old envelope). The web keeps cutting with what it has and gets the new
    one through the existing `withEnvelope` path when the job ends (send the
    `transcript` server event again for that asset, or a new `envelope` event: follow
    how `speech` announces itself with `host.changed()`).
  - Files longer than 20 minutes: clean in pieces of 10 minutes with 1 s of overlap and
    join the level arrays (drop half the overlap from each side), so memory and a
    cancel stay bounded.
- Tests: `test/fake-deep-filter.mjs` already exists; `test/audio-envelope.test.ts`
  gets a case with it (`CHRIS_DEEPFILTER` pointed at the fake) checking that `voice`
  is set and the temp folder is gone, and one where the binary is missing (mix
  envelope, no error). `CHRISCUT_ENVELOPE=off` in `test/setup-env.ts` keeps every other
  test as it is.
- Terms: nothing leaves the computer. No change to `assets/terms/terms.txt`.

### W2. Speech islands

Goal: one shared, pure definition of "where the voice sounds", used by W3, W4, W5.

In `src/core/audio-envelope.ts`:

```ts
/** A stretch where the voice sounds, source seconds. */
export type Island = [start: number, end: number];
/** Level over which a value counts as voice: 12 dB over the floor, and never more than 30 dB under the speech level. */
export const islandThreshold = (e: AudioEnvelope) => Math.max(e.floor + 12, e.speech - 30);
/** Runs of values over the threshold; silences shorter than 40 ms are joined, runs shorter than 30 ms dropped. Cached per envelope (WeakMap). */
export function speechIslands(e: AudioEnvelope): Island[];
/** The silences between islands that touch (lo, hi), clipped to it. */
export function silencesBetween(e: AudioEnvelope, lo: number, hi: number): Island[];
```

On the test file: 109 islands in 84 s. Tests with `fakeEnvelope` (`test/helpers.ts`):
joining at 39 ms / not at 41 ms, dropping a 25 ms blip, the two ends of the file.

Only an envelope with `voice: true` gives islands that mean speech. With a mix envelope
(`voice` absent) the functions still work, but W4's rules say when to trust them.

### W4. Place the cut by the silence, not by the word time

Goal: C1 and "no breathing room". This replaces the body of `edgeLimits` + `refineEdge`
as used by `refineRange`; the callers (`selectionRuns`, `restoreTokens`,
`insertTranscribed`, `keepOnly`, `cut_time_ranges`) keep their calls.

New constants in `src/core/cut-refine.ts`:

```
AIR_OUT = 0.12   // s of silence kept after the last kept sound
AIR_IN  = 0.08   // s of silence kept before the first kept sound
GUARD   = 0.02   // s kept away from the sound on the removed side
```

For one edge between a **kept** word and a **removed** word (or nothing, for a pause):

1. **Search span**: from the middle of the kept word to the middle of the removed word
   (`out`: `[mid(kept), mid(removed)]`; `in`: `[mid(removed), mid(kept)]`). No word on
   one side: `wanted ± MAX_REACH` on that side. This is far wider than ±40 ms and still
   cannot swallow a kept word or bring back a removed one by more than half of it.
   **Clamp it** to the clip (`bounds`) and to the other edge of the same range.
2. **Is there a silence in the span?** `silencesBetween(env, lo, hi)`. Keep those of
   `GUARD * 2` or more. When there are several, take the one with the best
   `min(length, 0.3) - distance from the reported boundary` (the boundary is the kept
   word's reported end for `out`, start for `in`). Ties: the earlier one.
3. **With a silence `[g0, g1]`**: the cut goes **inside it, leaving air on the kept side**:
   - `out`: `t = min(g0 + AIR_OUT, g1 - GUARD)`
   - `in`:  `t = max(g1 - AIR_IN, g0 + GUARD)`
   Then the grid: the grid time nearest to `t` that is inside `[g0, g1]`; when no grid
   time is inside (a silence shorter than a frame), the grid time nearest to its middle.
   Quality: `clean` when the grid time is inside the silence, else by the heard level.
4. **With no silence**: the words are said in one breath. Take the **deepest valley**:
   over the grid times in the span, the lowest
   `max(dB over ±15 ms) + 20 dB/s * distance from the middle of the reported join`.
   Quality by the heard level (`qualityOf`), which will usually be `soft` or `hard`.
5. **When the envelope is not `voice`** and its range (`speech - floor`) is under
   `MIN_RANGE + 8` (music under the voice, no cleaner): skip steps 2 and 3, do step 4
   only inside the old limits (`WORD_SLACK`). A mix envelope must not be trusted to
   find pauses: it finds gaps in the music.
6. No envelope at all: unchanged (the grid time nearest to `wanted`).

Keep `refineEdge` exported with its current meaning (tests and `joinQualities` use it);
add the new logic as `placeEdge(env, { side, wanted, kept, removed, grid, bounds })` and
make `refineRange` call it. Keep the rule "when the two edges cross, fall back to the
wanted times".

Measured on the test file with the unchanged word times (row 3 of 1.1): cuts in the
middle of a syllable 24 → 6, cuts in quiet 11 → 25.

Tests (`test/cut-refine.test.ts`, pure, with `fakeEnvelope({voice: true})`):
- kept word, 200 ms silence, removed word, the reported boundary 150 ms **late** (inside
  the removed word): the cut still lands in the silence, `AIR_OUT` after the kept sound
  or `GUARD` before the removed one, whichever is earlier;
- the same with the boundary 150 ms **early**;
- `in` edge: the cut is `AIR_IN` before the kept sound;
- a 20 ms silence: the nearest frame to its middle;
- no silence: the deepest valley, never past either word's middle;
- two silences in the span: the rule of step 2;
- a mix envelope with a 15 dB range: old behaviour;
- seeded random cases: the result is on the grid, inside the span, deterministic.
- `test/script-core.test.ts`, `test/transcript.test.ts`, `test/text-journey.test.ts`:
  update the round-1 cases whose expected frame moves because of the air; every case
  with no envelope stays byte for byte.

### W3. Word times tightened to the islands

Goal: C2, for both engines, without transcribing again.

- New pure `tightenWords(words, islands)` in `src/core/transcript.ts`, replacing what
  `trimWordsToSpeech` does when a voice envelope exists: a word's start moves to the
  start of the first island that overlaps it (never earlier than its own start minus
  `TRIM_LEAD`), its end to the end of the last one (plus `TRIM_TAIL`, never past its own
  end); a word that overlaps **no** island is left as it is and marked `loose: true`
  (new optional field of `TranscriptWord`; the transcript is cache, not project).
  Keep `TRIM_MIN_WORD`.
- `src/server/transcribe.ts`: after a transcription (both engines) and for cached
  transcripts made before (the lazy path next to line 148 that already trims old ones):
  when the voice envelope is ready, store the tightened words and
  `tightened: ENVELOPE_VERSION` on the transcript. `trimWordsToSpeech` stays as the
  fallback when no voice envelope can be made.
- Effects to check: pauses now show between words (`pauseCuts`, the `[pause]` tokens of
  `buildScript`), so the pause rule of the cut levels finds more; captions start and
  end closer to the sound. Run the caption and script suites; the Text screen's pause
  count on the fixtures may change.
- A `loose` word next to a cut: W4's span for that side is `wanted ± MAX_REACH`
  instead of the word's middle (its time cannot be trusted).
- **Not in this plan: transcribing the cleaned sound.** It was measured (row 4 of 1.1):
  the times are a little better (words mostly in silence 20 → 10) but the **text
  changed** (320 → 311 words; one word was heard differently). Text quality comes first.

### W5. Tell the model where the pauses are

Goal: C4. Today `get_script` only marks `word=` for a join that is `hard`, and that
judgment came from the mix envelope and the tiny window, so it was unreliable.

- `joinQualities` uses W4 (`placeEdge` on both sides).
- `scriptForModel` (`src/server/chat.ts`): besides `=`, mark the **good** joins, from the
  silences of the voice envelope between two played words of the same clip:
  `‖` after a word followed by 250 ms or more of silence, `|` for 100 ms or more. The
  separator between entries today is ` | `: change it to two spaces or `·` so the marks
  cannot be confused (update the legend line, the tool description of `get_script`, and
  `test/chat-text.test.ts` / `test/audio-cuts-chat.test.ts`).
- Legend: `‖ a clear pause, | a short pause: the best places to start or end a cut.
  word= runs into the next word: a cut there is audible.`
- Summary and Highlights prompts (`src/server/text-ai.ts`): replace the round-1 line
  with: *Start and end every range at a `‖` or `|` mark whenever one is within two
  words of where the meaning would put it; never at a `=` mark when another join is
  possible.*
- `widenToClean` (the `suggest` of the cut tools): a limit is good when its join has a
  silence of 60 ms or more, not only when it is not `hard`.
- Skills: `assets/agent-skills/chriscut-subtitles/SKILL.md` and
  `assets/agent-skills/chriscut-auto-edit/SKILL.md` (the lines round 1 added about `=`,
  `seams`, `rough`, `suggest`): add the two marks and the rule above.

### W6. The Summary snaps its ranges to pauses (approved by the owner)

Round 1 decided "tools never widen a range by themselves". For the **Summary and
Highlights jobs only** this plan proposes the opposite, because there the result is a
**proposal the person reviews** in the Text screen before anything is cut:

- In `summary()` and the highlights job of `src/server/text-ai.ts`, after the model
  answers with index ranges: move each limit to the nearest join with a silence of
  60 ms or more, at most **two words** away, preferring the direction that removes
  less. A limit with no such join near stays.
- The answer keeps the model's own range next to the snapped one (`asked: {from, to}`),
  so the review can show it and a test can check it.
- `cut_script_ranges` (the assistant acting directly) keeps the round-1 rule: it
  reports `suggest`, it does not move the range.

The owner approved this (two words at most, Summary and Highlights only). It replaces
round 1's decision 5 ("tools report, they do not change what was asked") for these two
jobs and nowhere else: say so in `docs/PLAN-AUDIO-CUTS.md` section 8 when it is built.

Tests (`test/text-ai.test.ts`, scripted envelope through `envelopeOf`, fake agent): a
limit one word from a pause moves to it and `asked` keeps the model's range; a limit
three words from any pause stays; of two pauses at the same distance the one that
removes less is taken; with no envelope the ranges are exactly the model's.

## 3. Scope: which cuts this touches

- Every cut made **by words** uses the voice envelope, whoever makes it: the Summary,
  the cut levels, the assistant's `cut_script_ranges` / `apply_transcript_cuts`, and a
  person deleting words by hand in the Text screen (all through `deleteTokens`,
  `restoreTokens`, `insertTranscribed`, `keepOnly`), plus `cut_time_ranges`.
- Cuts made **on the timeline by hand** (split, trimming a clip's edge) are not moved:
  they stay exactly where the person put them and get only the seam fade of round 1.
  Do not add snapping there.

## 4. Things to tell the owner

- **The owner's test used the local engine (whisper.cpp)**, the same as the measurements
  here, so C2 applies in full. ElevenLabs gives better word times (C2 weighs less
  there); C1, C3 and C4 are the same. Run the bench with both engines when a key is at hand.
- **The owner listened in the preview, not in an export.** The preview switches
  `<video>` elements at a cut and sets their volume once per screen frame; on tight cuts
  it can swallow or add a few tens of milliseconds that the export does not. So part of
  what was heard may be the preview, and this plan cannot tell how much: the
  measurements here are of where the cuts land in the file, which is wrong either way.
  **When W4 is done, the agent exports the test cut and compares it by ear and by the
  bench with the preview.** If the export is good and the preview still is not, the
  preview needs its own work (the Web Audio item of round 1's "Later"): report it to the
  owner, do not start it inside this plan.
- Material that is already tightly edited (shorts with music) has few pauses. After
  this plan its cuts land in the best place there is; they cannot sound like cuts made
  in a recording with natural pauses.
- The voice envelope costs about one seventh of the file's length in processing time,
  once per file, in the background.

## 5. Checklist

- [x] W0 `scripts/cut-bench.mts`, baseline numbers reproduced
- [x] W1 voice envelope (`voice: true`, version 2, job, fallback, long files in pieces)
- [x] W2 `speechIslands`, `silencesBetween`
- [x] W4 `placeEdge` in `refineRange`; bench: mid-syllable cuts at most a third of the baseline
- [x] W3 `tightenWords`, `loose` words, cached transcripts tightened lazily
- [x] W5 pause marks in `get_script`, prompts, `suggest`, two skills
- [x] W6 Summary / Highlights snapping (two words at most; approved)
- [x] `docs/PLAN-AUDIO-CUTS.md` section 11 and `CLAUDE.md` ("Cuts and the sound" bullet) updated
- [x] bench run again on at least three different files (one with music, one plain talking head, one long), numbers written into this file

## 6. As built: where the code differs from this plan

- **The valley is one-sided.** With no silence of `MIN_SILENCE` between the two words,
  `placeEdge` scores each 5 ms slot by what is heard on the *kept* side over `LISTEN`
  (30 ms) plus 20 dB/s of distance from the reported join, not by a symmetric ±15 ms
  window: the symmetric one picked a loud slot where a quiet one-sided cut existed,
  and the one-sided score keeps round 1's behaviour (and its tests) in the valley.
- **A mix envelope is trusted when it shows pauses.** A mix whose range (speech minus
  floor) is at least `MIN_RANGE + 8` (18 dB) is placed by `placeEdge` like a voice one;
  a flatter mix keeps round 1's `refineEdge` within `edgeLimits`. The pause marks of
  `get_script` (`pausesTrusted`) follow the same rule.
- **Every caller uses `placeEdge`:** `refineRange` (so `deleteTokens`, `keepOnly`,
  `applyReview`), `restoreTokens`, `insertTranscribed`, `joinQualities` and
  `cut_time_ranges` (bounds of the reach around the asked time). `edgeBounds` in
  `script.ts` is gone.
- **Tightening, the start edge:** an island that began before a word and ends inside it
  counts only if it covers half the word (else "Meu" was glued to the previous word's
  tail); any other island counts from an overlap of `min(0.03, island / 2)`. Events are
  returned unchanged. The transcript is stored with `tightened: ENVELOPE_VERSION` once,
  when the envelope job ends (`Envelopes.ready` → `transcripts.read`).
- **The Summary/Highlights `asked`** is written only when the snap moved the range.
- **`CHRISCUT_ENVELOPE_VOICE=off`** measures the mix (set in `test/setup-env.ts`, so the
  vendored `deep-filter` never runs in tests; `test/audio-envelope.test.ts` and
  `test/audio-cuts-voice.test.ts` use the fake one).
- **The web** fetches the envelope again (`withEnvelope`) when an `envelope` job ends,
  in the Text mode and the Text screen.
- **`cut-bench.mts --export <out>`** builds a project, cuts it with `deleteTokens`
  (tightened words, voice envelope), renders it and judges the export's seams on the
  export's own voice envelope.

## 7. Bench numbers (after)

Edges are the two ends of each removed sentence of the bench's test cut (every second
sentence removed), judged against the voice-only envelope: the loudest value over the
30 ms of kept sound next to the cut, in dB under the speech level. "mid-syllable": under
6 dB; "< 12 dB": under 12 dB (includes the first); "quiet": 20 dB or more.
The Natal numbers differ a little from the baseline in W0 / the bench's header because
the transcript here was made with `--lang pt` and the bench now also splits sentences at
a capital letter (whisper.cpp gave no full stops); the comparison is within each table.
Local engine (whisper.cpp large-v3-turbo q5_0) everywhere.

**Natal clip** (owner's test file, Portuguese, music under the voice, tightly edited;
318 words; mix range 20 dB, voice range 38.5 dB; 20 loose words):

| variant | edges | mid-syllable | < 12 dB | quiet |
|---|---|---|---|---|
| word times only | 58 | 29 | 42 | 8 |
| round 1 (mix envelope) | 58 | 24 | 41 | 9 |
| round 2, mix envelope | 58 | 7 | 28 | 14 |
| round 2, voice envelope | 58 | 6 | 19 | 27 |
| round 2, voice + tightened words (what ships) | 58 | 7 | 21 | 24 |
| the export of that cut, judged on its own voice | 58 | 4 | 17 | 26 |

**Plain talking head** (30 LibriSpeech utterances read aloud, English, 3 min 46 s,
546 words, no music; voice range 49.5 dB; 68 loose words):

| variant | edges | mid-syllable | < 12 dB | quiet |
|---|---|---|---|---|
| word times only | 72 | 24 | 37 | 28 |
| round 1 (mix envelope) | 72 | 17 | 27 | 36 |
| round 2, mix envelope | 72 | 2 | 7 | 58 |
| round 2, voice envelope | 72 | 2 | 7 | 59 |
| round 2, voice + tightened words | 72 | 3 | 10 | 56 |

**The same with music** (the talking head with an instrumental track 14 dB under it;
mix range 21 dB, voice range 54.5 dB; 75 loose words):

| variant | edges | mid-syllable | < 12 dB | quiet |
|---|---|---|---|---|
| word times only | 72 | 23 | 34 | 30 |
| round 1 (mix envelope) | 72 | 17 | 23 | 37 |
| round 2, mix envelope | 72 | 1 | 11 | 51 |
| round 2, voice envelope | 72 | 1 | 6 | 60 |
| round 2, voice + tightened words | 72 | 2 | 9 | 55 |

The target (mid-syllable at most a third of the baseline) is met on all three. No
long file (an hour) was at hand here: the 10-minute pieces of W1 are covered by
`test/audio-envelope.test.ts` only, not by a real run. Tightening is about neutral for
where the cuts land (a few edges either way) and is kept for what it gives the pauses
and the captions. On the Natal clip the edges still under 12 dB are mostly joins with no
pause at all (tight editing): they land in the deepest valley there is.

**Export versus preview.** The export of the Natal cut judges better than the plan
of it (4 mid-syllable edges). The preview could not be listened to here: if the owner
still hears clipped words in the preview and not in the export, the preview needs the
Web Audio work of round 1's "Later", which is not started.
