---
name: chriscut-auto-edit
description: Build a finished edit in the ChrisCut video editor from everything on the timeline. Read this first when the message has an <auto-edit> block (the person pressed Auto edit) or asks for an automatic edit ("edit this for me", "make a 30 s video from these files"), and for its follow-ups (shorter, another music, cover a sentence with b-roll, the best take, cut on the beat, chapters, a cover frame, follow a reference video, reframe on the person who speaks). Covers the checkpoint and progress card, preparing the media (transcripts, visual logs), planning, building with the editor's tools in the right order, checking and reporting.
---

# Auto edit in ChrisCut

Auto edit is a request to you, not a separate engine. The person pressed the green **Auto edit** button on the timeline, marked some options and maybe wrote a sentence; or they asked for the same thing in plain words. You build the edit with the same `editor` tools as any other request, and may use **any** feature of the editor that serves the video. Pick features by what the video needs, never to show them off.

## What you have

- **The request.** The person's text, the conversation so far, and the `<auto-edit>` block the editor wrote into the message (after the `<editor>` block):
  - `options:` every option with its value (`captions=on duration=30 music=off…`), then `on:` what each marked option asks for, and `off (…):` the ones not asked for;
  - `media (in timeline order…)`: one line per clip on the timeline: clip id, the file (asset id, name, length), the source range and the timeline range, the track, and for video and audio `sound: yes/no`, `transcript: ready/missing`, `visual log: ready/missing` (only where it applies);
  - the counts, the format (size, fps) and the current length.
  A request in plain words has no block: read the state with `get_project` and take everything on the timeline as the material.
- **The memories**, already in your instructions: the project's and the global one (style, names, habits).
- **What works on this computer**: `get_capabilities` (when you have it) says which features are ready right now (a transcription engine, narration voices, the visual log, the footage search, the animation engines) and what each costs.
- **Every editor tool** and the project file manual in your instructions.

## What wins

1. What the person wrote: this message, then earlier in the conversation.
2. The options of the `<auto-edit>` block. An option that is **off** means "do not do it unless the text asks".
3. The project memory, then the global memory.
4. The defaults at the end of this skill.

When two of them conflict, follow the stronger one and say so in one line of the report ("no music: you wrote it, although the option was on").

## Steps

### 1. Checkpoint

Call `begin_auto_edit({ title })` before the first change (title: a few words, in the interface language). The project as it is now is saved, and the person gets **Undo auto edit** in the chat, which brings everything back in one step (Ctrl+Z still works step by step). From the button the checkpoint already exists and the call returns that same run. Never call it again for a follow-up refinement of the edit you just made: the undo must go back to before all of it.

### 2. Say where you are

`auto_edit_progress({ steps })` draws your steps in the chat card. Send the whole list each time, in order, with short labels in the interface language and a state (`pending`, `running`, `done`, `error`); a `note` for a few words ("2 of 3 files"), `progress` 0–1 when you know it. The usual list:

| id | step |
|---|---|
| `memories` | read the memories and the request |
| `transcripts` | transcription of what is missing (its progress moves by itself while `ensure_transcripts` waits) |
| `visual-log` | visual log of what is missing |
| `plan` | the plan |
| `build` | building the edit |
| `check` | checking it |

Leave out a step that does not apply (no speech: no `transcripts`). Update it when a step starts or ends, not for every tool call.

### 3. Prepare the media

- **Transcripts.** `ensure_transcripts()` transcribes every video and audio file of the timeline that has none (music is left out), side by side, with the engine the person chose in Settings (ElevenLabs online, or Whisper on the computer), and waits. Each file comes back `ready`, `failed` (with the reason: no key, the local model is not downloaded, the file is missing), `skipped` (no sound) or `running` (the wait ended: call it again). A failed file is not fatal: go on without speech-based cuts for it and say so in the report.
- **Visual logs** (when you have the tools: see "Tools that may be missing"). For each video whose line says `visual log: missing`: `make_visual_log` returns contact sheets of the file (frames with the time burned in) and its scene table (with what is said in each scene, when there is a transcript); describe what you see scene by scene and store it with `save_visual_log` (scenes and a summary; long files come in pages). `read_visual_log` gives the text back later, like a transcript of the picture. The frames go to the AI provider the person chose: that is covered by the app's terms, do not ask.
- **In parallel.** Transcriptions run in the background: call `ensure_transcripts({ wait_seconds: 1 })` to start them, make the visual logs meanwhile, then call `ensure_transcripts()` again to wait for the rest.

### 4. Understand

- What is said: `read_transcript({ asset })` (the words of a file with their times in the file; works for any transcribed file) and `get_script` (the words of the edit in timeline order, numbered; the script tools cut by these indices).
- What is seen: `read_visual_log({ asset })`; without it, `screenshot` at a few instants.
- Note who speaks, the strongest lines, the best shots, the bad takes (false starts, repeated lines: the last complete take is usually the good one), and which shots match what is said.

### 5. Plan

Write a short plan in the chat before touching the timeline: the opening, the body, the end; for each part the source (file and time) and why; the length you aim at. A few lines, not an essay.

**Do not wait for approval.** Pressing Auto edit is the agreement: the "ask before you cut" rule of `chriscut-subtitles` does not apply here, because the checkpoint undoes everything. Ask (one short question, then wait) only when:

- something that changes the whole edit is truly ambiguous (two unrelated subjects on the timeline and no hint which one the video is about; names for the lower thirds that are nowhere to be found);
- a step would spend credits the options did not allow: narration when `narrator` is off, the online voice cleaner, anything paid that `get_capabilities` marks as such;
- there is nothing to edit (an empty timeline) or the request needs speech and no file has any.

### 6. Build, in this order

Later steps depend on the timing of the earlier ones, so keep the order.

1. **Cuts and order.**
   - Speech is cut by the script: `get_script`, then `cut_script_ranges` with whole sentences (never mid-word; the clips are cut at word boundaries and everything after moves left on every track). Read `chriscut-subtitles` for how to cut well and how to reach a target length. With `cut_pauses` on, cut pauses of 1 s or more (`[pause N s]` entries), fillers, repetitions and false starts: in an auto edit this option is the person asking for a tight cut, so it takes the place of the 10 s default the other instructions give for pause cuts; with it off, cut only what the story or the target length needs.
   - `duration=N`: aim at N seconds within about 5%. Speech decides the length; remove whole sentences, then trim shots without speech.
   - Order: with `keep_order` on, the clips stay in the order of the block; only trim and cut inside them. Otherwise order by the story (hook, body, end): move clips by their `start` with `patch_project`, or restructure with `update_project`. Everything on the timeline is material, not everything has to stay: remove the clips you do not use (the files stay in the library; never delete files).
   - `best_takes` on: of each repeated passage or shot keep one take (see "Pick the best take" below) and cut the others.
   - Pace: `calm_pace` on means longer shots (4 s and more), soft transitions (a dissolve centered on the cut: `transitionIn` of the right clip), few punch-ins; `dynamic_pace` on means short shots (1 to 3 s), straight cuts, punch-ins and b-roll changes on the stressed words. With neither, let the content decide.
   - `hook` on: the strongest moment plays inside the first 3 seconds (a line or a shot moved or copied to the start: a second clip of the same asset with its own `in`/`out`).
   - Check with `get_project` (the summary's duration and warnings) before going on.
2. **B-roll and framing.**
   - The material is what is on the timeline. With `library_media` on, the files of the library that are not on the timeline (the block counts them as "library files not on the timeline"; `assets` in `get_project`) may be used too, as b-roll; with it off, leave them alone.
   - Shots over speech go on a track above the speaking clip, with `audio.muted: true` (or a low `audio.volume`), from the start to the end of what they illustrate. Find them with `search_footage` (a description of what you want to see) or `find_similar` when you have them; otherwise by the visual logs' scene times. Cover jump cuts with them.
   - Framing is the clip's `transform` (`fit`, `scale`, `x`, `y`), `crop`, `backdrop` (`{ "blur": 0.5 }`: a blurred copy behind a clip that does not fill the frame) and `keyframes` (a slow push-in: `scale` from 1 to 1.08 over the clip). `speech_zoom` on: a punch-in (`transform.scale` about 1.15, or `scale` keyframes) on the key sentences; never set `autoZoom` yourself.
   - `reframe` on: change `/format/aspect` to the target the block names (and drop a custom `width`/`height`), then frame every clip for it. A clip with a person: auto reframe (see "Auto reframe" below), when you have `auto_reframe`. Anything else (no person, a landscape, a screen recording, or no tool): `transform.fit: "cover"` with `x` placed so the subject stays in the frame (check each with `screenshot`), `x` keyframes when the subject moves, or `backdrop` when cropping would lose what matters. Move the captions for the new frame (`subtitles.style.y`, `fontSize`, `maxWidth`). Reframe **after** the cuts and the order are final: the analysis covers what each clip plays.
   - `remove_background` on: `"cutout": {}` on the clip of the person, over other footage or over its own `backdrop`.
3. **Voice.** `voice` on (or the memory asks for it): `audio.voice: { "engine": "local" }` on the clips with speech (free, on the computer). The `"elevenlabs"` engine spends credits: only when asked.
4. **Narration** (`narrator` on, or asked in the text; when you have the tools). Write the script first, for the ear: short sentences, the length the footage allows. `list_voices` gives the voices: use the one the person named, else the one the memories name, else pick one that fits, say which, and note it in the memory (`voice_sample` plays a voice for the person, free). `estimate_narration` tells how long a text will run **before** paying; fit the text to the edit, then `generate_narration` with `voice` (the only call that spends credits): the speech becomes an audio clip on the timeline with a transcript of exact word timings, so captions and the script work on it. Lay the footage over it and duck the music under it.
5. **Captions, lower thirds, animations.**
   - `captions` on: captions for all speech in the project's caption style (`subtitles.style`; a look the memories ask for wins). Read `chriscut-subtitles`: captions are `subtitles.items` with timeline times, the `words` timings `get_script` gives and `clip` = the clip they belong to; make them **after** the cuts, so they are made once. Clips that already had linked captions kept them in step through the cuts.
   - `lower_thirds` on: a lower third the first time each person speaks, a HyperFrames animation placed with `add_hyperframes` and `role: "tarja"`, one animation reused with each clip's `variables` (name, role). Names come from the memories or the conversation; when they are nowhere, ask once for all of them.
   - `animations` on: a title, callouts on key numbers or words, an end card, transitions (resources: `list_recursos`, `use_recurso`), where they help the story. Read the animation engine's ChrisCut skill first (the `chriscut-<engine>` skills `list_skills` shows; the instructions say which engine fits each job). In an auto edit do not ask "editable or adjusted by the AI": follow the memory, else make them the lighter way and say so in the report. `end_logo` on: the logo of the timeline or of the resources at the end.
6. **Music last**, when everything else has its final timing (`music` on, or asked). Use the music already on the timeline when there is one; otherwise `search_music` (by mood, genre and length: pick one at least as long as the edit) and `use_music`, which places it under the whole video at 30% with a fade at the end. Music under speech always has ducking (`audio.duck: {}` on the music clip; music placed by `use_music` has it). End it with the video (`out`, `audio.fadeOut`). With CC BY music, give the credit in the report. `find_beats` (when you have it) gives the beat times of a music file, to cut shots without speech on the beat.

### 7. Check

- `get_project`: the length against the target, the timeline warnings.
- `screenshot` at several instants: the opening (0.5 s), each transition and each cut covered by b-roll, a caption being said (`phrase`), each animation and lower third, the last second. Look for: black gaps, a subject out of the frame, captions over a lower third or cut by the frame's edge, an animation of the wrong size, a clip left muted (or left loud) by mistake.
- **Every auto reframe is validated** (rule, not advice): the steps of "Auto reframe" below, for each reframed clip, before the report. A reframe you did not look at is not done.
- `hyperframes_status` when you made animations. Fix what you find and look again.
- Do not start a final render: only a draft, and only when it helps (`render_video` with `draft: true`).

### 8. Report

Finish with `auto_edit_progress({ steps, report })`: every step in its final state and the **report** the card shows (Markdown, short, in the interface language):

- the length, and the structure with timeline times (opening, body, end);
- what you used and where each choice came from (the text, an option, a memory, a default);
- what you left out or could not do, and why (a file that failed to transcribe, no narration voice, a tool that is not on this computer);
- credits spent (transcription, narration), music credits (CC BY).

Then one short chat message: where to look first and two to four refinements worth trying ("shorter", "another opening", "calmer music"). Save lasting preferences the person stated (not one-off choices of this video) in the project memory.

## Auto reframe

The camera of a video clip follows a person: what a horizontal recording needs in a vertical edit. Two tools, when you have them (`get_capabilities`: `reframe`); the model they use is on the computer and free.

1. **Who to follow.** One person in the picture: `auto_reframe({ clip })` is enough. More than one: `reframe_people({ clip, time })` returns a frame with a numbered box on each person; choose and pass that person's `target` on. The right person is, in this order: the one the person named or described ("the woman on the left"; the memories may say who the host is), the one **speaking** in that clip, the main subject. To know who speaks, take the sentence from `get_script` (its timeline times; a transcript with speakers names them per block) and look at two or three instants inside it: the speaker's mouth moves and the others listen or look at them. When you cannot tell, do not guess: ask once, with the numbered picture's description ("1 on the left in blue, 2 on the right").
2. **One clip, one person.** Two or more people speaking in turns, each to be seen while speaking: `auto_reframe({ clip, follow: "speaker" })` ("Who speaks"). It reads the mouths during the speech, cuts the clip at every change of speaker by itself (one edit, one undo) and frames each piece on the one who speaks; `transition: "smooth"` makes the camera glide to the next person when both are in the same shot (default `"cut"`). It answers `pieces` (`clip`, `timeline`, `followed`: left/centre/right, `sure`, `doubt`, `said`). Every piece with `sure: false`: `reframe_people({ clip, spread: 4 })` shows four frames of it side by side, with how much each person's mouth moves (`mouth`); decide who speaks (mouth open and moving, gestures, who the others look at, what is said) and call `auto_reframe({ clip, target })` with that person's target: instant, and it marks the piece as checked (call it also when the current person is right). When two people speak in one piece for more than about 2 s each, say so instead: the person can cut it. A message with a `<speaker-check>` block asks exactly this for the pieces it lists. Only when "Who speaks" is not available (`get_capabilities` says the face model is missing, or it answers that the faces cannot be read): split the clip yourself at each change of speaker (two clips of the same asset with their own `in`/`out`, between sentences, never mid-word) and reframe each piece with its own target. Pieces of the same file that show the same person: `all: true` does them in one analysis. Quick back-and-forth (turns under about 2 s) or people talking over each other: do not jump between them; use `framing: "wide"`, or frame both by hand (`fit: "cover"`, `scale`, `x`).
3. **Validate, always.** `auto_reframe` answers with `check` times per clip (start, middle, end, after every shot cut and every `switches` entry). `screenshot` each one and confirm:
   - the framed person is the **right one**: the one who speaks at that instant (compare with `get_script`), not the one listening, not a passer-by;
   - they are whole in the frame: head not cut, not glued to an edge, captions and lower thirds not over the face;
   - `target_found: false`, a `switches` entry or a `nobody` range each mean the tracker lost the person there: look at those instants first.
4. **Fix and look again.** Wrong person: `reframe_people` at an instant where the right one is clearly seen (not hidden, not at the edge), then `auto_reframe` with that target. Right at the start and wrong later: split the clip at the instant it goes wrong and reframe the second piece. Camera too nervous or too slow: `smoothness`; too close or too far: `framing`; another person for a clip already analysed: its `target` (all three reuse the analysis, instant). Still wrong after two tries: frame that clip by hand and say so in the report.

In the report, name which clips were auto reframed, who is followed in each, and any clip you framed by hand instead.

## Refinements and undo

- A follow-up ("shorter", "more dynamic", "change the music", "another caption style") continues the same auto edit: do **not** call `begin_auto_edit`; change only what was asked, report the steps and the new report with `auto_edit_progress`, and say what changed.
- "Undo auto edit" is the person's button. If they ask you to undo everything, tell them to press it (or Ctrl+Z); do not try to rebuild the earlier project by hand.
- If the person stops you midway, what is done stays and can be undone in one step. On the next message, read the project again before going on.

## Defaults (when nothing says otherwise)

- The shortest edit that keeps the story; no target length means no padding.
- The story's order, unless `keep_order` is on.
- Cut between sentences; never mid-word. Keep a breath before and after speech.
- Captions follow the project's caption style; a new project uses the editor's default.
- Nothing that was not asked for: no narration, music, animations, lower thirds or format change while their options are off and the text does not ask.
- Free and local before paid and online (local voice cleaning, the transcription engine of the settings).
- Never delete files, never touch the original footage, never write the project file directly, never start a final render.
- The person's language for everything they read (titles, lower thirds, the report); captions in the language spoken.

## Requests this covers

These are requests, not buttons: the editor gives you the tools, you do the work.

- **Cover a sentence with b-roll.** Find the sentence in `get_script` (its first and last word give the timeline times). Find the shot: `search_footage` with what the sentence talks about, or the visual logs. Place it on a track above, from the sentence's start to its end, muted, `transform.fit: "cover"`; the speech goes on underneath. Check with `screenshot({ phrase })`.
- **Pick the best take.** Repeated lines show in the transcript (`read_transcript`; its suggested cuts mark repetitions when the file was analysed). Compare the takes: complete, fluent, the right words, and in the visual log the framing and focus; the last complete one is usually the keeper. Cut the others with `cut_script_ranges` and say which stayed.
- **Cut on the beat.** `find_beats` on the music asset gives beat times in the file; on the timeline a beat at file time `t` is at `clip.start + (t - clip.in) / speed`. Move the cut points of shots without speech to the nearest beat (stronger beats for bigger changes); never move a cut into the middle of a word.
- **Chapters, description, alt text.** From `get_script` and the visual logs: chapters as `0:00 Title` lines with timeline times (the first at 0:00, each at least 10 s), a description, alt text for the video or for a shot. Answer in the chat; write a file in the project folder only when asked.
- **A cover frame.** Choose two or three strong instants (a clear face, the key object, no motion blur; the visual log's key moments), show each with `screenshot({ time })` and say the times. For a file, make a draft render of that instant (`render_video` with `start`/`end` around it) and tell the person where it is.
- **Follow a reference video's rhythm.** Import the reference (`import_media`) without placing it on the timeline, make its visual log (and transcript, when it speaks) and read the pattern: shot lengths, where titles and music come in, how the opening is built. Apply those durations and that structure to this edit's own material.
- **Music by mood.** `search_music` with a mood or genre id (the result lists them) and a length; prefer a track as long as the edit, with a tempo that fits the pace; `use_music`, then check the ducking under speech.

## Tools that may be missing

Some tools belong to features that are not on every computer or version: `get_capabilities`, `make_visual_log` / `save_visual_log` / `read_visual_log`, `search_footage` / `find_similar`, `estimate_narration` / `generate_narration` (and `list_voices` / `voice_sample` for the voices), `find_beats`, `reframe_people` / `auto_reframe`. Call `get_capabilities` first when you have it. When a tool is not in your list, or answers that something is missing (no key, a model not downloaded), carry on without it: use the transcripts, `screenshot` and the project file instead, leave out what cannot be done, and say so in the report. Each tool's own description gives its exact fields.
