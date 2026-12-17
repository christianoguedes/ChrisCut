# Auto reframe: follow who speaks (the clip is cut), and change the person of a piece

A build plan written for agents that follow instructions literally. It says **what** to build, **in which file**, **with which names and numbers**, and **how to know it is done**. When this plan and your own idea differ, the plan wins. When the plan is silent, copy how the existing code does the closest thing and write it in your hand-off note.

Starting point: the branch `claude/assistant-auto-reframe` (it adds `src/server/reframe-chat.ts`, `reviewTrack` and `ReframeTrack.crowded`). Every package starts from a branch that contains it.

Read first, in this order: `CLAUDE.md` (the "Auto reframe" bullet and the general rules), the "Auto reframe" section of `docs/ARCHITECTURE.md`, the `### reframe` section of `docs/PROJECT-FORMAT.md`, the screens in `docs/speaker-reframe/README.md`, then this file to the end.

---

## 1. What the person gets

The screens are drawn in `docs/speaker-reframe/` (pictures `r1` … `r9`, index in its `README.md`). They are the reference for layout and texts.

**The one rule of the whole feature: one clip follows one person.** To frame different people, the clip is cut, and each piece follows its own person. The app never switches person inside a clip.

1. **Follow: One person / Who speaks** in the auto reframe window (`r2`, `r3`). "One person" is today's flow. The window carries one hint under the controls that says the rule above.
2. **Who speaks** analyses the clip, **cuts it at every change of speaker** and gives each piece the person who speaks in it (`r4`, `r5`). All of it is one undo. Each piece is an ordinary reframed clip: the person can move it, delete it, trim it, change its person.
3. **Change of person: Cut / Smooth** (only for "Who speaks"). Cut: the piece starts already on its person. Smooth: the camera glides from the previous piece's person to this one in 0.5 s, **only when both pieces come from the same shot of the same file, one right after the other** (so everything the camera passes over is really there). Otherwise it is a cut.
4. **Doubt goes to the assistant, in the conversation that is open** (`r6`, `r6b`). When the mouth reading is not clear for a piece, the piece is made anyway with the best guess and a "?" mark, and the app sends one message to the current conversation of the assistant asking it to look and decide. The chat shows that a check of who speaks is running. The assistant looks at frames, fixes or confirms each piece, and says what it did.
5. **Changing the person of a piece** (`r7`, `r8`, `r9`): select the piece on the timeline → context menu "Auto reframe…" (or the target button of the inspector) → the same window, on that piece, with the full frame and every person boxed, the current one marked → click another person in the picture → applied at once (no new analysis), one undo.
6. On the timeline every reframed piece shows a small coloured dot of its person; an unsure piece shows "?" instead.

### What stays as it is

- "One person" on a clip, the inspector's smoothness and framing, the YOLOX model, ordinary keyframes as the only output (`fit: "cover"`, `scale`, `x`/`y`), preview and render untouched.
- The assistant's tools `reframe_people` and `auto_reframe` keep their current parameters; they gain new ones (3.13).

### Not in this plan (do not build)

- No timeline In/Out marks, no "stretch" inside a clip, no list of overrides inside `clip.reframe`, no switch of person inside one clip.
- No recognition of who a person is (names, faces across files). A person is "the one in this box at this time".
- No audio-based speaker identification of our own. Speaker ids come from the online transcript when there is one.
- No merging of pieces back. Undo does that.

---

## 2. What was measured (the reasons behind the numbers)

A prototype (`docs/speaker-reframe/proto.py`, `f0.py`, `evalp.py`) ran on 4 minutes of a real 1280×720 recording of two people sitting side by side in one shot, faces about 100 px tall. The truth was the voice's pitch (a man and a woman).

| Measure | Result |
|---|---|
| Face found, per person | 94% and 95% of the frames |
| Right speaker, 2 s windows | 128 of 130 (98%) |
| Right speaker, 1 s windows | 261 of 273 (96%) |
| Right speaker, 0.5 s windows | 514 of 558 (92%) |
| Right speaker, per turn of 1 s or more | 35 of 37 (95%) |
| Cost of the mouth reading (CPU, 4 cores) | 18.5 ms per face per frame: 0.44 s per second of video for two people at 12 frames a second |

What this fixes in the design (do not change these without a new measurement):

- The signal is **how much the mouth opening changes from one frame to the next** (mean absolute difference), not how open the mouth is. The standard deviation of the opening scored 76% per turn; the frame-to-frame change scored 95%.
- Frames were read at **12 per second** and at the source's size (longest side 1280). 10 per second and smaller frames were not tested.
- Short windows are less reliable: decisions are taken on spans of about 2 s and a piece is never shorter than **1.5 s**.
- One video only (large faces, good light, mostly frontal). Small faces, profiles and covered mouths were not tested: when the reading is weak the code says "unsure", it never pretends.

**Not measured** (first values, to be checked in package P10 against that video and written back here): `MOUTH_FLOOR`, `MOUTH_WIN_RATIO`, `SPEAKER_VOTE`, `LEAD_S`, the cut-time rule of 3.7 and the share of pieces that end up unsure.

**Status after P10 (built, still not measured):** the feature was built and is covered by tests with fake detectors, fake mouth readers and fake model servers, but the session that built it had neither the real models nor the two-person recording, so none of the numbers above has been checked on real footage yet. Whoever first runs "Who speaks" on that recording with the real models writes the measured values here and changes a constant only with the reason next to it.

The model files were checked against Google's official `face_landmarker.task` (repository `litert-community/MediaPipe-FaceLandmarker`, commit `cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1`) with the LiteRT interpreter on 40 face crops of that video: landmarks differ by at most 0.0014 px (of 256), the face detector's regressors by at most 0.0002.

---

## 3. Technical design

### 3.1 The pipeline, end to end

```
window: Follow = Who speaks, Change of person = Cut | Smooth          (web)
  └─ POST /api/reframe/:clipId  { follow: "speaker", transition, smoothness, framing }
       job "reframe" on the server:
       1. speech spans of the clip's source range                      (3.5: online, offline or no transcript)
       2. frames at 12 per second: people (YOLOX) on every frame,
          mouths (face model) only on frames inside speech             (3.3, 3.4)
       3. track v2 written to .chris-cache/reframe                     (3.2)
       4. speakerTurns(track, spans)      → who speaks when, sure or not   (3.6, pure)
       5. speakerPieces(turns, clip, …)   → where to cut, in source time   (3.7, pure)
       6. applySpeakerReframe(project, …) → splitClip at each cut + applyReframe on each piece,
          ONE updateProject (one undo)                                 (3.8, pure)
       7. job result: { pieces: [clip ids], unsure: [clip ids] }
  └─ web, when the job is done and `unsure` is not empty and the assistant can take a message:
       chat.sendMessage(…, { speakerCheck: { clips: unsure } })        (3.12)
          server writes a <speaker-check> block; the assistant calls reframe_people / auto_reframe
          on each piece; each call clears the piece's `unsure`
```

Changing the person of a piece never runs this pipeline: the cached track holds every person, so the browser recomputes that piece's keyframes (3.11).

### 3.2 The cached track, version 2 (`src/core/reframe.ts`)

Today the track stores only the followed person (`samples`) and its cache tag includes the target. Version 2 stores **what was detected on every frame**, so any person can be chosen later without a new analysis.

```ts
export const REFRAME_TRACK_VERSION = 2;

export interface ReframeFrame {
  /** Source seconds. */
  t: number;
  /** One per person: [x1, y1, x2, y2, score, mouth]. Fractions of the frame. `mouth` = opening ÷ face height, or -1 (not read / no face). */
  boxes: number[][];
}

export interface ReframeTrack {
  version: number;                       // 2
  source: { width: number; height: number };
  range: { start: number; end: number }; // source seconds
  fps: number;                           // analysed frames per second (10, or 12 with mouths)
  frames: ReframeFrame[];                // NEW: every analysed frame
  cuts: number[];                        // shot cuts, as today
  crowded?: number;                      // as today
  /** NEW: true when the mouths were read (frames inside speech carry a real `mouth`). */
  mouth?: boolean;
  /** NEW, with `mouth`: the speech the mouths were read in (source seconds), as given to the analysis. */
  speech?: ReframeSpeech[];
}

/** A span of speech. `speaker`: the transcript's speaker id, when the transcript has one. `text`: the words said, for the assistant. */
export interface ReframeSpeech { start: number; end: number; speaker?: string; text?: string }
```

- `samples`, `target`, `targetFound` leave the track. The followed person is computed when needed: `followSubject(track.frames, track.cuts, target)` already exists and is pure. `reframeClip` and `reviewTrack` call it with the clip's `reframe.target`. `reviewTrack(track, range, target?)` gains the target parameter and returns `targetFound` from the `FollowResult`.
- `readReframeTrack` (in `reframe-analyze.ts`) rejects any other `version` (the file is ignored and a new analysis is made). Clips reframed before keep their keyframes; they are analysed again only when the person asks for something that needs the track.
- A v2 file is bigger (about 60 numbers per second of video for two people). Round `t` to 3 decimals and box numbers to 4 before writing.

### 3.3 Reading the frames (`src/core/reframe-analyze.ts`, Node only)

`analyzeClip(projectDir, info, range, opts)`: the `target` parameter is removed. New option:

```ts
export interface AnalyzeOptions extends ReframeDetectOptions {
  onProgress?: (fraction: number) => void;
  /** Read the mouths: the reader and the speech to read them in. */
  mouth?: { reader: MouthReader; speech: ReframeSpeech[] };
}
export const MOUTH_FPS = 12;
export const MOUTH_SIZE = 1280;
export const MOUTH_PAD_S = 0.3;
```

- `reframeTagFor(info, { mouth: boolean })`: hashes the file's content key, `REFRAME_MODEL_VERSION`, `REFRAME_TRACK_VERSION` and, when `mouth`, the text `mouth-1`. **No target in the tag.**
- `findReframeTrack(projectDir, info, need, { mouth })`: looks for the mouth tag first, then (only when `mouth` is false) the plain tag. A track with mouths serves a clip that does not need them. It already accepts a track whose range covers `need`: that is what lets the pieces of a cut clip reuse the track of the whole clip. Keep that.
- Without `mouth`: exactly today's decoding (`analysisFps`, `analysisSize`); every box gets `-1` as its sixth number.
- With `mouth`: frames at `MOUTH_FPS` (or the source's rate when lower) and at the source's size limited to a longest side of `MOUTH_SIZE` (even numbers). The person detector gets that frame reduced by area averaging to `analysisSize` in JavaScript (write `shrinkRgb(rgb, w, h, toW, toH)`); the histogram for shot cuts uses the reduced frame.
- With `mouth`, after the detector on a frame whose time is inside a speech span widened by `MOUTH_PAD_S` on each side: call `reader.read` with the boxes that have `score >= 0.5` and a height of at least 0.2 of the frame, at most the 4 tallest; write each result as the sixth number of its box (`-1` for null and for boxes not read). **Frames outside speech are not read**: this is what keeps the cost near 0.44 s per second of speech instead of per second of video.
- Progress: the fraction of frames done, as today.

### 3.4 The face model and the mouth reader

**Model** (`src/server/face-model.ts`). Two ONNX files of Google's MediaPipe Face Landmarker (Apache-2.0), from the public Hugging Face repository `t9749/mediapipe-face-landmarker-onnx` pinned at commit `5c3cc92b90fee044d05504404ed52983b3fd8eab`:

| File | Bytes | SHA-256 |
|---|---|---|
| `face_detector.onnx` | 418475 | `c0a93c2f5bbe0fafeb24c0ae3443f9f941f0e3e9019e0ac69453a2e638cb3242` |
| `face_landmarks_detector.onnx` | 4921016 | `3cdfb2d9d9b3cfea1420e399e4a580b020083f91440ca68d3682bd0f2626a2e3` |

URL of each: `https://huggingface.co/t9749/mediapipe-face-landmarker-onnx/resolve/5c3cc92b90fee044d05504404ed52983b3fd8eab/<file>`. The repository's third file (`face_blendshapes.onnx`) is not used.

Copy `src/server/footage-model.ts` (a model made of several files, one download after the other): same class shape, same routes, same options for tests. Names: `FACE_MODEL_FILES`, `FaceModel`, `faceModelFor`, `faceModelDir` = `<settings folder>/face`, `registerFaceModelRoutes` on `/api/settings/face-model` (`GET`, `POST …/download`, `DELETE …/download`, `DELETE`), status type `FaceModelStatus` in `src/server/types.ts`, override `CHRIS_FACE` = a folder with the two files, server option `faceModel?: Partial<FaceModelOptions>`. `ready` is true when both files are there. The header comment of the file states the source, the commit, and the check against Google's file from section 2. First-run setup: the existing setting `downloadReframeModel` also starts this download (same checkbox, no new setting). `CHRISCUT_MODEL_DOWNLOADS=off` must stop it in tests exactly as it stops the others.

**Reader** (`src/core/reframe-face.ts`, Node only).

```ts
/** Reads the mouth opening of the people of one frame. Keeps what it needs between frames of one analysis. */
export interface MouthReader {
  /** `boxes`: person boxes in fractions of the frame. Returns one value per box: opening ÷ face height, or null (no face). */
  read(rgb: Uint8Array, width: number, height: number, boxes: readonly number[][]): Promise<(number | null)[]>;
}
export type MouthReaderFactory = (models: { detector: string; landmarks: string }, opts: { gpu?: boolean }) => MouthReader;
export const faceMouthReader: MouthReaderFactory;
```

`faceMouthReader` does exactly what `docs/speaker-reframe/proto.py` does (read that file; it is short). All numbers below are from it:

1. Load both files with `onnxruntime-node` like `yoloxDetector` does (lazy import, execution providers from the same `providers(gpu)` helper: export it from `reframe-analyze.ts`; one session per file and choice).
2. Keep a list of face regions (`{ cx, cy, side }` in pixels) from the previous call. For each person box (pixels: `x1, y1, x2, y2`):
   - Reuse a kept region whose `cx` is between `x1 - 20` and `x2 + 20` and that no other box took.
   - No region: **face detector**. `side = 0.8 × (x2 - x1)`; a square crop of that side centred at `((x1 + x2) / 2, y1 + 0.42 × side)`, resized to 128×128 (nearest pixel, black outside the frame), values `rgb / 127.5 - 1`, shape `[1, 128, 128, 3]`, input name `input`. Outputs `regressors` `[1, 896, 16]` and `classificators` `[1, 896, 1]`. Anchors, in this order: a 16×16 grid with 2 anchors per cell, then an 8×8 grid with 6 per cell, each at `((x + 0.5) / g, (y + 0.5) / g)`, rows first. Take the anchor with the highest `sigmoid(classificators)`; below 0.5: no face (return null for this person). Face centre in the crop (0–1): `regressors[0..1] / 128 + anchor`; size `regressors[2..3] / 128`. Region: that centre in frame pixels, `side = 1.6 × max(w, h) × crop side`.
   - **Landmarks**: a square crop of the region resized to 256×256 (nearest, black outside), values `rgb / 255`, shape `[1, 256, 256, 3]`, the model's only input (read its name from the session: `input_12`). First output: 478 points × (x, y, z) in crop pixels (0–256); second output: presence logit. `sigmoid(presence) < 0.5`: forget the region, return null.
   - **Opening** = distance between points 13 and 14 (inner lips) ÷ distance between points 10 and 152 (forehead to chin), in frame pixels.
   - Next region for this person: the centre of the points' bounding box, `side = 1.5 ×` its longer side.
3. Return the values in the order of `boxes`.

### 3.5 Where the speech comes from: online, offline, or no transcript

The mouth alone cannot say *when* someone speaks (people smile, chew, nod). The speech spans say when; the mouths say who. The quality of the spans depends on what the file has. `ReframeHost.speech(assetId, info, range)` (wired in `server.ts`) returns `ReframeSpeech[]` clipped to `range`, built by the pure functions below (new file `src/core/reframe-speaker.ts`, no Node imports):

```ts
export const SPAN_MAX_S = 2;       // a span is at most this long
export const SPAN_GAP_S = 0.35;    // a silence this long between two words ends a span
export const SPAN_MIN_S = 0.3;     // shorter spans are joined to a neighbour of the same speaker, else dropped

export function speechFromWords(words: readonly TranscriptWord[], range: { start: number; end: number }): ReframeSpeech[];
export function speechFromSpans(spans: readonly [number, number][], range: { start: number; end: number }): ReframeSpeech[];
```

| The file has | What the spans carry | How the speaker of a span is decided (3.6) |
|---|---|---|
| **Online transcript** (ElevenLabs; words have `speaker`) | exact word times, `speaker` id, `text` | The transcript already knows *that* the voice changed. The mouths only have to answer **which person on screen is each speaker id**: one vote per shot, over all the speech of that id. Very robust: minutes of evidence instead of 2 s. |
| **Offline transcript** (local Whisper; words have no `speaker`) | word times trimmed to the detected speech (`trimWordsToSpeech` already ran), `text`, no speaker | Nothing says the voice changed. Each span is decided **by its own mouths** (the 2 s measurement of section 2: 98%). |
| **No transcript** | voice detector spans (`speechOf(dir, assetId, info, { detect: true })` from `src/core/speech.ts`), no text, no speaker | Same as offline, per span. The app never transcribes by itself for this feature. |

`speechFromWords`, step by step:

1. Keep the words that have `start` and `end` and overlap `range`. Sort by `start`.
2. Walk the words. Start a new span when: there is no open span; or the word's `speaker` differs from the open span's (both defined); or `word.start - previous.end >= SPAN_GAP_S`; or `word.end - span.start > SPAN_MAX_S`.
3. A span's `start` is its first word's `start`, `end` its last word's `end`, `text` the words joined by a space, `speaker` the words' speaker (absent when the words have none).
4. Spans shorter than `SPAN_MIN_S`: join to the previous span when it has the same `speaker` (or both have none) and ends less than `SPAN_GAP_S` before; else to the next one under the same test; else drop.
5. Clip every span to `range`.

`speechFromSpans`: each `[start, end]` clipped to `range` and chopped into equal parts no longer than `SPAN_MAX_S`; parts shorter than `SPAN_MIN_S` dropped. No `speaker`, no `text`.

Why spans of at most 2 s without speaker ids: a turn can only be detected at a span border, so shorter spans place the change more precisely, but the reading is less reliable under 1 s (section 2). With speaker ids the border is the transcript's, exact to the word.

A known weakness of Whisper times: its words run back to back, and `trimWordsToSpeech` only pulls them back to the detected speech, so a word time can be off by 0.1–0.3 s. That is why the cut-time rule (3.7) never trusts a word border to the frame: it cuts in the pause when there is one.

### 3.6 Who speaks in each span (`src/core/reframe-speaker.ts`, pure)

```ts
export const MOUTH_MIN_SAMPLES = 4;   // differences needed to score a person in a span
export const MOUTH_FLOOR = 0.004;     // activity under this is "mouth still" (not measured: check in P10)
export const MOUTH_WIN_RATIO = 1.25;  // the winner's activity ÷ the runner-up's must be at least this
export const SPEAKER_VOTE = 0.7;      // share of a speaker id's voted seconds one person needs
export const SPEAKER_VOTE_MIN_S = 3;  // voted seconds a speaker id needs in a shot
export const STRONG_RATIO = 2;        // a span's own reading this clear may contradict the vote

/** One person of one shot: where they are on each analysed frame they were seen. */
export interface TrackedPerson { id: number; shot: number; frames: { t: number; box: number[] }[] }
export function trackPeople(frames: readonly ReframeFrame[], cuts: readonly number[]): TrackedPerson[];

export interface SpeakerTurn {
  start: number; end: number;        // source seconds (the span's)
  person: number;                    // TrackedPerson.id
  sure: boolean;
  /** Why not sure, for the assistant: "close" (two mouths move alike), "still" (no mouth moves), "hidden" (faces not read), "conflict" (the reading contradicts the transcript's speaker). */
  doubt?: "close" | "still" | "hidden" | "conflict";
  text?: string;
}
export function speakerTurns(track: ReframeTrack, speech: readonly ReframeSpeech[]): { turns: SpeakerTurn[]; readable: boolean };
```

**`trackPeople`**: `followSubject` already tracks boxes from frame to frame inside a shot (IoU + Hungarian). Move that tracking into `trackPeople` and make `followSubject` use it, without changing what `followSubject` returns (its tests must pass unchanged). A shot is the frames between two `cuts`. Ids are 0, 1, 2… in order of first appearance; a person is a new id in every shot (no recognition across shots). Drop people seen on fewer than 30% of their shot's frames (passers-by, false boxes).

**Activity of person P in span S**: take P's frames with `S.start - 0.1 <= t <= S.end + 0.1` whose box has `mouth >= 0`. For each two consecutive ones at most `2.5 / track.fps` seconds apart, take `|mouth₂ − mouth₁|`. Fewer than `MOUTH_MIN_SAMPLES` differences: the activity is `null` (not readable). Otherwise the activity is their mean.

**Reading of a span** (used by both paths), among the people of the span's shot (the shot that holds the span's middle):

| Situation | Result |
|---|---|
| The shot has one person | that person, `sure` |
| Every activity is `null` | the most prominent person (largest box area), not sure, `doubt: "hidden"` |
| Best activity `< MOUTH_FLOOR` | the best one (or the most prominent when equal), not sure, `doubt: "still"` |
| Best ÷ runner-up `>= MOUTH_WIN_RATIO` (a `null` runner-up counts as 0) | the best one, `sure`; keep the ratio |
| Otherwise | the best one, not sure, `doubt: "close"` |

**Path A, spans with `speaker`** (online transcript). For each shot and each speaker id in it:

1. Add up, per person, the seconds of the spans of that id in that shot whose reading is `sure` and points to that person.
2. When the total is at least `SPEAKER_VOTE_MIN_S` and one person has at least `SPEAKER_VOTE` of it: that id **is** that person in that shot. Every span of the id in the shot gets that person, `sure`. Exception: a span whose own reading is sure, points to another person, has a ratio of at least `STRONG_RATIO` and lasts at least 1.5 s keeps the voted person but is marked not sure, `doubt: "conflict"` (the transcript may have mixed up the voices there).
3. No winner (too little speech, or the votes are split): the spans of that id in that shot keep their own reading (as in path B).
4. Two ids voted to the same person: keep both (the transcript split one voice in two; harmless).

**Path B, spans without `speaker`** (offline transcript, or none): each span keeps its own reading.

**`readable`** is false when the shot(s) with two or more people hold at least 5 s of speech and more than half of those seconds are in spans with `doubt: "hidden"`. The server then does not cut anything (3.9).

A span that crosses a shot cut: split the span at the cut first (in `speakerTurns`, before reading), dropping parts shorter than `SPAN_MIN_S`.

### 3.7 From turns to pieces: where exactly the clip is cut (`src/core/reframe-speaker.ts`, pure)

```ts
export const MIN_PIECE_S = 1.5;   // no piece shorter than this (source seconds)
export const LEAD_S = 0.15;       // the cut comes this long before the new speaker's first word
export const TAIL_S = 0.1;        // …but never sooner than this after the previous speaker's last word
export const SMOOTH_S = 0.5;      // length of the smooth change of person
export const SMOOTH_LEAD_S = 0.25;// with "smooth", the cut comes this much earlier, so the camera arrives with the voice

export interface SpeakerPiece {
  start: number; end: number;      // source seconds; pieces cover the clip's range with no hole
  person: number;                  // TrackedPerson.id
  target: ReframeTarget;           // { t, box } of that person: the frame of theirs nearest to the piece's middle
  sure: boolean;
  doubt?: SpeakerTurn["doubt"];
  /** True when the piece starts on a shot cut (never a smooth change there). */
  onCut: boolean;
  text?: string;                   // what is said in the piece (for the assistant)
}
export function speakerPieces(track: ReframeTrack, turns: readonly SpeakerTurn[], range: { start: number; end: number }, opts: { transition: "cut" | "smooth" }): SpeakerPiece[];
```

Do it in this order:

1. **Runs.** Join consecutive turns of the same person in the same shot into one run (`start` of the first, `end` of the last; `sure` only when the sure turns hold at least 70% of the run's speech seconds; `doubt` = the doubt with most seconds; `text` joined).
2. **Short runs.** A run with less than `MIN_PIECE_S` from its start to the next run's start is removed (an "uh-huh", a laugh): its time goes to the run before it (or after it when it is the first). Repeat until none is short. Then join neighbours of the same person again.
3. **Boundaries.** Between run A (ending at `endA`, its last word) and the next run B of the same shot (starting at `startB`, its first word), with `gap = startB − endA`:

   | Case | Boundary `b` | Why |
   |---|---|---|
   | `gap >= LEAD_S + TAIL_S` (a pause) | `startB − LEAD_S`, but not before `endA + TAIL_S` | The viewer sees the new person just before they speak; the previous one finishes their word on screen. |
   | `0 < gap < LEAD_S + TAIL_S` | `endA + gap / 2` | No room for both margins: the middle of the pause. |
   | `gap <= 0` (they talk over each other) | `startB` | The new voice is what the viewer follows. |

   With `transition: "smooth"`, and only for a boundary inside one shot: `b = max(endA, b − SMOOTH_LEAD_S)`.
   Between two shots the boundary is the shot cut itself (from `track.cuts`), `onCut: true`.
4. **Shot cuts.** A shot cut inside the range always starts a new piece when the shot before or the shot after has two or more people. (A person is a new id in each shot, so the target must be given again.) Between two shots of one person each, no piece boundary: today's camera path already handles that cut.
5. **Silence** belongs to the piece before it; the silence before the first speech belongs to the first piece. A shot with people but no speech at all: one piece, the most prominent person, `sure`.
6. **Pieces.** The boundaries, plus `range.start` and `range.end`, give the pieces. Join neighbours with the same person that are not separated by a shot cut. Each piece's `target` is the frame of its person nearest to the piece's middle (`{ t, box: first four numbers }`).
7. A piece shorter than `MIN_PIECE_S` that step 4 created (short shots) stays: shot cuts are real.

Timeline time comes later (3.8): everything here is source seconds.

### 3.8 Applying it: cutting the clip (`src/core/reframe-speaker.ts`, pure)

```ts
export interface SpeakerApplied { project: Project; pieces: string[]; unsure: string[] }
export function applySpeakerReframe(
  project: Project, sources: Sources, clipId: string, track: ReframeTrack,
  pieces: readonly SpeakerPiece[], settings: { smoothness: number; framing: ReframeFraming; transition: "cut" | "smooth" },
): SpeakerApplied;
```

1. Source seconds → timeline seconds for this clip: `tl = clip.start + (src − clip.in) / speed`, with `speed = speedOf(clip, project.assets)` (the helper `splitClip` uses in `src/core/edit.ts`; export it if it is not).
2. For each piece boundary **from the last to the first** (so the left clip keeps its id and the earlier boundaries stay valid): `splitClip(project, sources, clipId, tl)`. `splitClip` snaps to the frame and refuses a cut on the clip's edge (`newId: null`): then that boundary is skipped and its piece is merged into the one before. Collect the ids: the first piece keeps `clipId`, the others are the `newId`s, in timeline order.
3. Every piece clip: delete `autoZoom` if it has it (the jump zoom of "Hide the cuts" would fight the reframe), then `applyReframe(project, pieceId, track, { target: piece.target, smoothness, framing, by: "speaker", ...(smooth ? { enter: "smooth" } : {}), ...(piece.sure ? {} : { unsure: true }) })`.
   - `smooth` is true only when `settings.transition === "smooth"`, the piece is not the first, and `piece.onCut` is false.
4. `splitClip` copies the clip, so a transition at the clip's start stays on the first piece and one at its end on the last; the cuts between pieces have no transition. Captions are not touched: no time moves.
5. Return the new project, the piece ids in order, and the ids whose piece is not sure.

The server applies the returned project with one `updateProject` (reason `reframe`): **one undo restores the uncut clip**.

**The smooth entry** (`reframe.enter: "smooth"`, done inside `reframeClip` in `src/core/reframe.ts`): the keyframes of a piece are computed as today from its own target. Then, when `enter === "smooth"` and `ReframeClipInfo.enterFrom` (new, optional: `{ x: number; y: number }`, the previous piece's last `x`/`y`) is given: every `x`/`y` key before `SMOOTH_S` (clip time) is removed; a key at time 0 with `enterFrom` and ease `ease` is added; a key at `SMOOTH_S` with the path's own value at `SMOOTH_S` is added. `applyReframe` fills `enterFrom` itself: it looks for the clip on the same track and asset that ends where this one starts (within one frame) and whose source `out` is this one's `in` (within one frame) and that has `reframe` with the same `framing`; its last `x`/`y` keyframe values are `enterFrom`. No such clip, or a piece shorter than `2 × SMOOTH_S`: no smooth entry (plain cut), `enter` is still stored. After `applyReframe` changes a piece, it re-applies the **next** contiguous piece when that one has `enter: "smooth"` (its `enterFrom` changed). One level only, no recursion.

### 3.9 Server (`src/server/reframe.ts`)

- `ReframeHost` gains: `faceModel(): { detector: string; landmarks: string } | null`, `mouthReader?: MouthReaderFactory` (tests), `speech(assetId: string, info: MediaInfo, range: ReframeRange): Promise<ReframeSpeech[]>`.
- `speech` is wired in `server.ts`: the asset's cached transcript when there is one (the same read the script uses; `speechFromWords`), else the voice detector (`speechOf(dir, assetId, info, { detect: true })` → `speechFromSpans`), else an empty list.
- `POST /api/reframe/:clipId` body gains `follow?: "person" | "speaker"` (default `"person"`) and `transition?: "cut" | "smooth"` (default `"cut"`). They are **request options, not stored settings**: `settingsOf` does not put them in `clip.reframe`.
- `start(clipId, body)` with `follow: "speaker"`:
  1. The face model must be there: otherwise `throw new ReframeError(409, t("reframe.faceModelMissing"), "face-model-missing")`.
  2. Inside the job: `speech = await host.speech(…)`; no speech at all → fail the job with `t("reframe.noSpeech")`.
  3. Track: `findReframeTrack(…, { mouth: true })`, else `analyzeClip(…, { mouth: { reader, speech } })`.
  4. `{ turns, readable } = speakerTurns(track, track.speech)`. Not `readable` → fail the job with `t("reframe.facesUnreadable")` and change nothing.
  5. `pieces = speakerPieces(track, turns, range, { transition })`; `applied = applySpeakerReframe(lp.project, sources, clipId, track, pieces, settings)`; `updateProject(applied.project)`.
  6. Job result and the `reframe` server event carry `{ pieces: applied.pieces, unsure: applied.unsure }`. The snapshot state of every piece is `ready`.
- `all: true` with `follow: "speaker"`: each clip of the group runs the steps above; one `updateProject` at the end with all of them.
- `sync()` and `trackOf()`: use the new `findReframeTrack`.
- A change that sets a target on a clip through the existing routes or tools (`POST /api/reframe/:clipId` with `target`, the browser's `applyReframe`) always removes `unsure` and `by` from that clip's `reframe` (a person or the assistant decided).
- `POST /api/reframe/:clipId/detect` and `/frame`: unchanged.
- Server option `reframeMouth?: MouthReaderFactory` next to `reframeDetector` (tests: a scripted reader; the model files must still exist as fake files).

### 3.10 Project format (`clip.reframe`, `src/schema/project.ts`)

Three optional fields, no defaults (a file without them means exactly what it means today):

```ts
/** Who chose `target`: absent = the person (or the assistant) picked it; "speaker" = "Who speaks" picked it. */
by: z.enum(["speaker"]).optional(),
/** How this clip's camera starts: "smooth" = it glides from the previous contiguous piece's framing. Absent = it starts on its person. */
enter: z.enum(["smooth"]).optional(),
/** The automatic choice of `target` was not clear and nobody checked it yet. */
unsure: z.literal(true).optional(),
```

- `DOC_VERSION`: run `npm run check:doc-version -- --base v0.5.0`. If the current `DOC_VERSION` is not in that release, put these fields in the same version (update its fingerprint in `schema/doc-versions.json` and its line in `docs/PROJECT-FORMAT.md`); otherwise bump the last number. Then `npm run dev -- schema --out schema/project.schema.json`.
- `docs/PROJECT-FORMAT.md` `### reframe`: the three fields, and the sentence "One clip follows one person; 'Who speaks' cuts the clip".
- `src/core/capabilities.ts`: the three fields in the `reframe` entry.

### 3.11 The window, the timeline, the inspector (web)

**Window** (`web/src/ui/reframe-dialog.ts`, pictures `r2`, `r3`, `r3b`, `r8`):

- New first row of `.rf-controls`: label `reframe.follow`, a two-option segment `reframe.followPerson` / `reframe.followSpeaker` (the existing `seg` helper of that file). Default: "One person".
- Second row, shown only with "Who speaks": label `reframe.transition`, segment `reframe.transCut` / `reframe.transSmooth` (default Cut; tooltip `reframe.transTip`).
- With "Who speaks": the boxes are shown but not clickable (class `dim`), `.rf-ask` reads `reframe.askSpeaker`, the primary button is enabled without a target, the mini preview shows the frame's centre. The request sends `follow: "speaker"` and `transition`, and no `target`.
- One hint under the controls (`.rf-hint`, an ⓘ icon + one sentence; this is the one fixed line of text the owner asked for): `reframe.hintPerson` with "One person", `reframe.hintSpeaker` with "Who speaks".
- "Who speaks" without the face model: the same overlay card the YOLOX model uses (`.rf-model`), with `reframe.faceModelAsk` and a download button on `/api/settings/face-model/download`; the primary button is disabled until `ready`.
- **Opened on a clip that already has `reframe`** (changing the person, `r8`): the same full frame with every person boxed and clickable, as in the first choice. The frame shown is the one at `reframe.target.t`; the box of the current person carries the tag `reframe.current` next to its number (find it with `followSubject` on the cached track at that time; no track: no tag); the Follow row shows only the chosen person's chip (no "Who speaks", no hint, no scope); the primary button reads `reframe.followThis`. Confirming calls the same path the inspector uses when smoothness changes: `applyReframe(project, clipId, track, { ...clip.reframe, target })` in the browser, one `store.apply`. `by` and `unsure` are removed. No track in the cache (cleaned): fall back to `POST /api/reframe/:clipId` with the target (a normal analysis).
- When the job of "Who speaks" ends, select the first piece.

**Timeline** (`web/src/ui/timeline.ts`, `r5`):

- A clip with `reframe.target` shows a dot before its name (class `tl-rf-who`): colour = `PERSON_COLOURS[i % 6]`, where `i` is the index of the target's horizontal centre among the distinct targets of the reframed clips of the same asset on the timeline, sorted left to right (two targets are the same person when their centres differ by less than 0.08). A pure helper `reframeWho(project): Map<clipId, number>` in `src/core/reframe.ts`. Tooltip: `reframe.whoTip` ("Person {n}").
- `reframe.unsure`: a "?" badge instead of the dot (class `tl-rf-unsure`, tooltip `reframe.unsureTip`); a click opens the window on that piece. While the assistant's check runs on it (3.12): the small spinner the analysing state uses.
- The context menu entry stays "Auto reframe…" for every clip that can be reframed (it already is).

**Inspector** (`web/src/ui/inspector.ts`): the Follow chip shows the person's dot and `reframe.who`; with `by: "speaker"` the tooltip adds `reframe.bySpeakerTip`; with `unsure` the section's `stateBadge` is the warning with `reframe.unsureTip`. The target button opens the window on the clip (it already does).

**Settings** (`web/src/ui/reframe-model-panel.ts`): one more line for the face model, same pattern.

### 3.12 Doubt: the assistant decides, in the current conversation

Pattern to copy end to end: the `autoEdit` option of a chat message (`web/src/ui/chat.ts` `sendMessage(text, { autoEdit })` → `api.chatSend` → `ChatHost.autoEdit` in `src/server/chat.ts` writes the `<auto-edit>` block; the person's bubble shows the options as tags through `autoEditMark`). Read those four places first.

**Web** (`web/src/ui/reframe-check.ts`, new; called from where the dialog waits for the job):

1. When the job ends with `unsure.length > 0`: if the assistant can take a message now (an assistant is signed in and no turn is running: use the same checks the auto edit button uses) → `chat.sendMessage(t("reframe.checkAsk"), { speakerCheck: { clips: unsure.slice(0, SPEAKER_CHECK_MAX) } })`, in **the conversation that is open** (do not start a new one), and open the assistant panel if it is closed.
2. Otherwise nothing is sent: the "?" marks stay and a toast says `reframe.unsureToast` ("{n} pieces to check", action: select the first).
3. `SPEAKER_CHECK_MAX = 12` (in `src/core/reframe-speaker.ts`). Pieces over the limit keep their "?".
4. `sendMessage` gains `speakerCheck?: { clips: string[] }` next to `autoEdit`; `api.chatSend` passes it; the bubble shows the tag `reframe.checkTag` ("Who speaks · {n}") through the same tag rendering.
5. While that turn runs, the pieces in `speakerCheck.clips` that still have `unsure` show the spinner (3.11). This is the notice on the timeline; the notice in the chat is the bubble with its tag and the tool lines `reframe.toolPeople` / `reframe.toolStart` that already exist.

**Server** (`src/server/chat.ts` + `src/server/reframe-chat.ts`):

- The message route validates `speakerCheck` (zod: `clips` = 1 to 12 existing clip ids that have `reframe`).
- `ChatHost.speakerCheck?(o: { clips: string[] }): Promise<string>` returns the block, written next to `<editor>` like `<auto-edit>` (Claude and ACP alike). `reframe-chat.ts` builds it (pure builder `speakerCheckBlock` in `src/core/reframe-speaker.ts`, so it is tested without a server):

```
<speaker-check>
The editor cut a clip so each piece frames the person who speaks. For the pieces below the mouth reading was not clear. Decide who speaks in each one.
For each piece: call reframe_people({ clip, spread: 4 }) and look at the frames (who has the mouth open and moving, who gestures, who the others look at; the words said are given). Then call auto_reframe({ clip, target }) with the `target` of the person who speaks: it is instant and it marks the piece as checked. Call it also when the current person is right (same target).
When two people speak in one piece and each for more than about 2 seconds, say so instead of choosing: the person can cut the piece.
Do not change anything else in the project. At the end say in one or two sentences what you changed.
- clip "v3_2" · timeline 35.20–44.90 s · now follows the person on the right · doubt: close (both mouths move) · said: "no, wait, let me finish"
- …
</speaker-check>
```

  Each line: clip id, timeline range (2 decimals), the side of the current target (`left` / `centre` / `right` by its horizontal centre: under 0.4, 0.4–0.6, over 0.6), the doubt in words (`close`: "both mouths move"; `still`: "no mouth moves"; `hidden`: "the faces could not be read"; `conflict`: "the transcript's speaker and the mouths disagree"), and the text of the piece when there is one (cut to 200 characters). The doubt and the text are not in the project: the server keeps the last run's `SpeakerPiece[]` per piece clip id in memory (`Reframes.pieceInfo(clipId)`); absent (the app restarted): the line leaves them out.

- `reframe_people` gains `spread?: number` (2 to 6): instead of one time, that many frames evenly spaced inside the clip (never the first or last 0.2 s), in one picture side by side, each with its numbered boxes; the JSON lists `people` per frame. With the track cached, each person's entry also carries `mouth` (their activity over the 1 s around that frame, 3 decimals) so the model can weigh it.
- `auto_reframe({ clip, target })` on a clip whose track is cached: no job; the keyframes are recomputed and saved at once (`applyReframe` + `updateProject`), `unsure`/`by` removed; the answer is the usual review. This is also what makes the assistant's fix instant.
- An assistant that started "Who speaks" itself (3.13) gets the unsure pieces in the tool's answer and resolves them in the same turn: the web sends no message for a job the assistant started (the job carries `by: "assistant"`).

**Privacy**: frames of the video go to the AI provider, as they already do for `reframe_people`, `screenshot` and the visual log; `assets/terms/terms.txt` already says so. No change to the terms.

### 3.13 The assistant's tools, the skill, the catalog

- `auto_reframe` gains `follow?: "person" | "speaker"` and `transition?: "cut" | "smooth"`. With `"speaker"`: runs the job of 3.9 and answers `{ status, pieces: [{ clip, timeline, followed: side, sure, doubt?, said? }], next }` where `next` tells it to check the pieces with `sure: false` as in the block above, and to validate a few sure ones with `screenshot`. Face model missing: the English refusal `FACE_MODEL_MISSING` (like `MODEL_MISSING`), telling it to ask the person to download it in Settings.
- `assets/agent-skills/chriscut-auto-edit/SKILL.md`, section "Auto reframe": replace "split the clip where the speaker changes and reframe each part" by: with two or more people talking, call `auto_reframe` with `follow: "speaker"` (it cuts the clip by itself); check every piece marked not sure; the manual way (split, then `target` per part) only when the face model is missing.
- `src/core/capabilities.ts`: the new parameters in the note of the `reframe` entry; a `Requirement` for the face model with its check in `requirementState`.
- The description of both tools, the skill and the `CLAUDE.md` bullet say the same thing: keep the three in step.

### 3.14 Texts (`src/i18n/messages/reframe.ts`, four languages)

| Key | en-US | pt-BR |
|---|---|---|
| `reframe.follow` | Follow | Seguir |
| `reframe.followPerson` | One person | Uma pessoa |
| `reframe.followSpeaker` | Who speaks | Quem fala |
| `reframe.transition` | Change of person | Troca de pessoa |
| `reframe.transCut` | Cut | Corte |
| `reframe.transSmooth` | Smooth | Suave |
| `reframe.transTip` | Smooth: the camera glides to the next person when both are in the same shot | Suave: a câmera desliza até a próxima pessoa quando as duas estão no mesmo plano |
| `reframe.askSpeaker` | The camera goes to whoever is speaking | A câmera vai para quem estiver falando |
| `reframe.hintPerson` | Each piece of a clip follows one person. To frame different people, cut the clip and choose the person of each piece. | Cada pedaço do clipe segue uma pessoa. Para enquadrar pessoas diferentes, corte o clipe e escolha a pessoa de cada pedaço. |
| `reframe.hintSpeaker` | The clip is cut at every change of speaker, and each piece follows its person. You can change the person of a piece afterwards. | O clipe será cortado a cada troca de quem fala, e cada pedaço seguirá a sua pessoa. Dá para trocar a pessoa de um pedaço depois. |
| `reframe.current` | current | atual |
| `reframe.followThis` | Follow this person | Seguir esta pessoa |
| `reframe.who` | Person {n} | Pessoa {n} |
| `reframe.whoTip` | Follows person {n} | Segue a pessoa {n} |
| `reframe.bySpeakerTip` | Chosen by "Who speaks" | Escolhida por "Quem fala" |
| `reframe.unsureTip` | Not clear who speaks here. Click to choose. | Não ficou claro quem fala aqui. Clique para escolher. |
| `reframe.unsureToast` | {n} pieces to check | {n} pedaços para conferir |
| `reframe.checkAsk` | Check who speaks in the pieces marked with "?" | Confira quem fala nos pedaços marcados com "?" |
| `reframe.checkTag` | Who speaks · {n} | Quem fala · {n} |
| `reframe.faceModelAsk` | "Who speaks" needs the face model (5 MB) | "Quem fala" precisa do modelo de rosto (5 MB) |
| `reframe.faceModelMissing` | The face model is not downloaded | O modelo de rosto não foi baixado |
| `reframe.noSpeech` | No speech found in this clip | Nenhuma fala encontrada neste clipe |
| `reframe.facesUnreadable` | The faces are too small or hidden to tell who speaks. Use "One person". | Os rostos estão pequenos ou escondidos demais para saber quem fala. Use "Uma pessoa". |

Spanish and Chinese: translate the same sentences. `reframe.unsureToast` uses `tn()` (singular/plural). The Settings line of the face model copies the keys of the YOLOX line with `face` in the name.

---

## 4. Rules for every agent

1. Read the files named at the top, then your package, then every file your package owns, before writing anything.
2. **Change only the files your package owns.** If another file must change, stop and write it under "Needs from another package" in your hand-off note.
3. **Use the names, numbers and texts of this plan exactly.** Do not rename, do not tune a constant, do not add an option.
4. Pure code stays pure: `src/core/reframe.ts`, `src/core/reframe-math.ts`, `src/core/reframe-speaker.ts`, `src/schema/*`, `src/server/types.ts` import no Node module (add `reframe-speaker.ts` to the list in `CLAUDE.md`). `src/core/reframe-face.ts` and `src/core/reframe-analyze.ts` are Node only.
5. Paths with Node's `path`, never joined by hand.
6. Every text on screen through `t()` / `tn()`, four languages. No explanatory text on screen except the one hint of 3.11: tooltips (`data-tip`).
7. Tests never download or run a real model and never call a real assistant: fake detector (`reframeDetector`), fake mouth reader (`reframeMouth`), fake model server, fake agent, `test/tool-caller.ts`. Each test file uses `freshDir("<file name>")`. Wait for a state with `expect.poll`, never a fixed sleep.
8. Never make a failing test pass by weakening or deleting an assertion. An existing test that reads the old track shape (`samples`, `target`, `targetFound`) is rewritten to check the same fact through `followSubject`; say which ones in your hand-off note.
9. Before you say you are done, run and paste the results: `npm run typecheck`, `npx vitest run <your test files>`, and the files your package lists under "Must still pass" (interface tests on Linux: `xvfb-run -a npx vitest run <files>`).
10. Commits: clear English titles. No `npm version`, no tags, no pull request unless the owner asks.
11. Hand-off note with exactly these headings: *What I built* · *Files changed* · *Tests run and results* · *Decisions not in the plan* · *Needs from another package* · *Known gaps*.

---

## 5. Packages

```
Wave 0   P1 contracts (alone)
Wave 1   P2 track v2 and camera   P3 speech, turns, pieces   P4 face model   P5 mouth reader   (in parallel)
Wave 2   P6 analysis and server (alone)
Wave 3   P7 window   P8 timeline, inspector, settings   P9 assistant, chat check, skill        (in parallel)
Wave 4   P10 documentation, integration test, real-video check (alone)
Final    R reviewer
```

A wave starts when the one before is merged and `npm run typecheck` plus `xvfb-run -a npm test` pass on the result. Packages of one wave own different files.

### P1 — Contracts

Owns: `src/schema/project.ts`, `src/schema/doc-version.ts`, `schema/*`, `src/server/types.ts`, `src/i18n/messages/reframe.ts`, the type and constant declarations of `src/core/reframe.ts` (3.2) and a new `src/core/reframe-speaker.ts` with every exported type, constant and function signature of 3.5–3.8 and 3.12 (bodies `throw new Error("P3")`).

Do: the schema fields (3.10) with the version rule; the track types (keep `samples` etc. compiling by leaving the old fields optional and marked `@deprecated` until P2 removes their uses); `FaceModelStatus`; the job result type `{ pieces, unsure }`; every text of 3.14 in four languages.

Done when: `npm run typecheck`; `npx vitest run test/doc-version.test.ts test/capabilities.test.ts` (add the three fields to the catalog to make the second pass: the one file outside your list you may touch).

### P2 — Track v2 and camera

Owns: `src/core/reframe.ts` (bodies), `test/reframe-core.test.ts`.

Do: `frames` in the track; `reframeClip` and `reviewTrack` through `followSubject`; `trackPeople` extracted (declared in `reframe-speaker.ts` by P1: implement it in `reframe.ts` and re-export it from there; tell P3); `applyReframe` writes/removes `by`, `enter`, `unsure` (3.9 rule), fills `enterFrom`, re-applies the next smooth piece; the smooth entry in `reframeClip`; `reframeWho`.

Tests to add: same keyframes as before for a v2 track and a target (compare against values taken from the current code before you change it); choosing the other person of a two-person track gives a path centred on them; smooth entry: first key equals the previous piece's last, key at 0.5 s equals the path's value, no smooth when the previous clip is not contiguous in source; changing a piece's target re-applies the next smooth piece; `reframeWho` numbers people left to right.

Must still pass: `test/reframe-core.test.ts`.

### P3 — Speech, turns, pieces

Owns: `src/core/reframe-speaker.ts` (bodies), `test/reframe-speaker.test.ts` (new).

Do: 3.5, 3.6, 3.7, 3.8 and `speakerCheckBlock` (3.12), exactly. Until P2 lands use a local copy of `trackPeople` behind the same signature; delete it when merging.

Tests to add (build tracks by hand: two people at fixed boxes, `mouth` values written so one "moves" — alternating 0.02/0.06 — and the other is still at 0.03):

- `speechFromWords`: splits at a speaker change, at a 0.35 s gap, at 2 s; joins a 0.2 s span to its neighbour; clips to the range.
- `speechFromSpans`: a 5 s span becomes three parts.
- Reading: one person; clear winner; `close`; `still`; `hidden`.
- Path A: speaker id voted to a person makes an unreadable span of that id sure; split votes fall back to the reading; `conflict`.
- Path B: three spans A, B, A give three turns.
- `speakerPieces`: the three boundary cases with their exact times; smooth moves the boundary 0.25 s earlier and never before `endA`; a 0.8 s run is absorbed; silence belongs to the piece before; a shot cut with two people starts a piece with `onCut`; pieces cover the range with no hole and no overlap.
- `applySpeakerReframe`: a 20 s clip and three pieces give three clips whose `start`/`in`/length add up to the original, the first keeps the id, each has `reframe.target` of its piece and `by: "speaker"`, the unsure one has `unsure`; a clip at speed 2 cuts at the right timeline times; `autoZoom` removed; a boundary on the clip's edge is skipped.
- `speakerCheckBlock`: the line of a piece with every part, and without doubt/text.

### P4 — Face model

Owns: `src/server/face-model.ts`, `test/face-model.test.ts` (new). Do 3.4 "Model". Copy `test/footage-model.test.ts` (fake model server: download, pause at half, resume, checksum failure, remove, `CHRIS_FACE`).

### P5 — Mouth reader

Owns: `src/core/reframe-face.ts`, `test/reframe-face.test.ts` (new). Do 3.4 "Reader". Tests without the model: the anchor list has 896 entries in the stated order (first and last values asserted); the crop function (black outside the frame, nearest pixel); the opening from a hand-made list of 478 points; region reuse between two calls (with a fake session object injected through an optional third parameter of the factory). One block that runs the real model only when `CHRIS_FACE` is set (like the `CHRIS_YOLOX` one).

### P6 — Analysis and server

Owns: `src/core/reframe-analyze.ts`, `src/server/reframe.ts`, `src/server/server.ts` (only the reframe wiring, the face model routes and the `speech` host), `src/server/setup-server.ts` (only the download line), `test/reframe.test.ts`, `test/reframe-model.test.ts`.

Do: 3.3 and 3.9. Tests to add in `test/reframe.test.ts` (fake detector with LEFT and RIGHT people, scripted mouth reader, a transcript stored through the test helper the transcription tests use):

- "Who speaks" on a clip whose transcript has two speaker ids alternating every 4 s: the project ends with the pieces cut at the expected times, each following the right side; **one undo** (one `updateProject`; assert through the project's history or the number of `project` events) restores one clip.
- The same with a transcript without speaker ids, and with no transcript (voice detector faked through the host).
- The reader returns `null` for everybody: the job fails with `reframe.facesUnreadable` and the project is unchanged.
- A span where both mouths move: its piece has `unsure`, and the job result lists it.
- Face model missing: 409 `face-model-missing`.
- A second "One person" request on a piece uses the cached track (the detector is not called again).

Must still pass: `test/reframe.test.ts`, `test/reframe-chat.test.ts`, `test/reframe-model.test.ts`.

### P7 — The window

Owns: `web/src/ui/reframe-dialog.ts`, `web/src/styles/` (the dialog's rules), `test/reframe-ui.test.ts`. Do 3.11 "Window". Tests (Playwright, the fakes of P6): the Follow segment shows/hides the transition row and swaps the hint; "Who speaks" sends `follow`/`transition` and ends with several clips on the timeline; the face model card; opening on a reframed piece shows `current` on the right box and clicking the other person in the picture changes that clip's keyframes without a request to `/api/reframe/…` (assert no POST) and removes the "?".

### P8 — Timeline, inspector, settings

Owns: `web/src/ui/timeline.ts`, `web/src/ui/inspector.ts`, `web/src/ui/reframe-model-panel.ts`, their styles, `test/reframe-inspector.test.ts`. Do 3.11 "Timeline", "Inspector", "Settings". Tests: dots of two colours on pieces of two people; "?" on an unsure piece and a click opens the window; the inspector's badge; the face model line downloads from the fake server.

### P9 — Assistant, chat check, skill

Owns: `src/server/reframe-chat.ts`, `src/server/chat.ts` (only the `speakerCheck` option, next to `autoEdit`), `web/src/ui/chat.ts` (only `sendMessage`'s option and the tag), `web/src/ui/reframe-check.ts` (new), `web/src/api.ts` (only `chatSend`), `src/core/capabilities.ts`, `assets/agent-skills/chriscut-auto-edit/SKILL.md`, `test/reframe-chat.test.ts`, `test/agent-skills.test.ts`, `test/reframe-check-ui.test.ts` (new).

Do: 3.12 and 3.13. Tests: `reframe_people` with `spread: 4` returns four frames' people and one image; `auto_reframe` with a target on a cached clip answers without a job and clears `unsure`; `auto_reframe` with `follow: "speaker"` returns the pieces; a chat message with `speakerCheck` reaches the fake agent with the `<speaker-check>` block (both Claude's fake and the fake ACP agent); UI: after a "Who speaks" job with an unsure piece and the fake agent signed in, the open conversation gets one user bubble with the tag, the fake agent calls `auto_reframe`, the "?" disappears; with no assistant, no message and the toast.

### P10 — Documentation, integration, real video

Owns: `docs/*` (except this plan's sections 1–5), `CLAUDE.md`, `README.md`, `test/reframe-speaker-flow.test.ts` (new).

Do: `docs/ARCHITECTURE.md`, `docs/PROJECT-FORMAT.md`, `docs/guide/features.md`, the `CLAUDE.md` bullet (files, the one-clip-one-person rule, the fakes); one end-to-end test through the HTTP API (start → pieces → change one piece's person → render plan still uses `coveringPan` for every piece). Then, on a machine with the real models and a real two-person recording (never committed): run "Who speaks" in the app, and write into section 2 of this plan the numbers that were "not measured": share of unsure pieces, wrong pieces out of the total, whether the cuts land before the first word, the time the job took against the clip's length. If a constant must change, change it and say why there.

### R — Reviewer

Reads the whole diff against this plan. Checks, in this order: nothing switches person inside a clip; one undo for "Who speaks"; no In/Out marks anywhere; the pure files import no Node; every text in four languages; no test runs a real model or assistant; the hint is the only fixed sentence added to the screen; `docs/speaker-reframe/` pictures still describe what was built (else list the differences for the owner). Runs `npm run typecheck` and `xvfb-run -a npm test` and pastes the results.

---

## 6. Open points for the owner

1. **The check by the assistant starts by itself** when "Who speaks" leaves doubts and an assistant is signed in (frames of those pieces go to the AI provider, as with the visual log). If it should ask first, 3.12 step 1 becomes a toast with a "Check with the assistant" action.
2. **Smooth** only happens between pieces of the same shot. Between two cameras it is always a cut.
3. Whisper (offline) and no-transcript runs decide every 2 s span by the mouths alone, so they will leave more "?" than runs with the online transcript. How many more is one of the numbers P10 must measure.
4. The first values of `MOUTH_FLOOR`, `MOUTH_WIN_RATIO`, `SPEAKER_VOTE`, `LEAD_S` are reasoned, not measured.
