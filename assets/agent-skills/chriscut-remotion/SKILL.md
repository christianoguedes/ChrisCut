---
name: chriscut-remotion
description: How Remotion works inside the ChrisCut video editor. Read this first, before the official Remotion skills, whenever you create, change or fix a Remotion animation in ChrisCut; where they disagree, this skill wins.
---

# Remotion inside ChrisCut

ChrisCut is a video editor. A Remotion animation is a clip on its timeline (an overlay with transparency, like a lower third, a title or a chart), not a standalone Remotion project. The official Remotion skills (`remotion-best-practices` and the ones it links to) are the reference for writing good Remotion markup; this skill says what is different here.

## First: how it will be adjusted

**Simple animations are always editable in the editor. Do not ask.** A banner or strip with text, a lower third, a title, a label or tag, a dialog box, speech bubble or balloon, a quote card, a callout with an arrow, a simple end card, a logo with a line of text: write each of these the editable way ("Write it so the user can edit it without code"), with its texts as variables ("Per-clip texts (variables)" under "The composition"). The person will want to nudge a position, a time or a word by hand, and that must not cost a new request.

For anything else that is **new**, unless the user already said it (in this conversation or in the memories), ask one short question and wait for the answer; recommend one of the two for the job at hand:

- **Editable in the editor**: every visible piece (text, shape, image, logo) is its own element, a layer of its own in the sequence editor, with its timing and motion written the way the editor can edit (see "Write it so the user can edit it without code": each piece in its own `<Sequence>` with literal `from`, `durationInFrames` and `style` values, or one `interpolate()` with literal arrays). The user moves, times, crops, hides and animates each piece by hand, without asking again. More code and more layers: it takes longer to make and is a little heavier to play.
- **Adjusted by the AI**: a compact animation, few layers, effects computed in code (loops, functions, generated elements). Lighter and quicker to make, but changes other than texts and variables go through a new request to the AI.

A piece the user will reuse and tweak fits the first; a one-off complex effect (particles, generative motion, data-driven charts) fits the second, and only that kind is worth asking about. Even then, the texts on screen stay variables. Do not ask for a small change to an existing animation: keep the way it is written. When the user picks one, save it as a project memory so later animations follow it without asking; a memory that says "adjusted by the AI" does not turn a simple banner or dialog box into a compact one unless it names that kind of piece.

## Workflow

1. Read the official guidance you need: `read_skill` with `remotion-best-practices`, then the files it links to for the task (usually `./remotion-markup/REFERENCE.md` plus the topic files it lists, e.g. `remotion-markup/timing.md`, `remotion-markup/sequencing.md`, and `./remotion-interactivity/REFERENCE.md`). Skip what this skill says does not apply.
2. Write the animation in its own folder inside the project's animations folder (the system prompt gives its path; it is named in the app's language, e.g. `animations/<name>/`, `animacoes/<name>/`): `<animations>/<name>/` inside the project folder (the current directory).
3. Put it on the timeline with the editor tool `add_hyperframes` (`path`: the folder). Call it again after you change files to refresh at once.
4. Check it: `hyperframes_status` reports the render state, compile and runtime errors and the variables; `screenshot` shows a frame of the edit (by time, frame or spoken phrase). Fix and repeat.
5. Tell the user what you made, where it is on the timeline, and what they can adjust in the sequence editor (double click the clip).

## The folder

```
<animations>/<name>/
  remotion.chris.json     {"entry": "src/index.ts", "composition": "<composition id>"}
  src/index.ts            registerRoot(Root)
  src/Root.tsx            <Composition id=… component=… durationInFrames fps width height defaultProps (schema)>
  src/<Component>.tsx
  public/                 images, sounds, fonts: staticFile("logo.png")
```

- `remotion.chris.json` is what makes the folder a Remotion animation. `entry` is the file that calls `registerRoot()`; `composition` is the id the clip shows (one folder can declare several compositions; the marker picks one).
- Every file the animation uses stays inside its folder. Imports are relative (`./Title`) or packages from the list below.
- The code is compiled in the editor with esbuild and runs only in the browser (Chrome): no Node.js APIs (`fs`, `path`, `child_process`, `require`), no `fetch` of local files, no server code.

## What is not here

- **No Remotion Studio, no Remotion CLI, no npm in the folder.** Do not run `npx remotion studio`, `npx remotion render`, `npx remotion add`, `npx create-video`, `npx remotion skills add`, `npx remotion elements …`, `npm install` or `bun`. There is no `package.json` and no `node_modules` in the folder. The editor's preview is the Studio: the user sees the animation live in the timeline, and the editor renders it in the background (WebM with alpha) for the export. Render the whole edit only when asked (`render_video`).
- **The packages are fixed** (installed by the user in Settings › Remotion animations, one pinned Remotion version): `remotion`, `react`, `react-dom`, `zod`, `@remotion/zod-types`, `@remotion/google-fonts`, `@remotion/shapes`, `@remotion/paths`, `@remotion/transitions`, `@remotion/noise`, `@remotion/layout-utils`, `@remotion/motion-blur`, `@remotion/player`, `mediabunny`, `simplex-noise`. Anything else (`@remotion/media`, `@remotion/three`, `@remotion/lottie`, Tailwind, Mapbox, other npm packages) is not installed, and you cannot install it: write it with what is available, or tell the user it is not supported. (Only a folder that already has its own `node_modules`, put there by the user, can use packages from it.)
- **Studio-only features do nothing here**: WebMCP tools, `npx remotion studio` URLs, the Studio's render dialog, Lambda, Cloud Run, SaaS templates, `@remotion/player` apps.
- **No video inside the animation.** Put videos on the ChrisCut timeline and the animation above them. Images: `<Img src={staticFile("…")} />` from `remotion`.
- **Sound** comes from `<Audio src={staticFile("whoosh.mp3")} />` of `remotion` (not `@remotion/media`), inside a `<Sequence>` for its start. The editor mixes it into the export and draws its waveform. Keep `volume` as a number, or a linear fade written as `(f) => interpolate(f, [0, 15, 75, 90], [0, 0.8, 0.8, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })`. Generated sound does not play.
- **Fonts**: `import { loadFont } from "@remotion/google-fonts/<Family>"` (downloaded when it runs), or a font file in `public/` loaded with `staticFile`.

## The composition

- **Size**: the same as the video (read it with `get_project`; a vertical video is usually 1080×1920). **fps**: 30 unless the project uses another rate. **Duration**: `durationInFrames` for the time it is on screen at normal speed; the user can trim the clip or change its speed in the editor, which retimes the whole animation.
- **Transparent background**: do not paint the root (`AbsoluteFill` without `backgroundColor`) unless the animation is meant to cover the video.
- **Per-clip texts (variables)**: the first-level props of the composition are fields in the editor's inspector, and each clip of the same animation can have its own values (`clips[].variables` in the project, passed as `inputProps`). Declare a zod `schema` on `<Composition>` for labels, limits, enums and colors (`zColor()` from `@remotion/zod-types`); without it, the types of `defaultProps` are used. **Use them for the text on screen whenever it is possible, not only when you expect a second use**: every text a person reads (a name, a role, a title, a line of a banner, what a dialog box says, a number, a call to action) is a prop with the real text as its default, one prop per piece of text, with a label in the user's language. Then the person fixes a word in the inspector (Texts / Variables) without opening the code or asking you. Leave literal only what cannot be a prop (text built letter by letter in code, text that is part of the artwork), and say so in your answer. Colors the person may want to change are props too.

## Write it so the user can edit it without code

The editor reads the code and shows each `<Sequence>` and `<Interactive.*>` element as a track in its sequence editor, with keyframes, handles on the preview, a dissolve and a volume. Edits there rewrite only the literals in the code. What it can read:

- **Timing**: `<Sequence name="Title" from={10} durationInFrames={60}>` or `<Interactive.Div name="Title" from={10} durationInFrames={60} style={…}>`: numbers (or left out). Give every part the user may want to move its own element and a `name` (the track label).
- **Animated style** on that element's `style`: `translate`, `scale`, `rotate` and `opacity`, each a number, a CSS string, or one `interpolate()`:
  - `translate: interpolate(frame, [0, 0.5 * fps], ["-600px 0px", "0px 0px"], { easing: Easing.spring({ damping: 200 }), extrapolateLeft: "clamp", extrapolateRight: "clamp" })` (the Interactive form from the official skill);
  - or `` translate: `${interpolate(frame, [0, 15], [-600, 0])}px 0px` ``, `scale: interpolate(frame, [10, 25], [0, 1])`, `rotate: interpolate(frame, [0, 30], ["0deg", "20deg"])`, `opacity: interpolate(frame, [durationInFrames - 15, durationInFrames], [1, 0])`.
  - Input ranges: numbers, `fps` multiples (`0.5 * fps`), or `durationInFrames - 15`; outputs: numbers, or `"Npx Npx"` / `"Ndeg"` strings. The options (easing, extrapolate) are kept as written.
  - `frame` is `useCurrentFrame()` of the component that writes the element; the style counts in the parent's frames.
- **Crop** on the same `style`: CSS variables in percent of the element's box, `"--crop-left"`, `"--crop-top"`, `"--crop-right"`, `"--crop-bottom"` (0–100), and `"--crop-feather"` (px), each a number or one `interpolate()` (`"--crop-left": interpolate(frame, [0, 20], [100, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })` reveals from the left), read by `maskImage` (two linear gradients) with `maskComposite: "intersect"` and `maskRepeat: "no-repeat"`. The inspector's Crop section (and its crop mode on the preview) writes exactly that, with one stopwatch for the whole crop (each keyframe sets every crop key at the same frames); use it instead of `clipPath` for crops and reveals the user may adjust. On a plain `<Sequence>` the box is the whole frame; on `<Interactive.Div>` it is the element.
- **Texts**: `{propName}` of a composition prop (a variable: the default, see "Per-clip texts (variables)"), or a literal text inside an element.
- **spring()**: `spring({ frame, fps, delay: 10, durationInFrames: 20, from: 0, to: 1 })` with literal numbers.
- **Audio**: `volume` as above.
- **Structure**: the user can delete and duplicate an element (its whole JSX, children included), hide a `<Sequence>` (`display: "none"` in its `style`), mute an `<Audio>`/`<Video>`/`<OffthreadVideo>` (the `muted` attribute) and change the order of sibling `<Sequence>`s (later siblings paint on top). Keep each `<Sequence>` written in the JSX (not produced by `.map()`) when the user may want to do this, and leave those `display: "none"` and `muted` as they are: they are the user's choices.
- **Generated decoration** (a starfield, particles, a grid made with `.map()`): put it whole inside one named `<Sequence>` ("Stars") whose own `style` has the literal entrance and exit. The user moves, hides, crops, fades and reorders the whole effect; only its inner motion stays in code.
- **Layers**: every piece the user may adjust in its own `<Sequence>`, as siblings in the JSX. Each sibling is a layer; the later one is drawn on top, and the user can move it up or down (it swaps places with its neighbour in the code), hide it, lock it, duplicate or delete it. Write them in the order they stack: background first, sounds last.
- **Names**: give every `<Sequence>` a short `name` in the user's language ("Bar", "Name", "Role", "Logo", "Whoosh"). The sequence editor shows it on the block and as the layer's name, instead of "Layer 3".
- **Locked** (still works, but only in code): values computed from other variables, functions, loops, `.map()` over data, ternaries, values in shared constants, and `interpolate()` inside nested components whose frame is not the element's parent. Prefer literals where the user is likely to adjust things (positions, entrances, exits, timing); computed layout is fine for the rest.

### A complete example (editable lower third)

Each piece is a named `<Sequence>` with literal timing and one `interpolate()` per style key; texts are props; nothing is computed. A plain `<Sequence>` is a box the size of the frame, so `scale` and `rotate` on it turn around the frame's centre: for a piece that grows in place use `<Interactive.Div>` (official skill) or animate `translate` and `opacity`, as here.

`src/Root.tsx`:

```tsx
import { Composition } from "remotion";
import { z } from "zod";
import { LowerThird } from "./LowerThird";

export const schema = z.object({ name: z.string(), role: z.string() });

export const Root: React.FC = () => (
  <Composition id="LowerThird" component={LowerThird} schema={schema} durationInFrames={150} fps={30} width={1080} height={1920} defaultProps={{ name: "Ana Souza", role: "Director" }} />
);
```

`src/LowerThird.tsx`:

```tsx
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";

export const LowerThird: React.FC<{ name: string; role: string }> = ({ name, role }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill>
      <Sequence name="Bar" from={0} durationInFrames={150} style={{ translate: interpolate(frame, [0, 15], ["-820px 0px", "0px 0px"], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) }}>
        <div style={{ position: "absolute", left: 60, top: 1500, width: 760, height: 150, background: "#0d2428", borderRadius: 12 }} />
      </Sequence>
      <Sequence name="Name" from={9} durationInFrames={141} style={{ opacity: interpolate(frame, [9, 24], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), translate: interpolate(frame, [9, 24], ["0px 40px", "0px 0px"], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) }}>
        <h1 style={{ position: "absolute", left: 100, top: 1515, margin: 0, font: "800 64px sans-serif", color: "#ffffff" }}>{name}</h1>
      </Sequence>
      <Sequence name="Role" from={15} durationInFrames={135} style={{ opacity: interpolate(frame, [15, 30], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) }}>
        <p style={{ position: "absolute", left: 100, top: 1595, margin: 0, font: "500 40px sans-serif", color: "#fc831e" }}>{role}</p>
      </Sequence>
      <Sequence name="Logo" from={18} durationInFrames={132} style={{ opacity: interpolate(frame, [18, 30], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), translate: interpolate(frame, [18, 30], ["60px 0px", "0px 0px"], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) }}>
        <Img src={staticFile("logo.png")} style={{ position: "absolute", left: 860, top: 1515, width: 120, height: 120 }} />
      </Sequence>
      <Sequence name="Whoosh" from={0} durationInFrames={36}>
        <Audio src={staticFile("whoosh.mp3")} volume={0.8} />
      </Sequence>
    </AbsoluteFill>
  );
};
```

The same lower third "adjusted by the AI" could `.map()` over the pieces with computed delays: shorter, but its timing and motion would be locked in the editor.

## Changing existing code

- Read the files first. The user also edits them, in ChrisCut's code editor or through the sequence editor: keep their changes and their structure.
- Change the least: the editor writes literal edits, and the user follows the code with "Show in code".
- After changing, call `add_hyperframes` with the same folder and check `hyperframes_status` and a `screenshot`.
