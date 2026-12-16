# Build plan: auto edit, visual log, footage search and the import journey

What has to be built to deliver `docs/PLAN-AUTO-EDIT.md` and `docs/PLAN-SEMANTIC-SEARCH.md`, what is reused from the open pull request #1 ("Animation window", branch `claude/animation-wizard`), what must change, and how the work is split. Written in December 2026, before the build; the last section records what was actually delivered.

## 1. What is being built

| # | Feature | In one line |
|---|---|---|
| 1 | Capability catalog | Every prompt tells the assistant everything this editor can do **on this machine** (keys set, models downloaded, engines installed) and what each thing costs. |
| 2 | Auto edit | A green "Auto edit" button on the timeline opens the chat with a card (what it does, chips, a request box). The assistant makes a checkpoint, prepares the media, plans, builds, checks and reports; one click undoes it all. |
| 3 | Visual log (decupagem) | A text log of what is **seen** in a file (scenes with times, a description, a summary). The assistant reads it like a transcript. Made by any assistant; automatic for the media on the timeline. |
| 4 | Narration | Text to speech as a clip on the timeline, with exact word timings for captions. |
| 5 | Beats | The beats of a music file, so the assistant can cut on them. |
| 6 | Footage index and search | A local index of the footage (SigLIP 2) and a search that jumps to the moment: in the timeline, and in a media window for files that are not in the edit yet. |
| 7 | Import journey | Dragging a file into the desktop app references it in place (no copy); background work gives way to the person's work; the cache has a size and a clean button. |
| 8 | Notice on the chat's start screen | Says that what is sent to the assistant, images included, goes to the AI provider. |

Decided with the user and **not** built now: the moment dots on the ruler (set aside); "cover a sentence", "best takes", chapters, alt text, cover image, reference video, music by mood as app features (they are requests to the assistant: the app only gives the tools, and the recipes go in the `chriscut-auto-edit` skill). Already delivered before this plan: the terms of use and privacy policy (About and the installers).

## 2. Reuse from pull request #1 (Animation window)

PR #1 is open, not mergeable as it is (17 commits behind `main`, with conflicts) and belongs to another work in progress. It is **not merged** here. Three of its eight commits are the foundation this plan needs and were taken as they are (`git cherry-pick -x`), so that the PR, when it is updated on top of `main`, sees them as already there:

| PR #1 commit | What it brings | Use here |
|---|---|---|
| `abc8171` Project cast and narrator voice in the project file | `project.cast`, `project.narrator` (schema, manual, format 0.0.2) | The narrator's voice of an auto edit is `project.narrator`; narration reads it as the default voice. |
| `2cc5320` Animation brief | `src/core/anim-brief.ts` (pure): `TTS_MODELS`, speech duration estimates, `fitDurations` | `tts.ts` needs `TTS_MODELS`; the estimates tell the assistant how long a narration will run **before** paying for it. |
| `d78986a` Text to speech | `src/server/tts.ts`: the account's voices by plan, free samples, `/with-timestamps` speech with word timings, cached by content in `.chris-cache/tts` (never paid twice); `eleven.noTts`/`eleven.ttsError`; `test/tts.test.ts` | `generate_narration` is a thin tool over `Tts.speak`. |

What had to change when taking them: the format fingerprint of 0.0.2 (the version is not released yet, so the cast and the narrator went **into** 0.0.2, as the rules ask: `schema/doc-versions.json`, the table line in `docs/PROJECT-FORMAT.md`), and the list of browser-safe modules in `CLAUDE.md`.

Stays in PR #1, untouched (it will merge on its own):

| Piece | Why it stays | What this plan reuses of the idea |
|---|---|---|
| `src/server/anim-wizard.ts` (`/api/anim/suggest`, `/api/anim/approve`) | The wizard's own server | The pattern "the AI drafts around what the person locked, approval writes a brief the assistant builds from" is the same as the auto edit card: chips are what the person locked, the `<auto-edit>` block is the brief. |
| `web/src/ui/anim-wizard.ts`, `anim-wizard.css`, `animWizard.ts` messages | The wizard's window | Voice picker (voices by plan, samples). When PR #1 lands, the auto edit "Narrator" chip should open that same picker instead of only naming a voice. |
| `askValid` / `Runtime` exported from `text-ai.ts` (2 lines) | Part of the wizard's server commit | The automatic visual log needs a one-shot model call **with images**, which `askValid` (text only) does not do; it gets its own small helper. Not taken, to keep that commit whole. |
| `chriscut-3d` skill, the toy3d kit, `references/brief.md` | Animation engines | Nothing; auto edit asks for animations through the existing engines. |

What PR #1 will have to do after this lands: merge `main`, keep its own line for `0.0.2` out of the manual's table (already there) and drop its fingerprint in favour of the one computed after the merge.

## 3. Foundation (done before the packages, on this branch)

Shared seams, so that the packages do not all edit `chat.ts`, `server.ts` and the job queue at once:

- **`src/server/chat-extensions.ts`**: `ChatExtension { tools, label?, prompt? }`. A feature keeps its assistant tools in its own file and hands them over through `ChatHost.extensions` (wired in `server.ts`). Every assistant sees them (Claude through the Agent SDK, the others through the editor's MCP over HTTP). `chat.ts` itself only changes for what is truly the chat's (the `<auto-edit>` block).
- **`src/server/background-lane.ts`**: the lane for work the app does on its own. One task at a time, cooperative (`await ctx.turn()` between units of work), holding while the person's jobs run (`busy`), on battery (`onBattery`) or paused by the person. `LaneState` goes in the snapshot for the single activity mark. Covered in `test/background-lane.test.ts`.
- **`src/server/file-fingerprint.ts`**: identity of a media file by content (size + three 1 MiB samples), so the index and the visual log survive a rename or a move.
- Job kinds `visual-log`, `footage`, `narration` in `Job` / `JobSummary`.

## 4. Work packages

Each package owns its files; the shared ones (`server.ts`, `types.ts`, `settings.ts`, `folder-names.ts`, the i18n index, `web/src/main.ts`) only get additive lines. Rules for all: the four interface languages through `t()`, no text clutter (tooltips, icons, state marks), Node's `path`, folders named through `folderName`/`localizedPath`, tests with the fakes only (fake agent, fake ACP agent, fake ElevenLabs, fake whisper, fake model server), `expect.poll` instead of waits.

### A. Capability catalog, narration, beats

- `src/core/capabilities.ts` (pure): the list of what the editor can do. Each entry: id, what it is for, how to use it (schema fields and/or tools), what it needs (nothing, an ElevenLabs key, a downloaded model, an installed engine, the desktop app), cost (free and local, credits, slow). `src/server/capabilities.ts`: the live state on this machine and the `ChatExtension` whose `prompt()` writes the section "What this editor can do here"; a `get_capabilities` tool gives the same on demand (state changes during a conversation).
- `test/capabilities.test.ts`: coverage. Every optional feature field of the schema (clip, audio, subtitles, project) and every editor tool is named by a capability or by an explicit ignore list, so a new feature cannot be forgotten.
- `src/server/narration.ts`: `list_voices` and `generate_narration` (text, voice or `project.narrator`, model, speed) → an audio file in the project's narration folder (new folder kind), an asset, optionally a clip on the timeline, and a transcript made from the word timings, so captions and the script work on it. Estimates first (`anim-brief.ts`); credits are spent only by `generate_narration`.
- `src/core/beats.ts` (pure: onset envelope → tempo and beat times) and `src/server/beats.ts` (`find_beats` for an audio or video asset; PCM through ffmpeg; cached in `.chris-cache`).
- Terms: narration text goes to ElevenLabs; check that `assets/terms/terms.txt` says so.

### B. Auto edit

- `src/core/auto-edit.ts` (pure): the chips (options with defaults), and the `<auto-edit>` block built from them. Priority, stated in the block: the person's text, then the chips, then the project memory, then the global memory, then the defaults.
- `src/server/auto-edit.ts`: the `ChatExtension` with `begin_auto_edit` (checkpoint of the project file in `.chris-cache/<auto-edit>/`, one per run), `auto_edit_progress` (the step list the card shows), `ensure_transcripts` (transcribes what is missing, in parallel, with the engine set in Settings; no cut suggestions); routes to read the state and to undo (restore the checkpoint through the same path as `PUT /api/project`).
- `chat.ts`: a message may carry the auto edit options; the server builds the block (never the browser).
- Web: the green button with the wand on the timeline toolbar (opens the chat if hidden); the card in the chat (short explanation, state marks for "transcribed" and "visual log", the chips, the request box with the green "Edit"); the running state (steps with progress) and the done state (report, refinement chips, "Undo auto edit").
- `assets/agent-skills/chriscut-auto-edit/SKILL.md` (always visible, like `chriscut-subtitles`): the steps (checkpoint, prepare, understand, plan, build in order: cuts, b-roll and framing, voice, narration, captions and lower thirds and animations, music last; check with screenshots; report), the defaults, and the recipes for the requests that are not app features.
- The notice on the chat's start screen (item 8).

### C. Visual log

- `src/core/visual-log.ts` (pure, browser-safe): the log's shape, its text for the model, the plan of scenes and contact sheets (shot changes plus a frame at least every few seconds; a cap for long files).
- `src/server/visual-log.ts`: shot detection and contact sheets through ffmpeg (a grid of frames with the time burned in), the cache in `.chris-cache/<visual log>` keyed by the file fingerprint, the state in the snapshot, the tools:
  - `make_visual_log(asset, page?)` returns the sheets as images plus the scene table (and what is said in each scene, when there is a transcript); the assistant describes and calls
  - `save_visual_log(asset, scenes, summary)`; and
  - `read_visual_log(asset)` gives the text.
  This path works with **every** assistant, because the images travel in the tool result.
- Automatic: for the media on the timeline, in the background lane, through a one-shot request with images to the assistant in use (Claude through the Agent SDK; an ACP assistant when it accepts images; otherwise the log waits for the chat). A setting turns it off. Covered by the app's terms (no gate, as decided).
- Web: a small state mark on the library item, and "Visual log" in its context menu (make, redo, read).

### D. Footage index and search

- Model: SigLIP 2 base patch16-256, fp16 ONNX (vision 186 MB, text 565 MB), never shipped: downloaded on demand with `src/server/model-download.ts` (the YOLOX pattern: pinned URL, size, SHA-256, resumable, removable), offered in the first-run setup and at the first search. `CHRIS_SIGLIP` points at a folder with the files (development, tests of the real model).
- `src/core/siglip-tokenizer.ts` (pure): the Gemma SentencePiece tokenizer (lowercase, EOS, padded to 64), checked against the reference implementation.
- `src/core/footage-search.ts` (pure): the index format (one 768-number vector per second), search (cosine against the text or an image vector), hits merged into ranges, file time mapped to timeline time through the clips.
- `src/server/footage-index.ts`: frames at 1 per second through ffmpeg, the vision model through `onnxruntime-node`, the cache in `.chris-cache/<footage index>` keyed by the fingerprint, in the background lane; `src/server/footage.ts`: routes and the tools `search_footage` and `find_similar`.
- Search always answers: without the model, or for files not indexed yet, it searches the transcripts and the visual logs as text, and says how much it looked at.
- **Done (server half):** everything above up to the HTTP API and the assistant's tools, tested; described in `docs/ARCHITECTURE.md` ("Footage index and search"). What changed from this plan: the picture is resized with the **bilinear** scaler after the conversion to RGB (the model's `preprocessor_config.json` says `resample: 2`, which is PIL's bilinear, not bicubic; measured, embedding cosine 0.9997 against that reference, 0.985 with bicubic); the index stores **half floats** (5.5 MB per hour; int8 changed the first result of 3 of 32 queries, half floats of none); one file at a time in the lane, so the order is looked at again after every file; the visual log is an optional provider (`FootageHost.visualLog`), absent until package C gives one.
- Web: the search in the timeline (field, results with a thumbnail and time, Enter jumps the playhead), the media window (player, search, pick a range, add to the timeline), the model's line in Settings and in the setup, the single activity mark with pause.
- **Done (web half):** all of the line above, tested in `test/footage-ui.test.ts`; described in the "Interface" bullet of `docs/ARCHITECTURE.md` ("Footage index and search"). What changed from the plan: the media window is a modal dialog (not a floating window) and closes when its part is added; the moment dots on the ruler were set aside.

### E. Import journey

- Desktop app: a drop from the system registers the file where it is (the path from Electron's `webUtils.getPathForFile`, through `window.chrisDesktop`), like the "＋" dialog; a setting keeps "copy into the project". The browser keeps uploading.
- Settings: the size of the project's cache by kind, and cleaning. What cost money or long work (transcripts, text to speech, the voice isolator) is never cleaned without being named.

## 5. Order, review and delivery

1. Foundation (section 3) and the reuse from PR #1 (section 2).
2. Packages A, B, C, E and the server half of D in parallel, each in its own git worktree; then the web half of D.
3. Integration on `claude/eager-lovelace-me8kcq`: merge each package, resolve the shared files, update `CLAUDE.md` and `docs/ARCHITECTURE.md`.
4. Review: a code review of the whole diff, then `npm run typecheck`, `npm run build` and the full `npm test`.
5. Push to `main`.

## 6. Open points

- **Where the SigLIP 2 files are downloaded from: settled.** The public repository `onnx-community/siglip2-base-patch16-256-ONNX` on Hugging Face, pinned to commit `d1114256522a37ffa257a0a58017348ab0058db2` (sizes and SHA-256 in `FOOTAGE_MODEL`, `src/server/footage-model.ts`), was checked against our export: the vision file takes `pixel_values` and gives `pooler_output` (768 numbers, not normalised), cosine 0.9999999 against our export and 0.9999993 against the reference embedding on the reference pixels, 1.00000 on 8 real frames; the text file takes only `input_ids` (64 ids, padded with 0, no attention mask), cosine 1.000000 against our export on 7 texts in four languages and against the reference embedding; `tokenizer.model` has other bytes than our Gemma file but the same 256 000 pieces except one unused user-defined piece (id 255999), and gives the same ids. Our own tokenizer gives the reference implementation's ids on 519 of 519 strings.
- The `weak` mark (a hit that may not be there) is a threshold measured on one video (text queries: lift under 0.06; "more like this": under 0.08). It needs more footage to be trusted.
- The memory rule "do not load the text side (1.2 GB) while a render or a local transcription runs" is not enforced: the text side loads at the first query and is released after 5 idle minutes.
- Speed on Apple Silicon and on Windows with a GPU was not measured (only 4 x86 cores: about 7 minutes per hour of footage with all four, 12 with two). The product uses at most half the cores (two there), and on that machine shared with other work it took 290 to 470 ms per frame (17 to 28 minutes per hour). The model runs on the processor: the Core ML and DirectML providers were not tried with it.
- The installers' license page was compiled but not seen on a real Windows or Mac install.
