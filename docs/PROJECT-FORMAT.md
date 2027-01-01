# Project format (the `.chris` file)

This is the manual of the file that describes an edit: `<name>.chris`, for example `My video.chris`. The content is **JSON** (UTF-8) and `.chris` is just the extension: any text editor or JSON library reads and writes it. Older projects use a `project.json` with exactly the same format; they still open (in the app, the CLI and the server) and are saved under the same name. Everything derived from the project (`media/`, `.chris-cache/`, the memory (`memory.md`, `memoria.md`… by language), `fonts/`, `out/`) lives in the file's folder, whatever the file is called.

To validate it in a code editor, associate `*.chris` with JSON and the schema (in VS Code: `"files.associations": {"*.chris": "json"}` and `"json.schemas": [{"fileMatch": ["*.chris"], "url": "<repository>/schema/project.schema.json"}]`). It is written to be followed by people and by **AI agents** alike. The formal schema is [`schema/project.schema.json`](../schema/project.schema.json) (generated with `chriscut schema`).

## General rules

- **Times in seconds**, with decimals (`12.4`).
- **Positions in pixels of the final frame**: 1080×1920 for 9:16, 1920×1080 for 16:9, whatever the resolution of the source or the proxy.
- **File paths** are relative to the project file's folder, or absolute. Use `/` even on Windows; `\` works too.
- **Ids** use letters, digits, `_`, `-` and `.`, and must be unique within their list.
- **`version`** is the file format's version (see [Format version](#format-version)). Leave it as it is: the editor writes its own.
- Omitted fields get default values. Run `chriscut validate` to check: errors come with the exact path, e.g. `clips.2.out: "out" must be greater than "in"`.

## Structure

```jsonc
{
  "version": "0.0.3",      // file format version (written by the editor)
  "name": "Dean interview",
  "format": { "aspect": "9:16", "fps": 30, "background": "#000000" },
  "duration": 30,          // optional: default = end of the last clip or subtitle
  "assets": [ ... ],       // files used
  "tracks": [ ... ],       // layers, bottom to top
  "clips": [ ... ],        // pieces of the assets placed on the timeline
  "subtitles": { ... },    // subtitles
  "render": { ... },       // final render settings
  "multicam": [ ... ],     // optional: camera sets of a conversation recorded by several cameras
  "editor": { ... },       // optional: screen state (playhead, marks, selection, zoom…)
  "digest": { ... }        // optional: written by the editor
}
```

### `format`

| Field | Default | Note |
|---|---|---|
| `aspect` | `"9:16"` | `"9:16"` (1080×1920), `"4:5"` (1080×1350, Instagram feed), `"1:1"` (1080×1080) or `"16:9"` (1920×1080) |
| `width` / `height` | from `aspect` | only for a custom size (both, in px, even numbers); `aspect` then only picks the defaults |

Changing the format in the editor moves what was positioned by hand (clips' `x`/`y` and their keyframes, the subtitles' position, width and size) in proportion to the new frame.
| `fps` | `30` | |
| `background` | `"#000000"` | color where no clip covers the frame |

### `assets`

```json
{ "id": "interview", "type": "video", "path": "media/interview.mp4" }
```

`type`: `"video"`, `"image"` (PNG/JPG; PNG transparency is kept), `"audio"`, `"hyperframes"`<!-- engine:remotion --> or `"remotion"`<!-- /engine:remotion -->.

**Transcript corrections** (`transcriptEdits`, optional, on transcribed video and audio files). What the Text screen changes in the captions' **text**, never in the cut (the transcript itself stays in `.chris-cache/`):

```json
"transcriptEdits": { "text": { "8": "bem", "12": "" }, "breaks": [3] }
```

- `text`: corrected text by transcript word id (the `id` of the word in the transcript). `""` leaves the word out of the captions (it is still said).
- `breaks`: word ids that start a new caption phrase.

**Who speaks** (`speakers`, optional, on transcribed video and audio files). A transcript made online says who says each word (a speaker id, `"speaker_0"`, `"speaker_1"`…); the project keeps only the **names**:

```json
"speakers": { "speaker_0": "Ana", "speaker_2": "Ana" }
```

Speaker id → name (1 to 60 characters). Two ids with the same name are the same person (a voice the transcription heard as two). An id with no entry shows as "Person N" (N = the id's number + 1) in the interface's language. Nothing else in the project depends on it: it is what the Text screen shows before each turn and what the assistant reads in the script.

Captions made from the transcript (the Text screen's captions button, inserting a transcribed file) use both.

**HyperFrames animations** (`"type": "hyperframes"`): `path` points to the HTML composition, usually the `index.html` of an animation folder (e.g. `animations/lower-third/index.html`). The composition's root element needs `data-composition-id`, `data-width`, `data-height` and `data-duration`, and its GSAP timeline is registered in `window.__timelines`. The editor renders the animation by itself with HyperFrames (WebM with a transparent background, in `.chris-cache/hyperframes/`) and uses it in the preview and the render like a video with a transparent background. Editing any file in the folder renders it again. Transparent background: do not paint the `body`.

**Sound in animations.** The `<audio>` and the `<video>` with sound inside the composition play in the preview and go into the export: the editor reads the HTML and plays each file as an audio source of the animation's clip (it does not use the sound of the rendered WebM). Attributes, with the same rules as HyperFrames:

| Attribute | What it does |
|---|---|
| `src` (or a `<source src>` inside) | a file **inside the animation's folder**, relative path (files outside the folder or on the internet are ignored) |
| `data-start` | start, in composition seconds (default 0); also takes another element's id (`"title"`, `"title + 0.5"`: after it ends) |
| `data-duration` or `data-end` | how long it plays; without them, to the end of the file (with `loop`, to the end of the composition) |
| `data-playback-start` (or `data-media-start`) | seconds skipped at the start of the file |
| `data-volume` | gain: 1 = original, up to +12 dB (≈ 3.98) |
| `data-fade-in`, `data-fade-out` | linear fades in seconds (shortened together when they do not fit) |
| `data-playback-rate`, `loop` | speed and repetition |

A `<video>` with `muted` or `data-has-audio="false"` is silent. Nested compositions (`data-composition-src`, or an inner element with `data-composition-id` and `data-start`) shift and cut their sound by the window of the element that hosts them. On top of that, the sound settings of the animation's **clip** apply (`audio.volume`, `audio.muted`, `audio.fadeIn/fadeOut`, `volume` keyframes, dissolves and a muted track), and trimming or moving the clip keeps it in sync. The clip's waveform is the mix of these sounds. Not included: volume animated by GSAP, HyperFrames audio groups/effects and sound generated by script. In the preview each sound's volume is capped at 1 (as for other clips); the export uses the full gain.

**Animation variables (texts editable per clip).** The composition declares its variables in `data-composition-variables` on the root element (or on `<html>`), a JSON list of `{id, type, label, default}`, and binds them with `data-var-text="id"` (the element's text; leave the default text inside), `data-var-src="id"` (image/video) or `var(--id)` in CSS. Types: `string`, `number` (`min`, `max`, `step`), `color`, `boolean` and `enum` (`options: [{value, label}]`). Ids: letters, digits, `_` and `-`, starting with a letter. Example:

```html
<div id="root" data-composition-id="lower-third" data-width="1080" data-height="1920" data-duration="5"
     data-composition-variables='[{"id":"name","type":"string","label":"Name","default":"Ana Souza"}]'>
  <h1 data-var-text="name">Ana Souza</h1>
</div>
```

Each clip of the animation gives its own values in `clips[].variables` (`{"name": "João Lima"}`); a missing one uses its `default`. In the editor: in the sequence (double click the clip), typing `$name` in a text, or "Make variable", binds the text to the variable `name` (declared as a string with the text that was there as its default); "Remove variable" turns it back into fixed text. On the project timeline, the clip's inspector shows a **Texts / Variables** section with one field per variable (the default appears dimmed; the button next to it restores it). The preview shows each clip with its own values live, while typing. The background render (`.chris-cache/hyperframes/`) is one per animation, with the defaults: a clip with its own values always plays live in the preview and, in the export, is rendered with its values (HyperFrames' `--variables-file`) into a file of its own per set of values (`<animation>-<version>-v<values>.webm`), reused while the values and the folder do not change.

<!-- engine:remotion -->
**Remotion animations** (`"type": "remotion"`): an animation written in React with [Remotion](https://www.remotion.dev). Remotion **does not ship with ChrisCut**: the user installs it in Settings › Remotion animations, declaring their license (the free one, for individuals, companies of up to 3 people and non-profits, or a Company License key). `path` points to the `remotion.chris.json` marker of the animation's folder:

```
animations/lower-third-react/
  remotion.chris.json   ← { "entry": "src/index.ts", "composition": "LowerThird" }
  src/index.ts          ← registerRoot(Root)
  src/Root.tsx          ← <Composition id="LowerThird" component={LowerThird} width fps durationInFrames … />
  src/LowerThird.tsx
  public/               ← staticFile() files: images, fonts, sounds
```

- `entry` is the file that calls `registerRoot()` (or exports the `Root`); `composition` is the id of the `<Composition>` used (empty: the first one).
- The editor compiles the code (esbuild) with the installed Remotion packages: `remotion`, `@remotion/player`, `@remotion/shapes`, `@remotion/paths`, `@remotion/transitions`, `@remotion/noise`, `@remotion/layout-utils`, `@remotion/zod-types`, `@remotion/google-fonts`, `react`, `react-dom` and `zod`, with no `npm install` in the folder. Google fonts: `loadFont()` from `@remotion/google-fonts/<Family>` downloads the font from Google when it runs (preview and render need the internet; without it, the text falls back to another font). Your own fonts can go in `public/`. Other packages come from the folder's own `node_modules`, if it has one.
- Size, fps and duration come from the composition (with `calculateMetadata`, when present). The preview shows the animation live; when the editor is idle, it is rendered (WebM with a transparent background, in `.chris-cache/hyperframes/`) and then plays as a video. Editing any file in the folder applies at once.
- **Sound:** `<Audio>` with `staticFile()` (files in `public/`) plays in the preview and goes into the export, through the editor's mixer, at the frame it starts, with the volume and fades its `volume` gives (a number, or a function of the frame, read frame by frame). For the in-browser render, the `<Audio>` of `@remotion/media` also works.
- **Code that does not compile:** the clip keeps the last version that compiled (preview and export) and shows a warning on the timeline until the code compiles again.
- **Code editor:** besides the packages above, the install brings TypeScript and the React types, used only to show type errors and suggestions in the editor (the code is not run for that).
- **Sequence:** double clicking the clip opens the animation's sequence, as for HyperFrames: the `<Sequence>`, `<Audio>`, `<Video>` and `<Img>` become tracks (sounds with a waveform), and each `interpolate()`/`spring()` becomes a bar with keyframes. You can navigate and play. **What is written as a number in the code is editable, and the edit goes into the code** (only that number changes): moving and trimming a `<Sequence>` (`from`, `durationInFrames`), an `<Audio>`'s `volume`, moving, changing, creating or deleting the keyframes of an `interpolate(frame, [0, 15], [-360, 0])`, the fixed position, scale, rotation and opacity of a `<Sequence>` (in its `style={{ translate: "10px 0px", scale: 1.2, rotate: "15deg", opacity: 0.5 }}`), the layer order (swaps two neighbouring `<Sequence>` in the JSX), literal text and a `spring()`'s `delay`/`durationInFrames`/`from`/`to`. `<Interactive.Div>`, `<Interactive.Svg>`… elements (the way the official Remotion skill writes them) count as `<Sequence>`, and ranges with `fps` and `durationInFrames` also work (`[0, 0.5 * fps]`, `[durationInFrames - 15, durationInFrames]`: the edit keeps the names), as do `translate`/`rotate` with string outputs (`["-600px 0px", "0px 0px"]`, `["0deg", "20deg"]`). What comes from variables or other arithmetic is locked (edit the code or ask the AI). Each edit undoes with Ctrl+Z. In the code editor, saving updates the preview at once, without reloading; if the code does not compile, the error is marked on its line and the preview stays on the last version that compiled. What the sequence shows comes from running the animation once per version (cached in the folder's `.chris-cache/`).
- Without Remotion installed, the project opens: the animation shows as a file with a problem, with the reason, and the ones already rendered stay in the cache.
- **Parameters (variables):** the composition's first-level props become variables, like HyperFrames': fields in **Texts / Variables** in the inspector and per-clip values in `clips[].variables`, passed as `inputProps` to the live preview and the render (one WebM per set of values). With a zod `schema` on the `<Composition>`, its types apply: `z.string()` (with `.max()`), `z.number()` (with `.min()`/`.max()`), `z.boolean()`, `z.enum([...])` and colors with `zColor()` from `@remotion/zod-types`; `.describe("Label")` becomes the label and `.default()` the default. Without a schema, the types come from the `defaultProps` (text, number, true/false; a `#rrggbb` text becomes a color). Objects and lists do not become fields. Example: two lower thirds with different names come from the same folder with `"variables": {"name": "Bia"}` on one of the clips.
<!-- /engine:remotion -->

**Animation folders.** Each animation<!-- engine:remotion --> (HyperFrames or Remotion)<!-- /engine:remotion --> lives in its own folder in the animations folder, `animations/<name>/` (named in the app's language: `animacoes/`, `animaciones/`, `动画/`; any of them opens in every language), with every file it uses inside it (images, fonts, sounds, code).<!-- engine:remotion --> Exception: Google Fonts (`@remotion/google-fonts`) are downloaded when needed and do not have to be in the folder.<!-- /engine:remotion --> In the Media tab, animations are listed apart, each with its folder and its list of files; anything outside the folder shows as a problem.

- **Importing a script:** pick it with the Media tab's import button (**＋**, the same one as for media) or drop on the Media tab a `.html` (HyperFrames)<!-- engine:remotion --> or a `.tsx`/`.jsx`/`.ts`/`.js` (Remotion)<!-- /engine:remotion -->. The editor checks the file **without running anything** and creates the folder: `animations/<name>/index.html`<!-- engine:remotion -->, or `animations/<name>/src/<Name>.tsx` + `remotion.chris.json`. A Remotion file that only exports a component gets a generated `src/index.tsx` with a `<Composition>` of the project's size and fps and 5 s (edit that file to change it); one that exports the `Root` with the `<Composition>`s gets the `registerRoot`; one that already calls `registerRoot()` is used as it is<!-- /engine:remotion -->.
- **Everything it uses comes along** when the file is picked on this computer: an HTML brings the images, video, sound, fonts and CSS it references (and what the CSS references), which must be in its folder or below; the page becomes `index.html` and the rest keeps its relative paths; nothing else of that folder is copied.<!-- engine:remotion --> A Remotion script brings the files it imports (and what those import) and the `staticFile()` files of `public/`, from the project's root (the nearest folder above it with a `package.json` or `public/`), keeping their paths; a script that does not register a root gets a generated `index.tsx` next to it. Picking a folder's `remotion.chris.json` imports the whole folder (copied without `node_modules`, caches and `out/`, if it is self-contained).<!-- /engine:remotion --> A file dropped from the file manager comes alone (the browser does not give its folder), so it cannot use other files.
- **What is refused:** names are rebuilt from letters, digits, space, `_`, `-` and `.` only (no `..`, no `/`, no control characters); HTML that references a file outside the folder (`../`, absolute path, `file:`) or that did not come along;<!-- engine:remotion --> Remotion code that imports Node modules (`fs`, `child_process`, `node:*`…), uses `require()` or `import()` with a computed name, imports from a URL or an absolute path, or imports packages other than `remotion`, `@remotion/*`, `react`, `react-dom` and `zod`; a dropped Remotion file that imports other files or uses `staticFile()` (pick it with the import button instead);<!-- /engine:remotion --> symbolic links; binary files or files over 2 MB. Nothing is written when an import is refused.

Optional license fields, filled in when the file comes from Resources or the Sounds tab:
 `credit` (the credit text the license asks for), `license` (e.g. `"CC BY 4.0"`) and `source` (origin page). They do not affect the render; the "Credits" button gathers the `credit` of the assets used in the edit.

### `tracks`: layers

```json
[
  { "id": "v1", "name": "Base" },
  { "id": "v2", "name": "B-roll and transitions" },
  { "id": "v3", "name": "Logo" }
]
```

**The order is the stacking: the last track in the list is on top of all of them.** Each track takes `name` (the name shown on the timeline; double click it to rename in place; without it, the `id` shows), `hidden: true` (not drawn), `muted: true` (no audio) and `locked: true` (the interface does not let its clips be moved or trimmed; the render ignores it).

### `clips`

```jsonc
{
  "id": "c1",
  "asset": "interview",      // which file
  "track": "v1",             // on which layer
  "start": 0,                // when it appears on the timeline (s)
  "in": 12.4,                // where it starts inside the file (s), default 0
  "out": 18.9,               // where it ends inside the file (s)
  // or "duration": 6.5      // instead of "out"; required for images
  "speed": 0.5,              // optional, not for images: 0.5 = slow motion, 2 = twice as fast (0.1 to 10, default 1)
  "reverse": true,           // optional, video clips: play backwards, from `out` down to `in`, at `speed`
  "transform": { ... },
  "autoZoom": 1.08,          // optional, > 1: the zoom "Hide the cuts" multiplied into transform.scale (a marker only)
  "chromaKey": { ... },      // optional
  "color": { "look": "cinema", "exposure": 0.1 }, // optional: the colour of the picture (a look, four controls, a LUT file)
  "crop": { "left": 0.1, "right": 0.1, "feather": 20 }, // optional: crop of the edges, soft edge
  "backdrop": { "blur": 0.5 }, // optional: blurred copy of the clip filling the frame behind it
  "cutout": {},              // optional: remove the background around the person (AI mask; video and image clips)
  "reframe": { "smoothness": 0.5, "framing": "medium" }, // optional: auto reframe settings (video clips; the keyframes are what plays)
  "multicam": "m1",        // optional: the camera set this picture clip is a shot of (see `multicam`)
  "keyframes": { ... },      // optional: animation of position, zoom, rotation, opacity, volume, crop and colour
  "transitionIn": { "type": "dissolve", "duration": 1, "cross": true },   // optional
  "transitionOut": { "type": "dissolve", "duration": 1, "cross": false }, // optional
  "audio": { "volume": 1, "muted": false, "fadeIn": 0.5, "fadeOut": 1 },  // sound fades: optional
  "role": "tarja",           // optional: a name lower third (animated subtitles move up while it shows)
  "transcript": "tr1",       // optional: the transcript insert the clip came from (every piece of the same cut video has the same id), or a mark that its file's first or last words were deleted by text
  "variables": { "name": "João Lima" } // optional, animations only: the values of the animation's variables on this clip
}
```

- The clip takes the timeline from `start` to `start + (out - in) / speed`.
- `speed`: `in` and `out` stay in the file's time, so the same piece of the file plays slower (longer on the timeline) or faster (shorter). A `duration` is timeline time. The sound keeps its pitch (`atempo`). Keyframe times are clip time on the timeline. On an animation clip `in`/`out` are animation seconds and the whole animation is retimed: picture, and the sound files it plays. Images ignore it. The preview mutes the sound below 0.25× or above 4× (browser limit); the export plays it.
- `reverse` (video clips only): the piece plays backwards, picture and sound, from `out` down to `in`, at its `speed` (they combine). `in`/`out` keep their meaning, so the clip keeps its place and length; split, the first piece gets the upper part. Keyframes keep their timeline times. Not with "Improve voice" or "Remove background"; the script and cuts by words leave it alone.
- Without `out` or `duration`, a video runs to the end of the file.
- Several clips can use the same asset, e.g. several cuts of the same raw video.
- Asking for more time than the file has gives a warning, and the clip is shortened.
- `autoZoom`: set by "Hide the cuts" on the Text screen. The zoom factor (greater than 1) it already multiplied into `transform.scale`, so it can be taken out again (divide `scale` by it and delete the field). Only a marker: the render and the preview ignore it and draw `transform.scale` as it is. Setting the clip's zoom by hand (a new `transform.scale`, or scale keyframes) removes it: that zoom is the person's and stays when the jumps' zoom is taken away.
- `transcript`: marks the pieces of one transcribed insert (every piece of the same cut video has the same id). "Edit transcript" (right click on a clip) opens the Text screen at the clip's words; edits there are live cuts on the timeline. In the Text screen, a file with a marked clip shows its whole opening and tail (the words no clip plays) struck through, ready to restore; a file without one shows only what its clips play and the gaps between them. Deleting by text the first or last words of a file whose clips played all of its words also sets the id (a new `tr<N>` on one of its clips), so the deleted words stay struck; a clip that plays only part of its file (placed from the library) is not marked, and its deleted edge words leave the text like a trim on the timeline.
- `variables`: only on animation clips. The values, by id, of the variables the animation declares (see "Animation variables" above<!-- engine:remotion -->; in Remotion, the composition's props<!-- /engine:remotion -->); string, number or true/false. A missing id uses the animation's default. This is how two clips of the same lower third show different names.

### `audio`: the clip's sound

| Field | Default | Meaning |
|---|---|---|
| `volume` | `1` | volume of the whole clip (0 to 4; `1` = 100%). With `volume` keyframes, the keyframes apply |
| `muted` | `false` | no sound |
| `fadeIn`, `fadeOut` | — | seconds of sound fade at the start and at the end (0 to 60). Independent of the dissolve: the two multiply, each with its own duration. Together they never exceed the clip's duration. Every cut already gets a 12 ms fade by itself (the seam fade of the engine, not stored: none between two halves of a split), so these are for fades meant to be heard, never to hide a click |
| `voice` | — | "Improve voice": `{ "engine": "local" }` or `{ "engine": "elevenlabs" }`, plus `"strength"`: `"light"`, `"medium"` (default) or `"strong"` for the local engine. Absent: the clip's original sound. See below |
| `duck` | — | automatic ducking (background music): `{}` for the defaults, or any of `"amount"` (dB lower, 1–40, default 12), `"lead"` (s before the speech, default 0.3), `"release"` (s to come back up, default 0.8), `"gap"` (pauses shorter than this keep it down, default 1). `"locked": true` after "Lock as keyframes". Absent: off. See below |
| `level` | — | "Level volume": `{ "gain": 5.8, "lufs": -21.8 }`. The clip plays `gain` dB louder (−24 to 24) on top of `volume`, so that its file sounds at the standard loudness for speech (−16 LUFS); `lufs` is what the file measured. Written by the editor from a measurement (the Audio tab's switch, the assistant's `level_volume`), never by hand. Absent: off |

**Automatic ducking** (`audio.duck`). The clip (usually music; music placed from the Sounds tab or the resources gets `"duck": {}`) goes down while someone speaks in the **other** audible video and audio clips, and comes back up in the pauses. It is a rule, not keyframes: the curve is worked out again from where the speech is whenever the edit changes (move, trim or add clips and it follows), and it multiplies the clip's volume, keyframes and fades. Speech comes from the file's transcript (word timings) when it was transcribed; otherwise from a voice detector (WebRTC VAD) run once per file in the background and kept in `.chris-cache/speech/`. A ducked clip never counts as speech. "Lock as keyframes" writes the curve as the clip's `volume` keyframes and sets `"locked": true` (the rule waits); "Restore automatic" removes `locked` and those keyframes. The preview, the timeline's gain line and the export use the same curve.

**Improve voice** (`audio.voice`, video and audio clips, not animations). The clip plays a cleaned copy of its sound, without background noise or room echo; the source file is never changed, and removing `voice` ("Restore original audio") brings the original sound back. The copy is made in `.chris-cache/voice/` for the part of the file the clip plays (whole seconds, with one to spare on each side, so a small trim reuses it) and both the preview and the export play it. `"local"` runs DeepFilterNet on the computer (offline, free; it ships with the app); `"elevenlabs"` sends that part of the sound to the ElevenLabs Voice Isolator (online, uses the credits of the keys in Settings → Transcription, by the minute). While the copy is being made, or if it failed, the editor plays the original sound and the clip's inspector says why; the export waits for it. The command line (`chriscut render`) uses a copy already made, or makes one with the local engine.

### `transform`: position and size

| Field | Default | Meaning |
|---|---|---|
| `fit` | `"contain"` | how the clip fits the frame **before** the zoom (see below) |
| `scale` | `1` | zoom: `1.5` = 150% |
| `x`, `y` | center of the frame | the clip's **center**, in px of the final frame |
| `rotation` | `0` | degrees, clockwise |
| `opacity` | `1` | 0 to 1 |
| `flipH` | absent | `true`: the source picture mirrored left↔right |
| `flipV` | absent | `true`: the source picture mirrored top↔bottom |

`fit` values:
- `contain`: the whole video shows inside the frame. A horizontal video in a 9:16 frame gets black bars above and below.
- `cover`: fills the whole frame, cropping the excess.
- `fill`: stretches to the frame's size, distorting the image.
- `none`: native size in pixels. Ideal for **logos and PNGs**. The editor adds an image that fits the frame as `none`, and one larger than the frame (a phone photo) as `contain`, so it is seen whole.

**Flip** (`flipH`, `flipV`) mirrors the source picture **before anything else** (crop, key, cutout, backdrop, placement, rotation and reframe see the mirrored picture); the box does not move. Not animatable. The field alone leaves the crop as is (the editor's flip also swaps the crop edges).

Examples:
```jsonc
// Zoom the video to 150% and show its left part
{ "scale": 1.5, "x": 700 }
// A horizontal video filling a vertical frame
{ "fit": "cover" }
// A logo at native size, 80%, in the top right corner of a 1080x1920
{ "fit": "none", "scale": 0.8, "x": 900, "y": 150 }
```

### `keyframes`: animation

Animates `x`, `y`, `scale`, `rotation`, `opacity`, `volume` (0 to 4, like `audio.volume`), the crop edges `cropLeft`, `cropTop`, `cropRight`, `cropBottom` (0–1, like `crop.left`…; a keyed edge ignores its value in `crop`, so a crop can open or close over time) and the colour controls `exposure`, `contrast`, `saturation`, `temperature` (−1 to 1, like `color.exposure`…; only while the clip has `color`, see there). Each property has a list of keyframes `{ "t", "v", "ease" }`:

- `t`: seconds **from the clip's start on the timeline** (`start`), not from the file. In increasing order.
- `v`: the value, in the same unit as the `transform` (px, zoom factor, degrees, 0–1).
- `ease`: how the value goes **from this keyframe to the next**: `"linear"` (default), `"ease"` (smooth in and out), `"easeIn"` (accelerating), `"easeOut"` (decelerating) or `"hold"` (stays and jumps at the next keyframe).

```jsonc
"keyframes": {
  // zoom from 50% to 110% over the first second and a half, smooth
  "scale": [{ "t": 0, "v": 0.5, "ease": "ease" }, { "t": 1.5, "v": 1.1 }],
  // comes in from the left, decelerating
  "x": [{ "t": 0, "v": -300, "ease": "easeOut" }, { "t": 0.8, "v": 540 }],
  "opacity": [{ "t": 0, "v": 0 }, { "t": 0.5, "v": 1 }]
}
```

- A property with keyframes **ignores** the `transform` value (for a crop edge, the one in `crop`; for a colour control, the one in `color`). Before the first keyframe the first value applies; after the last, the last.
- Splitting a clip shifts the keyframes of the second part so they stay in the same place.

### `transitionIn` / `transitionOut`: dissolve

```json
{ "type": "dissolve", "duration": 1, "cross": true }
```

Works like Premiere's **cross dissolve**:

- **Clips touching on the same track** (one ends where the other starts): the dissolve is **centered on the cut**. The right clip starts to appear `duration/2` before the cut and the left one goes on `duration/2` after it, using extra material from the files (the "handles": what exists before the right clip's `in` and after the left clip's `out`). The audio cross-fades too. Store it in the `transitionIn` of the **right** clip (the interface does so).
- If the handles lack material, the dissolve shifts to the side that has it or gets shorter, with a warning.
- **A clip on its own** (nothing touching): `transitionIn` makes the clip appear from transparent (video and audio) and `transitionOut` makes it vanish.
- `cross` says whether the dissolve becomes a cross-fade when a clip touches it: `true` cross-fades (the interface writes it when the dissolve is applied to the cut between two touching clips, with Ctrl+D or by dragging); `false` keeps appearing/vanishing from transparent even if a clip is placed against it later (the interface writes it when that end is free). Without `cross` (older projects, hand-written files), it cross-fades whenever a clip touches it.
- `duration` from 0 to 30 seconds.

### `crop`

```json
"crop": { "left": 0.25, "top": 0, "right": 0.25, "bottom": 0.1, "feather": 24 }
```

Cuts the clip's edges, like Premiere's Crop effect. Each side is the **fraction of the source** taken off that edge (0–1; `0.25` = a quarter of the width); what is left **stays where it was** in the frame (cropping does not move or enlarge the picture: change `transform` for that). Each edge also takes keyframes (`cropLeft`… in `keyframes`), to open or close the crop over time. `feather` (output px, 0–500) softens the edges: the picture fades out over that width, inside the cropped edge. Works with position, zoom, rotation, keyframes, chroma key and dissolves; a clip's `backdrop` uses the whole picture, without the crop. Edges are those of the picture as shown, after a flip. Good for split screens, picture-in-picture or hiding something at the edge of the frame.

### `backdrop`

```json
"backdrop": { "blur": 0.5 }
```

Fills the whole frame behind the clip with the same picture, scaled to cover the frame, centered and blurred: the usual "blurred background" for a horizontal video in a vertical edit (or the other way round). It is drawn right under the clip, with the clip's opacity, fades and dissolves, and ignores the clip's position, zoom, rotation and chroma key. `blur` goes from 0 (sharp) to 1 (strongest; 0.5 is a good default). Video and image clips only (not audio, not animations).

### `cutout`

```json
"cutout": {}
```

Removes the background around the people in a video clip, without a green screen: a small AI model (MODNet, Apache-2.0, shipped with the app) runs on the computer, offline, and finds the person in every frame; everything else becomes transparent, so the tracks below (or the clip's own `backdrop`, which still shows the whole picture, blurred: a portrait look) show through. Works best with one or a few people in front of the camera. The mask is made once per clip range, in the background, and cached in `.chris-cache/cutout/` (`<file>_<startMs>_<endMs>.mkv`, the mask at the model's size, and `.webm`, the picture with transparency the preview plays); until it is ready the preview plays the clip as it is, and an export waits for it. Trimming inside the range reuses it. The original file is not changed. Photos (image clips) work too: the model runs once on the photo (short side 512) and the result is a PNG at the photo's own size and bit depth (16-bit stays 16-bit), its pixels untouched, with the mask scaled up smoothly as its alpha channel (`.chris-cache/cutout/<tag>.png`); the preview and the export show it, and the inspector offers it as a download ("Save PNG without background"). Not for audio or animations. Works with position, zoom, rotation, crop, keyframes and dissolves.

### `reframe`

```json
"reframe": { "target": { "t": 12.4, "box": [0.41, 0.18, 0.55, 0.97] }, "smoothness": 0.5, "framing": "medium" }
```

"Auto reframe": the camera follows a person, e.g. a horizontal video in a vertical edit. A small AI model (YOLOX-s, Apache-2.0, downloaded on demand in Settings, ~36 MB) finds the people in the clip's frames on the computer, offline; a tracker follows the chosen one, and the result is written as **ordinary keyframes on the clip**: `transform.fit` becomes `"cover"`, `transform.scale` the framing's zoom (`wide` 1, `medium` 1.3, `tight` 1.75; more if the clip's `crop` would not cover the frame), and `keyframes.x` (plus `keyframes.y` when the zoom leaves room to move vertically) the camera path, replacing earlier `x`, `y` and `scale` keyframes; `transform.x`/`y` hold the first value. The path is smoothed within each shot, never across a shot cut (the camera jumps exactly at the cut: a `"hold"` key on the last frame before it and a key at it), stays inside the source and its crop, and a nearly still shot gets a fixed camera. The keyframes are what plays: `reframe` only records what made them, nothing runs again by itself because of it (the editor recomputes the keyframes from the cached analysis, `.chris-cache/reframe/`, when smoothness, framing or the person change: the analysis keeps every person of every frame). Video clips only. On a flipped clip the camera follows the mirrored person; `target` stays in file coordinates.

Where the person sits in the frame: by default the head is a third of the frame from its top. `offset` `{ "x": 0, "y": 0.15 }` moves the frame from there by hand, in fractions of the frame (-0.5 to 0.5; `y` above 0 goes down and shows more of what is below the head, `x` above 0 goes right); the face always stays in the frame, so a large offset stops at that limit. `center: true` (automatic centring) shows a person who fits in the frame whole and centred, and frames a taller one by the head; `offset` is then ignored. In the reframe window the person drags the frame, or turns Center on (the frame locks).

**One clip follows one person.** "Who speaks" (the reframe window's Follow choice, or the assistant's `auto_reframe` with `follow: "speaker"`) cuts a clip at every change of speaker into ordinary clips of the same asset (each with its `in`/`out`) and reframes each piece on the person who speaks in it; who speaks comes from the transcript (with speaker ids when it was made online) or the voice detector, and from how much each person's mouth moves (a second small model, MediaPipe Face Landmarker, ~5 MB, downloaded on demand). The pieces carry the three fields below. Example of a piece:

```json
"reframe": { "target": { "t": 37.2, "box": [0.58, 0.21, 0.79, 0.98] }, "smoothness": 0.5, "framing": "medium", "by": "speaker", "enter": "smooth", "unsure": true }
```

| Field | Default | Meaning |
|---|---|---|
| `target` | — | The person followed: `box` `[x1, y1, x2, y2]` in fractions (0–1) of the source frame, at source time `t` (s). When that person is lost (hidden, out of frame) a person reappearing nearby within ~1.5 s is taken as them; otherwise, and after a shot cut, the most prominent person. Absent: the most prominent person of each shot. |
| `smoothness` | `0.5` | 0 (responsive) to 1 (smooth): how slowly the camera follows. |
| `framing` | `"medium"` | `"tight"`, `"medium"` or `"wide"`: how close the person is framed. |
| `by` | — | `"speaker"`: the person was chosen by "Who speaks". Removed when someone (the person or the assistant) chooses the person of the piece. |
| `enter` | — | `"smooth"`: the piece starts with the camera gliding from where the previous piece left it (0.5 s, ease), when the previous piece is the same asset, contiguous on the same track and with the same framing; otherwise a plain cut. Kept when the person of the piece changes. |
| `unsure` | — | `true`: "Who speaks" was not sure who speaks in this piece (the editor shows a "?" on it). Removed when someone chooses the person of the piece. |

### `chromaKey`

```json
{ "color": "green", "similarity": 0.15, "blend": 0.08 }
```

| Field | Default | Meaning |
|---|---|---|
| `color` | `"green"` | `"green"` (#00FF00), `"blue"` (#0000FF), `"magenta"` (#FF00FF) or any `"#RRGGBB"` |
| `similarity` | `0.15` | how far a color can be from the key color and still be removed (0.01–1). Raise it if background remains, lower it if the key eats the subject |
| `blend` | `0.08` | edge softness (0–1) |
| `enabled` | `true` | turns it off without losing the settings |

In practice, a **chroma key transition** is just a clip on a track above, with `chromaKey`, placed over the cut:

```json
{ "id": "t1", "asset": "transition", "track": "v2", "start": 5.6, "out": 0.8, "chromaKey": { "color": "green" } }
```

### `color`

The colour of the clip's picture: a built-in look, four controls and a LUT file. Absent: off.

```json
{ "look": "cinema", "exposure": 0.1, "contrast": 0.15, "saturation": -0.1, "temperature": 0.2, "lut": "luts/Teal Orange.cube", "lutStrength": 0.6 }
```

| Field | Default | Meaning |
|---|---|---|
| `look` | — | `"vivid"`, `"warm"`, `"cool"`, `"cinema"` (contrast, softer colour, teal shadows, orange highlights) or `"bw"` (black and white) |
| `exposure` | `0` | brighter (above 0) or darker, −1 to 1 |
| `contrast` | `0` | −1 to 1 |
| `saturation` | `0` | −1 (black and white) to 1 (twice the colour) |
| `temperature` | `0` | −1 (cooler, bluer) to 1 (warmer) |
| `lut` | — | a LUT file (`.cube`), path relative to the project folder; one chosen in the editor is copied into the project's `luts` folder |
| `lutStrength` | `1` | how much of the LUT shows, 0 to 1 |

Applied after the chroma key and "Remove background" (which see the source's own colours), to the clip and its blurred backdrop: the look, then the controls, then the LUT file. The preview and the export read the same table of colours. A render stops, naming the file, when a LUT file is missing or is not a LUT. Write the whole object: it replaces the one there.

**Colour that changes over time.** The four controls take keyframes, in the clip's `keyframes` (`exposure`, `contrast`, `saturation`, `temperature`, each −1 to 1), with the same `t` / `v` / `ease` as the others: a picture that goes to black and white, warms up, or brightens as the clip plays. The look and the LUT file do not change over time. The keyframes only show while the clip has `color` (`{}` is enough), and a control with keyframes ignores its value there. Turning the colour off in the editor removes them.

```jsonc
// The colour drains out over the clip's first two seconds, then stays black and white.
"color": { "look": "cinema" },
"keyframes": { "saturation": [{ "t": 0, "v": 0, "ease": "ease" }, { "t": 2, "v": -1 }] }
```

### `subtitles`

```jsonc
{
  "source": "media/subtitles.srt", // informative; import with `chriscut srt`
  "hidden": false,
  "language": "pt-BR", // optional: the captions were translated into this language (unset: the language spoken)
  "style": {
    "fontFamily": "Inter", "fontSize": 64, "bold": true, "italic": false,
    "color": "#FFFFFF", "outlineColor": "#000000", "outlineWidth": 4,
    "backgroundColor": "#000000",  // optional: a box behind the text
    "backgroundOpacity": 0.6,
    "x": 540,          // default: center
    "y": 1536,         // default: 80% of the height. It is the BASE (bottom) of the text block
    "maxWidth": 918,   // default: 85% of the width; beyond it the text wraps
    "align": "center", // center | left | right
    "animation": "palavra",      // "none" (static text, the schema's default) or one of the animations below
    "highlightColor": "#FC831E", // highlight color (Highlight, Bold on speech, Karaoke, Word in focus)
    "boxColor": "#FC831E",       // box color (Box on word)
    "dimOpacity": 0.45,          // opacity of words not spoken yet (Bold on speech, Karaoke)
    "emphasisScale": 1.3,        // size of the spoken word (Word in focus; 1 to 2.5)
    "wordsPerGroup": 5,          // most words on one line (1 to 12; unset: 5). 12 = "Automatic": as many as fit maxWidth (new projects and "My style")
    "lines": "one",              // animated: "one" line, "two" lines or only the spoken "word"
    "letterSpacing": 1.5,        // optional: space between letters in px (unset: -0.5 animated, 0 static)
    "uppercase": false,          // capital letters on screen (the text stays as typed)
    "shadow": true,              // optional: drop shadow, not drawn with a box (unset: on animated, off static)
    "shadowColor": "#000000",    // optional: color of the drop shadow (unset: black)
    "custom": {                  // optional: a caption animation made by the AI assistant (animation "custom")
      "name": "Neon",
      "path": "animations/captions/neon.js",
      "colors": { "glow": { "label": "Glow", "value": "#B48CFF" } },
      "letters": false
    }
  },
  "items": [
    { "id": "s1", "start": 0.5, "end": 2.5, "text": "First line\nsecond line", "clip": "c3" },
    { "id": "s2", "start": 3.0, "end": 5.0, "text": "This one sits higher", "y": 1200 },
    { "start": 5.2, "end": 6.4, "text": "With word timing",
      "words": [ { "text": "With", "start": 5.2, "end": 5.5 }, { "text": "word", "start": 5.5, "end": 5.9 },
                 { "text": "timing", "start": 5.9, "end": 6.4 } ] }
  ]
}
```

**Animated subtitles** apply to the subtitles that have `words` (the timing of each word, from a transcription or `hyperframes transcribe`); the others stay static. There is one animation for the whole project, chosen in the Text screen's caption bar or in the subtitles inspector:

| `animation` | Name in the interface | What it does | Parameters |
|---|---|---|---|
| `palavra` | Highlight (default) | words come in one by one as they are spoken, with a small bounce; the spoken one takes the highlight color | `highlightColor` |
| `subir` | Rise | each word rises and appears when spoken | — |
| `maquina` | Typewriter | letters appear one by one at the pace of speech | — |
| `negrito` | Bold on speech | the whole phrase appears dimmed and the spoken word turns bold, in the highlight color | `highlightColor`, `dimOpacity` |
| `karaoke` | Karaoke | the whole phrase appears dimmed and lights up in the highlight color | `highlightColor`, `dimOpacity` |
| `caixa` | Box on word | a colored box follows the spoken word | `boxColor` |
| `foco` | Word in focus | the spoken word grows and takes the highlight color (the words beside it move aside) | `highlightColor`, `emphasisScale` |
| `cor` | Color only | the phrase stands still; only the spoken word takes the highlight color, and the next phrase comes when it ends | `highlightColor` |
| `custom` | ✦ *name* · AI | made by the AI assistant for this project (see below) | the colors it declares in `custom.colors` |

**Custom animation** (`"animation": "custom"` with `custom`): the assistant writes a small plain-JS file in the project's `animations/captions/` folder (named in the app's language: `animacoes/legendas/`, `animaciones/subtitulos/`, `动画/字幕动画/`) and `custom.path` points to it (relative, inside the project, `.js`). The file declares `function draw(w, u)`, called for each word of the phrase on screen at each frame (time, when the word is said, its place in the phrase, the pixel scale, the text color and the declared colors), which returns the word's look: `opacity`, `x`/`y` (frame px), `scale`, `rotate` (degrees), `color`, `textShadow`, `backgroundColor`, `fontWeight`, `letters` (share of the letters shown, with `custom.letters: true`); and optionally `function css(o)` with extra CSS. Everything else stays the editor's: the phrases, `lines`, the exact fitting, the raise over a lower third and the words pushed aside by one that grows. `custom.colors` are the colors the person adjusts in the inspector (id → label and `#RRGGBB`); `custom.name` is the card's name. The code only runs in the captions page (export and preview), never in the editor's server: it is checked first (no page, network, modules, timers, dates or random values; at most 64 KB) and refused otherwise. If it fails while drawing, the captions show as still text; the export never breaks. `custom` stays when another animation is chosen, so it can be chosen again. Exporting the project copies the file (with the subtitles). The full contract is in `src/core/caption-custom.ts` and in the `chriscut-subtitles` skill (`references/custom-animation.md`).

Phrases have up to `wordsPerGroup` words, fit in a line of `maxWidth` (the characters that fit follow `fontSize` and `letterSpacing`, so a bigger size re-splits them) and never end on an article or a preposition. A phrase ends at the end of a sentence and at a silence of 0.7 s or more; at a comma or a shorter silence (0.35 s) only once it is at least half full, so a look that fits more gives longer phrases. `lines` changes that: `"two"` allows two lines (twice the words), `"word"` shows only the word being said. The line mode is exact on screen: a phrase that would take more lines than that with the real font (or a word wider than `maxWidth`) is scaled down to fit, the same in the editor and in the render. A line break in `text` starts a new phrase. When the text of a subtitle with `words` is edited, the words of the new text take the timing of the words they match (the same count: one to one; new words share the time of the words they replace), so the animation follows the edit without a new transcription. While a clip with `"role": "tarja"` is on screen, the phrases move up 13.5% of the height so they do not cover the lower third. The editor, the drafts and the frames (`snapshot`) show the same animation; in the final render it is made with HyperFrames (a transparent WebM on top of everything, kept in `.chris-cache/legendas/`).
- `words` (optional): the timing of each word, in timeline time.
- `language` (optional, on `subtitles`): the captions are a **translation** into this language (BCP 47: `"pt-BR"`, `"en"`, `"es"`…), made by the Text screen's **Translate** (Captions tab). Each caption keeps its times and its clip; its `words` are the translated words, timed over the time the original words were said (by their length), so the animations that follow the spoken word keep working. Key-word captions (`lines: "word"`) keep one word entry: the translated word or short expression, at the time the original word is said. While it is set, correcting a word of the transcript no longer changes the captions (they are not the transcript's words); captions made again from the text for every clip are in the language spoken, and the field goes away. Unset: the captions are in the language spoken.
- `clip` (optional): the clip the subtitle is **linked** to (the Transcription screen links each subtitle to the piece of video the speech came from). Moving, splitting or deleting the clip does the same to its subtitles, and dragging a linked subtitle moves the clip. "Unlink" (right click) removes `clip`: then each moves on its own and the animation can drift from the speech.
- The **default style** (the "Default style" button in the inspector) is: Work Sans ExtraBold (ships with the editor), white text with a night-gray outline `#0D2428`, orange highlight `#FC831E`, base at 65% of the height (y 1248 of 1920) in vertical.

- Subtitle times are in **timeline time**, that is, of the edited video.
- Each item can override `x`/`y`.
- `x` is the text's center with `align: center`, its left edge with `left` and its right edge with `right`.
- **Fonts:** put `.ttf`/`.otf` files in a `fonts/` folder next to the project file, and the render uses them. Otherwise the render uses the fonts installed on the system.

### `render`

| Field | Default | |
|---|---|---|
| `output` | `"out/render.mp4"` | relative to the project |
| `videoCodec` | `"h264"` | or `"prores"` (use a `.mov` extension) |
| `crf` | `17` | H.264 quality (lower = better) |
| `preset` | `"medium"` | x264 speed |
| `audioBitrate` | `"192k"` | |

### `multicam`

```jsonc
"multicam": [
  {
    "id": "m1",
    "sound": "rec",          // the asset whose sound is the conversation's (a camera or a sound file)
    "who": "camA",           // optional: the asset whose transcript says who speaks (default: `sound`)
    "track": "v2",           // the track the shots are on
    "cameras": [
      { "asset": "camA", "offset": 1.84, "shows": "speaker_0" },   // this file's first instant falls 1.84 s into `sound`
      { "asset": "camB", "offset": -0.52, "drift": 0.00002, "shows": "speaker_1" },
      { "asset": "wide", "offset": 0.31, "wide": true }            // the shot with everyone
    ]
  }
]
```

A conversation recorded by several cameras at the same time (a podcast, an interview). The automatic multicamera (the library's **Multicam…**, or the assistant's `multicam` tool) lines the files up by their sound and records here what it measured and was told: `offset` is where a file's first instant falls on the clock of `sound` (seconds, negative when it started before), `drift` how much its clock gains per second, `shows` the person a camera shows (a speaker id of the transcript of `who`) and `wide` the shot with everyone.

What plays are ordinary clips: the clips of `sound` are the base and the only sound; the shots are muted clips of the other cameras marked `"multicam": "<set id>"` on one track right above, each playing the same instant as the base under it (`in` = the base's source time minus the camera's offset). Where the base's own picture is the one to show there is no clip above it. Running the multicam again replaces the clips marked with its id. Writing this block by hand runs nothing; to show another camera over a stretch use `switch_camera` (or the shot's menu, **Camera**), which keeps the instants lined up.

### `editor`: the screen state

While you work, the editor writes here everything that does not change the video but is part of the session. So the project file always describes exactly what is on screen, and an agent that only changes the file moves the screen too: the open editor follows at once (playhead, marks, selection, zoom, tab). It is not part of undo/redo, and the command-line render ignores this section.

```json
"editor": {
  "playhead": 12.5,
  "in": 10, "out": 20,
  "selection": { "kind": "clip", "id": "c3" },
  "zoom": 120,
  "snap": true,
  "originalWhenPaused": true,
  "panel": "musicas",
  "chatOpen": false
}
```

| Field | |
|---|---|
| `playhead` | playhead position (s); written when playback stops |
| `in` / `out` | the marked range (I/O): drawn on the timeline, used by the render buttons, and told to the assistant with every message |
| `selection` | `{ "kind": "clip", "id" }`, `{ "kind": "subtitle", "index" }`, `{ "kind": "subtitles" }` (style) or `{ "kind": "transition", "clipId", "side": "in"\|"out" }` |
| `zoom` | timeline zoom in pixels per second (2 to 2000); without it, the whole project shows |
| `snap` | timeline snapping (default `true`) |
| `originalWhenPaused` | show the original file's frame when paused (default `true`) |
| `panel` | left tab: `"library"`, `"recursos"`, `"musicas"` or `"script"` (the Text screen) |
| `chatOpen` | chat column open |

Every field is optional. Apart from these, everything the interface does (clips, tracks, transform, keyframes, transitions, chroma, subtitles, format) is in the sections above: there is no hidden setting outside the file. The only exceptions are the collapsed side panels (a screen choice, kept in the browser/app), the chat's model and effort, kept in `.chris-cache/chat.json` (they belong to the person, not the edit), and the transcripts with their suggested cuts, in `.chris-cache/transcripts/<assetId>.json` (named in the app's language) (working material: only what is inserted on the timeline goes into the project file).

<!-- prompt:off -->
### `digest`

The edit digest: ChrisCut's own record of this edit (its facts, a summary, what was asked, what changed between renders), written while each final render runs and, provisionally, when an assistant build ends, so the next edit can be proposed the way the person works. Never edit it by hand: saves ignore it, it makes no undo step and it is left out of the project's content key. Safe to delete. `off: true`: the person turned "Learn from this edit" off for this file. A project exported for someone else leaves it out unless the export includes the project memory. A broken `digest` never stops a project from opening.
<!-- /prompt:off -->

## Format version

`version` says which version of this format the file uses (`"X.Y.Z"`; it starts at `0.0.1`). A file with no `version`, or with the `1` of files made before versioning, counts as `0.0.1`.

- Each ChrisCut opens files from its oldest supported version up to its own (`MIN_DOC_VERSION` and `DOC_VERSION` in `src/schema/doc-version.ts`), and writes its own version when it saves.
- **A file newer than the app is not opened**: the app says the project was saved by a newer ChrisCut and offers the releases page to update (the API answers `422` with `"code": "project_too_new"` and `releasesUrl`). Opening it anyway would drop on save what the older app does not know.
- **A change that only adds** (a new field, a new value, a new asset type) bumps the last number (`0.0.1` → `0.0.2`). Older files open as they are: nothing to translate.
- **A breaking change** (renaming or removing a field, changing its type or meaning) bumps the middle number and comes with a translator (`DOC_MIGRATIONS`) that turns files of the previous version into the new one when they open. Avoid it: prefer adding.
- **One new version per release:** until a version is published in a release, more changes go into that same version (its fingerprint is updated). CI and the release pipeline compare with the last release and fail if two versions were added since it.
- `schema/doc-versions.json` keeps a fingerprint of the schema for each version; a test fails when the schema changes without a new version.

| Version | What it added |
|---|---|
| 0.0.1 | First versioned format: everything in this manual. |
| 0.0.2 | `format.aspect` `"4:5"` and `"1:1"`; `backdrop` (blurred background) and `crop` (edges, feather, keyframes) on clips; `audio.voice` ("Improve voice"), `audio.duck` (automatic ducking), `cutout` (remove background, video and image clips), `reframe` (auto reframe, video clips; its `by`, `enter` and `unsure` from "Who speaks", its `center` and `offset`: where the person sits in the frame) and `speed` (slow/fast motion) on clips; `editor.panel` `"script"` (the Text screen); `transcriptEdits` on assets (text corrections and caption breaks from the Text screen); subtitle style `animation` `"cor"` and `"custom"`, `custom` (a caption animation made by the AI assistant), `letterSpacing`, `lines`, `uppercase`, `shadow` and `shadowColor`; `autoZoom` on clips (the marker of "Hide the cuts"); `transform.flipH`/`flipV` (flip) and `reverse` (play backwards) on clips; `subtitles.language` (captions translated by the Text screen); `digest`. |
| 0.0.3 | `speakers` on assets (the names of the people who speak in a transcribed file); `audio.level` on clips ("Level volume": the gain that brings the clip to the standard loudness); `color` on clips (a look, exposure, contrast, saturation, temperature and a LUT file), with keyframes for the four controls (`keyframes.exposure`, `contrast`, `saturation`, `temperature`); `multicam` on the project (camera sets of a conversation: the file with the sound, each camera's offset and the person it shows) and `multicam` on clips (the set a shot belongs to). |

## Full example

Generate it with `npm run example` and open `examples/sample/Exemplo.chris`. It uses two cuts of the same raw video (the second zoomed in, with a cross dissolve at the cut), a horizontal b-roll animated with keyframes (zoom, rotation, position and opacity) over the vertical video, a green chroma key transition, a transparent PNG logo that dissolves in and out, and SRT subtitles.

## For AI agents

1. Create the project with `chriscut init`, then `import` the files and `srt` the subtitles. Or write the JSON directly, following this manual.
2. Run `chriscut validate project.chris --json` and fix the errors at the paths given.
3. To check visually: `chriscut snapshot project.chris 2.5 -o frame.png --draft` makes an image of the frame at 2.5 s (fast, from the proxies). `chriscut render project.chris --draft --from 10 --to 15` renders just a range.
4. With the server running (`chriscut serve`), you can also use the API: `PUT /api/project` with the whole JSON (errors come back with status 422 and an `issues` list), and `POST /api/render`. The open interface updates at once. Editing the file on disk works too, because the server reloads the project by itself.
5. To add media with the server running: `POST /api/assets` with `{"paths": ["D:\\raw\\a.mp4", ...]}` registers the files (the id comes from the file name; a file already imported is not duplicated) and starts making the proxies.
6. Inside the editor there is a **chat with an AI assistant** (Claude Code, Codex, Gemini or OpenCode) running on the person's computer, with this manual and the editor's tools (reading and changing the project with JSON Patch, screenshots by time/phrase/playhead, importing media, putting animations on the timeline, rendering, finding and placing background music, using the transitions/logos/stings of the Resources folder, reading the Agent Skills: ChrisCut's and the official ones of each animation engine), plus the assistant's usual tools (terminal, files, internet). Each message carries the exact playhead time and what is on screen.
7. **Editing the file is enough.** With the editor open, any change saved to the project file (new assets included, which the server reads and makes proxies for) shows on screen at once, and can be undone with Ctrl+Z. To show the person something, change `editor.playhead` and `editor.selection`. An asset with a wrong path leaves out only its clips (with a warning); an invalid file keeps the last valid version on screen, with the error message, until it is fixed. Prefer writing the file in one go (or a temporary file + rename).
8. The person can carry on editing in the interface: everything they change (dragging, trimming, splitting, chroma, subtitles) is saved to the same project file, with the same fields as this manual. Clips created by the interface get ids like `c4`, and splits get the original clip's id with a suffix (`c1_2`).
