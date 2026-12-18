# Plan: cuts that respect the sound

Status: **done** (L1, L2 and L3; section 11 lists what differs from the order below). This file was the work order and stays as the record of the decisions. Round 2 (`docs/PLAN-AUDIO-CUTS-2.md`, done) replaced how an edge is placed (`placeEdge`: inside the silence, with air) and measures the envelope from the voice alone; read it with this one.
It was written for agents that did not take part in the investigation, so it repeats
things on purpose.

## 1. The problem

Every automatic cut (the Summary, the cut levels of the Text screen, the assistant's
`cut_script_ranges`, `apply_transcript_cuts`, Auto edit) is decided **by the text
only**, and the audio at the cut is joined with no smoothing. The person hears a
click ("estalo") or a chopped syllable at the joins.

There are two separate defects. Keep them apart in your head, they have different fixes:

| # | Defect | What is heard | Cause in the code |
|---|--------|---------------|-------------------|
| D1 | **Hard join** | a click / pop at the cut | the audio of a clip starts and stops at full volume on an arbitrary sample; nothing fades it |
| D2 | **Blind cut point** | a syllable loses its start or its tail, a breath is cut in half, a piece of the removed word is still heard | the cut time comes from the transcript's word times plus a fixed margin; the waveform is never looked at |

## 2. What the code does today (verified)

### 2.1 Where a cut time comes from

- `src/core/transcript.ts`
  - `DEFAULT_PAD = 0.12` (seconds of "air" kept next to a word).
  - `wordCutRange()` : removed range of a word cut = from `prev.end + min(pad, gap/2)` to `next.start - min(pad, gap/2)`.
  - `pauseCuts()` : a pause cut removes `[w[i].end + pad, w[i+1].start - pad]`.
  - `keptRanges()` : the file minus the removed ranges.
  - `insertTranscribed()` : one new clip per kept range, `in = k.start`, length snapped to whole frames. Used by the assistant's `apply_transcript_cuts` and by the Text journey.
- `src/core/script.ts` (the Text screen and the assistant's script tools; **pure, also runs in the browser**)
  - `cutStart()` / `cutEnd()` : the same idea with tokens (`PAD`, half the gap).
  - `selectionRuns()` : turns the selected tokens into source ranges `{clip, from, to}`.
  - `cutSource(p, sources, clipId, from, to)` : snaps both ends to the timeline's frame grid (`snapFrame(toTimeline(c, from), fps)`), splits with `splitClip`, removes the middle, closes the gap with `rippleClose`.
  - `deleteTokens()` : `selectionRuns` then `cutSource` for each run. **This is the one door every script cut goes through** (the Text screen by hand, the review of the cut levels, the Summary, `cut_script_ranges`).
  - `restoreTokens()` : puts words back, with its own `PAD` formulas.
- `src/core/text-journey.ts`
  - `applyReview()` → `deleteTokens`.
  - `keepOnly()` / `removeSpeech()` → `cutSource` with raw source ranges (the "passages" step).
  - `cutsSeconds()` : an estimate with the same `PAD` formulas (only a number shown to the person).
- `src/server/chat.ts` (the assistant's tools, MCP `editor`)
  - `cut_script_ranges` / `restore_script_ranges` → `scriptEdit()` → `deleteTokens` / `restoreTokens`.
  - `apply_transcript_cuts` → `insertTranscribed`.
  - `patch_project` / `update_project` : the model writes `clips[].in/out/start` itself. **Nothing checks the audio here.** This is the path where a model can invent a cut time.
  - `scriptForModel()` : the text `get_script` returns. It shows words and pauses of 1 s or more, nothing about how the words sound together.
- `src/server/text-ai.ts` : Summary, highlights, passages. They answer with **script indices**; the web applies them through `applyReview` / `deleteTokens`.

Word times come from ElevenLabs Scribe or whisper.cpp (`src/server/transcribe.ts`, `src/server/whisper.ts`). They are off by some tens of milliseconds, sometimes more. Whisper words are trimmed to detected speech (`trimWordsToSpeech`).

### 2.2 Where the audio of a cut is played

- `src/core/timeline.ts` : `resolveTimeline()` builds `ResolvedClip`s. Volume ramps exist only for transitions (`audioIn` / `audioOut`) and for the clip's own `audio.fadeIn` / `audio.fadeOut` (`soundIn` / `soundOut`). `audioGainAt(c, t)` multiplies them. A plain cut has **no ramp**.
- `src/render/plan.ts` : each audible clip becomes one chain `asetpts → aresample → (atempo) → volume → adelay`, all mixed with `amix`. `clipVolumeFilter()` writes the ramps as a `volume='…':eval=frame` expression. Note: **`eval=frame` is evaluated once per audio frame (about 1024 samples, ~21 ms at 48 kHz)**. That is fine for a 1 s fade and useless for a 10 ms one.
- `web/src/engine/video-pool.ts` and `web/src/engine/sound-pool.ts` : the preview sets `el.volume = volumeAt(...) * audioGainAt(c, t) * duck` once per animation frame (~16 ms).

### 2.3 Sound analysis that already exists

- `src/core/speech.ts` (Node only) : WebRTC VAD over mono 16 kHz PCM from ffmpeg, 30 ms frames, cached in `.chris-cache/speech/`. Spans are merged (gaps under 0.3 s joined), so they are **too coarse** to place a cut. Its ffmpeg call is the pattern to copy for decoding audio.
- `src/core/waveform.ts` (Node only) : peak per 1/50 s for drawing. Too coarse, and a peak is not an energy.
- `src/core/ducking.ts` (pure) : `Span`, `mergeSpans`.

Nothing uses the sound to choose a cut point.

## 3. What the industry does

- **A short fade at every edit.** Audio editors put a 5 to 20 ms fade (or crossfade) on every cut by default (REAPER's automatic fades, Pro Tools batch fades, Descript's automatic crossfade at edit boundaries). This alone removes the click, wherever the cut is.
- **Cut where it is quiet.** Tools that cut silence automatically (auto-editor, TimeBolt, Recut and similar) look at the loudness of the audio around the wanted point and cut in the valley, keeping a little margin before the next sound starts.
- **Video editors cut on the frame grid.** Premiere, Resolve and Final Cut cut audio with the picture, on frame boundaries, and rely on short fades. Sub-frame audio cuts are an audio-editor feature.
- **Zero crossings** (Audacity) help less: in stereo the two channels rarely cross zero together, and a fade makes it unnecessary.
- **Models** (Silero VAD, forced alignment like WhisperX) improve word times. They are not needed for this: looking for the quietest point around a time is plain arithmetic and gives the same answer every run.

## 4. The solution in one page

Three layers. Each one works without the next, and each one is a guarantee of a different kind.

| Layer | What | Protects against | Can the model skip it? |
|-------|------|------------------|------------------------|
| **L1. Seam fade** | every audible clip fades in and out over a few milliseconds, in the render and in the preview | D1 (the click), for **every** cut: by the person, by any tool, by a model writing `in`/`out` by hand | No. It is in the playback engine, not in a tool. |
| **L2. Cut refiner** | a pure function that moves a wanted cut time to the quietest allowed point near it, called **inside** `deleteTokens`, `restoreTokens`, `insertTranscribed` and `keepOnly` | D2, for every cut made by words | No. It is inside the cutting functions; no tool or skill has to remember it. |
| **L3. What the model sees and is told** | `get_script` marks word joins that cannot be cut cleanly; cut tools answer with the quality of each seam; `patch_project` answers with a warning when it leaves a rough seam on speech; one new tool to cut by time | the model choosing a bad place, or cutting speech by hand | It informs. L1 and L2 still hold when the model ignores it. |

Principle: **the model says *what* to remove (words, or a time range). Code decides *exactly where* the cut lands.** The model never supplies the final sample position, so it cannot get it wrong.

No model is added. No schema field is added. `DOC_VERSION` does not change.

Order of work: **L1 first** (small, removes the click everywhere), then L2, then L3. Each phase ends with its tests green (`npm test`, `npm run typecheck`).

---

## 5. L1: seam fade

### 5.1 Behaviour

- Constant `SEAM_FADE = 0.012` (seconds, timeline time) exported from `src/core/timeline.ts`.
- Every **audible** `ResolvedClip` gets a linear fade in of `SEAM_FADE` at its start and a linear fade out of `SEAM_FADE` at its end.
- The fade of a clip shorter than `2 * SEAM_FADE` is `duration / 2` on each side.
- **Exception, continuous join**: no seam fade between two clips that play the same sound straight on (a split with nothing removed). Clip `A` then clip `B` are a continuous join when all hold:
  - same `clip.track`, same `clip.asset`, same `speed`;
  - `|A.end - B.start| < 1e-4` (timeline);
  - `|(A.srcIn + A.duration * A.speed) - B.srcIn| < 1e-3` (source);
  - both audible.
  Then `A` has no seam fade out and `B` no seam fade in. Without this exception every split would dip the volume for nothing.
- A side that already has a transition ramp (`audioIn` / `audioOut` from a dissolve) gets no seam fade: the dissolve already fades it.
- The clip's own `audio.fadeIn` / `fadeOut` stay as they are; the seam fade multiplies with them.
- It is not stored in the project and has no switch in the interface (the interface rule: no clutter).

### 5.2 Core (`src/core/timeline.ts`)

1. Add to `ResolvedClip`: `seamIn?: Ramp; seamOut?: Ramp;` with a comment.
2. In `resolveTimeline()`, **after** `applyTransitions(...)` (transitions change `start`/`end`/`srcIn` and set `audioIn`/`audioOut`) and before the final sort, set the two ramps for each audible clip following 5.1. Write the continuous-join test as a small exported pure function `continuousJoin(a: ResolvedClip, b: ResolvedClip): boolean` so the tests and L3 can use it.
3. Add `seamGainAt(c, t)` = `rampIn(c.seamIn, t) * rampOut(c.seamOut, t)` (exported) and multiply it into `audioGainAt()`.

`audioGainAt` is already used by the preview's two pools and by `clipSoundGainAt` (`src/core/composition-audio.ts`, the sounds inside animations), so they all get it.

### 5.3 Render (`src/render/plan.ts`)

Do **not** put the seam fade in the `volume` expression (see 2.2: it would become one step). Use ffmpeg's `afade`, which is sample accurate:

- In the clip's audio chain (the block that starts `} else if (c.audible && !opts.still) {`), after `atempo` and the `volume` filter and **before** `adelay`, append:
  - `afade=t=in:st=0:d=<seamIn.duration>` only when `c.seamIn` exists **and** the rendered part starts at the clip's start (`sp.skip` is 0, within 1e-6). When a render range starts in the middle of a clip there is no seam there.
  - `afade=t=out:st=<sp.take - seamOut.duration>:d=<seamOut.duration>` only when `c.seamOut` exists **and** the rendered part reaches the clip's end (`sp.skip + sp.take` equals `c.duration` within 1e-6).
  - Times are seconds from the first sample of this chain, after `asetpts=PTS-STARTPTS` and `atempo`, so they are timeline seconds. Format numbers with the file's `f()` helper.
- Do the same in the block for an animation's own sounds (`for (const cs of clipSounds(c))`): the sound is cut where the clip is cut. There the rendered window is `[a, b]`; fade in when `a` is the clip's start, fade out when `b` is the clip's end.
- Keep the seam ramps **out** of `clipVolumeFilter` (it would apply them twice). `clipVolumeFilter` lists the ramps by name, so it is enough not to add the new ones.
- Paths never go in the filter graph (repository rule); `afade` takes none.

### 5.4 Preview (`web/src/engine/video-pool.ts`, `web/src/engine/sound-pool.ts`)

They already multiply by `audioGainAt`, so after 5.2 the gain is there. But the element's volume is set once per animation frame, so a 12 ms ramp is at most one step. Two steps, do the first now:

1. **Now**: in the two pools, use a wider ramp for the preview only. Add to `src/core/timeline.ts` an optional argument `audioGainAt(c, t, seam = c seam ramps)`: simplest is a helper `withSeam(c, seconds)` that returns the two ramps for another length, and the pools call `audioGainAt` with `PREVIEW_SEAM_FADE = 0.04`. The preview is an approximation of the export here, and a comment must say so.
2. **Later, optional** (do not start it in this plan): route each element through Web Audio (`MediaElementAudioSourceNode` → `GainNode`, `linearRampToValueAtTime`) for sample-accurate ramps. It touches autoplay, the 0..1 volume cap and the HQ/voice paths; it needs its own plan.

### 5.5 Tests for L1

- `test/timeline.test.ts` or a new `test/seam-fade.test.ts` (pure): a butt cut between different source times → both ramps; a split with nothing removed → none; a dissolve side → none; a 10 ms clip → ramps of half its length; a muted clip → none.
- `test/render.test.ts` (real ffmpeg, like the other tests there; own folder with `freshDir`): make a WAV of a **constant-amplitude sine** with ffmpeg's `sine` source, put two clips of it butted with a jump in `in` (so the join is not continuous), render to WAV/PCM, read the samples: at the join the absolute level must go under 5 % of the sine's peak and the envelope must fall and rise over about `SEAM_FADE` (check several points inside the 12 ms, not one). Same project with a plain split: the level at the join stays within 2 % of the peak (no dip).
- Run the whole suite: some existing audio expectations may shift by the fade; fix the expectation only when the fade explains it.

### 5.6 Documentation for L1

- `docs/PROJECT-FORMAT.md`: one sentence in the clip audio part: every cut gets a 12 ms fade by itself; `audio.fadeIn`/`fadeOut` are for audible fades.
- `assets/agent-skills/chriscut-audio/SKILL.md`: the same sentence, so the assistant stops adding tiny fades by hand.
- `CLAUDE.md`: add `SEAM_FADE` to the ducking/audio notes (one line: where it lives, that the render uses `afade`, never the `volume` expression).

---

## 6. L2: the cut refiner

### 6.1 The loudness envelope

One per media file, computed once, cached.

**Shape** (new pure file `src/core/audio-envelope.ts`, no Node imports; add it to the list of browser-safe files in `CLAUDE.md`):

```ts
/** Loudness of a file's sound, one value every `hop` seconds. */
export interface AudioEnvelope {
  version: 1;
  /** Seconds per value: 0.005. */
  hop: number;
  /** Base64 of one byte per value: round((dBFS + 100) * 2) clamped to 0..200. 0 = silence (-100 dB or less), 200 = 0 dBFS. */
  db: string;
  /** Noise floor, dBFS: the 10th percentile of the values above -90 dB. */
  floor: number;
  /** Speech level, dBFS: the 95th percentile of the same values. */
  speech: number;
}
```

Helpers in the same file: `decodeEnvelope(e): Uint8Array` (cache the decoded array in a `WeakMap`), `dbAt(e, t)`, `maxDb(e, from, to)` (the loudest value in a time range; a range outside the file counts as the floor).

**Computing it** (new Node-only file `src/core/audio-envelope-node.ts`):

- Decode exactly like `detectSpeech` in `src/core/speech.ts`: `ffmpeg -i <file> -map 0:a:0 -vn -ac 1 -ar 16000 -f s16le -`, streamed (never the whole file in memory).
- Frames of 80 samples (5 ms), no overlap. Value = `20 * log10(rms / 32768)`, `-100` when the frame is all zeros.
- `floor` and `speech` as defined above. When fewer than 20 values are above -90 dB, `floor = speech = -100`.
- Cache: `.chris-cache/envelope/<hash>.json`, hash from `ENVELOPE_VERSION` + `fileKeyOf(info)` (same key as `vadFile`). Write to a temp name and `rename`, like `vadSpeech`.
- `ensureEnvelope(projectDir, info, signal?)`: cached value, else compute; one computation per file at a time (the `running` map pattern of `src/core/waveform.ts`).
- Size: 200 bytes per second, about 720 KB for an hour before base64. Acceptable.

**Server** (new `src/server/envelope.ts`):

- `GET /api/envelope/:assetId` → `AudioEnvelope` (computes when missing; 404 for an asset with no audio or an animation).
- Compute it at the end of a transcription job (`src/server/transcribe.ts`, where the bundle is stored), so it is normally ready before anyone cuts.
- `forget()` called from the cache routes' `cleaned` in `src/server/server.ts` (repository rule for anything that reads `.chris-cache`).
- `src/server/cache-usage.ts`: add `{ id: "envelope", names: ["envelope"] }` to `CACHE_KINDS` (not costly), its label `cache.kindEnvelope` in the four languages (`src/i18n/messages/importing.ts`, next to `cache.kindWaveforms`), and the id in the list of kinds in `src/server/types.ts`. `test/cache-usage.test.ts` covers the list.

**Handing it to the cutting code**: add an optional field to `ScriptSource` in `src/core/script.ts`:

```ts
export interface ScriptSource {
  transcript: Transcript;
  analysis?: TranscriptAnalysis | null;
  /** The file's loudness, to place cuts where it is quiet. Absent: cuts fall back to the word times. */
  envelope?: AudioEnvelope;
}
```

Fill it in every place that builds a `ScriptSources` map:

- `src/server/server.ts`, the two places that do `scripts.set(id, { transcript: b.transcript, analysis: b.analysis })` (about lines 1669 and 1872; the second is `ChatHost.script`). **Await `ensureEnvelope` there**: on the server a cut never runs without it.
- `src/server/text-ai.ts` (`TextAiHost.scripts`).
- Web: `web/src/ui/text-mode.ts` owns the map (`readonly scripts: ScriptSources`) and fills it from `GET /api/transcripts/:assetId`. Add `api.envelope(assetId)` to `web/src/api.ts` and set `envelope` on the entry when it arrives (and again after a `transcript` event). `web/src/ui/text-screen.ts`, `web/src/ui/text-steps/cuts.ts` (`analysedScripts`, `reviewScripts` copy the map: keep the field) and `web/src/ui/text-more.ts` then get it for free.

**Rule: the envelope is optional everywhere in the pure code.** With no envelope the result must be byte-for-byte what it is today. That keeps every existing test valid and makes the browser safe while the envelope is still loading.

### 6.2 The refiner (new pure file `src/core/cut-refine.ts`)

It answers one question: *given a wanted cut time, the limits it may move within and the grid it must land on, which time is best for the sound?*

```ts
export type SeamQuality = "clean" | "soft" | "hard" | "unknown";

export interface EdgeRequest {
  /** "out": the kept sound ends here (what is before plays). "in": the kept sound starts here (what is after plays). */
  side: "in" | "out";
  /** The time today's formulas give (source seconds). The answer when nothing better exists. */
  wanted: number;
  /** The cut may not go outside [lo, hi] (source seconds). */
  lo: number;
  hi: number;
  /** Allowed times are origin + k * step (k integer). Clips on the timeline: origin = clip.in, step = speed / fps. */
  grid: { origin: number; step: number };
}

export interface EdgeResult {
  time: number;
  quality: SeamQuality;
  /** Loudness heard at the cut, dB above the file's noise floor (0 = as quiet as the room). */
  level: number;
  /** time - wanted, seconds. */
  moved: number;
}

export function refineEdge(env: AudioEnvelope | undefined, r: EdgeRequest): EdgeResult;
```

**Algorithm** (deterministic; all constants exported at the top of the file with a comment):

```
LISTEN      = 0.030   // s of kept sound next to the cut that is examined
DIST_COST   = 30      // dB of penalty per second away from `wanted`
CLEAN_DB    = 6       // heard level <= floor + 6 dB  → "clean"
SOFT_SHARE  = 0.35    // heard level <= floor + max(12, 0.35 * (speech - floor)) → "soft"
MIN_RANGE   = 10      // speech - floor under 10 dB: the envelope says nothing useful
```

1. Candidates: every grid time `g` with `lo <= g <= hi`. When there is none (the window is narrower than one grid step), the single candidate is the grid time nearest to `wanted` (that is today's behaviour: `snapFrame`).
2. No envelope, or `speech - floor < MIN_RANGE` (music under the voice, heavy noise): return the grid time nearest to `wanted`, `quality: "unknown"`, `level: 0`.
3. For each candidate, the level **the listener hears** next to the cut:
   - `side: "out"` → `heard = maxDb(env, g - LISTEN, g) - floor`
   - `side: "in"`  → `heard = maxDb(env, g, g + LISTEN) - floor`
   - clamp `heard` at 0 from below.
   Only the kept side matters: what is on the removed side is never played.
4. `cost = heard + DIST_COST * |g - wanted|`. Choose the lowest cost; on a tie (difference under 0.01) the candidate nearest to `wanted`; still tied, the earlier one. (Explicit tie rules: the result must not depend on iteration order.)
5. Quality from the chosen candidate's `heard`: `clean` / `soft` / `hard` with the constants above.

Why `max` over 30 ms and not the value at one instant: the seam fade (L1) lasts 12 ms and a syllable's tail or attack lasts longer; a single quiet instant between two loud ones is not a place to cut.

**Limits (`lo`, `hi`) are what guarantee no word is damaged.** They are computed by the caller from the words, with one shared helper in `cut-refine.ts`:

```ts
/** ASR word times are off by about this much; a cut may go this far into a word's reported time. */
export const WORD_SLACK = 0.04;
/** A cut never keeps more than this of silence beyond the wanted point. */
export const MAX_REACH = 0.30;

/**
 * Limits of a cut between a kept word and a removed one.
 * keptEdge:    the kept word's time on the cut's side (its end for "out", its start for "in").
 * keptMid:     the middle of the kept word (the cut never passes it).
 * removedEdge: the nearest time of what is removed on the other side (the removed word's start
 *              for "out", its end for "in"); undefined at the start/end of the file or clip.
 * removedMid:  its middle.
 */
export function edgeLimits(side, keptEdge, keptMid, removedEdge?, removedMid?, wanted): { lo: number; hi: number };
```

- `side: "out"` (kept word `L`, then removed `R`):
  `lo = max(L.mid, L.end - WORD_SLACK)`, `hi = min(R ? min(R.mid, R.start + WORD_SLACK) : +inf, wanted + MAX_REACH)`.
- `side: "in"` (removed `R`, then kept word `N`): a consonant's attack is quiet and comes before the reported start, so the cut may go earlier but hardly later:
  `lo = max(R ? max(R.mid, R.end - WORD_SLACK) : -inf, wanted - MAX_REACH)`, `hi = min(N.mid, N.start + WORD_SLACK / 2)`.
- When `lo > hi` after this (bad timestamps), set both to `wanted`.
- The caller clamps to the clip's own range (`c.in` … `c.in + srcLength`) afterwards, as the code does today.

### 6.3 Wiring it into the cutting functions

Every change below keeps today's formula as `wanted` and adds the refinement. Nothing else about ripple, ids, captions or `syncLinked` changes.

**A. `src/core/script.ts` — `selectionRuns()` (covers `deleteTokens`, so the Text screen, the review, the Summary and `cut_script_ranges`)**

- `selectionRuns` gets a new parameter `scripts?: ScriptSources`. `deleteTokens` gets the same optional last parameter and passes it on. Update the callers to pass their map: `scriptEdit` in `src/server/chat.ts`, `applyReview` in `src/core/text-journey.ts` (add the parameter there too and in its caller in `web/src/ui/text-screen.ts`), the `deleteTokens` calls in `web/src/ui/text-screen.ts` and `web/src/ui/text-more.ts`.
- A run removes `[from, to)` of clip `c`. `from` is an **out** edge (the kept sound before it ends there); `to` is an **in** edge (the kept sound after it starts there).
- For `from`: `wanted = cutStart(c, list, i)` (unchanged). Kept word = the played non-pause token before `list[i]` in this clip (walk back over pause tokens); removed = the first non-pause token of the run. When the run starts at the clip's first token (`!prev`), do not refine: `from = c.in`.
- For `to`: `wanted = cutEnd(c, list, j, len)`. Kept word = the next played non-pause token after `list[j]`; removed = the last non-pause token of the run. When the run reaches the clip's last token, do not refine.
- A run made only of pause tokens (a pause cut): kept word before and kept word after are the neighbours; there is no removed word, so `removedEdge` is undefined and the limits are `[L.end - WORD_SLACK, wanted + MAX_REACH]` for `from` and `[wanted - MAX_REACH, N.start + WORD_SLACK / 2]` for `to`; also keep `from < to` (when they cross, use the `wanted` values).
- Grid for both: `{ origin: c.in, step: clipSpeed(c) / p.format.fps }`. With that, `cutSource`'s own `snapFrame` lands on the same frame (it is already on the grid). **Verify this in a test with `fps` 30, 25, 24 and 60 and a clip speed of 1.5**: floating point must not push a grid time to the neighbour frame; if it does, round the timeline time to the frame inside `refineEdge`'s caller before passing it on.
- Token times `srcStart`/`srcEnd` are source seconds, which is what the envelope uses. Do not mix in `start`/`end` (timeline).
- Keep the result: make `selectionRuns` return the two `EdgeResult`s with each run (`{ clip, from, to, seamOut, seamIn }`) and add an exported function `cutReport(p, sources, doc, keys, scripts)` that returns them **without** cutting (same code path, no `cutSource`). L3 uses it for the tool's answer.

**B. `src/core/script.ts` — `restoreTokens()`**

- The edges that are the gap's own limits (`gapLo`, `gapHi`: the clip's real edge) stay as they are: the piece joins the clip exactly.
- The other edges (a partial restore: next to words that stay cut) are refined the same way, with the roles swapped: the restored words are the **kept** side, the words that stay cut the removed side. Grid: the restored piece is a new clip or an extension of clip `c`, so `{ origin: c.in, step: sp / fps }`.

**C. `src/core/transcript.ts` — `keptRanges()` and `insertTranscribed()`**

- Give `CutOptions` an optional `envelope?: AudioEnvelope`.
- `keptRanges` stays as it is (it returns the **wanted** ranges; several callers only sum their lengths).
- In `insertTranscribed`, each kept range `k` becomes a clip. The clips are new, so the **in** edge is free: refine `k.start` with grid `{ origin: 0, step: envelope.hop }` (5 ms). The **out** edge must be a whole number of frames after the chosen `in`: refine `k.end` with grid `{ origin: chosenIn, step: 1 / fps }`. Limits from the words around the range: the kept words are the first and last word whose middle is inside `k`, the removed ones the nearest words outside. Skip the refinement at the file's very start and end.
- Then build `pieces` as today (start on the timeline = the end of the previous piece, from the snapped `at`), using the refined `in` and length. Keep dropping pieces shorter than one frame.
- The captions block below uses `pieces`; keep it reading the final `in`/`out`.
- Callers that pass options: `apply_transcript_cuts` in `src/server/chat.ts` (add the envelope from `h.script()` or a new `h.envelope(assetId)` on `ChatHost`), and the journey's use in `src/core/text-journey.ts` / the web (`ScriptSource.envelope`).

**D. `src/core/text-journey.ts` — `keepOnly()`**

- The picks are source ranges chosen from transcript passages. Refine each dropped range's two edges like a script cut. The function has no token list; give it `scripts` and find the neighbouring words by time in `scripts.get(assetId).transcript.words` (binary search; the kept word is the nearest word whose middle is on the kept side of the wanted time). `removeSpeech` removes whole clips: nothing to refine.
- `cutsSeconds()` is an estimate shown as a number: leave it.

**E. Clips with "Improve voice" (`audio.voice`)** play a cleaned copy. Use the envelope of the **original** file in this plan: the quiet places are the same. Write that as a comment where the envelope is chosen.

### 6.4 Tests for L2

Pure tests need envelopes with a known shape. Add a helper in `test/helpers.ts`:

```ts
/** An envelope from spans of sound: `spans` at `loud` dB, the rest at `quiet` dB. */
export function fakeEnvelope(duration: number, spans: [number, number][], loud = -20, quiet = -60): AudioEnvelope
```

- `test/cut-refine.test.ts` (new, pure):
  - a 200 ms gap between two words, `wanted` inside the first word's tail → the result is in the gap, `clean`, and within `[lo, hi]`;
  - no gap (words touching, loud across) → result = grid time nearest to `wanted`, `hard`;
  - a window narrower than a frame → nearest grid time, never outside by more than half a step;
  - no envelope → exactly `snap(wanted)`, `unknown`;
  - `speech - floor < 10` → `unknown`;
  - determinism: same input twice, same output; tie rules as written;
  - `side: "in"` never returns a time later than `N.start + WORD_SLACK / 2`; `side: "out"` never earlier than `L.end - WORD_SLACK`;
  - a property loop over a few hundred seeded random cases: the result is always on the grid and inside `[lo, hi]` (or the nearest-grid fallback).
- `test/script-core.test.ts`: every existing case must pass **unchanged** (no envelope → old behaviour). New cases: `deleteTokens` with an envelope moves the cut into the gap; the timeline stays on whole frames; captions still follow (`syncLinked`); delete then `restoreTokens` of the same words gives back the original clip (`mergeContiguous` still merges: the restored edges are the gap's own limits).
- `test/transcript.test.ts`: `insertTranscribed` with an envelope: clips butted on whole frames, each `in` at the quiet point, caption words inside their clip.
- `test/text-journey.test.ts`: `keepOnly` and `applyReview` with an envelope.
- `test/audio-envelope.test.ts` (new, real ffmpeg, tiny file): synthesize 3 s = 1 s tone, 1 s silence, 1 s tone; the envelope has the right length (600 values ± 2), the silence is under the floor + 6 dB, the tones above it; a second call reads the cache (the file's mtime does not change).
- `test/chat-text.test.ts` (fake agent): `cut_script_ranges` on a project whose fixture has a gap → the clip's new edge is at the envelope's quiet point. The test server must build envelopes from a **scripted** source, not from real analysis of a fixture that has no real speech: add a server option `envelopeOf?: (assetId) => AudioEnvelope | undefined` in the same style as `reframeDetector` / `footageEmbedder`, and use it in the tests.
- `test/script-ui.test.ts` / `test/text-mode-ui.test.ts` (Playwright): one case where the page loads the envelope and a deletion in the Text screen lands on the refined frame. Wait with `expect.poll`, never a fixed time (repository rule).

---

## 7. L3: what the assistant sees, is told, and can call

Goal: the model cannot produce a bad audio cut by forgetting something, and when it chooses a poor place it is told so by code, in the tool's answer.

### 7.1 `get_script` marks words that run together

In `src/core/cut-refine.ts` add:

```ts
/** For each join between word i and word i+1 of a transcript: how cleanly a cut there can sound. */
export function joinQualities(words: TranscriptWord[], env: AudioEnvelope | undefined): SeamQuality[]
```

A join's quality is the **worse** of two `refineEdge` results (cutting out after word `i`, cutting in before word `i+1`), with `wanted` = the middle of the gap, limits from `edgeLimits`, grid step 1/30. Cache the array per transcript object in a `WeakMap`.

In `scriptForModel()` (`src/server/chat.ts`): when the join between a played word and the next played word **of the same clip** is `hard`, write the word with a trailing `=` (example: `41@12.30 então= | 42@12.48 eu`). Add to the legend line: `word= runs straight into the next word: a cut between the two is audible; cut at another join when you can.` Only `hard` is marked, so the text grows very little. Update the tool description of `get_script` with the same sentence.

Do the same in the script text sent by `src/server/text-ai.ts` (Summary, highlights, passages) and add one line to each of those prompts: prefer range limits that are not marked `=`.

### 7.2 Cut tools answer with the seam quality

In `scriptEdit()` (`src/server/chat.ts`), call `cutReport(...)` before applying and add to the JSON answer:

```json
"seams": { "clean": 5, "soft": 2, "hard": 1 },
"rough": [ { "after": 41, "word": "então", "suggest": { "from": 38, "to": 47 } } ]
```

- `rough` lists only `hard` seams (index and text of the kept word next to the seam, from the reading the model used).
- `suggest` is computed, not left to the model: the nearest range that contains the requested one and whose two limits are joins of quality `clean` or `soft`, looking at most 4 words outward on each side; omitted when there is none. Put the search in `cut-refine.ts` as a pure function with tests.
- `note` gains: `"rough" seams were cut at the best point available and faded; widen the range to "suggest" only if it does not change the meaning.`
- **The tool never widens a range by itself**: which words go is the model's and the person's decision. It only reports.
- Same fields in `apply_transcript_cuts`' answer.

### 7.3 New tool: `cut_time_ranges`

For cuts that are not words: media with no transcript, music, a stretch chosen by time.

```
cut_time_ranges {
  clip: string,                       // id of the clip to cut
  ranges: [{ from: number, to: number }],   // TIMELINE seconds, inside the clip
  snap?: boolean                      // default true: move each end to the quietest frame within 0.15 s
}
```

- Implementation in `src/server/chat.ts` next to `scriptEdit`; the pure part in `src/core/cut-refine.ts` (`refineTimeRange`) : timeline → source with the clip's `in`/`speed`, `refineEdge` for each end with `lo/hi = wanted ± 0.15` and the clip's frame grid, then `cutSource` for each range, last first (as `deleteTokens` does), then `syncLinked(p, next)`.
- When the clip's file has a transcript and the range covers words partly, **refuse** with a clear message: `This clip has a transcript: cut speech with get_script + cut_script_ranges (ranges of words), not by time.` A range that covers whole words and no partial one is accepted.
- Answer: what was removed (seconds), the seams' quality, the new duration, `summary: h.describe()`.
- Description text must say: what it is for, that times are timeline seconds, that the ends move up to 0.15 s to a quiet point, that everything after moves left (ripple), and "to remove speech use cut_script_ranges".
- Register it everywhere a tool is listed: the `switch` in `describeCall`/labels at the end of `chat.ts` (the `case "cut_script_ranges":` block), the label texts in the i18n messages the neighbours use, `src/core/capabilities.ts` (the `script` entry's `tools`, or the timeline entry: `test/capabilities.test.ts` fails when a tool is missing from the catalog), and check that the ACP path (`src/server/chat-acp.ts`) gets it from the same `editorTools`.

### 7.4 `patch_project` / `update_project`: a check after the fact

New pure function in `src/core/cut-refine.ts`:

```ts
/** Seams the change created on clips that speak, with how each sounds. */
export function auditSeams(prev: Project, next: Project, sources: Sources, scripts: ScriptSources): { clip: string; side: "in" | "out"; at: number; quality: SeamQuality }[]
```

- An **edge** is `(asset id, side, source time rounded to 1 ms)`. Edges that already existed in `prev` (on any clip id: splitting renames clips) are ignored. Edges at a continuous join (5.1) are ignored. Edges at the file's start or end are ignored. Only clips whose asset is in `scripts` (it has a transcript, so it is speech) and that are audible are looked at.
- Quality: `refineEdge` with `lo = hi = wanted =` the edge's time and a grid that contains it (`origin: time, step: 1`). It measures and moves nothing.
- In `patch_project` and `update_project`, after `h.setProject(...)`, run it and, when any seam is `hard`, add to the answer:
  `"roughCuts": [{ clip, side, at }], "roughCutsNote": "These clips now start or end in the middle of speech. Speech is cut with get_script + cut_script_ranges, which place the cut by the sound; times typed into in/out are not checked against the audio."`
- **It does not refuse and does not move anything.** Reasons, so nobody "fixes" this later: (1) L1 already removes the click; (2) a patch often sets `in`/`out` for reasons that are not speech cuts (b-roll, music, a deliberate hard cut), and moving clips behind the model's back breaks sync with captions and music; (3) a refusal makes weaker models loop.

### 7.5 Prompt and skills

- `src/server/chat.ts`, section "Subtitles, script and transcription (edit by text)": add one rule line: *Speech is cut only with cut_script_ranges (words) or cut_time_ranges (no transcript): they put the cut where the sound allows and it is faded by itself. Never cut speech by writing clips[].in/out with patch_project, and never add fades by hand to hide a cut.*
- `assets/agent-skills/chriscut-subtitles/SKILL.md` (the table near line 24 and the cutting workflow near lines 40 and 77): the `=` mark, the `seams` / `rough` / `suggest` fields, the rule "prefer sentence ends and joins without `=`; after a cut read `rough`; widen to `suggest` only when the meaning allows, at most once".
- `assets/agent-skills/chriscut-auto-edit/SKILL.md` (line 121, "Speech is cut by the script"): the same rule in one line, and `cut_time_ranges` for clips with no transcript.
- `assets/agent-skills/chriscut-audio/SKILL.md`: the seam fade (5.6).
- `assets/agent-skills/chriscut/SKILL.md` (the base skill): one line in the feature list, no engine named.
- Skills name tools by their exact names; `test/agent-skills.test.ts` checks that what they name exists. Appendix B of `docs/PLAN-AI-EXPERIENCE.md` lists the names skills depend on: add `cut_time_ranges`, `seams`, `rough`.
- `CLAUDE.md`: a new bullet "Cuts and the sound" naming `src/core/audio-envelope.ts`, `src/core/cut-refine.ts`, `src/server/envelope.ts`, the `envelopeOf` test option, and the rule "every function that cuts speech takes `scripts` and refines its edges; a new one must too".

### 7.6 Tests for L3

- `test/chat-text.test.ts`: `get_script` output contains `=` exactly at the joins the scripted envelope makes loud; `cut_script_ranges` answers `seams` and `rough` with a correct `suggest`; `cut_time_ranges` cuts at the quiet frame, refuses a partial word, ripples; `patch_project` that sets a clip's `out` in the middle of a loud span answers `roughCuts`, and one that only moves `start` answers none.
- `test/cut-refine.test.ts`: `joinQualities`, the `suggest` search, `auditSeams` (split with nothing removed → nothing; renamed clip ids → nothing; new mid-word edge → `hard`).
- `test/capabilities.test.ts` and `test/agent-skills.test.ts` pass.
- Call tools through `test/tool-caller.ts`; fake agent only, never a real CLI or API (repository rule).

---

## 8. Things that are decided (do not reopen without the owner)

1. **No new model.** Energy search is enough and gives the same result every run.
2. **No schema change, no `DOC_VERSION` bump.** The seam fade is engine behaviour; the envelope is cache.
3. **Cuts stay on the frame grid** for clips already on the timeline, like every video editor. Sub-frame edges are used only where the clip is new (`insertTranscribed`'s `in`).
4. **The model never gives the final cut time for speech.** It gives words (or a rough time range); code places the cut.
5. **Tools report, they do not change what was asked.** No automatic widening of a range, no refusal of `patch_project`. Round 2 (approved by the owner) makes one exception: the **Summary and Highlights jobs** move each limit to a pause of the voice at most two words away, because their result is a proposal the person reviews before anything is cut (`snapRangeToPauses`, the model's own range kept as `asked`). `cut_script_ranges` and the other tools still only report (`suggest`).
6. **No interface text or switch** for any of this.
7. **Fallback is today's behaviour.** No envelope → same output as before.

## 9. Later, not in this plan

- Web Audio gain nodes in the preview for sample-accurate fades (5.4, step 2).
- A real crossfade (overlapping a few milliseconds of both sides) instead of fade out + fade in. It needs handles and changes clip timing.
- A "Polish cuts" action/tool that re-places the existing seams of a timeline (hand-made cuts, old projects) with `rippleTrim` from `src/core/edit.ts`.
- Better word times for the local engine (forced alignment), Silero VAD instead of WebRTC VAD.
- Envelope of the cleaned voice copy for clips with "Improve voice".
- Constant room tone under the joins.

## 10. Checklist

**L1**
- [x] `SEAM_FADE`, `seamIn`/`seamOut`, `continuousJoin`, `seamGainAt` in `src/core/timeline.ts`
- [x] `afade` in both audio chains of `src/render/plan.ts`, only at real clip edges
- [x] preview pools use the wider preview ramp
- [x] pure test + real render test with a sine
- [x] `docs/PROJECT-FORMAT.md`, `chriscut-audio` skill, `CLAUDE.md`

**L2**
- [x] `src/core/audio-envelope.ts` (pure) and `src/core/audio-envelope-node.ts`
- [x] `src/server/envelope.ts`: route, compute after transcription, `forget()`, `envelopeOf` test option
- [x] `CACHE_KINDS` line + label in four languages
- [x] `ScriptSource.envelope` filled on the server (awaited) and in the web
- [x] `src/core/cut-refine.ts`: `refineEdge`, `edgeLimits`
- [x] wired into `selectionRuns`/`deleteTokens`, `restoreTokens`, `insertTranscribed`, `keepOnly`
- [x] every existing test passes unchanged; new tests of 6.4

**L3**
- [x] `joinQualities` + `=` in `get_script` and the Text AI prompts
- [x] `seams` / `rough` / `suggest` in the cut tools' answers
- [x] `cut_time_ranges` (tool, labels, capabilities catalog, ACP)
- [x] `auditSeams` in `patch_project` / `update_project`
- [x] system prompt line, four skills, Appendix B, `CLAUDE.md`
- [x] tests of 7.6

**Always**
- [x] `npm run typecheck`, `npm test` (Linux: `xvfb-run -a npm test`)
- [x] no Node import in `audio-envelope.ts` and `cut-refine.ts`
- [x] Windows and Mac: paths with Node's `path`, nothing but numbers in the filter graph

## 11. As built (differences from the order above)

- `audioGainAt(c, t, seam?)` takes the seam length as an optional third argument (the preview passes `PREVIEW_SEAM_FADE`); `clipSoundGainAt` passes it on. No `withSeam` helper.
- The clip grid is `clipGrid(c, fps)` = `{ origin: c.in − c.start × speed, step: speed / fps }`, so a refined time lands exactly on the frame `cutSource` snaps to even when a clip does not start on a whole frame.
- `edgeLimits(side, wanted, kept?, removed?)` takes the two neighbouring words as spans; `refineRange` / `refineByWords` refine both edges of a removed range (the second finds the words by time, for passages and `cut_time_ranges`). When the two refined edges cross, both fall back to the wanted times.
- Moving words (`moveTokens`) and copying (`copyTokens`) still cut on word times: the pasted piece must match what was cut.
- The Passages job (`text-ai.ts`) reads the transcript, not the script, so it gets no `=` marks; Summary and Highlights do (they read `scriptForModel`), with one prompt line each.
- `cut_time_ranges` moves each end by at most 0.15 s × the clip's speed (source seconds), and also refuses ranges outside the clip or overlapping.
- The envelope is switched off in tests (`CHRISCUT_ENVELOPE=off`) unless the server is given `envelopeOf`; the Text screen gets it with `withEnvelope` (`web/src/api.ts`), keeping the one it had when a transcript is fetched again.
- `apply_transcript_cuts` answers `seams` (and `rough` with clip, side and time) from `auditSeams`, since its clips are new.

Round 2 (`docs/PLAN-AUDIO-CUTS-2.md`) changed some of the above: `refineRange`, `restoreTokens`, `insertTranscribed`, `cut_time_ranges` and `joinQualities` now place each edge with `placeEdge` (`refineEdge` + `edgeLimits` stay only for a mix envelope too flat to show pauses); the `=` mark is joined by `‖` and `|` (pauses of the voice), and `suggest` looks for joins with a pause of 60 ms or more.
