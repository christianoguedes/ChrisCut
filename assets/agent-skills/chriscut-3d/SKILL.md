---
name: chriscut-3d
description: Animated 3D scenes with characters in ChrisCut ("toy" / clay 3D explainers, short-video sketches told by a narration, crowds, objects flying, a handheld camera), made with the bundled toy3d kit on three.js inside a HyperFrames animation. Read this first whenever the user asks for a 3D scene with characters or a 3D sketch of the narration; it starts from the script and shows a beat sheet for approval before building.
---

# 3D scenes with characters (toy3d)

A short video where clay-like characters act out what the narration says: a counter, two people, a box that flies, a cut to a crowd, a camera that sways like a phone. In ChrisCut this is a **HyperFrames animation** whose page loads the bundled `toy3d` library (global `TOY`, on top of `THREE`) and builds the whole scene from a **beat sheet** (`beats.json`). One function, `TOY.film()`, does the sets, the characters, the props, the labels, the camera, the quality tiers and the HyperFrames seek protocol.

`chriscut-hyperframes` still applies (the folder, `hyperframes lint`/`snapshot`, `add_hyperframes`, what the editor renders); this skill wins on 3D scenes. A single 3D object or a logo in a motion graphic does not need toy3d: plain three.js, `chriscut-hyperframes` › references/libs.md.

## The flow

1. **Read the narration.** `get_script` gives each word with its time on the timeline (`index@seconds word`). The beats follow the sentences: a new beat where the idea changes, usually every 1.5 to 3 s. No script (no transcribed video) and no text from the user: ask for the text or offer to write one. A narration recorded for the animation itself (the `narrate` tool, an ElevenLabs voice: `chriscut-hyperframes` › "Narration") works the same way, with the word timings of its answer, already from 0; the beat sheet names the voice and comes with its sample played in the chat (`voice_sample`, free); record only after the user approved the beat sheet with its lines, then fit the beats to the words.
2. **Write the beat sheet and show it to the user for approval** — always, unless the user asked to build directly ("faz direto", "build it", "no need to approve"), or a memory says so. A table, in the user's language:

   | # | time | narration | what we see | camera |
   | --- | --- | --- | --- | --- |
   | 1 | 0.0–2.4 | "Você foi comprar um analgésico" | pharmacy; you at the counter, talking; the pharmacist waits | wide on the counter, slow push in |
   | 2 | 2.4–4.6 | "e o farmacêutico te ofereceu o genérico" | the pharmacist holds out the box, grinning; label GENÉRICO | close on the pharmacist |

   Then one line with the cast and the sets, and ask: approve, or what to change. Do not build before the answer. Adjust and show the table again when they change something substantial; small fixes can go straight to building.
3. **Build** (after approval):
   - create the animation folder (`chriscut-hyperframes` says where) and call `add_animation_libs` with `libs: ["toy3d"]` (it copies `three` too);
   - write `beats.json` (references/beats.md) and `index.html` (the template below; usually unchanged);
   - a set or character the kit lacks: its file in `sets/` and a `<script>` for it after `lib/toy3d.min.js` (references/style.md);
   - `hyperframes lint`, then `hyperframes snapshot` at the middle of every beat; look at the frames (references/review.md) and fix framing, overlaps and labels before going on.
4. **Put it on the timeline**: `add_hyperframes` at the narration's start (the times in beats.json are the animation's own, from 0: subtract the start of the narration from the `get_script` times). The scene is full frame and opaque: it covers the video under it (the voice keeps playing).
5. Tell the user what was made in two lines, and that each change is a request to you (the scene is code: the sequence editor can move, trim and fade the block, not what is inside it).

## Template: index.html

```html
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>html,body{margin:0}#root{position:relative;width:1080px;height:1920px;overflow:hidden}#gl{width:100%;height:100%;display:block}</style>
<script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
<script src="lib/three.min.js"></script>
<script src="lib/toy3d.min.js"></script>
</head>
<body>
<div id="root" data-composition-id="main" data-width="1080" data-height="1920" data-duration="10"
     data-composition-variables='[{"id":"quality","type":"enum","label":"3D quality","default":"auto","options":[{"value":"auto","label":"Auto"},{"value":"draft","label":"Draft"},{"value":"standard","label":"Standard"},{"value":"high","label":"High"}]}]'>
  <canvas id="gl" width="1080" height="1920"></canvas>
</div>
<script>
  window.__timelines = window.__timelines || {};
  window.__timelines["main"] = gsap.timeline({ paused: true });
  TOY.film({ beats: "beats.json" });
</script>
</body>
</html>
```

- `data-width`/`data-height` = the video's size (the camera frames for that shape: 9:16 and 16:9 both work); `data-duration` = the end of the last beat.
- `TOY.film` reads `beats.json`, extends the registered timeline to the duration, waits for the font, compiles the shaders and answers `hf-seek`; nothing else is needed. Everything is a function of time: no clock, no `Math.random`.
- The `quality` variable: `auto` = draft in the editor's live preview, standard on software WebGL, high on a graphics card. The user can force one per clip in the inspector.

## Quality and time

| tier | what it adds | cost per 1080×1920 frame without a graphics card |
| --- | --- | --- |
| draft | environment light, blob shadows, antialiasing | ~0.5 s |
| standard | soft shadow maps | ~0.6–0.8 s |
| high | + ambient occlusion, depth of field, 2048 shadows | ~3–4 s |

A 10 s scene at 30 fps is 300 frames: ~3 min in draft or standard, ~18 min in high without a GPU (seconds with one). Keep `auto` unless the user asks; say how long the final render may take when they choose high.

## Style (the look that works)

- Rounded primitives, matte clay (roughness ~0.6), saturated but soft colours from `TOY.palette`, a light warm background; characters about 1.45 m with a big head (the kit's proportions). Do not imitate a real channel, brand or person: invent the cast.
- **The kit's sets and people are examples, not limits.** When the narration needs a place, an object or a person the kit does not have, build it in the animation's folder with `TOY.build`, `TOY.palette` and `TOY.size` (references/style.md: the rules, the blocks and three worked recipes). It then matches the rest of the kit; `TOY.film` warns (`toy3d style:` in the console) about whatever does not. No need to ask first: mark it "(new set)" / "(new character)" in the beat sheet.
- One idea per beat, one action per character, one label at most. Labels are short (1–3 words, upper case), on a person (`at: "<character>"`) or a place.
- Camera: a hard cut on every beat (the kit adds the small "punch"); alternate sizes (wide → close → medium); handheld shake on (1; 1.5–2 for chaos), never off for the whole film.
- Faces carry the joke: `grin`, `grit`, `shock`, `shout` on the beat that needs it; `talk: true` on whoever speaks moves the mouth with the narration's words.

## References

- references/beats.md — the beats.json format: cast, sets, props, beats, camera words, labels, words.
- references/kit.md — the TOY API for a scene `film()` does not cover (custom set, extra prop, a one-off move).
- references/style.md — making sets, props and characters of your own in the kit's style: rules, palette, measures, building blocks, recipes.
- references/review.md — checking the frames before `add_hyperframes`.
