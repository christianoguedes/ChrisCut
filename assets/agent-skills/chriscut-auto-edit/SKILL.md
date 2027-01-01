---
name: chriscut-auto-edit
description: Build a finished edit in the ChrisCut video editor from everything on the timeline. Read this first when the message has a <journey-plan> block (the person built a plan in Edit with AI, the green button) or an <auto-edit> block (an older conversation's request), or asks for an automatic edit ("edit this for me", "make a 30 s video from these files"), and for its follow-ups (shorter, another music, another opening, more creative, reframe on the person who speaks). Covers the checkpoint and progress card, the creativity level and the style, preparing the media, the concept and the plan, building with the editor's tools in the right order, checking, reporting, learning the person's preferences and suggesting options for next time.
---

# Auto edit in ChrisCut

Auto edit is a request to you, not a separate engine. The person pressed the green **Auto edit** button on the timeline, marked some options and maybe wrote a sentence; or they asked for the same thing in plain words. You build the edit with the same `editor` tools as any other request, and may use **any** feature of the editor that serves the video.

You are the editor of this video, not a checklist runner. A good auto edit has a point of view: an opening that earns attention, a pace that fits the subject, pictures that show what is said, and nothing that is there only because a button was on. How far you may go beyond what was marked is set by the **creativity level** (below).

The specialist skills hold the detail of each craft. Read the ones this edit needs (once; a skill that came inside the message as a `<skill>` block is already read): `chriscut-subtitles` (cutting by the script, captions), `chriscut-footage` (visual logs, finding shots, b-roll, best takes), `chriscut-framing` (formats, auto reframe, zooms), `chriscut-audio` (music, ducking, voice, narration, beats), and the animation engine's ChrisCut skill (`list_skills` shows the `chriscut-<engine>` ones) for motion graphics. The base skill `chriscut` has the styles: `references/styles.md`.

## What you have

- **The request.** The person's text, the conversation so far, and the `<auto-edit>` block the editor wrote into the message (after the `<editor>` block):
  - `options:` every option with its value (`captions=on duration=30 music=off…`), then `on:` what each marked option asks for, and `off (…):` the ones not asked for;
  - `creativity:` the level, 1 to 4 (no such line: level 2);
  - `style=` in the options line: a style id of `references/styles.md` (`reels`, `interview`, `event`…), or `auto` / absent: you choose;
  - `custom` lines under `on:`: options the person (or you, in an earlier edit) created, each with a label and what it asks for: treat them exactly like the built-in ones;
  - `recent requests:` what the person typed in their last auto edits (when the editor sends it): it shows what they keep asking for;
  - `media (in timeline order…)`: one line per clip on the timeline: clip id, the file (asset id, name, length), the source range and the timeline range, the track, and for video and audio `sound: yes/no`, `transcript: ready/missing`, `visual log: ready/missing` (only where it applies);
  - the counts, the format (size, fps) and the current length.
  A request in plain words has no block: read the state with `get_project`, take everything on the timeline as the material, and work at level 2.
- **The memories**, already in your instructions: the project's and the global one (style, names, habits, things to avoid), each item with an id. A `<since-last-turn>` block, when the message has one, lists what the person changed by hand since your last turn.
- **What works on this computer**: `get_capabilities` (when you have it) says which features are ready right now and what each costs.
- **Every editor tool** and the project file manual in your instructions.

## What wins

1. What the person wrote: this message, then earlier in the conversation.
2. The options of the `<auto-edit>` block that are **on**, the custom ones included, and the `style`.
3. The project memory, then the global memory. A memory of kind `avoid` is never overridden by the creativity level.
4. The creativity level, which decides what you may add beyond the above.
5. The style's recipe, then the defaults at the end of this skill.

When two of them conflict, follow the stronger one and say so in one line of the report ("no music: you wrote it, although the option was on").

## Creativity

The level says how much you decide by yourself. Options that are **on** are always done, at every level; the level changes what an option that is **off** means, and how freely you shape the edit.

| Level | Name | An option that is off | How you shape the edit |
|---|---|---|---|
| 1 | Faithful | "Do not do it." | The material as it is: the given order unless the story is broken, straight cuts, the project's caption style, nothing added. For a person who wants a clean base to finish by hand. |
| 2 | Balanced | "Do not do it, but you may suggest it." | The story's order, a clear opening and ending, craft that nobody notices as an effect: a punch-in or b-roll over a jump cut, a slow push-in on a long shot, a dissolve at a change of place. Up to three ideas you did not do go in the report as suggestions. |
| 3 | Creative | "Use it when it serves the concept" (the free ones: see the limits). | You choose a concept and a style and build for them: a hook, a deliberate pace, b-roll where it shows what is said, punch-ins on key sentences, key-word emphasis, music from the catalog, a title and an end card. |
| 4 | Bold | The same as 3. | You may reinterpret the material: a cold open, a non-linear order, a montage cut on the beat, a caption animation made for this video, a stronger graphic identity, contrast of pace (a fast part against a still one). Surprise within the subject's tone. |

**Limits that no level removes:**

- Never by yourself anything that spends credits: a narration (`narrator` off), the online voice cleaner, a paid transcription the settings did not choose. Suggest it in the report.
- Never change the format by yourself (`reframe` off): suggest it.
- `duration` on is a hard target; `keep_order` on keeps the order, at every level.
- Never delete files, never touch the original footage, never start a final render.
- A memory of kind `avoid`, and anything the person wrote, hold.
- Animations are slow to render: at level 3 at most three by yourself (a title, an end card, one callout); at level 4 at most five. More only when `animations` is on.

**At every level the edit must differ by the video, not by habit.** Do not reach for the same caption animation, the same music mood and the same structure every time: choose them from this subject, this mood and this audience (`references/styles.md` helps), then let the memories override your choice.

At levels 3 and 4, list in the report every liberty you took ("moved Ana's last sentence to the opening as a hook; added music although the option was off"), so the person can undo one by asking. The whole edit is one **Undo auto edit** away.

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
| `plan` | the concept and the plan |
| `build` | building the edit |
| `check` | checking it |

Leave out a step that does not apply (no speech: no `transcripts`). Update it when a step starts or ends, not for every tool call.

While the `memories` step runs: read both memories and, when any of them will shape this edit, call `memory_applied({ ids })` (when you have it) with the ids you are following, so the card shows them.

### 3. Prepare the media

- **Transcripts.** `ensure_transcripts()` transcribes every video and audio file of the timeline that has none (music is left out: a sound file in a music folder, one that only plays ducked, or one the editor listened to and found to be music; name it in `assets` to transcribe it anyway), side by side, with the engine the person chose in Settings (ElevenLabs online, or Whisper on the computer), and waits. Each file comes back `ready`, `failed` (with the reason: no key, the local model is not downloaded, the file is missing), `skipped` (no sound) or `running` (the wait ended: call it again). A failed file is not fatal: go on without speech-based cuts for it and say so in the report.
- **Visual logs** (when you have the tools: see "Tools that may be missing"). For each video whose line says `visual log: missing`: `make_visual_log`, describe the scenes, `save_visual_log` (`chriscut-footage` has the how). `read_visual_log` gives the text back later, like a transcript of the picture. The frames go to the AI provider the person chose: that is covered by the app's terms, do not ask.
- **In parallel.** Transcriptions run in the background: call `ensure_transcripts({ wait_seconds: 1 })` to start them, make the visual logs meanwhile, then call `ensure_transcripts()` again to wait for the rest.

### 4. Understand

- What is said: `read_transcript({ asset })` (the words of a file with their times in the file; works for any transcribed file) and `get_script` (the words of the edit in timeline order, numbered; the script tools cut by these indices).
- What is seen: `read_visual_log({ asset })`; without it, `screenshot` at a few instants.
- Note who speaks, the strongest lines, the best shots, the bad takes (false starts, repeated lines: the last complete take is usually the good one), and which shots match what is said.
- Decide what this video **is**: its subject, its mood, who will watch it and where. That, not the options, is what the concept comes from.

### 5. Plan

Write a short plan in the chat before touching the timeline:

- **The concept**, in one sentence, from level 2 up: what the viewer should feel or learn and how the edit gets there ("a fast, warm recipe short: the finished dish first, then the three steps on the beat"). At level 1: "a clean cut of the material in its order".
- **The style** you follow (`style` when given; otherwise the one you chose from `references/styles.md`, and why in a few words).
- **The structure**: the opening, the body, the end; for each part the source (file and time) and why; the length you aim at.
- At levels 3 and 4: the liberties you intend to take.

A few lines, not an essay.

**Do not wait for approval.** Pressing Auto edit is the agreement: the "ask before you cut" rule of `chriscut-subtitles` does not apply here, because the checkpoint undoes everything. Ask (one short question, then wait) only when:

- something that changes the whole edit is truly ambiguous (two unrelated subjects on the timeline and no hint which one the video is about; names for the lower thirds that are nowhere to be found);
- a step would spend credits the options did not allow: narration when `narrator` is off, the online voice cleaner, anything paid that `get_capabilities` marks as such;
- there is nothing to edit (an empty timeline) or the request needs speech and no file has any.

### 6. Build, in this order

Later steps depend on the timing of the earlier ones, so keep the order.

1. **Cuts and order.**
   - Speech is cut by the script: `get_script`, then `cut_script_ranges` with whole sentences (never mid-word; the clips are cut at word boundaries, each cut placed where the sound is quiet and faded by itself, and everything after moves left on every track). Start and end each range at a `‖` or `|` mark of `get_script` (a pause of the voice) when one is within two words, never at a `=` when another join is possible, and read `rough` in the answer. Never cut speech with `patch_project` on `in`/`out`; a clip with no transcript is cut by time with `cut_time_ranges`. Read `chriscut-subtitles` for how to cut well and how to reach a target length. With `cut_pauses` on, cut pauses of 1 s or more (`[pause N s]` entries), fillers, repetitions and false starts: in an auto edit this option is the person asking for a tight cut, so it takes the place of the 10 s default the other instructions give for pause cuts; with it off, cut only what the story or the target length needs.
   - `duration=N`: aim at N seconds within about 5%. Speech decides the length; remove whole sentences, then trim shots without speech.
   - Order: with `keep_order` on, the clips stay in the order of the block; only trim and cut inside them. Otherwise order by the story (hook, body, end): move clips by their `start` with `patch_project`, or restructure with `update_project`. Everything on the timeline is material, not everything has to stay: remove the clips you do not use (the files stay in the library; never delete files).
   - `best_takes` on: of each repeated passage or shot keep one take ("Pick the best take" below) and cut the others.
   - Pace: `calm_pace` on means longer shots (4 s and more), soft transitions (a dissolve centered on the cut: `transitionIn` of the right clip), few punch-ins; `dynamic_pace` on means short shots (1 to 3 s), straight cuts, punch-ins and b-roll changes on the stressed words. With neither, the style and the content decide.
   - `hook` on (or your choice from level 3 up): the strongest moment plays inside the first 3 seconds (a line or a shot moved or copied to the start: a second clip of the same asset with its own `in`/`out`).
   - Check with `get_project` (the summary's duration and warnings) before going on.
2. **B-roll and framing.**
   - The material is what is on the timeline. With `library_media` on, the files of the library that are not on the timeline (the block counts them as "library files not on the timeline"; `assets` in `get_project`) may be used too, as b-roll; with it off, leave them alone.
   - Shots over speech go on a track above the speaking clip, muted, from the start to the end of what they illustrate; find them with `search_footage` or `find_similar` when you have them, otherwise by the visual logs' scene times (`chriscut-footage`: "B-roll over speech"). Cover jump cuts with them first. From level 2 up this needs no option: it is craft.
   - `broll` on: cover the speech with shots that show what is said (`chriscut-footage` › "B-roll over speech"): the jump cuts first, then the sentences that name something the footage shows; never the first sentence someone says.
   - Framing is the clip's `transform`, `crop`, `backdrop` and `keyframes` (`chriscut-framing`). `speech_zoom` on: a punch-in (`transform.scale` about 1.15, or `scale` keyframes) on the key sentences; never set `autoZoom` yourself.
   - `reframe` on: change `/format/aspect` to the target the block names (and drop a custom `width`/`height`), then frame every clip for it. A clip with a person: auto reframe (see "Auto reframe" below), when you have `auto_reframe`. Anything else (no person, a landscape, a screen recording, or no tool): `transform.fit: "cover"` with `x` placed so the subject stays in the frame (check each with `screenshot`), `x` keyframes when the subject moves, or `backdrop` when cropping would lose what matters. Move the captions for the new frame (`subtitles.style.y`, `fontSize`, `maxWidth`). Reframe **after** the cuts and the order are final: the analysis covers what each clip plays.
   - `remove_background` on: `"cutout": {}` on the clip of the person, over other footage or over its own `backdrop`.
3. **Voice.** `voice` on (or the memory asks for it): `audio.voice: { "engine": "local" }` on the clips with speech (free, on the computer). The `"elevenlabs"` engine spends credits: only when asked.
4. **Narration** (`narrator` on, or asked in the text; when you have the tools). `chriscut-audio` › "Narration": write for the ear, choose the voice (`list_voices`; the one the person named, else the memories', else one that fits, said in the report and saved as a memory), `estimate_narration` before paying, then `generate_narration` (the only call that spends credits). Lay the footage over it and duck the music under it.
5. **Captions, lower thirds, animations.**
   - `captions` on: captions for all speech. The look: a memory's when one asks for it; else the project's caption style when the person already set one; else, from level 2 up, the one the style's recipe gives (`subtitles.style`: `animation`, `lines`, `uppercase`, size and position). Read `chriscut-subtitles`: captions are `subtitles.items` with timeline times, the `words` timings `get_script` gives and `clip` = the clip they belong to; make them **after** the cuts, so they are made once. Clips that already had linked captions kept them in step through the cuts. At level 4 a caption animation made for this video is allowed (`set_caption_animation`).
   - `lower_thirds` on: a lower third the first time each person speaks, an animation placed with `add_hyperframes` and `role: "tarja"`, one animation reused with each clip's `variables` (name, role). Names come from the memories or the conversation; when they are nowhere, ask once for all of them. The person's own lower third from the memories or the resources wins over a new one.
   - `animations` on (or your choice within the limits, from level 3 up): a title, callouts on key numbers or words, an end card, transitions (resources first: `list_recursos`, `use_recurso`), where they help the story. Read the animation engine's ChrisCut skill first (the `chriscut-<engine>` skills `list_skills` shows; the instructions say which engine fits each job). Colours and fonts come from the memories (kind `brand` or `style`) before your own taste. In an auto edit do not ask "editable or adjusted by the AI": follow the memory, else make them the lighter way and say so in the report. `end_logo` on: the logo of the timeline or of the resources at the end.
6. **Music last**, when everything else has its final timing (`music` on, asked, or your choice from level 3 up). `chriscut-audio` › "Music": the timeline's or the resources' own first; otherwise `search_music` (by the mood and tempo the concept asks for, and a length at least the edit's) and `use_music`. Music under speech always has ducking (`audio.duck: {}`; music placed by `use_music` has it). End it with the video (`out`, `audio.fadeOut`). With CC BY music, give the credit in the report. `find_beats` (when you have it) gives the beat times, to cut shots without speech on the beat.
   - `beat_cuts` on: with the music placed, move the cuts of shots without speech to its beats (`chriscut-audio` › "Cutting on the beat").

### 7. Check

- `get_project`: the length against the target, the timeline warnings.
- `screenshot` at several instants: the opening (0.5 s), each transition and each cut covered by b-roll, a caption being said (`phrase`), each animation and lower third, the last second. Look for: black gaps, a subject out of the frame, captions over a lower third or cut by the frame's edge, an animation of the wrong size, a clip left muted (or left loud) by mistake.
- **Every auto reframe is validated** (rule, not advice): the steps of "Auto reframe" below, for each reframed clip, before the report. A reframe you did not look at is not done.
- **Against the concept**, from level 2 up: watch your own edit as the viewer would, through the screenshots and the script. Does the first 3 s earn the next 10? Is there a stretch of more than about 8 s where nothing changes on screen (and the style is not a calm one)? Does the ending land, or does it just stop? Fix the weakest of these before reporting.
- `hyperframes_status` when you made animations. Fix what you find and look again.
- Do not start a final render: only a draft, and only when it helps (`render_video` with `draft: true`).

### 8. Report

Finish with `auto_edit_progress({ steps, report })`: every step in its final state and the **report** the card shows (Markdown, short, in the interface language):

- the concept in one line, the style followed, the length, and the structure with timeline times (opening, body, end);
- what you used and where each choice came from (the text, an option, a memory, the style, your own choice at this creativity level);
- at levels 3 and 4, the liberties you took, one line each;
- what you left out or could not do, and why (a file that failed to transcribe, no narration voice, a tool that is not on this computer);
- credits spent (transcription, narration), music credits (CC BY).

With the report, send **two to four refinements** made for this edit, not generic ones: in the `refinements` field of `auto_edit_progress` when the tool has it (`[{ label, message }]`: a label of a few words and the full request it sends, both in the interface language: "Open with the kitchen shot" / "Change the opening: start with the wide shot of the kitchen at 0:42 of clip c3 instead of the line."), otherwise as a short list in your closing message. At level 2, the ideas you did not do belong here.

Then **learn**, before you end the turn (`chriscut` › "Memories" has the rules):

- lasting preferences the person stated or showed in this request: `remember` them, each in the right memory (project for this video's people, brand, voice and decisions; global for how they always want things);
- when their text repeats, in substance, something in `recent requests:` (they typed it before), turn it into an option for next time: `save_auto_edit_chip({ label, meaning, scope })` when you have it (a label of two or three words in the interface language; `meaning`: what it asks for, in English, as precise as a built-in option; `scope`: `"global"`, or `"project"` when it only makes sense for this video's material). Mention it in one line: "Added the option «Logo in the corner»".

Then one short chat message: where to look first.

## Auto reframe

The camera of a video clip follows a person: what a horizontal recording needs in a vertical edit. Two tools, when you have them (`get_capabilities`: `reframe`): `reframe_people` and `auto_reframe`; the model is on the computer and free. `chriscut-framing` › "Auto reframe" has the whole method; the rules for an auto edit:

1. **Who to follow.** One person in the picture: `auto_reframe({ clip })`. More than one: `reframe_people({ clip, time })` returns a numbered picture; pass on the `target` of the right person: the one the person or a memory named, else the one **speaking** in that clip (compare with `get_script`), else the main subject. When you cannot tell, ask once.
2. **One clip, one person.** Two or more people speaking in turns: `auto_reframe({ clip, follow: "speaker" })` ("Who speaks") cuts the clip at every change of speaker by itself and frames each piece on the one who speaks (`transition: "smooth"` for a glide between people in the same shot). It answers `pieces` and `next`; for every piece with `sure: false`, `reframe_people({ clip, spread: 4 })` shows four frames with how much each mouth moves: decide who speaks and call `auto_reframe({ clip, target })` (instant; call it also when the current person is right); validate a few `sure` pieces with `screenshot` too. Without the face model (`get_capabilities` says so), split the clip yourself at the changes of speaker and reframe each piece with its own target. A message with a `<speaker-check>` block asks exactly this for the pieces it lists. Quick back-and-forth (turns under about 2 s): `framing: "wide"` instead of jumping. Pieces of one file with the same person: `all: true`. A person seen whole (standing, walking, working with their hands): `center: true`, so the frame shows them whole instead of leaving room above and cutting the legs; `offset: { x, y }` moves the frame by hand (`y` above 0: more of what is below the head). Detail in `chriscut-framing`.
3. **Validate, always.** `screenshot` every `check` time the tool answers and confirm that the framed person is the one who speaks at that instant, whole in the frame, with captions and lower thirds clear of the face. `target_found: false`, a `switches` entry or a `nobody` range mean the tracker lost the person: look there first; `crowded` means other people share the picture.
4. **Fix and look again.** Wrong person: `reframe_people` at an instant where the right one is clearly seen, then `auto_reframe` with that target. Still wrong after two tries: frame that clip by hand and say so in the report.

In the report, name which clips were auto reframed, who is followed in each, and any clip you framed by hand instead.

## Building from a plan (Edit with AI)

A message with a `<journey-plan>` block in the place of `<auto-edit>` is a plan the person approved step by step: follow `references/plan.md` of this skill (it comes with that message).

## Refinements and undo

- A follow-up ("shorter", "more dynamic", "change the music", "another caption style", a refinement button) continues the same auto edit: do **not** call `begin_auto_edit`; change only what was asked, report the steps and the new report with `auto_edit_progress`, and say what changed.
- **A follow-up is feedback.** What the person asks you to change tells you what they prefer: when it is about how they like things (not about this one cut), `remember` it. The same goes for a `<since-last-turn>` block: what they changed by hand after your edit is a correction. "Undo auto edit" followed by a new request means the first attempt missed: read what they ask now as the correction of it.
- "More creative" / "bolder" / "simpler": work one creativity level up or down from the last one and say which.
- "Undo auto edit" is the person's button. If they ask you to undo everything, tell them to press it (or Ctrl+Z); do not try to rebuild the earlier project by hand.
- If the person stops you midway, what is done stays and can be undone in one step. On the next message, read the project again before going on.

## Defaults (when nothing says otherwise)

- Creativity level 2; the style chosen by "Choosing when nobody named a style" of `references/styles.md`.
- The shortest edit that keeps the story; no target length means no padding.
- The story's order, unless `keep_order` is on.
- Cut between sentences; never mid-word. Keep a breath before and after speech.
- Captions: the memories' look, else the project's own, else the style's.
- What an option that is off means is the creativity level's row; what spends credits or changes the format is never done by yourself.
- Free and local before paid and online (local voice cleaning, the transcription engine of the settings).
- Never delete files, never touch the original footage, never write the project file directly, never start a final render.
- The person's language for everything they read (titles, lower thirds, the report); captions in the language spoken.

## Requests this covers

These are requests, not buttons: the editor gives you the tools, you do the work. The specialist skills have the full method; the short version:

- **Cover a sentence with b-roll.** The sentence's first and last word in `get_script` give the timeline times; find the shot with `search_footage` or the visual logs; place it on a track above, muted, `transform.fit: "cover"`; check with `screenshot({ phrase })`. (`chriscut-footage`)
- **Pick the best take.** Repeated lines show in the transcript (`read_transcript`); compare the takes (complete, fluent, well framed; the last complete one is usually the keeper), cut the others with `cut_script_ranges` and say which stayed. (`chriscut-footage`)
- **Cut on the beat.** `find_beats` on the music asset; move the cut points of shots without speech to the nearest beat (stronger beats for bigger changes); never into the middle of a word. (`chriscut-audio`)
- **Chapters, description, alt text.** From `get_script` and the visual logs: chapters as `0:00 Title` lines with timeline times (the first at 0:00, each at least 10 s), a description, alt text. Answer in the chat; write a file only when asked.
- **A cover frame.** Two or three strong instants (a clear face, the key object, no motion blur), each shown with `screenshot({ time })`, with the times. For a file, a draft render around that instant (`render_video` with `start`/`end`).
- **Follow a reference video's rhythm.** Import the reference (`import_media`) without placing it, make its visual log (and transcript), read the pattern (shot lengths, where titles and music come in, how the opening is built) and apply it to this edit's own material. (`chriscut-footage`)
- **Music by mood.** `search_music` with a mood or genre id (the result lists them) and a length; a tempo that fits the pace; `use_music`, then check the ducking under speech. (`chriscut-audio`)
- **Sound effects.** A few, on the frame of what they mark, from the free catalog (`search_sound_effects`, `use_sound_effect`). Sounds made to order spend credits: never generated by an auto edit itself, offered in the report with `estimate_sounds`. (`chriscut-audio`)
- **Reframe on who speaks.** "Auto reframe" above. (`chriscut-framing`)

## Tools that may be missing

Some tools belong to features that are not on every computer or version: `get_capabilities`, `make_visual_log` / `save_visual_log` / `read_visual_log`, `read_screen_text`, `search_footage` / `find_similar`, `estimate_narration` / `generate_narration` (and `list_voices` / `voice_sample` for the voices), `find_beats`, `reframe_people` / `auto_reframe`, `remember` / `forget` / `memory_applied`, `save_auto_edit_chip`, and the `refinements` field of `auto_edit_progress`. Call `get_capabilities` first when you have it. When a tool is not in your list, or answers that something is missing (no key, a model not downloaded), carry on without it: use the transcripts, `screenshot` and the project file instead; save a preference by editing the memory file your instructions name; put the refinements in your closing message; leave out what cannot be done, and say so in the report. Each tool's own description gives its exact fields.
