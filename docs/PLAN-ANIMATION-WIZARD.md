# Plan: the "New animation" wizard

The journey approved in the design canvas ("Jornada: gerar animação no ChrisCut"):
an **Animation** button in the top bar opens a five-step window that ends in one
approval. Nothing is generated before step 5.

1. **Idea and format**: duration (the selected stretch, the whole timeline, or
   5/10/15/30 s), the idea (prefilled from what is said in the stretch, "Suggest
   with AI"), type, visual (2D/3D and a look), where it shows (full screen, over
   the video, half), the 3D render tier, and **how to generate** (Editable: pieces
   the timeline can edit; AI only: free code, one closed block).
2. **Cast** (when the animation has characters) or **Content** (when it does
   not): roles of the script ↔ the project's cast, a character builder whose
   parameters are the toy3d kit's own (`TOY.character`), "Save to cast"; or the
   texts and numbers that go on screen, each with where it came from, and the
   AI's number check.
3. **Script**: scenes with line, duration, set, who appears, recipe, camera and
   the voice tone of the scene. What the person changes is marked as theirs and
   "Redo what isn't mine" only changes the rest, refitting the durations.
4. **Voice**: who speaks (ElevenLabs voices, the person's own narration, or no
   voice), the ElevenLabs account (tier and credits read from the key),
   voices with free samples, a voice per character (kept in the cast), emotion,
   speed, variation, model, the exact text sent (tone tags in brackets), "listen
   to this scene" with its cost, and "fit scenes to the voice".
5. **Approve**: storyboard of the scenes, summary, checks, generation mode,
   **Approve and generate**.

On approval the server creates the animation folder with `brief.json` (the
approved plan) and the voice files with their word timings, and the editor sends
the assistant one message: build exactly this brief. The assistant builds it
with the HyperFrames engine (3D: the `chriscut-3d` skill and toy3d), following
the generation mode.

## What ElevenLabs allows (checked December 2026)

- The API works on the Free plan (10,000 credits a month on the expressive
  models), but on Free only the account's own voices ("My voices") can be used
  through the API; Voice Library voices need a paid plan. Free output is not for
  commercial use and must credit elevenlabs.io.
- `GET /v1/user/subscription` gives the tier and the character count and limit;
  a key without the user-read permission cannot read it (the voices are then all
  shown and the first refusal explains).
- Every voice has a `preview_url` (an mp3 sample, free to play).
- The expressive models read tone tags in the text (`[excited]`, `[whispers]`…);
  `voice_settings.speed` goes from 0.7 to 1.2 (said not to apply to v3:
  ignored there, the tone tags still work).
- `POST /v1/text-to-speech/{voice}/with-timestamps` returns the audio and the
  time of every character: the animation lines up with the real voice.
- The old default voices stop working on 31 December 2026: nothing relies on
  them (the AI picks from what the account lists).

## Phases

Each phase is one commit, with its tests, before the next.

### 1. The brief, pure (`src/core/anim-brief.ts`, browser-safe)

The shape of the plan (zod): format, idea, type, look, placement, render tier,
generation mode, roles, scenes (duration, set, who, recipe, camera, speaker,
line, tone, the person's locks), content fields, voice settings. Pure helpers
shared by the window and the server:

- `fitDurations(scenes, target)`: the person's durations stay; the others are
  scaled and rounded to 0.5 s, the remainder on the longest, so the sum is the
  target.
- `speechSeconds(text, speed)`, `readingCps(text, dur)`: estimates before the
  real voice exists.
- `toneTag(tone)`, `ttsText(scene, voice)`: the text sent to ElevenLabs.
- `mergeSuggestion(current, suggestion)`: a new AI suggestion never overwrites
  what the person locked (line, duration, set, who, recipe, camera, tone).
- `briefChecks(brief, ctx)`: sum vs target, reading speed (no voice), voice vs
  scene and voice vs total (with voice), cast not saved, Library voice on Free,
  Free licence, the number check, credits.
- `briefPrompt(brief, files)`: the message for the assistant.
- Cast parameters ↔ `TOY.character` options (`castToToy`).

Test: `test/anim-brief.test.ts`.

### 2. The project's cast (schema)

`project.cast`: the characters saved in the project (id, name, the toy3d
parameters, the voice: provider, voice id and name, emotion, speed,
variation), and `project.narrator` (the narrator's voice). Only adds: the format
version follows the rule in CLAUDE.md (a new version, or the one not released
yet), with its fingerprint, the JSON Schema and the table in
`docs/PROJECT-FORMAT.md`.

### 3. Voices (`src/server/tts.ts`)

Through the ElevenLabs keys the person already has (Settings › Transcription),
with the same failover (`withKeyFailover`):

- `GET /api/tts/voices`: the account's tier and credits (null when the key cannot
  read them), its voices and the Portuguese/English shared voices, each with
  `usable` (false for a Library voice on Free) and a sample URL.
- `GET /api/tts/sample/:voiceId`: the voice's sample, fetched once and cached in
  the settings folder (free: no credits).
- `POST /api/tts/speak {voiceId, text, model, speed, stability}`: the audio and
  its word timings, cached by content in `.chris-cache` (the same text and
  settings are never paid for twice).

Tests use a fake ElevenLabs (`ttsFetch`), never the real one.

### 4. The AI suggestion and the approval (`src/server/anim-wizard.ts`)

- `POST /api/anim/suggest`: one Agent SDK query with no tools and a JSON answer
  (the `text-ai.ts` pattern: zod, one retry with the problem), from the idea,
  the words said in the stretch, the duration, the project's cast and the
  choices already made; answers the understood points, the type and format, the
  roles (an existing cast member or a new character), the scenes with two
  alternative lines each, the content fields and the number check. The window
  merges it with `mergeSuggestion`.
- `POST /api/anim/approve`: creates `<animations>/<name>/` (named in the app's
  language), writes `brief.json` and copies the scenes' voice files and timings
  into it, and returns the assistant's message (`briefPrompt`).

Tests: fake agent, fake ElevenLabs.

### 5. The window (`web/src/ui/anim-wizard.ts`)

The five steps above, opened by the top bar's **Animation** button. The
interface rule holds: short labels, tooltips (`data-tip`) for the explanations,
state marks for the checks. Every text in the four languages
(`src/i18n/messages/animWizard.ts`). Voice samples play through
`/api/tts/sample`; "listen to this scene" through `/api/tts/speak`. Approving
calls `/api/anim/approve` and sends the message to the assistant
(`api.chatSend`), opening the chat.

Test: `test/anim-wizard-ui.test.ts` (headless browser, fake agent, fake
ElevenLabs): open, suggest, change a line (it stays after "Redo"), approve, the
chat receives the brief.

### 6. The assistant side

- A reference in the HyperFrames skill, `references/brief.md`: what
  `brief.json` holds, that it is already approved (no new beat sheet), the
  locks, the voice files and their timings (each scene starts at its voice),
  Editable (one element per piece with `data-start`/`data-duration`, texts,
  numbers and colours as variables the inspector edits) vs AI only, the recipes.
- `chriscut-3d`: a brief replaces the beat-sheet approval; the cast's
  parameters go straight to `TOY.character`.
- Docs: `docs/ARCHITECTURE.md`, `CLAUDE.md`.

### 7. Checks and the pull request

`npm run typecheck`, the new tests and the ones the change touches
(agent skills, chat, schema, doc version), `npm run build`; then the pull
request.

## Out of this round

- The 53-recipe catalog as ready-made components: the recipe is a name and a
  description the assistant reads in the skill; the components come later.
- Drawn storyboard frames in step 5: the storyboard shows each scene's text,
  set, recipe and cast; "3 options of the first frame" comes later.
- Lip-sync and the person's own narration driving the scenes word by word:
  the brief says so and the assistant uses the transcript, without a new
  engine.
