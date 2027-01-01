# Plan: automatic multicamera (podcasts and interviews)

A conversation recorded by two or more cameras at the same time, each a file of its own; one of
them, or a separate sound file, holds the good sound. The person picks the files and the editor
(1) lines them up in time by their sound and (2) builds the edit: at each moment the picture of the
camera that shows who is speaking, cuts where the speaker changes, and a wide shot (when one was
given) for overlaps, quick exchanges and stretches where it is not sure.

Competitors call it multicam by active speaker (Riverside, Gling, AutoCut/AutoPod, Resolve's
SmartSwitch). Before this, ChrisCut only followed the speaker inside ONE clip ("Who speaks" of
Auto reframe, `docs/PLAN-SPEAKER-REFRAME.md`).

Read `CLAUDE.md` first: its rules apply to everything here.

## 1. The one picture of it

```
track "Multicam"   [ cam B ]      [ cam C (wide) ]   [ cam B ]        ← picture only, muted
base track         [ the file with the sound, whole (or already cut) ]  ← the ONLY sound
```

- **The base** is the file chosen as the sound: its clips on the timeline, as they are (whole, or
  already cut by text). When it is not on the timeline yet it is placed whole at the end.
- **The shots** are ordinary clips of the other cameras on one track right above the base, muted,
  each playing the same instant as the base under it. Where the base itself is the camera to show
  (it is a video and shows the person speaking) there is simply no clip above it.
- So a picture cut is never a sound cut: the sound is one file, untouched. Render and preview need
  nothing new. Everything is written in one `updateProject` (one undo).
- Running it again (after cutting the base by text, after naming who is on a camera) removes the
  shots it made before and makes them again for the base as it is now: **cut the talk first, then
  run multicam** is the recommended order, and the other order is repaired by running it again.

## 2. Decisions

### 2.1 Lining the cameras up (`findOffset`, `syncFiles` in `src/core/multicam.ts`)

- **By the loudness envelopes** (`src/core/audio-envelope.ts`, 5 ms). The level in dB above each
  file's own floor, so a camera's gain only adds a constant, which the correlation ignores. The
  server measures the **mix** of each file directly (`measureEnvelope`, one ffmpeg pass, kept in
  memory by the file's fingerprint while the project is open), not the cached voice-alone envelope
  of the cuts: the voice cleaner takes minutes per hour, and the room's own sounds (a laugh, a cup
  on the table) are landmarks both recorders heard.
- **Coarse, then fine.** Coarse: 40 ms bins, the cross-correlation of the whole files by FFT (an hour
  against an hour is a quarter of a second), normalized by the energy of the part that overlaps at
  each lag. Fine: around the best lag, at 5 ms, directly.
- **The offset** of a file is where its first instant falls on the clock of the sound file; it may be
  negative (it started before). Files of different lengths and a camera that started later or
  stopped earlier are the normal case: a camera is only used where it has picture (`covers`).
- **How sure** (`sure`): the normalized peak at least `SYNC_MIN_SCORE`, and at least `SYNC_MIN_MARGIN`
  above the best peak more than a second away (a repeating sound, such as music or a clap track,
  gives several equal peaks), over an overlap of at least `minOverlap`. The numbers were set on
  synthesized conversations (section 6) and are in the module's header. **A camera that is not sure
  is said so and left out** unless the person (or the assistant, with `force`) says to use it.
- **Drift** (two recorders whose clocks differ, some tens of ms per hour): the offset is measured
  again in up to six windows along the overlap and a line is fitted; `drift` is its slope (seconds
  per second), kept only when it moves the ends apart by more than two envelope steps. Each shot
  then starts at the offset of its own instant (`offsetAt`): inside a shot of a few seconds the
  error left is far under a frame. No clip is sped up or slowed down.
- A file with no sound cannot be lined up: it is refused by name.

### 2.2 Who speaks when

- **From a transcript with speakers** (the online transcription, `TranscriptWord.speaker`) of the
  sound file, else of any of the chosen files (its times go through that file's offset). It is the
  only reading that covers a whole recording at no extra cost: the words already exist for the
  captions and the cuts.
- **Why not the mouths for the whole length:** reading every mouth of every camera for an hour is
  the cost of "Who speaks" times the number of cameras (hours of work). The mouths are used where
  they are cheap: to tell which camera shows whom (2.3).
- **Without speakers** (a local transcript, or none): the files are still lined up and stacked
  (the base with its sound, every other camera whole on a track of its own above it, muted), and
  the answer says that the cuts need a transcript with speakers. Nothing is guessed.

### 2.3 Which camera shows whom

Both: **the mouths propose, the person decides.**

- `sampleSpans` picks, for each person, up to `SAMPLE_TOTAL_S` of their clearest stretches (they
  alone speak). The server reads those few seconds of each camera with the models "Who speaks"
  already uses (YOLOX + the face model, `analyzeClip` with mouths, cached as reframe tracks) and
  `suggestCameras` (pure) gives each camera the person whose speech moves a mouth there clearly
  more than the others' (`MOUTH_WIN_RATIO`, `MOUTH_FLOOR` of `reframe-speaker.ts`); a camera where
  two people or more are seen, with no clear winner, is proposed as the wide shot.
- The window shows a frame of each camera and a list (a person, "Everyone (wide shot)", "Not
  shown"), already on the proposal; what the person picks wins. Without the two models nothing is
  proposed and the person picks. The loudness of each camera's own microphone is **not** used: a
  camera pointed at a person usually stands nearer to the other one.
- Two speaker ids with the same name (`assets[].speakers`) are one person, as everywhere else.

### 2.4 The cutting rules (`multicamShots`, pure)

On the clock of the sound file, for the stretch each base clip plays:

| Rule | Value |
|---|---|
| A talk | consecutive words of one person, pauses under `TALK_GAP_S` (0.8 s) joined |
| Shortest shot | `MIN_SHOT_S` = 2 s. A shorter one is taken by the shot before it (the first one: by the next) |
| The cut to a new speaker | `LEAD_S` = 0.15 s before their first word |
| An interjection | a talk shorter than `INTERJECTION_S` (1.2 s): no cut, the picture stays |
| A quick exchange | three talks or more in a row, each an interjection, by two people or more, less than `EXCHANGE_GAP_S` (1.5 s) apart: the wide shot |
| An overlap | two talks of different people on top of each other for `OVERLAP_S` (1 s) or more: the wide shot while it lasts |
| Nobody speaks | the picture stays on who spoke last; after `SILENCE_S` (4 s) of it, the wide shot from `SILENCE_TAIL_S` (1 s) after the last word |
| Not sure | words with no speaker, a person with no camera, a camera with no picture at that instant: the wide shot |
| No wide shot given | every "wide shot" above becomes "the picture stays" |

The edit opens on the first person who speaks. Cuts are placed on whole frames of the timeline.

### 2.5 What is stored (format 0.0.3, additions only)

- `multicam[]` on the project: `{ id, sound, who?, track?, cameras: [{ asset, offset, drift?, shows?, wide? }] }`.
  What was measured and chosen: a record, like `clip.reframe`; the clips are what plays. It is what
  lets a camera be switched afterwards (`setCamera` reads the offsets) and what a new run proposes
  the roles from (`proposed: "stored"`), before the mouths. The offsets themselves are measured
  again by a new run (a second or two per file).
- `clips[].multicam`: the id of the set a shot belongs to (how a new run finds the shots to replace,
  and how "Camera" in the clip's menu knows the other cameras).

### 2.6 Changing a shot afterwards

`setCamera` (pure): over a stretch of the timeline, the picture becomes another camera of the set
(or the base). The clip's menu does it for the stretch of that clip (one "Camera: <name>" entry
per other camera with picture there, on a shot and on a base clip alike; pure, so the page applies
it itself: one `store.apply`), the assistant's `switch_camera` for any stretch (one
`updateProject`).

## 3. Where the code is

- `src/core/multicam.ts` (pure): the FFT, `findOffset`, `syncFiles`, `talksOf`, `sampleSpans`,
  `suggestCameras`, `multicamShots`, `applyMulticam`, `stackCameras`, `setCamera`.
- `src/server/multicam.ts` (`Multicams`): the `multicam` job (envelopes, offsets, the proposal),
  `POST /api/multicam/analyze` (answers the job; its `result` is the analysis), `POST
  /api/multicam/apply`; the assistant's `multicam` and `switch_camera` tools (`extension()`).
- `web/src/ui/multicam-dialog.ts`: the window, opened from a video or sound file's menu in the
  library ("Multicam…"); "Camera: <name>" in the clip's menu (`cameraMenu` in
  `web/src/ui/timeline.ts`). No toolbar button: the timeline's toolbar is full, and the feature
  starts from files, which are in the library.
- Texts: `src/i18n/messages/multicam.ts`. Skill: `chriscut-framing` ("Multicam"). Catalog:
  `src/core/capabilities.ts` (`multicam`).
- Tests: `test/multicam-core.test.ts` (synthesized envelopes and talks), `test/multicam.test.ts`
  (two and three "cameras" made with ffmpeg, one started later; scripted transcripts, a fake
  detector and a scripted mouth reader; the tools), `test/multicam-ui.test.ts` (the window).

## 4. Left out of this first version

- Who speaks without a transcript with speakers (the mouths over the whole length; a microphone
  per person, the loudest one speaks).
- Two cameras for the same person (alternating angles), a picture-in-picture or split screen for
  overlaps, a maximum shot length ("go to the wide shot now and then for variety").
- A manual offset for a camera that could not be lined up (a clap, a nudge by frames).
- Cameras of another shape than the frame are placed whole (`contain`), like any video.
- Base clips played at another speed or backwards are left alone (said in the answer).
- Auto reframe of the shots for a vertical edit: each shot is an ordinary clip, so "Auto reframe"
  works on it as on any other; doing both in one step is not built.

## 5. Open questions (the owner's)

1. **The opening shot.** The edit opens on the first speaker. Opening on the wide shot (an
   establishing shot) is as common; the conservative choice (no rule nobody asked for) was taken.
2. **Interjections.** A lone "uh-huh" never cuts. Some tools show the listener's reaction on
   purpose. Left as "never" until asked.
3. **A camera that is not sure** is left out by default. The alternative is to use it with a
   warning; a wrong offset is worse than a missing angle.
4. **Text cuts after multicam** need the multicam run again (one click, same answers). Making
   every text cut trim the shots above by itself is possible and was not done.

5. **Where it starts.** Only the library file's menu opens the window. A button of its own (the
   library's toolbar, the new project screen) would make it easier to find; none was added, to
   put nothing new on screen without being asked.

## 6. Measurements

Synthesized conversations (`test/multicam-core.test.ts`: talks of 1 to 8 s with pauses, levels in
dB, a camera = the same levels with another gain, noise of 2 to 3 dB and its start cut off) and
files made with ffmpeg (`test/multicam.test.ts`, `test/multicam-ui.test.ts`: a generated "talk"
encoded as AAC in each camera, one of them at half the volume with pink noise added).

| Case | Score | Margin | Result |
|---|---|---|---|
| The same talk, another gain, noise, 60 s or more in common | 0.85 to 1.0 | 0.5 or more | sure, within 5 ms |
| The same, through ffmpeg (AAC, 20 s in common, half volume + pink noise) | 0.59 | over 0.3 | sure, within 20 ms |
| Two different conversations | under 0.25 | under 0.08 | not sure |
| A sound that repeats every few seconds | 1.0 | 0 | not sure (several equal peaks) |
| Silence against anything | 0 | 0 | not sure |

- The score of a short overlap is lowered on purpose (× n / (n + 5 s)): 20 s in common cannot score
  above 0.8. Hence `SYNC_MIN_SCORE` 0.4, between 0.25 and 0.59.
- Drift of 300 parts per million over ten minutes (0.18 s between the ends) is read within 10 %.
- An hour against an hour: about a second of processor for the match (the FFT of two rows of
  90 000 values, then six windows for the drift); the test allows 20 s on a loaded machine.
- Not measured: real recordings (two real cameras in a room, a lavalier against a camera's own
  microphone across the room, an echoing room). The method does not depend on the waveform, only
  on when there is sound, which is what two recorders in one room share; but the numbers above
  are from generated sound, and the first real recordings should be run through `findOffset`
  before the thresholds are trusted.
