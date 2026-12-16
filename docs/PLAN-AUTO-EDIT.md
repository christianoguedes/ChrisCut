# Auto edit: plan and skill draft

Status (Dec 2026): **built** (see `docs/PLAN-BUILD.md` for what was delivered and `docs/ARCHITECTURE.md`, "Auto edit", for how it works). This document is the design it started from; where the two differ, the code and the architecture notes are right: there is no `list_moments` tool, the chips are kept per project in the browser (`localStorage`), the checkpoint is `.chris-cache/<auto edit>/<project file name>/checkpoint-<id>.json`, and the card's request box sends with Ctrl/Cmd+Enter. Prototypes: the design canvas "ChrisCut — busca semântica (protótipos)", boards 5 and 6 (auto edit) and 1 (the button on the timeline). Related: `docs/PLAN-SEMANTIC-SEARCH.md` (visual log, footage search, moments), `docs/PLAN-AI.md` (assistants).

## 1. Summary

Auto edit is a request to the assistant. It is not a separate dialog or engine.

- **Entry point.** A green **Auto edição** button with a magic wand on the timeline toolbar.
- **What happens on click.** The chat opens (it was hidden, or it is a new conversation) with a card that explains auto edit, a row of option chips and the request box.
- **Material.** Everything on the timeline goes into the edit.
- **Preparation.** Before editing, the assistant transcribes the clips that have no transcript yet and makes the visual log (decupagem) of the ones that have none.
- **Building.** It then builds the edit with **every capability of ChrisCut**: cuts, order, speed, framing, crop, blurred backdrop, background removal, chroma key, keyframes, animations (HyperFrames, Remotion when installed), subtitles and their animation, lower thirds, music from the catalog, ducking, voice cleanup, resources, and later narration and footage search.

What the assistant knows, from strongest to weakest:

1. what the person writes in the chat (this request and the conversation so far);
2. the chips;
3. the project memory;
4. the global memory;
5. the skill's defaults.

## 2. Interface

### 2.1 The button

- **Place.** It sits on the timeline toolbar, right side, before the zoom buttons. It is green (`linear-gradient(135deg, #34b36a, #23874c)`) with a wand icon and the label "Auto edição": the only coloured button there, so it reads as a different kind of action from the tools.
- **Tooltip.** "Builds the edit from everything on the timeline". With an empty timeline it is disabled, and the tooltip says to add files first.
- **Pressed state.** While the auto edit card is open in the chat, the button stays pressed and every clip on the timeline gets a green outline: that is the material.

### 2.2 The card in the chat

The chat opens docked as usual (the same `ChatPanel`). If the current conversation already has messages, it starts a new one ("Auto edit · <date>") so the request does not mix with an unrelated conversation. The card holds:

- A short explanation: "I build the video with everything on the timeline. First I transcribe the speech and make the visual log of what is still missing. I follow what you write, the options marked below and the project and global memories. I can use any ChrisCut feature. Everything comes back with Ctrl+Z."
- **Status marks.** One line of small marks with tooltips, no sentences: number of files; how many still need transcription; how many still need a visual log; how many memory items will be used.
- **Chips.** Toggle chips: "+ Name" when off, a green "✓ Name" when on. See 2.3.
- **Request box.** A box with a green **Editar** button. Enter sends.

The chips the person used last are remembered for the project (`chat.json`, next to `screens`), not in the memory files: they are UI state, not knowledge.

### 2.3 Chips

The first five are the ones asked for; the rest are suggestions. They all sit in one wrapping row; the rarer ones go behind a "mais…" chip.

| Chip | Meaning for the assistant | Main tools / fields |
|---|---|---|
| + Legendas | captions for all speech, in the project's caption style (or the memory's) | `subtitles`, `chriscut-subtitles` skill |
| + Narrador | a narration track written by the assistant and spoken by a synthetic voice, over b-roll | new `generate_narration` (section 5) |
| + Animações | titles, callouts, end card, transitions where they help | HyperFrames (or Remotion), `add_hyperframes` |
| ⏱ Duração [N] s | target length in seconds (an editable number inside the chip) | `cut_script_ranges`, trims |
| + Ordem da timeline | keep the clips' order as they are on the timeline; only trim and cut inside them | constraint on the plan |
| + Música | music from the catalog (or the timeline's own), with ducking | `search_music`, `use_music`, `audio.duck` |
| + Cortar pausas | remove long pauses, fillers and bad takes | transcript cuts |
| + Tarjas com nomes | a lower third the first time each person speaks (names from the memory or asked once) | HyperFrames `role: "tarja"`, variables |
| + Gancho no início | the strongest moment in the first 3 s | visual log, moments |
| + Melhorar voz | `audio.voice` on the speech clips | `audio.voice` |
| Enquadrar 9:16 (or the other format) | change the format and frame each clip (crop/zoom/backdrop; auto reframe when it exists) | `format`, `transform`, `backdrop`, `crop` |
| mais… | remover fundo, logo no fim, ritmo calmo/dinâmico, só os melhores takes, zoom nas falas, usar também mídia fora da timeline | `cutout`, resources, keyframes, `search_footage` |

The chips are not a form. They turn into one structured block in the message (section 3.2), so the assistant can weigh them against the text: if the text says "no music" and the chip is on, the text wins.

### 2.4 While it runs and when it ends

- **While it runs.** A step list in the chat, with `stateBadge`-like marks:
  1. memories;
  2. transcription per file (%);
  3. visual log per file (%);
  4. plan;
  5. build;
  6. check.

  "Parar" stops it. Work already done stays, and can be undone in one step.
- **When it ends.** A short report:
  - the duration;
  - the shot list with timeline times and thumbnails;
  - chips for what was used (each with a tooltip on where it came from, e.g. "caption style: project memory");
  - "Anotei na memória do projeto" when something was saved.
- **Refinement chips** (follow-up requests): "Mais curto", "Mais calmo", "Outra música", "Outra abertura".
- **Undo.** A **Desfazer auto edição** button.

## 3. What goes into the assistant's context

### 3.1 Every prompt: the whole capability set

The person's rule: the assistant must know everything ChrisCut can do, in every prompt, not only for auto edit.

**Today.** The system prompt (`systemPrompt` in `src/server/chat.ts`; the ACP assistants get the same text) already carries:

- the whole project manual (`docs/PROJECT-FORMAT.md`), which covers every schema field: `crop`, `backdrop`, `cutout`, `chromaKey`, `audio.voice`, `audio.duck`, keyframes, transitions, subtitles, render;
- the engines section;
- the skills list;
- the transcription and script sections;
- the memories.

The MCP tool descriptions cover the jobs.

**What is missing.**

- One place that says, feature by feature, **what exists, how to use it, and whether it works on this machine right now**: an ElevenLabs key is set; the local whisper model is downloaded; Remotion is installed; the visual index is ready; it runs on the GPU or on the CPU.
- What each feature costs: time, credits, frames sent out.

Today the assistant learns those things by failing.

**Proposal: a capability catalog.**

- `src/core/capabilities.ts` (pure, no Node) declares each capability:
  - id;
  - what it does, in one line;
  - how to use it: the schema path or the tool;
  - prerequisites;
  - cost;
  - which skill to read.
- The server fills in the live state of each one (`ready`, `needs key`, `needs download`, `not installed`, `running`).
- `systemPrompt` renders it as a compact table, "## What ChrisCut can do here", on every turn. It is about 1–2 KB, next to the manual, which stays.
- A test (`test/capabilities.test.ts`) fails when a schema feature (a property of `Clip`, `audio`, `subtitles.style`…) or an `editor` MCP tool has no catalog entry. A new feature then cannot be forgotten by the assistant.
- Features that are planned but not built (footage search, narration, auto reframe) enter the catalog only when they ship, so the assistant never promises them.

### 3.2 The auto edit request

The interface sends the person's text plus an `<auto-edit>` block. It is built on the server from the project, like the `<editor>` block:

```text
<auto-edit>
options: captions=on narration=off animations=on duration=30 keep_order=off music=on cut_pauses=on lower_thirds=off hook=off voice=off format=keep
material (timeline order):
  1. clip c3 "skate.webm" 0:34–0:54 → timeline 0:00–0:20, track Skate, speech: yes, transcript: ready, visual log: ready (16 scenes)
  2. clip c7 "entrevista-reitora.mp4" 2:10–2:29 → timeline 0:12–0:31, track Entrevista, speech: yes, transcript: missing, visual log: missing
  3. clip c9 "logo-gravity.png" → timeline 0:49–0:55, track Logo
  4. clip c1 "trilha-downhill.mp3" → timeline 0:00–0:55, track Música, ducking: on
format: 1920×1080 30 fps; current length 0:55
</auto-edit>
```

The conversation history, both memories and the capability catalog are already in the prompt. The skill (section 4) says how to weigh them.

## 4. The skill: `chriscut-auto-edit` (draft)

It will live at `assets/agent-skills/chriscut-auto-edit/SKILL.md`. It ships **only when the tools it names exist**: until then it would be shown to the assistants and promise things they cannot do. Like `chriscut-subtitles`, it is always visible; it is not an engine. Draft:

```markdown
---
name: chriscut-auto-edit
description: Build a finished edit in ChrisCut from everything on the timeline, when the person presses Auto edit or asks for an automatic edit ("make a 30 s video from this"). Covers what to read first, preparing the material (transcripts, visual logs), planning the story, building it with the editor's tools, checking it and reporting. Read it before any automatic or "do it all" edit.
---

# Auto edit in ChrisCut

## What you have
- The request: the person's text, the <auto-edit> block (options and the material in timeline order) and the conversation so far.
- The project and global memories, and the capability table ("What ChrisCut can do here") with what works on this machine now.
- Every editor tool. Auto edit may use any feature of the editor; pick by what serves the video, not to show features off.

## What wins
1. What the person wrote (in this request, then earlier in the conversation).
2. The options in <auto-edit>.
3. The project memory, then the global memory.
4. The defaults below.
When two conflict, follow the stronger and say so in one line of the report.

## Steps
1. **Checkpoint.** Call begin_auto_edit (one undo step for everything; the person gets "Undo auto edit").
2. **Prepare** (report each step with auto_edit_progress):
   - Transcribe every clip with speech and no transcript (ensure_transcripts: local engine when its model is there, else ElevenLabs when a key is set; if neither, say so and go on without speech-based cuts).
   - Make the visual log of every video clip without one (make_visual_log), unless the person's setting forbids sending frames; then use the local index only (list_moments, search_footage).
   - Run these in parallel; you can read the memories and the transcripts that are ready meanwhile.
3. **Understand.** Read the transcripts (read_transcript / get_script) and the visual logs (read_visual_log). Note: who speaks, the strongest lines, the best shots, the bad takes, the shots that match what is said.
4. **Plan.** Write a short shot list before touching the timeline: opening (hook), body, end; for each, the source (file and time) and why. Fit the duration: speech decides the length; b-roll covers cuts and illustrates. With keep_order, keep the clips' order and only trim and cut inside them. Without a duration, aim for the shortest edit that keeps the story.
5. **Build**, in this order, so later steps see the final timing:
   - cuts and order (cut_script_ranges for speech, patch_project for the rest);
   - b-roll over speech (search_footage, find_similar), framing (transform, crop, backdrop; cutout when a person should stand out over other footage);
   - voice cleanup (audio.voice) when asked or when the memory says so;
   - narration (generate_narration) when on: write the script first, then place it, and duck the music under it;
   - captions (chriscut-subtitles), lower thirds and animations (chriscut-hyperframes first);
   - music last (search_music / use_music with audio.duck), cut to end with the video.
6. **Check.** screenshot at the opening, each transition and the end; get_project for the length; captions in sync; nothing outside the frame; no black gaps; no clip left muted by mistake.
7. **Report.** Duration, shot list with timeline times, what you used and where each choice came from (request, option, memory), what you could not do and why. Save lasting preferences the person stated (not one-off choices) in the project memory.

## Defaults
- Never delete media or files; never touch the original footage.
- Prefer cutting between sentences; never mid-word.
- Captions follow the project's caption style; a new project uses the editor's default.
- Music under speech always has ducking.
- If something blocks the whole edit (no material, no speech and the request needs speech), ask one short question instead of guessing.
```

## 5. New tools and features this needs

| Tool / feature | What | Depends on |
|---|---|---|
| `begin_auto_edit` | saves the project in `.chris-cache/<auto-edit>/<time>.chris` (localized folder name) and marks one undo group; the chat's "Desfazer auto edição" restores it through `PUT /api/project` | — |
| `auto_edit_progress` | step list in the chat card (id, label, state, %) | chat UI |
| `ensure_transcripts` | transcribes a list of assets in parallel, local or ElevenLabs, without suggesting cuts (the cut suggestion of `transcribe_video` is not needed here) | `transcribe.ts`, `whisper.ts` |
| `make_visual_log`, `read_visual_log` | visual log (decupagem) | `PLAN-SEMANTIC-SEARCH.md` 3.1 |
| `search_footage`, `find_similar`, `list_moments` | footage search and moments | SigLIP 2 index |
| `generate_narration` | text → speech file in the project (ElevenLabs Text to Speech with the keys already in Settings; a local voice to be studied, checking each voice's licence) → audio clip, transcript made from the text (exact word timings for captions) | new; `src/server/elevenlabs.ts` |
| auto reframe | follow the subject when changing 16:9 ↔ 9:16 (studied in another session: person detection per shot, smoothing, split screen for two people) | its own plan |
| capability catalog | section 3.1 | — |

## 6. Order of work

1. The capability catalog in the prompt, and its coverage test. This helps every request, not only auto edit.
2. `begin_auto_edit` (checkpoint and undo), `auto_edit_progress`, `ensure_transcripts`; the button, the card and the chips; the skill without the visual tools. This is already useful for spoken videos.
3. Visual log and footage search (the semantic search plan), then add them to the skill.
4. Narration (`generate_narration`).
5. Auto reframe, when its own plan lands.

## 7. Tests

- Fake agent (`test/fake-agent.ts`) and fake ACP agent: the button opens the chat with the card; chips become the `<auto-edit>` block; text wins over chips in the block's order.
- `ensure_transcripts` with `test/fake-whisper.mjs` and the fake ElevenLabs; never the real ones.
- `begin_auto_edit` + undo restores the exact project (byte for byte after formatting).
- Capability catalog coverage (section 3.1).
- Interface strings in the four languages (`src/i18n/messages/<area>.ts`).
