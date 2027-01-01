---
name: chriscut-framing
description: Framing in the ChrisCut video editor. Read this first when the person asks to make a video vertical (or horizontal, square), to change the format, to keep someone in the frame, to follow a person or whoever is speaking (auto reframe, "Who speaks"), to edit a podcast or interview recorded by several cameras (multicam: the cameras lined up by their sound, the picture on who speaks), to zoom or punch in, for picture in picture, a split screen, a blurred background behind a video that does not fill the frame, a crop, or to remove a background. Covers choosing between cover, backdrop, crop and cutout, auto reframe with its validation, framing by hand with keyframes, and moving captions and lower thirds for the new frame.
---

# Framing in ChrisCut

Framing is where each clip sits in the frame and how big. Everything here is fields of the clip in the project file (`transform`, `keyframes`, `crop`, `backdrop`, `cutout`, `reframe`), changed with `patch_project`, plus two tools for auto reframe (`reframe_people`, `auto_reframe`) and two for several cameras of one conversation (`multicam`, `switch_camera`) when this editor has them. The manual in your instructions has every field's exact values (sections `format`, `transform`, `keyframes`, `crop`, `backdrop`, `cutout`, `reframe`); this skill says which to use and how to get it right.

The rule that makes framing good: **look**. A frame you did not see with `screenshot` is a guess. Check every clip you framed, at its start, its middle and its end.

## The numbers you need

- The frame is `format.width` × `format.height` px (from `format.aspect`: 9:16 = 1080×1920, 16:9 = 1920×1080, 1:1 = 1080×1080, 4:5 = 1080×1350; `get_project` gives it).
- `transform.x`, `transform.y`: the clip's **center** in frame px. The frame's center is (`width / 2`, `height / 2`).
- `transform.fit` decides the size before the zoom: `"contain"` (all of it visible, bars around), `"cover"` (fills the frame, the excess is cropped), `"fill"` (stretched: almost never right), `"none"` (native pixels: logos and PNGs).
- `transform.scale` multiplies that size. A horizontal 16:9 clip with `fit: "cover"` in a 9:16 frame is 3413 px wide in a 1080 px frame: only 32% of its width shows, and `x` slides which part. To show the source's horizontal position `p` (0 = left edge, 1 = right edge) at the center of the frame: `x = width/2 + (0.5 - p) × shownWidth`, where `shownWidth = height × (sourceWidth / sourceHeight) × scale`. Keep `x` between `width - shownWidth/2` and `shownWidth/2`, or an edge of the picture enters the frame.
- `keyframes` times are seconds from the clip's `start` on the timeline, not from the file.

## Changing the format

1. Set `/format/aspect` (and remove a custom `width` / `height` when there is one). In the interface a format change moves hand-placed things in proportion; through `patch_project` you place them yourself.
2. Frame **every** visual clip for the new frame, with the choice below.
3. Move the captions: `subtitles.style.y` (in a vertical frame, about 70% of the height: above the platform's own buttons, below the face), `maxWidth` (about 85% of the width), `fontSize` (bigger in vertical). Items with their own `x` / `y` too.
4. Animations and lower thirds were drawn for the old size: a lower third made for 1920×1080 does not fit 1080×1920. Say so and offer to remake it at the new size (the animation engine's skill), or scale and place its clip (`transform.scale`, `x`, `y`) when that is enough.
5. `screenshot` each clip. Do this **after** the cuts and the order are final: auto reframe analyses what each clip plays.

## Which way to fill the frame

| The clip shows | Use | Why |
|---|---|---|
| One person, or one person who matters | **auto reframe** (below); by hand when the tool or the model is missing | the camera follows them through the clip |
| Two or more people speaking in turns | **auto reframe with `follow: "speaker"`** ("Who speaks") | each one is seen while speaking |
| Something still that fits the frame's shape after cropping (a face in the middle, an object) | `fit: "cover"` and `x` (or `y`) placed once | simplest; check the edges |
| Something that moves and is not a person (a car, a ball, a pet) | `fit: "cover"` with `x` keyframes you place every second or two | auto reframe follows people only |
| A picture that must not lose its sides (a slide, a chart, a wide group, a landscape that is the point, text on screen) | `fit: "contain"` with `backdrop: { "blur": 0.5 }` | nothing is cropped; the blur fills the bars |
| A screen recording | `contain` + `backdrop`, then zoom on what is pointed at (keyframes) | text stays readable |
| A photo | `cover` with a slow move: `scale` 1 → 1.08, or `x` across it | a still photo reads as a frozen video |

When in doubt between cover and backdrop, take a `screenshot` of the cover version: if what matters is cut, use the backdrop.

## Auto reframe

The camera of a video clip follows a person: what a horizontal recording needs in a vertical edit. Two tools, when you have them (`get_capabilities`: `reframe`); the detector runs on the computer and is free. The result is ordinary keyframes on the clip (`fit: "cover"`, the framing's `scale`, `x` / `y` keyframes), one undo step; `clips[].reframe` only records the settings (`target`, `framing`, `smoothness`, and where the person sits in the frame: `center` or `offset`; after "Who speaks" also `by: "speaker"`, `enter: "smooth"` for a glide into the piece, and `unsure: true` on a piece whose speaker was not clear), and writing it by hand runs nothing. The person can do the same from the clip's menu on the timeline (Auto reframe…).

1. **Who to follow.** One person in the picture: `auto_reframe({ clip })` is enough. More than one: `reframe_people({ clip, time })` returns a frame with a numbered box on each person; choose and pass that person's `target` on, unchanged. The right person is, in this order: the one the person named or described ("the woman on the left"; the memories may say who the host is), the one **speaking** in that clip, the main subject. To know who speaks, take the sentence from `get_script` (its timeline times) and look at two or three instants inside it: the speaker's mouth moves and the others listen or look at them. When you cannot tell, do not guess: ask once, describing the numbered picture ("1 on the left in blue, 2 on the right").
2. **One clip, one person.** Two or more people speaking in turns, each to be seen while speaking: `auto_reframe({ clip, follow: "speaker" })` ("Who speaks"). It reads the mouths during the speech, cuts the clip at every change of speaker by itself (one edit, one undo) and frames each piece on the one who speaks; `transition: "smooth"` makes the camera glide to the next person when both are in the same shot (default `"cut"`). It answers `pieces` (`clip`, `timeline`, `followed`: left / centre / right, `sure`, `doubt`, `said`) and `next` (what is left to check). It needs the face model (`get_capabilities`: the `reframe` line says when it is missing; the person downloads it in Settings › Performance, or from the Auto reframe window when choosing "Who speaks").
   - Every piece with `sure: false`: `reframe_people({ clip, spread: 4 })` shows four frames of it side by side, with how much each person's mouth moves (`mouth`). Decide who speaks (mouth open and moving, gestures, who the others look at, what is said) and call `auto_reframe({ clip, target })` with that person's target: it is instant and marks the piece as checked. Call it also when the current person is right.
   - Pieces with `sure: true`: validate a few of them with `screenshot` too (the first, the last, and one after each change of person).
   - A message with a `<speaker-check>` block asks exactly this for the pieces it lists (the editor sends it by itself when the person ran "Who speaks" from the clip's menu and some pieces were not clear; those pieces show a "?" on the timeline until someone chooses their person). Answer it by checking only those pieces: change nothing else in the project, and say in one or two sentences what you changed.
   - Two people speaking inside one piece for more than about 2 s each: say so; the person can cut it.
   - Quick back-and-forth (turns under about 2 s) or people talking over each other: do not jump between them. Use `framing: "wide"`, or frame both by hand.
   - "Who speaks" not available (`get_capabilities` says the face model is missing, or the tool answers that the faces cannot be read): split the clip yourself at each change of speaker (two clips of the same asset with their own `in` / `out`, between sentences, never mid-word) and reframe each piece with its own target.
3. **Settings.** `framing`: `"tight"` (a face: reels, emotion), `"medium"` (default: head and shoulders), `"wide"` (gestures, two people, a nervous subject). `smoothness` 0 to 1: lower when the person moves fast and leaves the frame, higher when the camera looks nervous. `all: true` reframes every clip of the same file with the same person in one analysis (the pieces of one cut video). A new `target`, `framing` or `smoothness` on a clip already analysed is instant.
   - **Where the person sits in the frame.** By default the head is a third of the frame from its top: right for a talking head, wrong for a person seen whole (standing, walking, cooking, a demo of something in their hands), where it leaves empty wall above and cuts the legs. `center: true` (automatic centring): a person who fits in the frame is shown whole and centred; one taller than the frame is still framed by the head. `offset: { x, y }` moves the frame by hand from the default, in fractions of the frame: `y` above 0 goes down (`y: 0.15`: the head near the top, more of the body, the hands or the table below), `y` below 0 leaves more room above (a title over the head), `x` moves it sideways (room for a graphic beside the person). The face never leaves the frame, so a large offset stops at that limit. Use one or the other (`center` wins); they stay when a clip already analysed gets another `target`, and any other call sets them again (left out = the default). When the person asks for "more of what is below", "show the hands", "less empty space above": an `offset` with `y` above 0, or `center` when the whole person fits. In the window the person drags the frame (the handle with four arrows) or turns Center on (the frame locks); the inspector has the Center switch and a vertical slider.
4. **Validate, always.** `auto_reframe` answers with `check` times per clip (start, middle, end, after every shot cut and every `switches` entry). `screenshot` each one and confirm:
   - the framed person is the **right one**: the one who speaks at that instant (compare with `get_script`), not the one listening, not a passer-by;
   - they are whole in the frame: head not cut, no empty room above while the body is cut below (then `center: true`, or an `offset` with `y` above 0), not glued to an edge, captions and lower thirds not over the face;
   - `target_found: false`, a `switches` entry or a `nobody` range each mean the tracker lost the person there: look at those instants first;
   - `crowded` (and its `note`) means other people share the picture: make sure the framed one is the one who speaks.
5. **Fix and look again.** Wrong person: `reframe_people` at an instant where the right one is clearly seen (not hidden, not at the edge), then `auto_reframe` with that target. Right at the start and wrong later: split the clip at the instant it goes wrong and reframe the second piece. Still wrong after two tries: frame that clip by hand and say so.

A reframe you did not look at is not done. In your answer name which clips were auto reframed, who is followed in each, and any clip you framed by hand instead.

`status: "running"` means the wait ended before the analysis: call `auto_reframe` again with the same arguments. Without the tools, or when `get_capabilities` says the model is missing: frame by hand (next section) and tell the person they can download the model in Settings › Performance, or start Auto reframe from the clip's menu on the timeline.

## Multicam (several cameras of one conversation)

A podcast or an interview recorded by two or more cameras at the same time: each camera is a file of the library, and one file (a camera, or a separate recorder's sound file) has the good sound. Not the same as "Who speaks" above, which cuts between people inside ONE file. Two tools, when you have them (`get_capabilities`: `multicam`); everything runs on the computer and is free.

What it builds: the clips of the sound file stay as the base, the only sound; on one track right above ("Multicam"), muted clips of the other cameras, each playing the same instant as the base under it (`clips[].multicam` holds the set's id; where the sound file is itself the camera to show, nothing is above it). So a picture cut is never a sound cut. `project.multicam[]` records what was measured (`offset`, `drift` of each camera) and who each camera shows. One undo.

1. **Cut the talk first, when there is talk to cut.** The shots follow the base clips as they are: cut pauses and mistakes on the sound file (`get_script`, `cut_script_ranges`), then run `multicam`. After a later cut of the base, run `multicam` again with the same files: it replaces the shots it made.
2. **Look before applying:** `multicam({ files, sound, apply: false })`. Read:
   - each file's `sure`: `false` means it could not be lined up by its sound (another recording, no sound in common, a sound that repeats). It is left out unless you name it in `force`: tell the person, and force only when they say the file belongs;
   - `people` (who speaks, from a transcript with speakers, and for how long) and `suggestion` (which camera shows whom, read from the mouths or from an earlier run; `proposed: "none"` when nothing could be read);
   - no `who`: no file has a transcript with speakers, so the cameras would only be lined up and stacked (`mode: "stack"`). Offer the online transcription of the sound file (`ensure_transcripts`; it is the one that knows the speakers, and it may cost credits: say so) and run again.
3. **Who is on each camera.** Tell the person what you found in one or two lines ("Camera 1: Ana, Camera 2: Bia, Camera 3: both"). When a camera has no proposal, find out (its visual log, or a `screenshot` once it is on the timeline) or ask; never guess. Then `multicam({ files, sound, cameras: [{ asset, shows }, { asset, wide: true }] })`: `shows` is a speaker id or the person's name, `wide` the shot with everyone. A camera with neither is not used.
4. **The rules it cuts by** (do not redo them by hand): a cut a moment before a new speaker's first word; no shot under 2 s; a short "uh-huh" does not cut; the wide shot for people talking over each other, a quick back-and-forth, a long silence, and whoever has no camera; without a wide shot the picture stays where it was.
5. **Validate.** The answer has `cuts`, the `seconds` each camera is on screen, `left` (files not used, and why), `skipped` (base clips at another speed or reversed: left alone), `empty` (seconds with no camera to show) and `check` times. `screenshot` the `check` times and a few others: is the person on screen the one who speaks there (`get_script` says who)? Every shot wrong the same way means the cameras were swapped: run `multicam` again with the right `cameras`. One wrong shot: `switch_camera({ from, to, camera })` (timeline seconds; `camera` is an asset of the set, or the sound file to show its own picture).

A vertical edit from horizontal cameras: run `multicam` first, then auto reframe the shots (each is an ordinary clip; `all: true` does every shot of one camera in one analysis). The person does the same from a file's menu in the library (Multicam…) and changes a shot from its menu on the timeline (Camera: …).

## Framing by hand

- **A still subject**: `transform: { "fit": "cover", "x": … }`. Find the subject's position with a `screenshot` of the clip as it is, compute `x` with the formula above, look again.
- **A moving subject**: `keyframes.x` (and `y` when the zoom leaves room): one key where the subject is at the start, one each time it changes direction or about every 1.5 s, `"ease": "ease"` between them. Look at each key's instant. Remove `transform.x` conflicts: a property with keyframes ignores the `transform` value.
- **A cut inside the clip's source** (the camera angle changes): put two keys 1 frame apart with `"ease": "hold"` on the first, so the framing jumps with the picture instead of sliding.
- **Never** leave an edge of the picture inside the frame (a black strip): after placing, check `x` against the limits above, or just look.

## Flip (mirror)

- `transform.flipH: true` mirrors the clip's picture left↔right, `flipV: true` top↔bottom (absent = off). The flip comes first: crop, key, cutout, backdrop, position, zoom, rotation and auto reframe act on the mirrored picture; the clip's box stays where it is.
- When: a selfie video whose text reads backwards (a sign, a shirt), a speaker who should look into the frame (towards the other person, the product or the centre of a split screen) instead of out of it. Not on footage with text or logos meant to be read, unless they read backwards already.
- Writing the field alone does **not** swap the crop: `crop.left` is always the left edge of what is seen, so on a clip with an uneven crop also swap `crop.left`/`crop.right` (and `cropLeft`/`cropRight` keyframes) and move `x` so the visible part stays put. The person's flip buttons (Shift + H / Shift + V) do all of that by themselves.
- A reframed clip: after flipping, call `auto_reframe` again with the same target (targets stay in the file's own, unmirrored picture) so the camera follows the mirrored person exactly. Look at it with `screenshot`.

## Zooms

- **Punch-in** (emphasis, or hiding a jump cut): the clip after the cut at `transform.scale` 1.12 to 1.2, same `x` / `y` relation to the face (zooming moves the face: re-center it). Alternate: one piece at 1.0, the next at 1.15, back to 1.0. More than 1.3 on 1080p footage looks soft.
- **Slow push-in** (calm emphasis, photos): `keyframes.scale` from 1 to 1.06–1.1 over the whole clip, `"ease": "linear"`.
- **Zoom on a detail** (tutorials): `scale` and `x` / `y` keys: 0.4 s in (`"easeOut"`), hold while it is talked about, 0.4 s out.
- `clips[].autoZoom` belongs to the Text screen's "hide the jumps": never set it yourself (`chriscut-subtitles` explains it).
- **Stop and point** (freeze frame + zoom): `freeze_frame` with the clip and the instant holds that frame as a still for 3 s (`seconds` to change it) at a cut; everything after it, on every track, moves later by that much (music that spans the cut keeps playing). Then zoom on the still (`keyframes.scale` and `x` / `y`, 0.4 s in) and, if wanted, an arrow or a callout animation over it. The still is silent: a narration or the music carries it. Video clips only.

## Layouts

- **Picture in picture**: the small clip on a track above, `fit: "contain"`, `scale` 0.25 to 0.35, its center in a corner with a margin of about 4% of the frame (`x`, `y`). A `crop` makes it square or removes dead space; `crop.feather` softens it.
- **Split screen**: two clips on two tracks, each with `crop` taking off the half it does not use and `x` / `y` moving its visible half into place. Vertical frame: one above the other (each `fit: "cover"` in half the height: use `scale` and `crop.top` / `crop.bottom`).
- **A person over other footage**: `cutout: {}` on the person's clip, on a track above the footage; or over their own picture blurred: `cutout: {}` plus `backdrop: { "blur": 0.6 }` (a portrait look). The mask is made in the background, per clip range, free and slow; the preview shows the clip uncut until it is ready and an export waits for it. Best with one or a few people facing the camera; hair and fast motion are its weak points: look before promising.
- **A green or blue background**: `chromaKey` (instant), not `cutout`.
- **A logo**: `fit: "none"`, a corner, `opacity` 0.8 to 1; the person's own from the resources (`list_recursos`, `use_recurso`).

## Captions and graphics after framing

- Captions never over a face or a lower third: move `subtitles.style.y`, not the clip.
- In a vertical frame keep the top 10% and the bottom 20% free of important things: the platforms draw their own interface there.
- A lower third's clip sits where it was drawn; when the framing puts a face under it, move the lower third's clip (`transform.y`) or choose a wider framing.

## Checklist before you answer

- Every visual clip fills the frame or has a backdrop: no black bars by accident.
- Every framed clip was looked at, start, middle and end; every auto reframe at its `check` times.
- The person framed is the one who speaks.
- Captions and graphics are inside the frame and clear of faces.
- You said what was auto reframed, what was framed by hand, and what the person may want to adjust (in the clip's inspector, or by asking you).
