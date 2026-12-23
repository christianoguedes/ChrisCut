# Remotion animations: analysis and plan

> **Status: Phases 0 to 7 are done, nothing pending (sections 14 to 21). License decided: Remotion is installed separately by the user (section 10.1).** Research from December 2026 with Remotion **4.0.549** (the `latest` version on npm).
> The remotion.dev site is blocked on this environment's network. So the conclusions come from the **code published on npm**: types and `dist` of `remotion`, `@remotion/player`, `@remotion/web-renderer`, `@remotion/renderer`, `@remotion/bundler`, `@remotion/studio-server` and `@remotion/codemods`. The license was read in the package's `LICENSE.md`, and the FAQ came through search results. The nine documentation pages used as reference are in section 13. They are worth opening before Phase 0 to confirm the details.

## 1. Summary

The idea is that a **Remotion** (React) animation becomes a timeline clip with the same capabilities HyperFrames already has.

- **Open as a sequence:** double-click opens the animation with its own timeline, inspector and preview.
- **Per-clip parameters:** each clip can have its own values for the animation's parameters.
- **Sound through our mixer:** the animation's audio plays and is exported through the same path as the rest of the project.
- **Code editor:** the same sequence editor, now for TSX too.
- **Live preview:** the animation shows in the preview without waiting for a render, with rendering while the app is idle.

Key points of the recommendation:

1. **The code stays the source of truth.** The `.tsx` files are to Remotion what `index.html` is to HyperFrames. An edit in the sequence becomes a minimal splice in the code: it changes the literal of an `interpolate()`, the `from`/`durationInFrames` of a `<Sequence>` or the `style` of an `Interactive` element. No copy of the animation inside the project JSON.
2. **Reuse what Remotion already publishes instead of writing a parser.** Since 4.0.475 the Remotion Studio edits animations visually and writes the result to the code. The pieces are on npm:
   - `@remotion/codemods` and `@remotion/studio-server`, both **MIT**, with `updateSequenceProps`, `updateSequenceKeyframes`, keyframes that become `interpolate()`, and reading of what is editable. They use `recast` and `@babel/parser`.
   - A **runtime registry**: each `<Sequence>`, `<Audio>`, `<Video>`, `<Img>` and `Interactive` element registers itself with start, duration, track, media, volume and editable controls.
   - It is the exact equivalent of `@hyperframes/parsers` with `window.__timelines`.
3. **The sequence edits React values, not HTML** (request 3).
   - The sequence model comes from the runtime registry. It says what exists and when, even for code generated in a loop.
   - What is editable and where it lives in the code comes from each element's `nodePath`.
   - During a drag, the value is overridden **in the page's memory** (`overrideId` and `runtimeValues`, the Studio's own mechanism), at 60 fps and without recompiling.
   - On release, the codemod writes the file and the incremental rebuild confirms it.
4. **The live preview uses the engine we already have.**
   - The HTML-in-Canvas layer (`web/src/engine/live-layer.ts`) draws a page of ours (`/rm/<asset>/`) that mounts the composition with Remotion's `<Player>` and is driven frame by frame with `seekTo`.
   - So position, scale, opacity, dissolve, chroma, layer order and "View in context" work without special code, as with HyperFrames.
5. **The render runs inside the app**, with `renderMediaOnWeb` from `@remotion/web-renderer`. It accepts `transparent`, audio, `allowHtmlInCanvas` and `frameRange`.
   - It runs in a hidden Electron window.
   - No need to download a Chrome or embed the native `@remotion/renderer` binary, which is 18 to 30 MB per platform.
   - `@remotion/renderer` (Node) stays as a fallback, if Phase 0 shows a fidelity difference.
6. **A common "animation engine" abstraction**, so the sequence interface (`web/src/ui/sequence.ts`), the idle render, variables and sound serve both formats without duplicating code.
7. **⚠️ License: decide before starting** (section 10). Remotion is not open source: free use applies to individuals, companies of up to 3 people and non-profit organisations. The FAQ search results say that **educational institutions and public bodies do not count as non-profit**. A public university would likely need a **Company License**.

## 2. What changes compared with HyperFrames

| | HyperFrames (today) | Remotion |
|---|---|---|
| Animation source | HTML + GSAP, no compiling | TSX/React, **needs compiling** (bundle) |
| Time | Seconds | **Frames** (`useCurrentFrame()`, the composition's `fps`) |
| Structure | `data-start`/`data-duration`/`data-track-index` in the HTML | `<Sequence from durationInFrames>`, `<Series>`, `<Interactive.*>`, JSX order = layer order |
| Animation | GSAP tweens (`tl.to`, keyframes) | `interpolate(frame, [input], [output], {easing})`, `spring()`, or arbitrary code |
| Parameters | `data-composition-variables` + `--variables` | The `<Composition schema>`'s **zod schema** + `defaultProps`/`inputProps` |
| Reading and writing code | `@hyperframes/parsers` (Apache-2.0) | `@remotion/codemods` and `@remotion/studio-server` (MIT) |
| Runtime structure | `window.__timelines` (GSAP) | Remotion's sequence registry (`TSequence`: `from`, `duration`, `parent`, `timelineTrack`, `controls`, media) |
| Time control in the preview | `timeline.seek(t)` | `playerRef.seekTo(frame)`. React renders and `delayRender` holds fonts and images |
| Render | `hyperframes render` CLI (Chrome) | `renderMediaOnWeb` (browser, WebCodecs) or `renderMedia` (Node + headless Chrome + native binary) |
| Sound | The HTML's `<audio>`/`<video>`, read by `composition-audio.ts` | `<Audio>`/`<Video>` registered with `src`, `startMediaFrom`, `playbackRate`, `muted` and volume (number or per-frame function). Also synthesised audio (`inline-audio`) |
| License | Apache-2.0 | **Remotion License** (free only for some, section 10) |

## 3. What Remotion 4.0.549 offers (research in the package)

| Piece | Package | What it does | Use for us |
|---|---|---|---|
| Player | `@remotion/player` | `<Player component inputProps durationInFrames fps compositionWidth compositionHeight>` with `seekTo(frame)`, `getCurrentFrame()`, events (`seeked`, `waiting`, `resume`…) and reactive `inputProps` | Each clip's live page (`/rm/<asset>/`), in the sequence and on the main timeline |
| Editable elements | `remotion` (`Interactive.div`, `Interactive.h1`, `Interactive.svg`…, `withSchema`) | HTML/SVG elements registered on the timeline with `from`, `durationInFrames`, `trimBefore`, `style` and an **interactivity schema** (`number`, `translate`, `scale`, `rotation-degrees`, `transform-origin`…, each possibly `keyframable`) | The elements with an open lock in our sequence |
| Runtime registry | `remotion` (`SequenceManager`, `TSequence`) | A tree of sequences with `from`, `duration`, `parent`, `timelineTrack`, type (`sequence`/`audio`/`video`/`image`), `src`, volume, `controls` (schema, `runtimeValues`, `overrideId`) and source stack | Building the sequence's tracks and clips and the sounds for the mixer |
| Codemods | `@remotion/codemods` (MIT), `@remotion/studio-server` (MIT) | `updateSequenceProps`, `updateSequenceKeyframes`, `add-keyframes`, `delete-keyframes`, `can-update-sequence-props`, `read-visual-control-values`, `parse-ast`. They write with `recast`, preserving the rest of the file, and return the diff | The core of "editing the sequence writes the code" |
| Visual props | Studio (`saveDefaultProps`) | Writes inline `defaultProps` on the `<Composition>` from the zod schema | Editing a parameter's **default** from inside the sequence |
| Browser render | `@remotion/web-renderer` (`renderMediaOnWeb`) | Encodes with WebCodecs/mediabunny. Options `transparent`, `muted`, `audioCodec`, `container`, `frameRange`, `scale`, `allowHtmlInCanvas`, `hardwareAcceleration`, `licenseKey`. Marked stable from 4.0.491 | Idle render and export, inside Electron |
| Node render | `@remotion/renderer` (`renderMedia`) + `@remotion/bundler` (webpack/rspack) | The official and most complete path. Downloads headless Chrome and uses a native binary per platform | Fallback, if Phase 0 shows a difference |
| Licensing | `@remotion/licensing` | Usage reporting for the Company License (`licenseKey`) | Tie to the organisation's key, if one is bought |
| Skills for agents | `@remotion/studio-server` (`remotion-skill-names`) | Remotion publishes skills for coding assistants | A base for the AI to make animations in our format |

**What to check in the documentation** (section 13): the exact patterns the Studio accepts as editable, such as `interpolate()` with literal ranges and inline `defaultProps`; the browser render's CSS limitations; and the use of HTML-in-Canvas in `renderMediaOnWeb`.

## 4. The Remotion animation inside the project

### 4.1 Folder format

It lives in `animacoes/<name>/`, as today:

```
animacoes/tarja-remotion/
  remotion.chris.json   ← marker: { "entry": "src/Root.tsx", "composition": "Tarja" }
  src/Root.tsx          ← registerRoot/<Composition id="Tarja" schema={…} defaultProps={…} …/>
  src/Tarja.tsx
  public/               ← staticFile(): images, fonts, audio
  package.json          ← optional
```

- **A new asset `type: "remotion"`** in the schema, with `path` (the folder) and `composition` (the id). A folder with several `<Composition>` becomes one asset per composition used.
- **Dependencies: a curated set that comes with the app.**
  - `remotion`, `@remotion/player`, `@remotion/shapes`, `@remotion/paths`, `@remotion/transitions`, `@remotion/noise`, `@remotion/layout-utils`, `@remotion/media`, `@remotion/google-fonts`, `zod` and `@remotion/zod-types`.
  - All at the same exact version, and the build resolves imports from the app's copy.
  - So an animation made by the AI does not need `npm install` (hundreds of MB per folder).
  - A folder with its own `package.json` and `node_modules` also works: imports outside the curated set come from there.
  - An import that does not resolve becomes a build error in the code editor, with the tip "Ask the AI".
- **Building with esbuild** on the server. It already comes with the app through Vite and Remotion's bundler.
  - It produces `/rm/<asset>/bundle.js` with incremental rebuilds (`context.rebuild()`, tens of ms) on each change in the folder, with the existing recursive watcher.
  - React and Remotion come in as **shared** dependencies (import map), one copy per page.
  - Build errors show in the code editor and on the clip, which keeps the last good version.

### 4.2 Frames × seconds

- The project stays in seconds. The animation, in frames.
- The server reads the composition's `fps`, `durationInFrames`, `width` and `height`, running `calculateMetadata` when it exists.
- The sequence shows frames on the ruler and edits snap to the frame (`frame = round(t × fps)`).
- A Remotion clip in a 30 fps project with a 60 fps composition works: the preview uses `floor(tLocal × compositionFps)`.

## 5. The six requests

### 5.1 Parameters (request 1)

- **The `<Composition>`'s zod schema is the declaration.** The server runs the composition in an isolated context (the same live page, without drawing) and turns the schema into JSON Schema. `zod` 4 already does this (`z.toJSONSchema`).
- **Per-clip values:** reuse `clips[].variables`, which today keeps HyperFrames values, as `inputProps` values. The project format gets no new field; it just accepts objects and lists besides text, number and boolean.
- **Inspector:** "Texts / Parameters", generated from the schema.

  | In the schema | Field in the inspector |
  |---|---|
  | `z.string()` | Text |
  | `z.number().min().max()` | Number with drag |
  | `zColor()` (`@remotion/zod-types`) | Color |
  | `z.boolean()` | Checkbox |
  | `z.enum()` | List |
  | `zTextarea()` | Long text |
  | `z.object()` | Group |
  | simple `z.array()` | Editable list |
  | The rest | "Edit in the code" |

  The default shows as a hint, with a button back to the default, as variables already work.
- **Preview:** the new `inputProps` go to the clip page's `<Player>` **without reloading**: React just re-renders and the live layer captures again. Simpler than HyperFrames' `__chrisSetVariables`.
- **Changing the default** from inside the sequence writes the inline `defaultProps` with the codemod. If the `defaultProps` are not inline, the field shows the lock.
- **Render:** the video's key is the folder fingerprint plus the hash of the values, as it already is (`valuesKey`). Clips with values different from the defaults stay live in the preview and get their own video in the export.

### 5.2 Editable sequences (request 2)

**Opening the sequence:** the same experience as HyperFrames. Double click or the "Open sequence" menu, breadcrumb `Project › Lower third`, Esc to go back and "View in context".

**The sequence timeline, built from the runtime registry:**
- Each `TSequence` with `showInTimeline` becomes a clip. Nested ones (`parent`) show collapsed under their parent, as the Studio does.
- The track comes from `timelineTrack`/`timelineOrder`. Without them, one track per sibling, in JSX order (the last draws on top).
- `<Audio>` and `<Video>` become audio clips with a waveform (`src`, `startMediaFrom`, `playbackRate`).
- Under each `Interactive` element, the keyframed properties show as bars with diamonds. The keyframes come from `read-visual-control-values`, from the `interpolate()` written in the code.
- Elements generated by `.map()` and components without `Interactive` show **with a lock**: they can be seen and navigated, but editing is through the code or the AI. The same rule as HyperFrames (section 5.3 of `PLAN-SEQUENCES.md`).

**What can be edited visually:**

| Edit in the sequence | Becomes in the code |
|---|---|
| Move or trim a clip | `from`, `durationInFrames`, `trimBefore` of the `<Sequence>`/`Interactive` (`updateSequenceProps`) |
| Change layer order | Reorder the siblings in the JSX (move the node, with `recast`) |
| Position, scale, rotation, opacity, origin from the inspector or the preview handles | The `Interactive` element's `style`: a fixed value without keyframes, or a keyframe at the current frame (`updateSequenceKeyframes` creates or changes `interpolate(frame, [...], [...], {easing})`) |
| Move, delete or change the curve of a keyframe | `add-keyframes`/`delete-keyframes`/`batch-update-keyframe-settings` |
| Dissolve (in and out) | `opacity` keyframes at the edges, as in HyperFrames |
| Volume and fades of an `<Audio>` | The `volume` prop (a number, or a per-frame `interpolate` for fades) |
| An element's text | A literal JSX child. If it comes from a prop, it edits the parameter (5.1) |

**Instances:** the same rules as HyperFrames. Editing the sequence changes every clip that uses the folder, and "Separate this clip" copies the folder.

### 5.3 The sequence edits React values, not HTML (request 3)

The flow of one edit:

1. You drag a value in the inspector or a keyframe on the timeline.
2. **Live, without touching the disk:** the sequence sends the value to the animation's page. The page applies it in the element's `runtimeValues` (key `overrideId`), Remotion's own mechanism for the Studio. React re-renders only that element and the capture updates in the same frame.
3. **On release:**
   - The server applies the codemod to the file given by the `nodePath`.
   - Only the literal changes; `recast` preserves comments and formatting.
   - The server writes atomically, with the hash of the text it read, refusing with 409 if the file changed.
4. The incremental rebuild runs. The page loads the new module **without reloading** (swapping the component in the `<Player>`, keeping the frame), and the in-memory override is cleared.
5. Undo keeps `{file, before, after}` on the project's single stack. The same path as `PUT /api/sequence/:assetId`, generalised to several files.
6. The folder's fingerprint changes and the background render goes back to the queue.

**Fidelity rule:** the in-memory override only applies during the drag. What stays is always what the compiled code produces, so the preview never shows something the export would not.

**What stays read-only** (lock, "Ask the AI or edit the code"):
- `spring()` with a computed config.
- Values from JS variables or `Math.random()`.
- Elements generated in a loop.
- Third-party components without a schema.
- Arbitrary CSS.

The AI is guided (section 8) to write in the editable pattern: `Interactive.*`, `interpolate` with literal ranges and inline `defaultProps`.

### 5.4 Sound (request 4)

- **In the preview:** the runtime registry already lists the `<Audio>`/`<Video>` with `src`, `startMediaFrom`, `playbackRate`, `muted` and volume. That becomes the same `CompositionSound` model as HyperFrames (`src/core/composition-audio.ts`), and **our mixer** (`web/src/engine/sound-pool.ts`) plays it. The animation's page stays muted (`<Player muted>`).
  - Sync, volume, keyframes, fades, mute and waveform already exist.
  - A volume function (`volume={(f) => …}`) is sampled per frame and becomes a gain curve.
- **In the export:** ffmpeg mixes those files (`src/render/plan.ts`), as it does with HyperFrames sound. The animation's video is rendered muted, so the preview and the export use the same sound path.
- **Synthesised audio** (`inline-audio`, or sound generated by code) has no file.
  - In that case the animation's render comes out **with its audio** (`renderMediaOnWeb` with `muted: false`) and that audio joins the mix as one more track of the clip.
  - In the preview, until there is a render, that particular sound does not play, and the clip warns.
- **In the sequence:** each `<Audio>` shows on its track with a waveform. Editable volume and fades become the `volume` prop in the code (5.2).

### 5.5 Code editor (request 5)

It is the sequence's existing editor (`web/src/ui/code-editor.ts`, CodeMirror 6), with these changes:

- **TS/TSX:** `@codemirror/lang-javascript` with `jsx` and `typescript`. Tabs with the folder's files (`src/**`, `remotion.chris.json`, `package.json`).
- **esbuild build errors** show as diagnostics in the editor (line and column). The preview stays on the last version that compiled, with a warning on the clip.
- **Save** (Ctrl+S) uses the current path: hash, 409, undo, outside edits, rebuild and update without reloading.
- **Later:** on-demand type checking with `tsc` in a worker, completion of Remotion's APIs from the `.d.ts` that come with the app, and going to the line of the element selected on the timeline (through the `nodePath`/`getStack`).

### 5.6 A fast general preview, without requiring a render (request 6)

It reuses HyperFrames' phase 1 (section 13 of `PLAN-SEQUENCES.md`).

**The live page `/rm/<asset>/?clip=…`:**
- Mounts only the composition with the `<Player>`, without controls and with a transparent background.
- Exposes `__chrisSeek(frame)`, which resolves when the frame is ready. That means: `seekTo` → React commit → no pending `delayRender` (fonts, images, `staticFile`) → `paint` event.
- Exposes `__chrisSetProps(props)` and `__chrisOverride(...)` (5.3).

**The live layer** (`live-layer.ts`) treats the Remotion clip as it treats a HyperFrames one:
- One capture canvas per clip, with automatic quality from its size in the preview.
- Created a little before the clip shows and dropped afterwards.
- The compositor draws it like a video frame.

**Performance:**
- The cost of a frame is one React render of the composition's tree, usually light, plus the capture.
- Heavy compositions (many elements, `@remotion/three`, video inside the animation) may not keep up.
- The defences already planned for HyperFrames apply: ½/¼ quality, a limit on live layers and **automatic fallback to the rendered video** when the frame time overflows.
- Videos inside the animation (`<Video>`/`<OffthreadVideo>`) are the most fragile case on seek. In Phase 0 we measure `@remotion/media`, which decodes with WebCodecs and was made for accurate seeking.

**Render when idle:** the same policy (`src/core/render-policy.ts`).
- With the app idle, it renders in a **hidden Electron process**: an invisible window with `renderMediaOnWeb({ transparent: true, muted: true, container: "webm", videoCodec: "vp9", allowHtmlInCanvas: true })`.
- The resulting video (WebM with alpha) is used when up to date, as today.
- The window is separate so it does not freeze the interface. It is an Electron process, the equivalent of HyperFrames' Chrome processes.
- Any change in the folder or in the `inputProps` discards the video, and the preview switches to live in the same frame.

**Export:** renders what is missing before starting, through the same path, as already happens with HyperFrames.

**Without Electron** (browser mode, `chriscut serve`):
- Without HTML-in-Canvas (Chrome before 157), the clip falls back to the rendered video.
- The browser render needs an open tab, so in that mode the fallback is `@remotion/renderer` in Node. To be decided in Phase 0.

## 6. Architecture: one "animation engine" for both formats

Today HyperFrames is spread over `hyperframes.ts`, `hf-live.ts`, `hf-edit.ts`, `hf-variables.ts`, `composition-audio.ts`, `sequence.ts` (server and interface) and `live-layer.ts`. Proposal:

```ts
// src/core/animation-engine.ts (no Node: the interface uses it too)
interface AnimationEngine {
  kind: "hyperframes" | "remotion";
  info(entry): CompositionInfo;              // width, height, fps, duration
  liveUrl(asset, clip): string;              // /hf/... or /rm/...
  readModel(source): SequenceModel;          // the same SequenceModel sequence.ts already draws
  apply(source, op: SequenceOp): Patch[];    // minimal splice; HTML or TSX
  parameters(source): ParameterSchema;       // HF variables or zod schema → same format
  sounds(model): CompositionSoundRef[];      // for the mixer and ffmpeg
  render(entry, out, o): Promise<void>;      // HF CLI or renderMediaOnWeb
}
```

- Today's `SequenceModel` (elements, tracks, tweens with keyframes, variables, media) is already generic enough. In Remotion, a tween is a property with `interpolate()`, and frames become seconds at the boundary.
- The difference: in Remotion the **model comes from the page** (runtime registry) plus **code analysis** (what is editable and where). In HyperFrames it comes from the HTML alone. So in Remotion `readModel` is asynchronous and goes through the live page, which sends the registry by `postMessage`.
- HyperFrames' contract tests get a Remotion equivalent, with example animations in the curated format.

## 7. Security

- The animation's code runs on the editor's **own origin**, a condition for HTML-in-Canvas to capture it. What is already pending for HyperFrames applies (section 7.3 of `PLAN-SEQUENCES.md`): a secret token on the API's mutations and a restrictive CSP on the `/rm/` pages.
- The build only resolves imports from the curated set and the folder's own `node_modules`. No Node `require`, and the code never runs in the server process.
- Metadata and the schema are read **in the page**, not on the server. That avoids running third-party code in Node.

## 8. The AI and Remotion animations

- A new tool in the editor's MCP, `create_remotion_animation`, creates the folder in format 4.1 and adds the clip, like the existing one for HyperFrames.
- **A prompt** guiding to the editable pattern:
  - `Interactive.*` for what moves;
  - `interpolate()` with literal ranges;
  - `<Sequence>` with literal `from`/`durationInFrames`;
  - parameters in the zod schema with inline `defaultProps`;
  - sound with `<Audio src={staticFile(...)}>`;
  - only the curated dependencies.
- Remotion publishes skills for assistants. Evaluate whether they can be given to the chat's assistant, together with our rules. **Done in Phase 6 (section 20)**, for any assistant, instead of the `create_remotion_animation` tool.
- The chat context with the open sequence (selected element, current frame) works the same for both formats. **Done in Phase 7 (section 21).**

## 9. Risks

| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| **License**: a public educational institution does not qualify for the free license | High | **High** | Decide before Phase 0 (section 10). Confirm with Remotion in writing |
| The Studio's internal APIs (registry, `runtimeValues`, `overrideId`, codemods) change between 4.0.x versions | Medium | High (they change every week) | Pinned exact version, isolated adapter (`src/core/rm-edit.ts`), contract tests. Version changes only with a green suite |
| Remotion 5.0 changes the license and the APIs | Medium | Medium | Wait for 5.0 to settle before updating. The 5.0 license was already announced (Remotion PR #3750) |
| `renderMediaOnWeb` with lower fidelity than the Node render (unsupported CSS) | Medium | Medium | `allowHtmlInCanvas` (the same drawing as the preview), live × render pixel test, `@remotion/renderer` as fallback |
| Slow rebuild on large animations | Low | Low | Incremental esbuild (ms), in-memory override during the drag |
| Seek with video inside the animation | Medium | Medium | `@remotion/media`, fallback to the rendered video, measure in Phase 0 |
| Installer size | Low | Medium | Only browser packages (no native binary, no Chrome). Measure: an estimated +10 to 20 MB |
| Code only editable in the `Interactive` pattern | Low | High | Lock + AI + code editor, as with HyperFrames |

## 10. License (a decision needed before anything else)

**What the 4.0.549 package's `LICENSE.md` says**, which warns that the license changes in 5.0:
- The free license applies to "an individual", "a for-profit organization with up to 3 employees", "a non-profit or not-for-profit organization" and anyone just evaluating.
- Everyone else needs a **Company License**.

**What the terms and the FAQ say** (through search results, because the site is blocked here):
- Government entities, public bodies and **educational institutions** do not count as non-profit.
- Prices: "Remotion for Creators" at US$ 25 per seat per month; Enterprise from US$ 500 per month.

**Consequence for us:**
- Whoever uses Remotion to make videos is the **end user's organisation**. A public institution using ChrisCut with Remotion probably needs its own Company License.
- ChrisCut's code is not sold (it is open source, Apache-2.0, and free), so the ban on "selling Remotion derivatives" does not apply. A paid edition that carried the Remotion integration would need this read again.
- `@remotion/web-renderer` accepts a `licenseKey`. The app would have a field in Settings for the organisation's key.

**Options:**
- **A.** Buy the license (or ask for an exemption) and follow the plan.
- **B.** An **optional** feature: Remotion is only installed and turned on when the user declares they have a license or qualify for the free one, like the AI CLIs, which are detected or downloaded. More packaging work, but it takes Remotion out of the installer.
- **C.** Not adopting Remotion and focusing on HyperFrames (Apache-2.0), which already has all of this working.

### 10.1 The user's decision (Dec 2026): option B

The product is for anyone. **Remotion does not ship in the installer.**

- In the first-run setup, or later in Settings › Remotion animations, the user chooses to install it.
- They enter the Company License key or declare they qualify for the free license: an individual, a company of up to 3 people or a non-profit. The screen links the terms.
- The packages are downloaded from npm into the app's data folder, at a pinned exact version, as is already done with the AI CLIs (`src/server/agents.ts`). The key is a secret, kept in the SecretStore like the others, and goes to the render's `licenseKey`.
- Without Remotion installed:
  - a project with Remotion clips opens normally;
  - the clip uses the already rendered video, if it exists, or shows "Install Remotion to edit this animation";
  - the export warns.
- esbuild becomes a dependency of the app (≈10 MB per platform), because building happens on the user's computer.

## 11. Phased plan

Effort: **S** ≈ 1 to 3 days, **M** ≈ 1 week, **L** ≈ 2 weeks or more.

| Phase | Deliverable | Effort | Done when |
|---|---|---|---|
| **0. Proofs of concept** | (1) A `/rm/` page with `<Player>` + `seekTo` inside the live layer: fps with 1, 3 and 5 animations. (2) `renderMediaOnWeb` in a hidden window with alpha: time and pixels × live × `@remotion/renderer`. (3) A keyframe codemod on an animation of ours: minimal diff. (4) In-memory override (`runtimeValues`) at 60 fps. (5) Measure the installer growth | S to M | Numbers and a decision to proceed, with the license already settled |
| **1. Remotion clip on the timeline** | `remotion` asset, folder format, incremental esbuild with curated dependencies, live page, live layer, idle render and export, file sounds through the mixer, the `AnimationEngine` abstraction (refactoring HyperFrames behind it) | L | A Remotion animation made by the AI shows live, with sound, and exports the same |
| **2. Parameters** | zod schema → inspector, per-clip `inputProps` without reloading, render by values | M | Two Remotion lower thirds with different names from the same folder |
| **3. Read-only sequence** | Model from the registry, tracks, audio with waveform, keyframes read, "View in context", locks | M | Navigate and play any animation of ours |
| **4. Editing** | Move and trim, layer order, inspector and handles, keyframes, dissolve, volume and fades, text, single undo, 409, override during the drag | L | Adjust the lower third's entrance without opening the code; minimal diff |
| **5. TSX code editor** | Language, esbuild errors, save and update without reloading; then types and completion | S to M | Fix a typo in the editor and see it at once |
| **6. The AI** | The `create_remotion_animation` tool, the editable-pattern prompt, sequence context | S | "Make a Remotion lower third with the dean's name" creates an editable animation |
| **7. Tests, documentation, release** | Codemod contracts, live × render pixels, interface, CI; PROJECT-FORMAT, ARCHITECTURE and README | M | Suite green locally and in CI |

**Suggested order:** settle the license → Phase 0 → 1 → 2 → 3 → 4, with 5 and 6 in parallel from 3. That is 2 to 3 months of focused work, less than HyperFrames, because the sequence interface, the live layer, the idle render, variables and the mixer already exist.

## 12. Decisions for you

1. ~~**License**~~ **Decided: B** (section 10.1). Remotion is installed separately, and the user enters their license or declares the free one.
2. **Render:** inside the app (`renderMediaOnWeb`, no Chrome or native binary, recommended) or the official render in Node (more complete, bigger installer)? Phase 0 brings the numbers.
3. **Dependencies:** only the curated set (recommended: the animation works without `npm install`) or also folders with their own `node_modules` from the start?
4. **Scope of visual editing:** only `Interactive` elements and literal `interpolate()` (recommended, it is what Remotion knows how to write) or invest in our own codemod for `spring()` and the AI's patterns?

## 13. Sources

- npm packages read (4.0.549):
  - `remotion`: `Interactive`, `interactivity-schema`, `CompositionManager`/`TSequence`;
  - `@remotion/player`: `seekTo`, events;
  - `@remotion/web-renderer`: `renderMediaOnWeb` options;
  - `@remotion/renderer` and `@remotion/compositor-*`: sizes;
  - `@remotion/bundler`: dependencies;
  - `@remotion/studio-server` and `@remotion/codemods`: MIT, `update-keyframes`, `update-sequence-props`, Studio routes.
- License: the `remotion` package's `LICENSE.md` and <https://github.com/remotion-dev/remotion/blob/main/LICENSE.md>. The 5.0 change: <https://github.com/remotion-dev/remotion/pull/3750>.
- Documentation to check (blocked in this environment):
  - License FAQ: <https://www.remotion.dev/docs/license/faq>
  - Pricing: <https://www.remotion.dev/docs/license/pricing>
  - Interactivity in the Studio: <https://www.remotion.dev/docs/studio/interactivity>
  - Interactivity best practices: <https://www.remotion.dev/docs/studio/interactivity-best-practices>
  - Visual editing of props: <https://www.remotion.dev/docs/visual-editing>
  - Browser render: <https://www.remotion.dev/docs/web-renderer/render-media-on-web>
  - HTML-in-Canvas in the browser render: <https://www.remotion.dev/docs/client-side-rendering/html-in-canvas>
  - Browser render limitations: <https://www.remotion.dev/docs/client-side-rendering/limitations>
  - Player: <https://www.remotion.dev/docs/player>
- The HyperFrames plan and implementation this plan reuses: `docs/PLAN-SEQUENCES.md`.

## 14. Phase 0: proofs of concept (Dec 2026)

Done with Remotion 4.0.549, React 19 and esbuild, in Playwright's Chromium (158, HTML-in-Canvas in the `drawable` form), on a 4-core machine without a graphics card. Test animation: a 1080×1920 lower third, 90 frames at 30 fps, with `Interactive.Div`/`Interactive.H1`, `interpolate`, a zod schema and an `<Audio>` inside a `<Sequence>`. The editable components are named `Interactive.Div`, `Interactive.H1` and so on (capitalised).

| Proof | Result |
|---|---|
| **Writing to the code** (`@remotion/codemods`, public API with the project as `{ rootDir, files }`) | `getNodes` lists the elements with `nodePath` and line. `getNodeProps` gives each property's state: `static` (with the value), `keyframed` (with the keyframes and curves) or `computed` (locked). `updateNodeProps` (`from` 0→5) and `updateNodeKeyframes` (add, move, several properties at once) take **~40 ms** and change only the literal: `interpolate(frame, [0, 20], [0.8, 1])` → `[0, 25]`. `setCompositionDefaultProps` writes the defaults. **Caution:** the first edit of an object (the `style`) or of an `import` reformats that piece in Prettier's style, and the following ones are minimal. Position (`translate`) becomes `interpolateColors(frame, […], ["-600px 0px", "0px 0px"])`, because it is text. A `translate` built with a template string is `computed` and stays locked. |
| **Live preview** (a page with `<Player>`, synchronous seek with `flushSync(() => seekTo(f))`, the same `__player.seek(t)` interface as HyperFrames, captured by the HTML-in-Canvas layer) | The exact frame on every back and forth: frame 14 against 15 tested, pixel by pixel at the box's edge. **16.6 ms per frame (60 fps) with 1, 3 and 5 animations** at 0.375 quality (the limit is the browser's paint cadence). Since the contract is the same, `live-layer.ts` works unchanged. |
| **Updating after editing the code** (incremental esbuild + `import()` of the new module + component swap in the `<Player>`, React and Remotion shared through an import map) | Incremental rebuild in **2 to 9 ms**. From writing the file to the new frame on screen: **14 to 26 ms**, without reloading the page. With the codemod (~40 ms), an inspector edit shows in ~60 ms. **Updating during the drag works without the Studio's internal overrides** (`VisualModeDragOverrides`), which stay as a future optimisation. The shared packages are built once (155 ms, 1 MB) and need explicit named exports for the CommonJS packages (React). |
| **Render inside the app** (`renderMediaOnWeb`, `transparent: true`, WebM/VP9) | 90 frames at 1080×1920 in **2.3 s** with Remotion's own drawing and 3.2 s with `allowHtmlInCanvas`. The WebM comes out with alpha (`alpha_mode=1`). **Fidelity:** render frame 30 × live capture, mean difference **0.03 of 255**, 0.003% of pixels above 24. Without `licenseKey`, Remotion warns in the console and tries to reach `www.remotion.pro` (license usage reporting). The app passes the user's key, or `"free-license"` when they declare the free one. |
| **Runtime structure** (the sequence registry) | In the `<Player>`, the registry is off. It is turned on by wrapping the composition with `Internals.SequenceManagerProvider` + `Internals.SequenceRegistrationContext.Provider value={true}`. Out come `<AbsoluteFill>`, `<Interactive.Div>`, `<Interactive.H1>` and the `<Sequence name="Som">` with `from`, `duration` and `parent`. The `<Audio>` shows (`type: "audio"`, `src`, `startMediaFrom`, duration) **only while its scene is mounted**, so the server walks the composition once (seeking through every frame, ~1 ms each) to list the sounds. Outside the Studio there is no `nodePath` or stack: the link between the registry and the code comes from the order and type of the elements (`getNodes`), or from a `name` our compiler injects. In Phase 3 the link came from the sourcemap (section 17). |

**Decisions from Phase 0:**
- **Render inside the app**, with Remotion's own drawing: it is the fastest and the most faithful to the preview. `@remotion/renderer` leaves the plan.
- **Live editing by rebuilding**, without the internal override APIs.
- Sounds from the registry, with one sweep of the composition, plus the code for the volume when it is fixed.

## 15. Phase 1: Remotion clip on the timeline (Dec 2026)

**Done:**
- **Separate install** (`src/server/remotion-kit.ts`, a pinned list in `src/core/remotion-kit-lock.ts`): 23 npm packages (≈100 MB after Google Fonts), each checked against the lockfile's sha512, unpacked in npm's layout into `<settings>/remotion/<version>/node_modules`, without running scripts. Settings › Remotion animations: free license or Company License (the key goes to the `remotion-license` SecretStore, never to `settings.json` nor back through the API), accepting the terms, install, change license and remove. The render passes the key or `"free-license"` as `licenseKey`.
- **The `remotion` asset** pointing at `remotion.chris.json` (`{ entry, composition }`). `isAnimationAsset()` in the schema treats HyperFrames and Remotion together where behaviour is the same.
- **Building** (`src/core/remotion.ts`): esbuild is now a dependency of the app. The shared modules (React, React DOM, Remotion and the page runtime) are built once per install, with code splitting, and come in through an import map. The animation is built separately, with incremental rebuilds keyed by the folder's fingerprint. Build errors come back with file, line and column, before any browser opens.
- **Page** (`src/remotion-page/runtime.ts`): loads the module, reads the `<Composition>`s through Remotion's own manager and runs in three modes. *Live*: a transparent `<Player>`, without controls, with `__player.seek(t)`, `__playerReady` and `__chrisSetVariables`, which is `live-layer.ts`'s contract; the live layer did not change. *Probe*: size, fps, duration and default props (with `calculateMetadata`), plus the `<Audio>`s found by the sequence registry, frame by frame. *Render*: `renderMediaOnWeb` to VP9 WebM with alpha, without sound.
- **Probe and render in a headless Chrome** (puppeteer-core, the same Chrome as HyperFrames), with a local HTTP server for a single animation. The probe is cached in the folder (`.chris-cache/`, outside the fingerprint). The render joins `ensureProxy` like HyperFrames': render when idle, preview from the video when it is up to date, export.
- **Sound** through the mixer: the `<Audio>`s of `staticFile()` become the clip's `sounds` (start at the right frame, `startMediaFrom`, `playbackRate`).
- **The AI:** `add_hyperframes` accepts a Remotion animation's folder.
- **Without Remotion:** the project opens, the animation shows with the reason (`mediaErrors` in the snapshot), and already rendered videos stay in the cache.
- **CI:** checks that `remotion` and `@remotion/*` are not in the app and that esbuild is. In tests, Remotion comes from devDependencies (`CHRISCUT_REMOTION_KIT`). `test/remotion.test.ts` covers the installer (fake registry), probe, render with alpha (pixels), build error, the `/rm/` server, live preview, idle render and export with sound.

**What changed from the plan:**
- The idle render runs in a **headless Chrome through puppeteer-core**, not in a hidden Electron window. That way it works the same in the app, in `chriscut serve` and on the command line, and does not need `@remotion/renderer`.
- The classic `<Audio>` from `remotion` is not accepted by `renderMediaOnWeb`. Since the render is muted (the editor mixes the sound), the render page swaps that `<Audio>` for an empty component. The one from `@remotion/media` works directly.
- **`<Audio>` volume:** Remotion's sequence registry does not carry the volume, so the sound goes in at 1. Reading the fixed volume from the code was left for Phase 3 (codemods).
- **Outside the set, for now:** `@remotion/media`. `@remotion/google-fonts` came in later (Dec 2026, ≈52 MB more in the install, 9 MB download): fonts are downloaded from Google when the animation runs, outside its folder. An asset with its own `composition` (several compositions from the same folder) was also left out: the marker's applies.

**Pending from Phase 1:** the install step in the first-run setup (today only in Settings) and the `AnimationEngine` abstraction. HyperFrames and Remotion share the `MediaInfo.hyperframes` slot with `engine: "remotion"`, which was enough for phase 1. (The first-run setup step was added later.)

## 16. Phase 2: parameters and animation folders (Dec 2026)

**Done:**
- **Parameters from the zod schema** (`src/core/remotion-props.ts`, runs in the probe page): first-level props become `VariableDecl` (the same format as HyperFrames variables) and go to `MediaInfo.hyperframes.variables`. It reads zod 4's structure (`_zod.def`, with a fallback to zod 3's `_def`) without depending on the editor's zod: `string` (`maxLength`), `number` (`min`/`max`), `boolean`, `enum`, color through `zColor()` (description `__remotion-color`), label from `.describe()`, default from `.default()` or from the `defaultProps`. Without a schema, the types come from the `defaultProps`. The cached probe got a version (`-p2`), so old ones are redone.
- **Inspector, preview and render** reuse what already existed for HyperFrames: the Texts / Variables section shows for any animation; the live preview swaps the props through `__chrisSetVariables` without reloading; the export renders one WebM per set of values (`proxyPath` with the hash of the values). Test: two lower thirds from the same folder, orange and blue, in the live preview and the final render.
- **Fix:** `@remotion/zod-types` imports `remotion/no-react`, which was left unresolved in the browser because esbuild's `external: ["remotion"]` also leaves out subpaths. Now only the exact names of the import map are left out; the rest is bundled with the animation.
- **Animation folders and script import** (`src/server/animation-import.ts`): loose `.html`, `.tsx`, `.jsx`, `.ts` and `.js` dropped on Media (or picked in Import…) become `animacoes/<name>/`, and a whole folder can be imported (copied if it is self-contained). The code is only analysed by esbuild (without running it, with every import collected and left out); refused are unsafe names, Node modules, `require()`, computed `import()`, URLs, absolute paths, packages outside the set, files outside the folder and links. Media lists animations separately, each with its folder, files and problems (`GET /api/assets/:id/files`).

**Pending:** several compositions from the same folder as separate assets; nested props (objects and lists) in the inspector.

## 17. Phase 3: read-only sequence (Dec 2026)

**Done:**
- **Probe with structure and calls** (`src/remotion-page/runtime.ts`): while walking the frames with the sequence registry on, the probe records each `<Sequence>`, `<Audio>`, `<Video>`, `<Img>`… (absolute start and duration, parent, `showInTimeline`, `src`, `startMediaFrom`), without repeating the ones that remount (registry ids change on every mount; the key is type + name + start + duration + `src` + parent). In the probe page, the import map's `remotion` is a module that wraps `interpolate()` and `spring()` and tells the page on every call, with the stack (`/b/bundle.js:line:column`) and the arguments. Per call: `inputRange`, `outputRange`, whether it has `easing`; for `spring()`, `delay`, duration (`durationInFrames` or `measureSpring`), `from`/`to`; and the offset composition frame − input (fixed when the input is the frame, `null` when it is not).
- **Linking to the code** (`mapProbeCalls` in `src/core/remotion.ts`): the built module has an embedded sourcemap (with the source). Node uses `SourceMap` from `node:module` to bring each call to the folder's file and line, and takes the property's name from the code before the call (`const x = interpolate(...)` → `x`). Calls inside packages are left out. The probe cache moved to `-p3`.
- **Sequence model** (`src/core/remotion-sequence.ts`, runs in the browser): the root is the composition; each visible sequence becomes an element (track by JSX order: the last draws on top and sits higher), hidden ones pass their children to the parent; `<Audio>`/`<Video>` with `staticFile()` carry the `src` (`public/...`) for the waveform. Each `interpolate()`/`spring()` becomes a bar with diamonds on the element it runs in (the deepest sequence starting at the call's offset), with the lock's reason pointing at the file and line. Without a fixed offset, the bar has no place on the ruler.
- **Server** (`src/server/sequence.ts`): `GET /api/sequence/:id` of a `remotion` asset returns the model, `engine: "remotion"`, the live page and, as `hash`, the folder's fingerprint. Editing (`/op`, `PUT`) answered 422 with the reason (until Phase 4). The code editor's file listing and reading, the waveform and "Separate this clip" work for the Remotion folder.
- **Interface:** double click or "Open sequence" on a Remotion clip opens the same screen as HyperFrames, everything locked. The live page got `play`, `pause`, `getTime` and `isPlaying` (muted; the editor plays the probe's sounds on the sequence clock). When the code changes (code editor, AI), the sequence rereads the model and reloads the page. The code editor highlights `.ts`, `.tsx` and `.jsx`.

**Pending:** "View in context" (HyperFrames does not have it either; the part of the clip left out shows shaded).

## 18. Phase 4: editing from the sequence (Dec 2026)

**Done:**
- **Where each element is in the code:** in the probe page, the import map's `react/jsx-runtime` goes through Remotion's `Internals.createElementSourceProxy` (the same as the Studio's), and the composition runs inside the `EnableInteractivityProvider`. So the sequence registry keeps the JSX stack of each `<Sequence>`, `<AbsoluteFill>`, `<Audio>`… (`getStack`), and the sourcemap brings it to the file, line and column. Probe cache at `-p4`.
- **Writing to the code without `@remotion/codemods`** (`src/core/remotion-codemod.ts`, no Node): from the known position, a small reader walks the JSX tag or the arguments of `interpolate(...)`, skipping strings, template strings, comments and nested brackets, and swaps **only the number**. If the value is a variable or an expression (or there is a `{...spread}` on the tag), it refuses with the reason and the line. We do without `recast`/Babel and without the reformatting Prettier did on the first edit (section 14).
- **What can be edited** (`remotionEdit` in `src/core/remotion-sequence.ts`): move and trim a `<Sequence>` (`from` relative to the parent, `durationInFrames`; `from` is added or removed when needed), the `volume` of an `<Audio>`, and in `interpolate()`s with number lists: move a keyframe (input), change the value (output) and delete a keyframe (minimum of two; the input must stay increasing). `markRemotionEditable` unlocks only what can be written. `spring()`, `<AbsoluteFill>` and computed things stay locked.
- **Server:** `POST /api/sequence/:id/op` on a Remotion asset writes the files (atomic writes, only inside the folder, no links), answers with the model already with the edit and the new fingerprint (409 if the folder changed), and runs the new version's probe in the background. The `/rm/` page uses the current fingerprint, so the preview shows the new code at once.
- **Interface:** dragging and trimming on the sequence timeline, dragging and deleting keyframes, and the element inspector (start, duration, volume, and each keyframe with time and value) write to the code. Each edit is a step of the project's single undo (the files come back through `PUT /api/sequence/:id/file`, only if they are still as they were left). After each edit, the page reloads and the sequence adopts the new version's structure when the probe finishes.

- **Position, scale, rotation and opacity** of a `<Sequence>`: fixed values in its `style={{…}}`, with the CSS properties `translate` (`"Xpx Ypx"`), `scale`, `rotate` (`"Ndeg"`) and `opacity`, which add to a `transform` already there. The `style` is created when missing; other keys stay as they are. If the `style` is not an object literal, has `...spread`, one of these keys is computed or the `<Sequence>` has `layout`, it stays locked (`codeStyle` in the model). Inspector: the Motion section.
- **New keyframe** on an editable `interpolate()`: "+ Add keyframe" puts a point at the playhead's time, with the value the curve has there (linear between neighbours), in input order (`code-keyframe`; refused if there is already one at the same frame).
- **Layer order:** dragging to another track or changing "Layer" in the inspector swaps the `<Sequence>` with its neighbouring sibling in the JSX (the whole element, with its children), only if both sit side by side in the same file, with only whitespace between them.

- **Style keyframes (the inspector's stopwatch):** turning on the stopwatch for Position, Scale, Rotation or Opacity turns the fixed value into an `interpolate(frame, [a, b], [v, v], CLAMP)` inside the `style` (`translate` becomes a template `` `${interpolate(…)}px Ypx` ``, `rotate` ends in `deg`). The `frame` is the component's `const x = useCurrentFrame()`; when there is none, it is declared in the outermost enclosing function (an arrow with a `( … )` body gets braces and `return`; the name becomes `chrisFrame` if `frame` already exists) and missing imports join the `import { … } from "remotion"` (`frameAt`, `remotionImports`). More keyframes, move, delete (with two points, it goes back to a fixed value). Inputs count in the parent's frames: moving the `<Sequence>` shifts the inputs with it. Ids `st-<element>-<prop>` in the model.
- **Dissolve** in and out: a factor `* interpolate(…) /* dissolve in */` on the `opacity`, which trimming the `<Sequence>` follows (the fade-out stays at the end).
- **`<Audio>` volume and fades:** `volume={0.8}` or `volume={(f) => interpolate(f, [0, fi, L-fo, L], [0, v, v, 0], CLAMP)}`; where the file starts goes in `trimBefore`. The probe reads each `<audio>`'s `.volume` frame by frame (`fitVolume`) and brings volume and fades to the mixer and the render (cache at `-p5`).
- **Text:** an element's only literal text (not counting other sequences inside it) is edited in place; special characters go as `{"…"}`. When the text is `{prop}`, the field shows the variable and edits the `<Composition>`'s `defaultProps` (found in the folder's scripts). Binding and unbinding variables does not exist in Remotion.
- **`spring()`** with a literal config: start → `delay`, end → `durationInFrames`, values → `from`/`to`.
- **Preview handles** (`web/src/ui/seq-handles.ts`): in the live page, the import map's `react/jsx-runtime` (`jsx-live`) gives each `<Sequence>` the class `chris-seq-<line>-<column>` (where the JSX is in the built module, the same position the probe records; `pageNode` in the model). Clicking the image selects the `<Sequence>` drawn there (the page's own hit test); dragging moves it (`translate`), the corners scale, the top button rotates (Shift: locked axis / 15° steps). During the drag the node gets the values in its inline `style`, in memory; on release, a `props` operation writes at the playhead's time. Computed values hide the matching handle.
- **Seeing the edit during the drag:** style values go straight to the page's node. The rest (moving and trimming on the timeline, dragging keyframes, `interpolate` values, dissolve) goes to `POST /api/sequence/:id/preview`, which applies the edit without writing and builds in a separate incremental build, with the files swapped in memory (`previewBundle`, no sourcemap); the page imports the module through a `blob:` and swaps the component (`__chrisHotSwap`). One request at a time, the last one wins; if the edit is not written, the page goes back to the code.

## 19. Phase 5: TSX code editor (Dec 2026)

**Done:**
- **Saving updates without reloading:** after saving, the interface asks `GET /api/sequence/:id/build` (builds with incremental esbuild) and, if it compiled, the live page imports the new module and swaps the component in place (`__chrisHotSwap` in `src/remotion-page/runtime.ts`), at the same frame and with the same parameters. If size, fps or duration changed, the page reloads. Edits from the sequence use the same path. Every page module (`remotion-live`, `remotion-render`, `remotion-probe`) swaps `registerRoot` to keep the root in `window.__chrisRoot`, because Remotion's refuses to be called twice.
- **Build errors in the editor:** `/build` returns esbuild's errors with file (relative to the folder), line and column; the editor marks the line (`@codemirror/lint`, in the gutter and underlined) and shows a warning with the first error and "Open the file" when it is in another file.
- **The preview stays on the last version that compiled:** esbuild keeps the last good result (`BundleState.good`) and the editor's `/rm/` route serves it while the code does not compile. The route finds the animation through the asset itself, not the media information, which loses the animation while the code is broken.

- **Types and completion:** TypeScript and the React types (`typescript`, `@types/react`, `csstype`) come with the Remotion install (lock in `src/core/remotion-kit-lock.ts`), never with the app. `src/server/remotion-types.ts` keeps one language service per folder, with the unsaved text in place of the file; modules and types are the kit's (`paths` to `node_modules/@types` and `node_modules`), and imports of images, sounds and fonts become `string`. `POST /api/sequence/:id/types` gives the type errors (the editor shows them as warnings, a moment after typing stops: the code compiles anyway) and `POST /api/sequence/:id/complete` the suggestions at the cursor (a CodeMirror completion source). The code is only analysed, never run in Node. An install without TypeScript answers `available: false` and the editor carries on without it.
- **View in code:** the inspector of each element, of each `interpolate()`/`spring()` and of the composition has "View in code", which opens the panel at the file and line (`CodeEditor.reveal`).
- **Warning on the clip:** when the code stops compiling, the media information keeps the last version that compiled (preview and export carry on) and gets `hyperframes.codeError`; the clip on the main timeline gets a yellow border, ⚠ and the error in its tooltip. That version is not rendered again; the warning goes away when the code compiles again.
- Builds of the same module never overlap (a call during another used to get the previous one's result, with the old files).

## 20. Phase 6: teaching Remotion to the AIs (Dec 2026)

Request: teach the AI to use Remotion, in a way that works for any vendor (Claude through the Agent SDK; Codex, Gemini and OpenCode over ACP), using Remotion's official skill, preferably shared and in the models' language.

**The official skills.** Remotion publishes its [Agent Skills](https://agentskills.io) at `github.com/remotion-dev/skills` (the monorepo's `@remotion/skills` package, under the Remotion license, not on npm). They are folders with a `SKILL.md` (front matter `name`, `description`) and the files it cites: `remotion-best-practices` is the router and carries copies of the others (`remotion-markup`, `remotion-interactivity`, `remotion-create`…) as `REFERENCE.md`. The CLI's `npx remotion skills add` installs them with `npx skills add remotion-dev/skills` (vercel-labs/skills), into `.agents/skills`, with links to `.claude/skills` and so on. Here there is no CLI or npm in the animation folder, so:

- **Download with the Remotion install:** `src/core/remotion-skills-lock.ts` pins a commit (`95b307d`, version 4.0.549, the same as the kit) and lists every file of `skills/` with sha256 and size, generated by `scripts/remotion-skills-lock.mjs` from a clone. The `RemotionKit` downloads them one by one from `raw.githubusercontent.com` (stable bytes, unlike codeload tarballs), checks them and writes them to `<kit>/skills` (`installSkills` in `src/server/agent-skills.ts`). Without access to GitHub, Remotion installs anyway and the skills come later (`ensureSkills()`, when the editor opens and when an assistant asks for the list). A kit installed before them gets them this way too. None of this ships in the installer.
- **The same for every assistant, in English:** two new tools in the `editor` MCP, which all of them use (Claude in process, the ACP ones over HTTP): `list_skills` (name, description and source) and `read_skill { name, file? }` (the `SKILL.md`, or a cited file with the same relative path as the link, such as `./remotion-markup/REFERENCE.md`; a folder lists its files; nothing outside the skill's folder). It is the same on-demand reading (*progressive disclosure*) as native skills, without depending on each CLI knowing how to install skills. The text is as published, untranslated.
- **The ChrisCut skill** (`assets/agent-skills/chriscut-remotion/SKILL.md`, in English, ships with the app): the particulars of this editor, which win when they disagree with the official ones. It includes the workflow (read the skills, the `animacoes/<name>/` folder, `add_hyperframes`, `hyperframes_status`, `screenshot`) and the folder format (`remotion.chris.json`, `public/`, `staticFile`). It says what does not exist here: the Studio, the CLI, `npm install`, `@remotion/media` and the other packages outside the kit, video inside the animation, Studio-only features. It covers sound (`<Audio>` from `remotion`, volume as a number or a linear fade), fonts, size, fps and the transparent background, variables (zod, `zColor`) and what the sequence can edit, with what stays locked.
- **Prompt:** a "Skills (Agent Skills)" section: before Remotion code, read `chriscut-remotion` and then `remotion-best-practices` and the files it points to, without running the official skills' Studio/render/install commands.

**Using the official skill:** a lower third written the way `remotion-interactivity` says (`<Interactive.Div>` with `name`, `translate: interpolate(frame, [0, 0.5 * fps], ["-600px 0px", "0px 0px"], { easing: Easing.spring(...) })`, exit with `[durationInFrames - 15, durationInFrames]`) compiled and played, but in the sequence its elements were locked and one's animation landed on another. Now (`test/fixtures/remotion-skill-style`):
- **`<Interactive.*>` is a `<Sequence>`** for the editor (`isSequenceTag`): move, trim, style, dissolve; `jsx-live` gives them the `chris-seq-*` class too (preview handles).
- **Ranges with names:** items such as `0.5 * fps`, `fps * 2` or `durationInFrames - 15` count as numbers. `fps` is the composition's; other names come from what the probe saw (one unknown name per item; a name seen with two values is left out, locked), kept in `composition.codeVars`. The code's range must match the probe's. On writing, the name stays: it changes the sum's number or the `fps` factor when it comes out round (`fps`, `0.7 * fps`, `durationInFrames - 18`); otherwise it adds a number.
- **CSS text outputs:** an `interpolate()` with `["-600px 0px", "0px 20px"]` on the `translate` becomes x and y (the same `interpolate`, each at its position in the text), and `["0deg", "20deg"]` on the `rotate` becomes the rotation. Changing a value swaps only that number inside the text. A new keyframe puts the other axis at the value it has at that frame. When one axis becomes a fixed value, the other gets its own `interpolate()` with the same frame, the same range and the same options (easing included). Deleting an x keyframe deletes the y one at the same frame (it is the same list item).
- Options (`Easing.spring`, `extrapolate*`) stay as written.

**Also:** the format manual (`docs/PROJECT-FORMAT.md`), which goes into the prompt, was not in the installed app. Now it is, and CI checks the manual and the ChrisCut skill in the installers.

**Tests:** `test/agent-skills.test.ts` covers the lock, the ChrisCut skill, the download with a fake server (sha256, a path outside the folder), listing and reading, the kit with and without GitHub and a commit change. `test/agents.test.ts` covers an ACP agent reading the skills over MCP; `test/chat.test.ts` covers Claude, the prompt and the refusal outside the folder. `test/remotion.test.ts` covers the conventions in the codemod and the skill-style lower third end to end: editable tracks, edits that keep the shape, the class in the live page.

**Limits:** an item with two unknown names or with arithmetic beyond addition and multiplication by a number (parentheses, `Math.*`) stays locked; the official skill changes with every Remotion version, and the commit is updated together with the kit (run the script and the tests).

## 21. Phase 7: every engine taught the same way, and the right tool for each job (Dec 2026)

Request: give HyperFrames the same treatment (official skills plus a ChrisCut adapter); do not tell the assistant about Remotion when it is not installed; teach the assistants which tool fits each job, always obeying the user's explicit choice.

- **HyperFrames skills.** The official ones ship inside the `hyperframes` npm package itself (`dist/skills`: `hyperframes`, `hyperframes-cli`, `media-use`; Apache-2.0), at the same version as the CLI, so nothing is downloaded: `hyperframesSkillsDir()` in `src/server/agent-skills.ts` finds them and they are listed with source `hyperframes`. `assets/agent-skills/chriscut-hyperframes/SKILL.md` carries this editor's particulars and wins where it disagrees: the folder, the size from `get_project` (not the official 1920×1080 default), the transparent background, `add_hyperframes`, which CLI commands apply here (`hyperframes <command>` on the PATH; no preview, render, Studio, cloud, account, telemetry or skills-install commands), sound, per-clip variables and what the sequence editor can edit. The agent's environment gets `HYPERFRAMES_SKIP_SKILLS=1` (the editor serves the skills itself) next to `HYPERFRAMES_NO_TELEMETRY=1`. CI checks both in the installers.
- **Engines hidden until enabled.** `AgentSkills` takes `engines: () => ({ hyperframes: true, remotion: installed })` and hides the `chriscut-<engine>` skill of an engine that is off; the official Remotion skills only exist with the kit. The format manual marks Remotion-only parts with `<!-- engine:remotion -->…<!-- /engine:remotion -->`, which `engineBlocks` drops from the prompt when Remotion is not installed. The tool descriptions are engine-neutral. Without Remotion, the prompt does not mention it at all (`test/chat.test.ts` checks there is no match for /remotion/i).
- **Which tool for which job** (the prompt's "Animation engines and which tool to use" section): plain editing uses the editor's own tools; motion graphics use HyperFrames by default (always there, ~450 registry blocks, editable HTML); anything that starts from the web (a page, HTML/CSS, `hyperframes capture <url>`) uses HyperFrames; when Remotion is installed, anything from React, data-driven variants from a typed schema or `@remotion/*` packages use Remotion, and when both fit the assistant says which it chose and why. If the user names a technology, the assistant uses it; if it is not enabled here, it says so and offers the closest one that is. New engines follow the same pattern.
- **The open sequence in the chat context.** While a HyperFrames or Remotion animation is open in the sequence editor, every chat message carries it (`ChatContext.sequence`, `sequenceLines` in `src/server/chat.ts`): engine, clip and asset, the file, the sequence playhead (seconds and frame) and the selected element with its id, tag, text, time range, selected keyframe, code line and lock reason. "Here", "this frame" and "this element" refer to it.
- **Tests:** `test/agent-skills.test.ts` (HyperFrames package skills, sibling links within a source, hiding by engine, the manual's engine blocks), `test/agents.test.ts` (an ACP agent lists the ChrisCut, HyperFrames and Remotion skills), `test/chat.test.ts` (the prompt without Remotion, `sequenceLines`) and `test/sequence-ui.test.ts` (the sequence's chat context from the interface).
