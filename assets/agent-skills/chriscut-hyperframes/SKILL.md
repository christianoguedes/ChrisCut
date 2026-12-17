---
name: chriscut-hyperframes
description: How HyperFrames works inside the ChrisCut video editor. Read this first, before the official HyperFrames skills (hyperframes, hyperframes-cli, media-use), whenever you create, change or fix a HyperFrames animation in ChrisCut; where they disagree, this skill wins.
---

# HyperFrames inside ChrisCut

ChrisCut is a video editor. A HyperFrames animation is a clip on its timeline (an overlay with transparency, like a lower third, a title, a chart, a transition or a full-screen card), not a standalone HyperFrames project or film. The official HyperFrames skills (`hyperframes`, `hyperframes-cli`, `media-use`, shipped with the same CLI version the editor runs) are the reference for writing good compositions and motion; this skill says what is different here.

## First: how it will be adjusted

**Simple animations are always editable in the editor. Do not ask.** A banner or strip with text, a lower third, a title, a label or tag, a dialog box, speech bubble or balloon, a quote card, a callout with an arrow, a simple end card, a logo with a line of text: write each of these the editable way ("Write it so the user can edit it without code"), with its texts as variables ("Texts are variables"). The person will want to nudge a position, a time or a word by hand, and that must not cost a new request.

For anything else that is **new**, unless the user already said it (in this conversation or in the memories), ask one short question and wait for the answer; recommend one of the two for the job at hand:

- **Editable in the editor**: every visible piece (text, shape, image, logo) is its own element, a layer of its own in the sequence editor, with its timing and motion written the way the editor can edit (see "Write it so the user can edit it without code"). The user moves, times, crops, hides and animates each piece by hand, without asking again. More code and more layers: it takes longer to make and is a little heavier to play.
- **Adjusted by the AI**: a compact animation, few layers, effects computed in code (loops, functions, generated elements). Lighter and quicker to make, but changes other than texts and variables go through a new request to the AI.

A piece the user will reuse and tweak fits the first; a one-off complex effect (particles, generative motion, data-driven charts) fits the second, and only that kind is worth asking about. Even then, the texts on screen stay variables. Do not ask for a small change to an existing animation: keep the way it is written. When the user picks one, save it as a project memory so later animations follow it without asking; a memory that says "adjusted by the AI" does not turn a simple banner or dialog box into a compact one unless it names that kind of piece.

## Workflow

1. Read the official guidance you need: `read_skill` with `hyperframes` (the contract and "Keep it editable"), then only the reference files the task needs, e.g. `references/motion.md`, `references/format.md`, `references/overlays.md`, `references/types/data.md`. Links like `../hyperframes/references/motion.md` from the other official skills work as `file` of the skill they point to.
2. Write the animation in its own folder inside the project's animations folder (the system prompt gives its path; it is named in the app's language, e.g. `animations/<name>/`, `animacoes/<name>/`): `<animations>/<name>/index.html` inside the project folder (the current directory). Start from a registry block when one fits (`hyperframes catalog`, `hyperframes add <block>` inside the folder).
3. Check it: `hyperframes check --json` (or `hyperframes lint`) in the folder, and fix every error. To look at frames: `hyperframes snapshot`.
4. Put it on the timeline with the editor tool `add_hyperframes` (`path`: the folder or its `index.html`; `role: "tarja"` for a lower third). Call it again after you change files to refresh at once.
5. Check it in the edit: `hyperframes_status` (render state, errors, variables) and `screenshot` (a frame of the whole edit, by time, frame or spoken phrase). Fix and repeat.
6. Tell the user what you made, where it is on the timeline, and what they can adjust in the sequence editor (double click the clip).

## Running the CLI

- The command is `hyperframes <command>`: it is on the PATH of your shell, pinned to the version the editor uses. Where the official skills say `npx hyperframes …` or `node <SKILLS>/hyperframes/scripts/plugin-cli.mjs …`, run `hyperframes …` instead. Do not pass `--cli-version`, do not install another CLI and do not run `npx skills`.
- **No usage note and no telemetry**: skip the "Usage note" step of the official skills (`hyperframes events …`) and `hyperframes usage`.
- Not here: `preview`, `play`, `open`, the HyperFrames desktop app and Framey, `render` (the editor renders), `share`, `publish`, `present`, `auth`, `billing`, `cloud`, `lambda`, `cloudrun`, `templates`, `upgrade`, `update`, `skills`, `telemetry`, `feedback`, `memory` (ChrisCut has its own memories), `history` and `catch-up`. The editor's preview is the Studio: the user sees the animation live in the timeline, and the editor renders it in the background (WebM with alpha) for the export. Render the whole edit only when asked (`render_video`).
- Useful here: `init <dir> --skip-skills` (then fix the size), `check`, `lint`, `snapshot`, `timeline --json`, `keyframes`, `catalog`, `add`, `docs`, `capture <url>` (a website as the subject), `transcribe` (word timings), `tts` (a local voice), `remove-background`, `beats`, `audio` and `media-treatment`.

## The folder

```
<animations>/<name>/
  index.html            the composition (root element with data-composition-id)
  compositions/         optional sub-compositions (scenes)
  assets/               images, fonts, sounds, videos used by it
```

- Every file the animation uses stays inside its folder, with relative paths (`assets/logo.png`). Files outside it are flagged as a problem in the Media tab.
- The root element has `data-composition-id`, `data-width` and `data-height` **equal to the video's size** (read it with `get_project`; a vertical video is usually 1080×1920, not the official default 1920×1080) and `data-duration` (seconds on screen at normal speed; the user can trim the clip or change its speed in the editor, which retimes the whole animation, sound included). The timeline is paused and registered in `window.__timelines["<id>"]`.
- **Transparent background**: do not paint `body` or the root unless the animation is meant to cover the video. It plays over the clips below it on the timeline.

## What the editor already does (do not rebuild it in HTML)

- **The user's footage** stays on the ChrisCut timeline: put the animation above it. A `<video>` inside the composition is for a small piece of the design (a loop in a card), not for the edit itself.
- **Captions**: the project's subtitles are animated by the editor (word-by-word styles, from the Text screen). Do not make a captions composition unless the user asks for one.
- **Music and sound effects for the whole edit**: the editor's music catalog (`search_music`, `use_music`) and resources (`list_recursos`, `use_recurso`). Sound tied to the animation (a whoosh on an entrance) goes inside it, see below.
- **Cuts, dissolves between clips, zoom and position of a video, color**: editor tools on the project (`patch_project`), not HTML.
- **Media with HeyGen (`media-use`)**: generated voice, avatars and video need the user's HeyGen account; ask before using it. Free local tools are fine.

## Sound inside the animation

`<audio id="whoosh" src="assets/whoosh.mp3" data-start="0.5" data-duration="1.2" data-volume="0.8" data-fade-in="0.1" data-fade-out="0.3"></audio>`: `data-start` in composition seconds; `data-duration` optional (without it, to the end of the file); `data-playback-start` skips the start of the file; `data-volume` is gain (1 = original); fades in seconds; `loop` repeats. A `<video>` with `data-has-audio="true"` counts too. The editor plays these in the preview, mixes them into the export with the clip's own volume, fades and mute, and draws the waveform on the clip. Volume animated by GSAP and generated sound do not play.

## Narration (voice-over)

`narrate` (an `editor` tool) says a text with an ElevenLabs voice from the person's account and saves it in the animation's folder as `sounds/<name>.mp3`; it answers with the file, its length and **each word's start and end**. Play it with `<audio id="narration" data-label="Narration" src="sounds/narration.mp3" data-start="0" data-track-index="…">` and time the animation on the words (a number lands when it is said, a beat changes where the sentence ends), not on guessed durations: record first, then write the timeline. The animation is as long as its narration plus a short tail.

- It spends the person's ElevenLabs credits (about one per character; the same text with the same voice again is free). Show the narration text and wait for the OK before recording; change a line, record only that line (`name: "beat-2"`, one file per beat) instead of everything again.
- No narration text from the person: write it yourself, one short line per beat in the video's language, as part of the script you show for approval, and say it is your suggestion.
- Voice: `list_voices` (name, gender, accent, language, `usable`, credits left, the account's `plan` and `recommended`, the best voices for this language and plan) and `voice_sample` (plays a voice in the chat, free). **Offer only what the plan can say:** on `"free"` only the voices listed (the account's own and the premade ones; the Library needs a paid plan, `paidOnly` counts what was left out: say so only if the person asks for more); on `"paid"` the best for the subject, the recommended first (Library narrators in the language); on `"unknown"` the ones with `usable: true` (a Library voice only when the person picks it). Never propose a voice from memory or habit without checking it in `list_voices`. Without a choice, `narrate` takes the first recommended; when the person picks one, pass it every time and note it in the project's memory.
- In the script you show for approval, name the voice (name, gender or accent when it helps), the tone and the pace, and call `voice_sample` for it in the same answer: the player lands in the chat next to the script, so the person hears the voice before anything is recorded. The sample is the voice's own short demo, not the script's text (say so once). They ask for another voice: play that one's sample; two or three candidates when they have no idea, not the whole list.
- Delivery: tags in square brackets inside the text (`[calm]`, `[excited]`, `[curious]`, `[whispers]`) with the default expressive model; `speed` from 0.7 to 1.2. They are not spoken and are not in the word timings.
- Never add a voice-over nobody asked for. The video's own speech is not narration: `get_script` reads that.

## The animation guide

A message with an `<animation-guide>` block comes from the editor's **Animation** button: the person marked a few options (what it is, length, where it shows, style, colors and mood, characters, motion, text on screen, narration) before writing. They are hints for that request: follow them, decide what is not marked, and let the message win where the two disagree. The block says what to do about the narration and asks for a short script to approve before building; with it, do not ask the "how it will be adjusted" question above (editable, unless they say otherwise), and the text on screen is variables as always.

## Texts are variables

**Use variables for the text on screen whenever it is possible, not only when you expect a second use.** Every text a person reads in the animation (a name, a role, a title, a line of a banner, what a dialog box says, a number, a date, a call to action) is a variable with the real text as its default. Then the person fixes a word in the inspector (Texts / Variables) without opening the code or asking you, and the same animation serves the next clip with other words. One variable per piece of text (`title`, `subtitle`, `line1`, `line2`), with a `label` in the user's language. Leave as literal text only what cannot be bound: text drawn by code (letters split and animated one by one by a script, text on a canvas or in 3D) and text that is part of the artwork (a logo). When you leave a text literal, say so in your answer.

Declare each variable on the root and bind it:

```html
<div id="root" data-composition-id="lower-third" data-width="1080" data-height="1920" data-duration="5"
     data-composition-variables='[{"id":"name","type":"string","label":"Name","default":"Ana Souza"}]'>
  <h1 data-var-text="name">Ana Souza</h1>
</div>
```

Types: `string`, `number` (`min`, `max`, `step`), `color`, `boolean`, `enum` (`options: [{value, label}]`); `var(--id)` in CSS and `data-var-src` on images also work. Each clip of the same animation gives its own values in `clips[].variables` of the project (`patch_project`); the user edits them in the inspector (Texts / Variables). To change one clip's text, set its variables instead of editing the HTML (the HTML is shared by every clip of the animation). A text of several lines is one variable per line. Size the box for longer words than your default (no fixed width that cuts the text): a `screenshot` with a long value on the clip shows whether it still fits.

## Write it so the user can edit it without code

Double clicking the clip opens its sequence editor: every timed element is a track, every GSAP tween a bar with keyframes, with handles on the preview, a dissolve and a volume. Edits there rewrite only the literals in the HTML. What it can edit:

- **Elements**: written in the HTML (not created by script), each with a stable `id`, `class="clip"`, `data-start` and `data-duration` as numbers. Moving, trimming and reordering them changes those attributes.
- **Tweens**: `tl.to(…)`, `tl.from(…)`, `tl.fromTo(…)` and `tl.set(…)` on one `#id` selector, with literal numbers for `x`, `y`, `scale`, `rotation`, `opacity`, `width`, `height`, `duration` and the position (`tl.to("#title", { x: 0, opacity: 1, duration: 0.6, ease: "power3.out" }, 0.4)`). Keyframes, values, timing and ease become editable.
- **Crop**: the inspector's Crop section cuts an element's edges inside the animation. Each edge is a CSS variable in percent of the element's box (`--crop-left`, `--crop-top`, `--crop-right`, `--crop-bottom`, 0–100) and `--crop-feather` (px, 0–500) softens them. The editor writes the values like any other property (`gsap.set("#photo", { "--crop-left": 20 })`, `tl.to("#photo", { "--crop-top": 40, duration: 1 }, 0.5)`, keys quoted) and adds once, in the element's `style`, the variables at 0 and a `mask-image` of two gradients (with `mask-composite: intersect`) that reads them. The inspector shows one stopwatch for the whole crop: once animated, each edit keys all five variables at the same time, so prefer keyframes that set every crop variable together. To crop or reveal an element, use the same variables and mask instead of `clip-path`, so the user can keep editing it.
- **Texts and variables**: `data-var-text` (the default, see "Texts are variables"), or literal text inside an element.
- **Structure**: the user can delete, duplicate, split, hide (`data-chriscut-hidden` plus an inline `display: none !important`), mute (`muted` on `<audio>`/`<video>`) and reorder layers (top layer = highest `data-track-index` and an inline `z-index`). Duplicating or splitting copies the element with a new id (`<id>-2`) and copies its tweens retargeted to it, so keep each tween on one `#id` (a statement that animates several elements together blocks deleting and copying them). Leave `data-chriscut-hidden` and these inline styles as they are: they are the user's choices.

- **Layers**: give every piece its own `data-track-index` (0 at the bottom, counting up; the highest is drawn on top), so each one is a layer the user can hide, lock and move up or down. Keep the HTML order the same as the layer order. Sounds take their own indexes too, above the visuals.
- **Names**: give every piece a short `data-label` in the user's language ("Bar", "Name", "Role", "Logo", "Whoosh"). The sequence editor shows it on the block and as the layer's name, instead of "Layer 3".

### A complete example (editable lower third)

Each piece is an element with its own id, layer, name, timing and tweens; texts are variables; nothing is computed:

```html
<!doctype html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
  <style>
    html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: transparent; }
    #bar { position: absolute; left: 60px; top: 1500px; width: 760px; height: 150px; background: #0d2428; border-radius: 12px; }
    #name { position: absolute; left: 100px; top: 1515px; margin: 0; font: 800 64px sans-serif; color: #ffffff; }
    #role { position: absolute; left: 100px; top: 1595px; margin: 0; font: 500 40px sans-serif; color: #fc831e; }
    #logo { position: absolute; left: 860px; top: 1515px; width: 120px; height: 120px; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="lower-third" data-start="0" data-duration="5" data-width="1080" data-height="1920"
       data-composition-variables='[{"id":"name","type":"string","label":"Name","default":"Ana Souza"},{"id":"role","type":"string","label":"Role","default":"Director"}]'>
    <div id="bar" class="clip" data-label="Bar" data-start="0" data-duration="5" data-track-index="0"></div>
    <h1 id="name" class="clip" data-label="Name" data-var-text="name" data-start="0.3" data-duration="4.6" data-track-index="1">Ana Souza</h1>
    <p id="role" class="clip" data-label="Role" data-var-text="role" data-start="0.5" data-duration="4.4" data-track-index="2">Director</p>
    <img id="logo" class="clip" data-label="Logo" src="assets/logo.png" alt="" data-start="0.6" data-duration="4.3" data-track-index="3" />
    <audio id="whoosh" data-label="Whoosh" src="assets/whoosh.mp3" data-start="0" data-duration="1.2" data-track-index="4" data-volume="0.8"></audio>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      // Entrances: one statement per element, literal numbers.
      tl.from("#bar", { scaleX: 0, transformOrigin: "left center", duration: 0.5, ease: "power3.out" }, 0);
      tl.from("#name", { y: 40, opacity: 0, duration: 0.5, ease: "power2.out" }, 0.3);
      tl.from("#role", { y: 30, opacity: 0, duration: 0.5, ease: "power2.out" }, 0.5);
      tl.from("#logo", { scale: 0, rotation: -20, duration: 0.6, ease: "back.out(1.7)" }, 0.6);
      // Exits: also one per element (not a loop), so each stays editable.
      tl.to("#logo", { opacity: 0, duration: 0.3 }, 4.5);
      tl.to("#role", { opacity: 0, duration: 0.3 }, 4.5);
      tl.to("#name", { opacity: 0, duration: 0.3 }, 4.6);
      tl.to("#bar", { scaleX: 0, transformOrigin: "left center", duration: 0.4, ease: "power3.in" }, 4.6);
      window.__timelines["lower-third"] = tl;
    </script>
  </div>
</body>
</html>
```

The same lower third "adjusted by the AI" could build the pieces in a loop and stagger them: shorter, but its timing and motion would be locked in the editor.

Repeating motion is fine: `repeat`, `yoyo` and `repeatDelay` written as numbers (`tl.to("#star", { y: -20, duration: 1.5, repeat: 3, yoyo: true }, 0)`) keep the tween editable; the editor edits the first cycle and keeps the repetition as written. Prefer a number of repeats that fits the duration over `repeat: -1`. The editor also has **Make editable**, which rewrites a literal repeat, a simple `stagger` (`each`/`amount` with `from` start/end/center/edges) or a tween on several elements as one tween per cycle or element, after checking frame by frame that it plays the same; it refuses when tweens after it are placed relatively (`"<"`, `"+=0.2"`, no position), so give later tweens absolute positions.

**Generated decoration** (a starfield, particles, confetti, a grid of dots) is often easier in code. Keep it editable as a whole: put the generated pieces inside one container element with its own `id`, `class="clip"`, timing, layer and `data-label` ("Stars"), and give the container its entrance and exit as literal tweens on its `#id`. The user can then move, hide, crop, fade and reorder the whole effect; only its inner motion stays in code. Never animate the container itself inside the loop.

What stays locked (the user edits the code or asks you): tweens made in loops or functions, `stagger`, computed values (`Math.random()`, JS variables), a `repeat` or `yoyo` that is not a literal, CSS `@keyframes`, canvas, WebGL, Lottie and other runtimes. Use them when the design needs them, but keep the parts the user is likely to adjust (entrance timing, position, size, texts, colors) literal and per element.

## Libraries that come with the editor (3D, physics, data graphics)

ChrisCut ships four browser libraries for animations, with no CDN and no internet at render time: **three.js** (`THREE`, 3D), **Matter.js** (`Matter`, 2D physics), **cannon-es** (`CANNON`, 3D physics) and **D3** (`d3`, data graphics). When an animation needs them (a 3D logo or object, things that fall and collide, an animated chart), do this:

1. `list_animation_libs` shows them (id, version, global, what for).
2. After creating the animation's folder, `add_animation_libs` with the folder and the ids copies them to `<folder>/lib/` and returns the `<script>` tags for `<head>`. Do not use a CDN and do not copy from `node_modules`.
3. Read `references/libs.md` (this skill's file; `read_skill` with `file: "references/libs.md"`) **before writing the code**: it has the working recipe of each library. The short version: a frame is a pure function of the time in the `hf-seek` event (`e.detail.time`), physics is simulated once at load in fixed steps and looked up by time, D3 is updated from the time and never uses `transition`/`timer`, and nothing uses `requestAnimationFrame`, timers or `Math.random()`.
4. Keep what the user may adjust editable: wrap each canvas or SVG block in its own `class="clip"` element with timing, layer and `data-label`, and tween that wrapper with literals (see above); the scene inside stays in code.

PixiJS, p5.js, Rapier, troika-three-text and Lottie are not included.
