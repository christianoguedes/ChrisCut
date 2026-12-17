# Auto reframe: follow who speaks, and change the person in a stretch

A build plan written for agents that follow instructions literally. It says **what** to build, **in which file**, **with which names and numbers**, and **how to know it is done**. When this plan and your own idea differ, the plan wins. When the plan is silent, copy how the existing code does the closest thing and write it in your hand-off note.

Starting point: the branch `claude/assistant-auto-reframe` (it adds `src/server/reframe-chat.ts`, `reviewTrack` and `ReframeTrack.crowded`). Every package starts from a branch that contains it.

Read first, in this order: `CLAUDE.md` (the "Auto reframe" bullet and the general rules), the "Auto reframe" section of `docs/ARCHITECTURE.md`, the `### reframe` section of `docs/PROJECT-FORMAT.md`, then this file to the end.

---

## 1. What the person gets

Three things, all in the existing Auto reframe feature.

1. **"Who speaks"** (a new choice in the Auto reframe window, next to clicking a person). Nobody is selected: the camera goes to whoever is speaking and changes person when the speaker changes.
2. **How the camera changes person**: `cut` (it jumps, the default) or `smooth` (it glides to the other person in half a second). It applies to every change of person inside a shot. A real shot cut of the footage always jumps, as today.
3. **"Change person here"**: the person marks a stretch on the timeline (the I and O marks), right-clicks the reframed clip, chooses **Change person here…**, the same window opens on that stretch with the numbered people, and they pick another one. Only that stretch changes. It is instant (no new analysis) and one undo step. Without marks, the stretch is the piece under the playhead where the camera stays on one person.

The assistant gets the same three things through its tools.

### What stays as it is

- The result is still **ordinary keyframes on the clip** (`transform.fit: "cover"`, `transform.scale`, `keyframes.x`/`y`). Preview and render need no change. Do not touch `src/render` or `web/src/engine`.
- `clip.reframe` still only records the settings that made the keyframes.
- Everything runs on the person's computer. Nothing is sent anywhere.

### Not in this plan (do not build)

Split screen for two people, automatic zoom out to hold two people, naming the speakers, a speaker diarization model, face recognition (knowing that a person is the same one after a shot cut), any change to the render or the preview engine.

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
- Short windows are less reliable, so a person is held for at least **1.5 s**.
- One video only (large faces, good light, mostly frontal). Small faces, profiles and covered mouths were not tested: the code must fall back to "stay where you are", never guess.

The model files were checked against Google's official `face_landmarker.task` (repository `litert-community/MediaPipe-FaceLandmarker`, commit `cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1`) with the LiteRT interpreter on 40 face crops of that video: landmarks differ by at most 0.0014 px (of 256), the face detector's regressors by at most 0.0002.

---

## 3. Design

### 3.1 The big change: the analysis stores every person

Today the cached track (`ReframeTrack`, `.chris-cache/reframe/<tag>_<start>_<end>.json`) stores only the followed person, and its tag depends on the chosen target, so choosing another person runs the whole analysis again.

New: the track stores **every tracked person**, and "who is followed at each frame" is computed afterwards by a pure function from the track and the clip's settings. Consequences:

- Choosing another person, changing a stretch, switching between "a person" and "who speaks" (when the mouths were read) never analyse again: the browser recomputes the keyframes.
- The cache tag no longer contains the target.
- `REFRAME_TRACK_VERSION` becomes `2`. Tracks of version 1 are ignored (the tag contains the version, so they are simply not found). A clip reframed before shows the existing "stale" badge in the inspector; its keyframes keep playing. Do not write a converter.

### 3.2 Project format (`clip.reframe`)

Three new **optional** fields in `ReframeSchema` (`src/schema/project.ts`). Optional, with no `.default()`, so existing files and tests do not change.

```json
"reframe": {
  "target": { "t": 12.4, "box": [0.41, 0.18, 0.55, 0.97] },
  "smoothness": 0.5,
  "framing": "medium",
  "follow": "speaker",
  "transition": "smooth",
  "overrides": [
    { "from": 20.0, "to": 27.5, "target": { "t": 21.2, "box": [0.60, 0.20, 0.78, 0.95] } }
  ]
}
```

| Field | Absent means | Meaning |
|---|---|---|
| `follow` | `"person"` | `"person"`: follow `target` (or the most prominent person). `"speaker"`: follow who speaks; `target` is then ignored. |
| `transition` | `"cut"` | How the camera changes person inside a shot: `"cut"` or `"smooth"`. |
| `overrides` | none | Stretches where a chosen person is followed whatever the rest says. `from`/`to`: **source seconds** (`to` > `from`). `target`: like `reframe.target`. Sorted by `from`, never overlapping. |

Schema validation to add in the same `superRefine` that already checks `reframe`: each override has `to > from`; overrides are sorted and do not overlap (message: "`overrides` must be sorted by `from` and must not overlap").

Format version: follow the rule in `CLAUDE.md` ("Project format version"). Run `npm run check:doc-version -- --base v0.5.0`. If it says `DOC_VERSION` (0.0.2) is already in that release, bump to `0.0.3`, add its fingerprint to `schema/doc-versions.json` and a table line in `docs/PROJECT-FORMAT.md`; otherwise update the fingerprint and the table line of the current version. Then `npm run dev -- schema --out schema/project.schema.json`.

### 3.3 The cached track, version 2 (`src/core/reframe.ts`)

```ts
export const REFRAME_TRACK_VERSION = 2;

/** One tracked person: a box per analysed frame from `first` on (dense, interpolated between detections). */
export interface ReframePerson {
  id: number;
  /** Index of the shot it belongs to (a track never crosses a shot cut). */
  shot: number;
  /** Index in `ReframeTrack.times` of its first frame. */
  first: number;
  /** `[x1, y1, x2, y2, score]` per frame, fractions of the source, 4 decimals. */
  boxes: number[][];
  /** Mouth opening per frame (same length as `boxes`): opening ÷ face height, 4 decimals; null: not read. Only when `ReframeTrack.mouth`. */
  mouth?: (number | null)[];
}

/** A stretch of speech in source seconds; `speaker` when the transcript names speakers. */
export interface ReframeSpeech {
  from: number;
  to: number;
  speaker?: string;
}

export interface ReframeTrack {
  version: number;
  source: { width: number; height: number };
  range: { start: number; end: number };
  fps: number;
  /** Source seconds of every analysed frame. */
  times: number[];
  cuts: number[];
  people: ReframePerson[];
  /** Fraction of frames with two people or more (as today). */
  crowded: number;
  /** The mouths were read (needed for follow "speaker"). */
  mouth: boolean;
  /** The speech the mouths were read in (only when `mouth`). */
  speech?: ReframeSpeech[];
}
```

`samples`, `target` and `targetFound` leave the track: they are now the result of `chooseSubject` (3.4).

### 3.4 Pure functions (`src/core`, no Node imports)

All in `src/core/reframe.ts` unless a file is named. Keep the existing constants and helpers (`MATCH_IOU`, `reacquire`, `mostProminent`, `openingSubject`, …).

**`buildPeople(frames: ReframeFrame[], cuts: number[], fps: number): ReframePerson[]`**
The existing private `trackPeople`, exported under this name, returning `ReframePerson` (the fields of today's `DenseTrack`: `id`, `shot`, `first`, `boxes`; drop `last` and `observations` from the stored shape and recompute them where the code needs them: `last = first + boxes.length - 1`). A detection may carry a sixth number, the mouth opening (`[x1, y1, x2, y2, score, mouth]`, `-1` = not read): `buildPeople` copies it into `mouth` for frames that had a detection and writes `null` for interpolated frames. When no detection of the whole input has a sixth number, `mouth` is left out.

**`chooseSubject(track: ReframeTrack, settings: Partial<ReframeSettings>): SubjectChoice`**

```ts
export interface SubjectSwitch {
  /** Source seconds where the camera goes to another person inside a shot. */
  t: number;
  kind: "cut" | "smooth";
}
export interface SubjectSegment {
  /** Source seconds; the camera stays on `person` (a `ReframePerson.id`, or null: nobody). */
  from: number;
  to: number;
  person: number | null;
}
export interface SubjectChoice {
  samples: ReframeSample[];          // one per `track.times`, as today
  switches: SubjectSwitch[];
  segments: SubjectSegment[];        // cover the whole range, split at cuts and switches
  targetFound: boolean;              // true when there is no target
  /** follow "speaker" was asked but the track has no mouths: "person" was used instead. */
  speakerUnavailable: boolean;
}
```

Steps, in this order:

1. **Base choice.**
   - `follow` absent or `"person"`, or the track has `mouth: false`: today's `followSubject` logic, run on `track.people` instead of building tracks (target found by IoU near its time, followed both ways with `reacquire`, else `openingSubject` / `mostProminent` per shot). Set `speakerUnavailable` when `"speaker"` was asked.
   - `follow: "speaker"` and `track.mouth`: `speakerTurns(track)` (below) gives, per shot, a list of `{ from, to, person }`. Each frame gets the person of the turn it is in; a frame where that person has no box gets `null` (the camera holds). A shot with no turn at all uses the "person" logic without a target.
2. **Overrides**, in order: find the person of `override.target` exactly as a target is found today (best IoU above `TARGET_IOU` within `TARGET_WINDOW_S` of `target.t`). Not found: skip this override. Found: every frame with `from <= t < to` that lies in that person's shot is assigned to them, following with `reacquire` when their track ends inside the stretch (same `follow` helper as today, limited to the stretch).
3. **Switches**: walk the frames in order inside each shot; when the assigned person id differs from the last non-null assigned id of the same shot, record `{ t: times[i], kind: settings.transition ?? "cut" }`. A change of id caused by `reacquire` of the same lost person also counts (the code cannot tell; this is today's behaviour of `reviewTrack`).
4. **Segments**: split the range at every cut and every switch.

**`speakerTurns(track: ReframeTrack): { shot: number; from: number; to: number; person: number }[]`** in a new file `src/core/reframe-speaker.ts`. Constants, exported, with these values:

```ts
export const MOUTH_MIN_SAMPLES = 4;   // fewer valid frame pairs in a span: no opinion
export const MOUTH_WIN_RATIO = 1.25;  // the winner's activity must be this many times the runner-up's
export const SPEAKER_VOTE = 0.7;      // share of a named speaker's time that must agree on one person
export const MIN_HOLD_S = 1.5;        // a person is held at least this long
export const LEAD_S = 0.15;           // the camera changes this long before the first word
```

Algorithm, per shot:

1. Take the pieces of `track.speech` inside the shot (clip a span at the shot's edges; drop pieces shorter than 0.3 s).
2. **Activity** of a person in a span: over the frames of the span where they have a mouth value, the mean of `|mouth[i] - mouth[i-1]|` for consecutive frames that both have a value. Fewer than `MOUTH_MIN_SAMPLES` pairs: no activity (undefined).
3. **Winner** of a span: the person with the highest activity, if it is at least `MOUTH_WIN_RATIO` times the second highest (a single person with activity wins). Otherwise no winner.
4. **Named speakers** (spans with `speaker`): for each speaker id, sum the duration of its spans per winner. If one person has at least `SPEAKER_VOTE` of that speaker's time that had a winner, every span of that speaker in this shot gets that person (also the ones with no winner or another winner).
5. Spans still without a winner take the winner of the previous span of the shot; leading ones take the first winner found. A shot where no span has a winner returns no turns.
6. Merge neighbouring spans with the same person into turns: a turn runs from its first span's `from` to the next turn's `from` (silence belongs to the person who spoke last); the first turn starts at the shot's start, the last ends at the shot's end.
7. A turn shorter than `MIN_HOLD_S` is given to the previous turn's person (the first one: to the next); merge again. Repeat until none is short.
8. Move the start of every turn except the first `LEAD_S` earlier, but never to less than `MIN_HOLD_S` after the previous turn's start.

**`speechFromWords(words, range)` and `speechFromSpans(spans, range)`** in the same file, both returning `ReframeSpeech[]` inside `range` (source seconds):

- `speechFromWords`: words of type `"word"` only; consecutive words with the same `speaker` and a gap under 0.35 s join into one span; a span longer than 4 s is split at the word boundary nearest to every 4 s.
- `speechFromSpans` (voice detector, no words): each span is cut into pieces of at most 3 s.

**`addOverride(overrides, o)`**: returns the list with `o` added, sorted; older overrides are trimmed where `o` overlaps them (an older one fully inside `o` is removed, one that contains `o` is split in two); pieces shorter than 0.1 s are dropped.

**`reframeClip`** (signature change): takes `SubjectChoice` instead of a track's samples.

```ts
export function reframeClip(track: ReframeTrack, choice: SubjectChoice, clip: ReframeClipInfo, frame: Size, settings?: Partial<ReframeSettings>): ReframeResult
```

- The path is smoothed **per segment** (today: per shot). Segment boundaries are the cuts and the switches.
- At a **cut** of the footage and at a switch of kind `"cut"`: as today (a `"hold"` key on the last frame before it, a key exactly at it).
- At a switch of kind `"smooth"` at time `ts` (timeline seconds of the clip): the left segment's last key is at `ts - 0.25` with `ease: "ease"`, the right segment's first key at `ts + 0.25`; no key between them. If either segment is shorter than 0.6 s, treat this switch as `"cut"`.
- The rule "a nearly still path becomes a fixed camera" now applies per segment.

**`applyReframe(project, clipId, track, settings)`**: same signature. Inside: `const choice = chooseSubject(track, s)`, then `reframeClip(track, choice, …)`. It writes `reframe = s` with the new optional fields only when they are set (never write `follow: "person"`, `transition: "cut"` or `overrides: []`).

**`reviewTrack(track, choice, range)`**: now reads `choice.samples` and `choice.switches`; same result shape plus `turns?: { from, to, person }[]` (the segments, when follow is "speaker").

**`reframeSettings`**: passes `follow`, `transition` and `overrides` through (dropping the default values as above).

### 3.5 The face model (`src/server/face-model.ts`)

Two ONNX files of Google's MediaPipe Face Landmarker (Apache-2.0), from the public Hugging Face repository `t9749/mediapipe-face-landmarker-onnx` pinned at commit `5c3cc92b90fee044d05504404ed52983b3fd8eab`:

| File | Bytes | SHA-256 |
|---|---|---|
| `face_detector.onnx` | 418475 | `c0a93c2f5bbe0fafeb24c0ae3443f9f941f0e3e9019e0ac69453a2e638cb3242` |
| `face_landmarks_detector.onnx` | 4921016 | `3cdfb2d9d9b3cfea1420e399e4a580b020083f91440ca68d3682bd0f2626a2e3` |

URL of each: `https://huggingface.co/t9749/mediapipe-face-landmarker-onnx/resolve/5c3cc92b90fee044d05504404ed52983b3fd8eab/<file>`. The repository's third file (`face_blendshapes.onnx`) is not used.

Copy `src/server/footage-model.ts` (a model made of several files, one download after the other): same class shape, same routes, same options for tests. Names: `FACE_MODEL_FILES`, `FaceModel`, `faceModelFor`, `faceModelDir` = `<settings folder>/face`, `registerFaceModelRoutes` on `/api/settings/face-model` (`GET`, `POST …/download`, `DELETE …/download`, `DELETE`), status type `FaceModelStatus` in `src/server/types.ts`, override `CHRIS_FACE` = a folder with the two files, server option `faceModel?: Partial<FaceModelOptions>`. `ready` is true when both files are there. The header comment of the file states the source, the commit, and the check against Google's file from section 2.

First-run setup: the existing setting `downloadReframeModel` also starts this download (same checkbox, no new setting). `CHRISCUT_MODEL_DOWNLOADS=off` must stop it in tests exactly as it stops the others.

### 3.6 Reading the mouths (`src/core/reframe-face.ts`, Node only)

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

### 3.7 The analysis (`src/core/reframe-analyze.ts`)

`analyzeClip(projectDir, info, range, opts)`: the `target` parameter is removed. New options:

```ts
export interface AnalyzeOptions extends ReframeDetectOptions {
  onProgress?: (fraction: number) => void;
  /** Read the mouths: the reader and the speech to read them in. */
  mouth?: { reader: MouthReader; speech: ReframeSpeech[] };
}
```

- `reframeTagFor(info, { mouth: boolean })`: hashes the file's content key, `REFRAME_MODEL_VERSION`, `REFRAME_TRACK_VERSION` and, when `mouth`, the text `mouth-1`. No target.
- `findReframeTrack(projectDir, info, need, { mouth })`: looks for the mouth tag first, then (only when `mouth` is false) the plain tag. A track with mouths serves a clip that does not need them.
- Without `mouth`: exactly today's decoding (`analysisFps`, `analysisSize`).
- With `mouth`: frames at **12 per second** (`MOUTH_FPS = 12`, or the source's rate when lower) and at the source's size limited to a longest side of **1280** (`MOUTH_SIZE = 1280`, even numbers). The person detector gets that frame reduced by area averaging to `analysisSize` in JavaScript (write `shrinkRgb(rgb, w, h, toW, toH)`); the histogram for shot cuts uses the reduced frame.
- With `mouth`, after the detector on a frame whose time is inside a speech span widened by 0.3 s on each side: call `reader.read` with the boxes that have `score >= 0.5` and a height of at least 0.2 of the frame, at most the 4 tallest; write each result as the sixth number of its box (`-1` for null and for boxes not read). Frames outside speech: no reading (this is what keeps the cost down).
- After the loop: `cuts` as today, `people = buildPeople(found, cuts, rate)`, and the track of 3.3 (`mouth: !!opts.mouth`, `speech` when mouths were read, `crowded` as today).

### 3.8 Server (`src/server/reframe.ts`)

- `ReframeHost` gains: `faceModel(): { detector: string; landmarks: string } | null`, `mouthReader?: MouthReaderFactory` (tests), `speech(assetId: string, info: MediaInfo, range: ReframeRange): Promise<ReframeSpeech[]>`.
- `speech` is wired in `server.ts`: the asset's transcript when there is one (`transcripts.read(assetId)` → `speechFromWords`), else the voice detector (`speechOf(dir, assetId, info, { detect: true })` from `src/core/speech.ts` → `speechFromSpans`), else an empty list.
- `settingsOf(body)` also reads `follow`, `transition`, `overrides`.
- `start(clipId, body)`: when the settings say `follow: "speaker"`, the face model must be there: otherwise throw `new ReframeError(409, t("reframe.faceModelMissing"), "face-model-missing")`. With it, `analyzeClip` gets `mouth: { reader, speech: await host.speech(…) }` (the speech is fetched inside the job, before `analyzeClip`). Everything else as today (`applyReframe(next, id, res.track, settings)`).
- `sync()` and `trackOf()`: use the new `findReframeTrack` (a clip with `follow: "speaker"` needs a track with mouths).
- `POST /api/reframe/:clipId/detect` and `/frame`: unchanged.
- Server option `reframeMouth?: MouthReaderFactory` next to `reframeDetector` (tests: a scripted reader, the model files must still exist as fake files).

### 3.9 The window (`web/src/ui/reframe-dialog.ts`)

Keep the layout. Add, in the settings column, above "Smoothness":

- **Follow** (`data-act="reframe-follow"`): two segmented buttons, `reframe.followPerson` ("A person") and `reframe.followSpeaker` ("Who speaks"). Default: "A person". With "Who speaks" chosen, the boxes are still drawn but picking is off, the pick hint is hidden, and the confirm button is enabled without a pick.
- **Change of person** (`data-act="reframe-transition"`): two segmented buttons, `reframe.transitionCut` ("Cut") and `reframe.transitionSmooth` ("Smooth"), with tooltips. Shown always; default "Cut".
- Choosing "Who speaks" when the server answers `face-model-missing` (ask `GET /api/settings/face-model` when the window opens): show the same download block the window already shows for the person model (`reframe.faceModelNeeded`, size from the status, download button, progress), and choose "Who speaks" by itself when it finishes.
- Confirm sends `follow` and `transition` in the POST body.

**Stretch mode** (for "Change person here"): `openReframeDialog(env, clipId, initial, { stretch: { from, to } })` (source seconds).

- Title `reframe.changeTitle` ("Change person"). The scrubber and the frame stepping are limited to the stretch; the first frame is the stretch's start + 0.2 s.
- The person followed there now is marked with the existing "Following" tag.
- "Follow", "Change of person", "Smoothness", "Framing" and "This one / All" are hidden.
- Confirm (`reframe.changeConfirm`, "Follow here") needs a pick. It does **not** call the server: it loads the clip's track (the URL in `store.snapshot.reframe[clipId].track`), and does one `store.apply` with `applyReframe(project, clipId, track, { ...clip.reframe, overrides: addOverride(clip.reframe.overrides ?? [], { from, to, target }) })`.

Move `fetchReframeTrack` / `loadReframeTrack` from `web/src/ui/inspector.ts` to a new `web/src/ui/reframe-tracks.ts` and import them in both places.

### 3.10 Timeline and inspector

`web/src/ui/timeline.ts`, the clip's context menu, right after "Auto reframe…": **Change person here…** (`reframe.changeMenu`, icon `target`), shown only when the clip has `reframe` and `store.snapshot.reframe[clip.id]?.state === "ready"`. It calls a new `env.reframeChange(clipId)`.

`web/src/main.ts` implements `reframeChange`: the stretch is

1. the I/O marks when both are set and they overlap the clip: `[max(in, clipStart), min(out, clipEnd)]` converted to source seconds (`clip.in + (time - clip.start) × speed`);
2. otherwise the segment under the playhead: load the track, `chooseSubject(track, clip.reframe).segments`, the one that contains the playhead's source time;
3. the playhead outside the clip and no marks: `env.message(t("reframe.changeNoStretch"), "error")`.

`web/src/ui/inspector.ts`, `reframeSection`:

- the same two segmented controls (Follow, Change of person). Changing one recomputes in the browser with `applyReframe` when the track allows it (`follow: "speaker"` needs `track.mouth`); otherwise it POSTs to `/api/reframe/:clipId` with the new settings (a new analysis) and a `face-model-missing` answer opens the window.
- when `clip.reframe.overrides` has entries: a small chip with their count (`data-act="reframe-overrides"`, tooltip `reframe.overridesTip` with the count) and an icon button `trash` (`data-act="reframe-overrides-clear"`, tooltip `reframe.overridesClear`) that removes them all in one `store.apply` through `applyReframe`.
- no explanatory text on screen (the "no text clutter" rule in `CLAUDE.md`).

Settings › Performance: a line for the face model, a copy of `web/src/ui/reframe-model-panel.ts` (`web/src/ui/face-model-panel.ts`), placed right under the auto reframe model's line.

### 3.11 The assistant (`src/server/reframe-chat.ts`, the skill, the catalog)

- `auto_reframe` gains `follow: "person" | "speaker"` and `transition: "cut" | "smooth"`. With `follow: "speaker"` no `target` is needed. A `face-model-missing` refusal answers in English what the person must do (download the face model in Settings › Performance, about 5 MB) and that `follow: "person"` with a target still works.
- Its report per clip gains `turns: [{ from, to, side }]` in timeline seconds when follow is "speaker" (`side`: left / centre / right of the followed person at the middle of the turn), and `speaker_unavailable: true` when the choice fell back.
- New tool `reframe_change_person({ clip, from, to, target })`: timeline seconds inside the clip; `target` as `reframe_people` gave it. It applies `addOverride` + `applyReframe` through `updateProject` (reason `"reframe"`), needs the clip to be reframed with a cached track, and answers the same review as `auto_reframe`. `{ clip, clear: true }` removes every override.
- Update the two descriptions: who speaks is now decided by the editor; the assistant still **validates** (the `check` times) and fixes a wrong stretch with `reframe_change_person` instead of splitting the clip.
- `src/core/capabilities.ts`: requirement `faceModel` (`kind: "model"`, needs: "the face model for following who speaks (MediaPipe Face Landmarker, about 5 MB: the person downloads it in Settings › Performance, or from the Auto reframe window)"), its check in `requirementState` (`src/server/capabilities.ts`, host lookup `faceModel(): boolean`), the `reframe` entry gets `tools: [..., "reframe_change_person"]`, `extras: [{ what: "following who speaks (follow: \"speaker\")", needs: ["faceModel"] }]`, the new fields, and a note rewritten to match.
- `assets/agent-skills/chriscut-auto-edit/SKILL.md`, section "Auto reframe": rewrite steps 1, 2 and 4. Two people or more who speak: `auto_reframe({ clip, follow: "speaker" })`; pick a person by hand only when one named person must stay framed. "One clip, one person / split the clip" is replaced by: a wrong stretch is fixed with `reframe_change_person`. Step 3 (validate, always) stays.

### 3.12 Texts

All in `src/i18n/messages/reframe.ts`, four languages each (English and Portuguese given; write natural Spanish and Simplified Chinese):

| Key | en | pt |
|---|---|---|
| `reframe.followLabel` | Follow | Seguir |
| `reframe.followPerson` | A person | Uma pessoa |
| `reframe.followSpeaker` | Who speaks | Quem fala |
| `reframe.followSpeakerTip` | The camera goes to whoever is speaking | A câmera vai para quem estiver falando |
| `reframe.transitionLabel` | Change of person | Troca de pessoa |
| `reframe.transitionCut` | Cut | Corte |
| `reframe.transitionCutTip` | The camera jumps to the other person | A câmera pula para a outra pessoa |
| `reframe.transitionSmooth` | Smooth | Suave |
| `reframe.transitionSmoothTip` | The camera glides to the other person | A câmera desliza até a outra pessoa |
| `reframe.changeMenu` | Change person here… | Trocar pessoa aqui… |
| `reframe.changeTitle` | Change person | Trocar pessoa |
| `reframe.changeConfirm` | Follow here | Seguir aqui |
| `reframe.changeNoStretch` | Mark a stretch (I and O) or put the playhead on the clip. | Marque um trecho (I e O) ou coloque o cursor sobre o clipe. |
| `reframe.overridesTip.one` | Person changed by hand in {n} stretch | Pessoa trocada à mão em {n} trecho |
| `reframe.overridesTip.other` | Person changed by hand in {n} stretches | Pessoa trocada à mão em {n} trechos |
| `reframe.overridesClear` | Remove the changes of person | Remover as trocas de pessoa |
| `reframe.faceModelMissing` | The face model is not downloaded: download it in Settings. | O modelo de rosto não foi baixado: baixe em Configurações. |
| `reframe.faceModelNeeded` | "Who speaks" needs the face model ({size}) | "Quem fala" precisa do modelo de rosto ({size}) |
| `reframe.faceModel` | Face model (who speaks) | Modelo de rosto (quem fala) |
| `reframe.toolChange` | Changed the person followed in {name} | Trocou a pessoa seguida em {name} |

`reframe.overridesTip` is read with `tn("reframe.overridesTip", n)`, as the file already does for `reframe.ready`.

---

## 4. Rules for every agent

1. Read the files named at the top, then your package, then every file your package owns, before writing anything.
2. **Change only the files your package owns.** If another file must change, stop and write it under "Needs from another package" in your hand-off note.
3. **Use the names, numbers and texts of this plan exactly.** Do not rename, do not tune a constant, do not add an option.
4. Pure code stays pure: `src/core/reframe.ts`, `src/core/reframe-math.ts`, `src/core/reframe-speaker.ts`, `src/schema/*`, `src/server/types.ts` import no Node module. `src/core/reframe-face.ts` and `src/core/reframe-analyze.ts` are Node only.
5. Paths with Node's `path`, never joined by hand.
6. Every text on screen through `t()` / `tn()`, four languages. No explanatory text on screen: tooltips (`data-tip`).
7. Tests never download or run a real model and never call a real assistant: fake detector (`reframeDetector`), fake mouth reader (`reframeMouth`), fake model server, `test/tool-caller.ts`. Each test file uses `freshDir("<file name>")`. Wait for a state with `expect.poll`, never a fixed sleep.
8. Never make a failing test pass by weakening or deleting an assertion. An existing test that reads the old track shape (`samples`, `target`, `targetFound`) is rewritten to check the same fact through `chooseSubject`; say which ones in your hand-off note.
9. Before you say you are done, run and paste the results: `npm run typecheck`, `npx vitest run <your test files>`, and the files your package lists under "Must still pass" (interface tests on Linux: `xvfb-run -a npx vitest run <files>`).
10. Commits: clear English titles. No `npm version`, no tags, no pull request unless the owner asks.
11. Hand-off note with exactly these headings: *What I built* · *Files changed* · *Tests run and results* · *Decisions not in the plan* · *Needs from another package* · *Known gaps*.

---

## 5. Packages

```
Wave 0   P1 contracts (alone)
Wave 1   P2 choice and camera path   P3 speaker turns   P4 face model   P5 mouth reader      (in parallel)
Wave 2   P6 analysis and server (alone)
Wave 3   P7 window   P8 timeline, inspector, settings   P9 assistant and skill               (in parallel)
Wave 4   P10 documentation, integration test, real-video check (alone)
Final    R reviewer
```

A wave starts when the one before is merged and `npm run typecheck` plus `xvfb-run -a npm test` pass on the result. Packages of one wave own different files.

### P1 — Contracts

Owns: `src/schema/project.ts`, `src/schema/doc-version.ts`, `schema/doc-versions.json`, `schema/project.schema.json`, `src/server/types.ts`, `src/i18n/messages/reframe.ts`, and adds **types and stubs only** to `src/core/reframe.ts`, `src/core/reframe-speaker.ts` (new), `src/core/reframe-face.ts` (new).

Do:
1. Schema fields and validation of 3.2; the format version steps of 3.2.
2. In `src/core/reframe.ts`: the new interfaces of 3.3 and 3.4 **beside** the old ones (name the new track type `ReframeTrack2` for now; P2 swaps them), and stubs `chooseSubject`, `buildPeople`, `addOverride` that `throw new Error("not implemented: <name>")`.
3. `src/core/reframe-speaker.ts`: the constants of 3.4 and stubs `speakerTurns`, `speechFromWords`, `speechFromSpans`.
4. `src/core/reframe-face.ts`: the `MouthReader` and `MouthReaderFactory` types and a stub `faceMouthReader`.
5. `FaceModelStatus` in `src/server/types.ts` (same fields as `FootageModelStatus`).
6. Every text of 3.12.

Tests: `test/doc-version.test.ts`, `test/schema.test.ts` (add: a project with the three new fields parses; overlapping overrides are refused with the message of 3.2; `follow: "speaker"` on an image clip is refused like `reframe` is today).
Must still pass: `test/reframe-core.test.ts`, `test/reframe.test.ts`, `test/reframe-chat.test.ts`, `test/i18n.test.ts`.
Done when: typecheck passes, nothing else in the app behaves differently.

### P2 — Choice and camera path

Owns: `src/core/reframe.ts`, `test/reframe-core.test.ts`.

Do: everything of 3.3 and 3.4 that lives in `reframe.ts`: track version 2 (rename `ReframeTrack2` to `ReframeTrack`, delete the old shape), `buildPeople`, `chooseSubject` (its "speaker" branch calls `speakerTurns` from P3's file: import it; while P3 is not merged the stub throws, so write your tests for that branch with a track whose `mouth` is false and leave the speaker branch to P10's integration test), `addOverride`, `reframeClip` with segments and the two kinds of switch, `applyReframe`, `reviewTrack`, `reframeSettings`. Keep `followSubject` and `trackSubject` exported as thin wrappers (`buildPeople` + `chooseSubject`) so the other files compile until P6.

Tests to add in `test/reframe-core.test.ts` (build tracks by hand: two people standing at x 0.2 and 0.8, 10 frames a second, 6 s):
- with a target on the right person, every sample is the right person; `targetFound` true; no switches;
- an override on [2, 4) with the left person: samples in [2, 4) are the left person, outside the right one; two switches (at 2 and 4) of kind `"cut"`; with `transition: "smooth"` their kind is `"smooth"`;
- an override whose target matches nobody changes nothing;
- `addOverride`: a new one inside an old one splits it in two; covering one removes it; partial overlap trims; result sorted;
- `reframeClip` with a `"cut"` switch at 2 s: the x keyframes have a `"hold"` key just before 2 s and a key at 2 s; with `"smooth"`: a key at 1.75 s with `ease: "ease"`, the next key at 2.25 s, none between;
- a shot cut still gives hold + key whatever `transition` says;
- `applyReframe` writes no `follow`, `transition` or `overrides` when they have their default values.

Must still pass: the rest of `test/reframe-core.test.ts` (rewrite the ones that read `samples` from a track, rule 8).

### P3 — Speaker turns

Owns: `src/core/reframe-speaker.ts`, `test/reframe-speaker.test.ts` (new).

Do: `speakerTurns`, `speechFromWords`, `speechFromSpans` exactly as 3.4.

Tests (tracks built by hand, 12 frames a second, two people in one shot; a "talking" mouth alternates 0.02 / 0.08 every frame, a "silent" one stays at 0.03 with ±0.002):
- A talks in [0, 4), B in [4, 8), speech spans without speakers: two turns, the second starting at `4 - LEAD_S`;
- the same with `speaker: "s0"` / `"s1"` spans and one of s0's spans having no mouth values: that span still goes to A (the vote);
- a 0.8 s interjection of B inside A's speech does not create a turn (`MIN_HOLD_S`);
- both mouths moving alike in a span (ratio under `MOUTH_WIN_RATIO`): the previous person is kept;
- no mouth values at all: no turns;
- two shots: turns never cross the cut;
- `speechFromWords`: a 0.2 s gap joins, a 0.5 s gap splits, a change of speaker splits, a 10 s monologue is split into pieces of at most about 4 s at word boundaries, events are skipped; `speechFromSpans`: a 7 s span becomes 3 pieces.

### P4 — Face model

Owns: `src/server/face-model.ts` (new), `test/face-model.test.ts` (new), and in `src/server/server.ts` and `src/server/setup-server.ts` **only** the lines that create the model, register its routes and start its download with `downloadReframeModel`.

Do: 3.5. Copy `test/footage-model.test.ts` for the tests (fake model server, two small fake files, pause and resume, checksum failure, remove, `CHRIS_FACE` override).
Must still pass: `test/reframe-model.test.ts`, `test/footage-model.test.ts`, `test/reframe-inspector.test.ts` (it covers the first-run setup's `downloadReframeModel`).

### P5 — Mouth reader

Owns: `src/core/reframe-face.ts`, `test/reframe-face.test.ts` (new), and exports `providers` from `src/core/reframe-analyze.ts` (that one line only).

Do: 3.6. Keep the three pure pieces as exported functions so they can be tested without a model: `blazeAnchors(): Float32Array` (896 × 2), `decodeFace(regressors, classificators, anchors)` → `{ cx, cy, size, score } | null` in crop fractions, `mouthOpening(points: Float32Array)` (478 × 3).

Tests: `blazeAnchors` has 896 anchors, the first is (1/32, 1/32), number 512 is (1/16, 1/16); `decodeFace` picks the best anchor and applies the offsets, returns null under 0.5; `mouthOpening` on hand-made points; the crop helper puts black outside the frame. One block that runs only when `CHRIS_FACE` is set (never in CI), like the `CHRIS_YOLOX` block of `test/reframe.test.ts`: the real models on a generated picture must not throw.

### P6 — Analysis and server

Owns: `src/core/reframe-analyze.ts`, `src/server/reframe.ts`, `src/server/server.ts` (the reframe host's wiring and the `reframeMouth` option), `test/reframe.test.ts`, and the lines of `src/server/reframe-chat.ts` and `web/src/ui/inspector.ts` that stop compiling (keep their behaviour; P8 and P9 extend them).

Do: 3.7 and 3.8. Remove the `followSubject` / `trackSubject` wrappers from `reframe.ts` if nothing uses them any more.

Tests to add in `test/reframe.test.ts` (the fake detector returns person A walking and person B standing, as today; add a fake mouth reader that returns 0.02 / 0.08 alternating for the box on the left while the frame time is under 2 s and for the other box after, and 0.03 otherwise; a fake transcript or the `speech` host option gives one span [0, 4)):
- choosing another target on an analysed clip calls the detector 0 times and the keyframes change;
- `follow: "speaker"` without the face model: 409 `face-model-missing`, nothing written;
- with it: the job ends, the cached track has `mouth: true`, `people` with `mouth` arrays, `speech`; the clip's `reframe.follow` is `"speaker"`; the x keyframes change side around 2 s;
- the mouth reader is not called for frames outside speech (give a span [1, 2) and count the calls);
- a clip analysed with mouths and then set to `follow: "person"` needs no new analysis;
- the cache folder holds no unfinished file after a cancel (the existing check).
Must still pass: `test/reframe-chat.test.ts`, `test/reframe-inspector.test.ts`, `test/reframe-ui.test.ts`, `test/cache-usage.test.ts`.

### P7 — The window

Owns: `web/src/ui/reframe-dialog.ts`, `web/src/ui/reframe-tracks.ts` (new), the reframe rules in the CSS file the window already uses (find it with `grep -rn "rf-win" web/src --include=*.css`), `test/reframe-ui.test.ts` (the window's tests).

Do: 3.9. Tests (Playwright, as the existing ones): choosing "Who speaks" enables the confirm button without a pick and the POST carries `follow: "speaker"`; "Smooth" sends `transition: "smooth"`; with the face model missing the download block shows and no POST is sent; stretch mode shows the title of 3.12, hides the four controls, and confirming writes one override and makes one undo step (Ctrl+Z brings the keyframes back).

### P8 — Timeline, inspector, settings

Owns: `web/src/ui/timeline.ts` (the menu item and `env.reframeChange` in the env type), `web/src/main.ts` (`reframeChange` only), `web/src/ui/inspector.ts` (`reframeSection` only), `web/src/ui/face-model-panel.ts` (new), `web/src/ui/settings.ts` (the one line that adds the panel), `web/src/api.ts` (the four face-model calls), `test/reframe-inspector.test.ts`.

Do: 3.10. P7 and P8 run in parallel: P8 calls `openReframeDialog(env, clipId, initial, { stretch })`, whose fourth parameter P7 adds; until P7 is merged, declare the call with the signature of 3.9 and let the integration (wave 4) run it.

Tests: the menu item appears only on a reframed clip whose state is ready; with I/O marks over the clip the window opens with that stretch (check the scrubber's limits); without marks it opens on the segment under the playhead; the inspector's two controls recompute without a server call when the track allows it; the overrides chip shows the count and the trash button removes them in one undo step; the Settings line downloads, pauses and removes (fake model server).

### P9 — Assistant and skill

Owns: `src/server/reframe-chat.ts`, `src/core/capabilities.ts`, `src/server/capabilities.ts`, `assets/agent-skills/chriscut-auto-edit/SKILL.md`, `test/reframe-chat.test.ts`, `test/capabilities.test.ts`, `test/agent-skills.test.ts`.

Do: 3.11. Tests: `auto_reframe` with `follow: "speaker"` reports `turns` in timeline seconds; without the face model the refusal names Settings and says `follow: "person"` still works; `reframe_change_person` changes the keyframes of the stretch only, answers the review, and `clear: true` removes the overrides; a stretch outside the clip is refused with the clip's timeline range; the catalog names the new tool and the new requirement; the skill names `reframe_change_person` and `follow: "speaker"` and no longer says to split the clip.

### P10 — Documentation, integration, real video

Owns: `docs/ARCHITECTURE.md`, `docs/PROJECT-FORMAT.md` (the `### reframe` section; the version table line is P1's), `docs/guide/features.md`, `docs/guide/settings.md`, `docs/guide/editing.md`, `CLAUDE.md`, `docs/PLAN-BUILD.md`, `README.md`, `scripts/licenses.mjs` and the About list if the person model is named there (`grep -rn -i "yolox" --include=*.ts --include=*.mjs --include=*.md --include=*.txt . | grep -v node_modules`: every place that names the person model gets the face model beside it), `test/reframe-speaker-flow.test.ts` (new).

Do:
1. Bring every document in step with sections 1 and 3. `assets/terms/terms.txt` already says auto reframe runs on the computer and that its models are downloaded: read it and change it only if a sentence became false; if you change it, run `npm run terms` and say in the hand-off note that the public site needs the same text.
2. `test/reframe-speaker-flow.test.ts`: one server with the fake detector and the fake mouth reader; through the HTTP API: reframe with `follow: "speaker"`, read the project, check the camera is on the left person before the change of speaker and on the right one after; add an override through the assistant's tool; undo through `PUT /api/project` with the earlier project; render a 1 s draft of the clip and check it does not fail.
3. **Real video check** (not a test of the suite; paste the numbers in the hand-off note). With the real models (`CHRIS_YOLOX`, `CHRIS_FACE`) and a recording of two people in one shot given by the owner: run the analysis through the server with `follow: "speaker"`, export `chooseSubject(...).segments`, and compare with the voice's pitch using `docs/speaker-reframe/f0.py` and `evalp.py` (adapt `evalp.py` to read the segments). Expected: at least 90% of the turns of 1 s or more on the right person, and an analysis time under 1.5 times the clip's length on a 4-core CPU. Below that: do not tune constants; report the numbers and stop.

### R — Reviewer

Checks, in this order, and writes what fails:
1. `npm run typecheck`, `xvfb-run -a npm test`, `npm run check:doc-version -- --base v0.5.0`.
2. Every name, number and text of section 3 is in the code as written here (grep each constant and each i18n key).
3. `git diff` touches nothing in `src/render` and `web/src/engine`.
4. A project saved by this build with a plain reframe (a person, cut, no override) has the same `reframe` object as before this plan (no `follow`, `transition`, `overrides` keys).
5. No test was weakened: compare the assertions of the changed test files with the base branch.
6. By hand in the app (or with Playwright screenshots): the three flows of section 1, in English and in Portuguese; no fixed explanatory text was added to the inspector.

---

## 6. Open points for the owner

- **Sampling with named speakers.** When the transcript names the speakers (ElevenLabs), reading the mouths in a few spans per speaker would be enough and cheaper than reading all the speech. Not in this plan: it was not measured.
- **People with unequal mouth noise.** A small or badly lit face gives a noisier mouth value, which could look like speech. Dividing each person's activity by their own median was not tested; the plan uses the raw value that was measured.
- **The same person after a shot cut.** An override or a vote never crosses a cut: after each cut the decision starts again.
