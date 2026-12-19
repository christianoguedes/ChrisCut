# Plan: flip (mirror) and freeze frame

Two small features people coming from CapCut expect. Written for the agent that will build them:
read `CLAUDE.md` first, its rules apply to everything here. Line numbers are those of commit
`e77982a` and will drift; the function names will not.

| Package | What | Schema change | Size |
|---|---|---|---|
| **A. Flip** | Mirror a clip left↔right and/or top↔bottom | yes (two optional fields) | small |
| **B. Freeze frame** | A still of the frame under the playhead, at the file's full quality, inserted at a cut in the middle of the clip | no | small to medium |

The two are independent and can be built in either order or in parallel (B copies the clip's whole
`transform`, so it carries the flip without knowing about it).

**The screens** (drawn, with what each one shows): `docs/flip-freeze/README.md`.

**Not in this plan**

- **Opacity ("transparency")**: already exists and needs no work. `transform.opacity` (0 to 1),
  keyframes on `opacity`, the inspector's Image tab › Motion › Opacity (`web/src/ui/inspector.ts`,
  the `inspector.opacity` row), the render (`opacityFilters` in `src/render/plan.ts`) and the preview
  (`u_opacity` in `web/src/engine/compositor.ts`). It works on video, image and animation clips. Do
  not build it again.
- **Blend modes**: being evaluated apart; deliberately left out until the owner decides.

---

## A. Flip

### A.1 What it means (the one rule)

> A flip mirrors **the clip's source picture, before anything else**. Crop, chroma key, cutout,
> soft edge, backdrop, position, zoom, rotation and auto reframe all act on the mirrored picture.

Consequences, all wanted:

- `crop.left` is always the left edge **of what is seen**. The crop handles on the preview
  (`web/src/ui/handles.ts`) need no change.
- The clip's box in the frame does not move or change size: only the picture inside it is mirrored.
  Hit tests, handles, `markup-block.ts` need no change.
- Rotation is applied after the flip, around the box as before (the box keeps its angle).
- Both flips together equal a 180° turn of the picture inside its box.
- It is not animatable (a boolean, no keyframes). Splitting a clip copies it to both pieces.

### A.2 Schema

`src/schema/project.ts`, `TransformSchema`:

```ts
/** Mirror the source picture left↔right (applied before crop, key and placement). */
flipH: z.boolean().optional(),
/** Mirror the source picture top↔bottom. */
flipV: z.boolean().optional(),
```

- **Optional, not `.default(false)`**: `Transform` literals exist all over the code
  (`backdropPlacement` in `src/core/layout.ts`, the reframe code, tests); a required output field
  would break every one of them, and files stay lean. Write the key only when `true`; delete it when
  turned off.
- Add a `.describe()` on each (the assistants read the JSON Schema).
- **Format version.** `DOC_VERSION` is `0.0.2` and the last release (`v0.5.0`) still writes
  `0.0.1`, so this goes **into `0.0.2`**, no bump: update the `0.0.2` fingerprint in
  `schema/doc-versions.json`, extend the `0.0.2` line of the table in `docs/PROJECT-FORMAT.md`
  ("Format version"), then `npm run dev -- schema --out schema/project.schema.json`. Check first
  that this is still true: `git fetch --tags && npm run check:doc-version -- --base <latest v* tag>`.
  If a release with `0.0.2` went out in the meantime, bump to `0.0.3` instead.

### A.3 Core (pure, no Node)

`src/core/layout.ts`:

```ts
/** The clip's flips, or null when it has none. */
export function flipOf(t: { flipH?: boolean; flipV?: boolean }): { h: boolean; v: boolean } | null
```

`src/core/edit.ts`, the action every UI path uses (one `store.apply`, one undo):

```ts
/** Mirrors a clip on one axis, keeping what is visible in place where that is well defined. */
export function flipClip(p: Project, id: string, axis: "h" | "v"): Project
```

1. Toggle `transform.flipH` / `flipV` (delete the key when it becomes false).
2. **Swap the crop edges of that axis**, static and keyed: `crop.left ↔ crop.right` and
   `keyframes.cropLeft ↔ keyframes.cropRight` (`top`/`bottom` for `"v"`). Without this, flipping a
   cropped clip would show a different part of the picture.
3. **Clip with `reframe`**: the camera must follow the mirrored person. In this pure function,
   mirror the camera about the frame's centre: `transform.x` and every `keyframes.x` value become
   `frame.width - v` (`y` and `frame.height` for `"v"`). This is exact when `reframe.offset` is 0
   and close otherwise; the web then recomputes from the cached track when it has one (A.6).
4. **Clip without `reframe` and with an asymmetric static crop on that axis**: after step 2 the
   visible part would jump to the mirrored side of its box. Compensate when position and rotation
   are static: move the box by `(left - right) × box width` along the clip's own rotated axis
   (use `placeClip` and the same rotation math as `croppedPlacement`). When `x`/`y`/`rotation` or the
   crop edges are keyed, skip the compensation (documented limit, not an error).

Writing `transform.flipH` by hand (the assistant's `patch_project`) does only step 1: that is the
field's meaning (A.1). `flipClip` is the editor's convenience on top.

### A.4 Render (`src/render/plan.ts`)

`hflip` / `vflip` as the first picture filters of the clip's chain, on the whole source:

- `buildVideoChain` (line 437): push them **after** the tone map (line 453) and **after** the
  cutout block (`if (matte)`, line 454: the mask must be merged first, so it is mirrored with its
  picture), and **before** the crop (`const animCrop`, line 465). Everything below (static crop, the
  animated-crop mask in `featherAt`, `visibleRegion` crop, `coveringPan`, `animatedGeometry`,
  rotation) then works unchanged, because it sees an already mirrored picture.
- `backdropChain` (line 579): the same two filters after the tone map (line 597), before `scale`.
  The blurred backdrop is the same picture, so it is mirrored too.
- A cut-out photo (`cutoutImage`) is the clip's own input: nothing more to do.
- Animation clips (WebM with alpha) take the same path: `hflip` keeps the alpha plane.

No new inputs, no new files, no change to the audio graph.

### A.5 Preview (`web/src/engine`)

`compositor.ts`:

- `DrawItem` gets `flip?: [boolean, boolean]` (h, v).
- Fragment shader: a `uniform vec2 u_flip` (0 or 1 per axis; add it to the uniform name list in the
  constructor). In `main()`, right after the crop mapping:

  ```glsl
  vec2 uv = mix(u_uvRect.xy, u_uvRect.zw, v_uv);   // position in the (mirrored) picture
  uv = mix(uv, 1.0 - uv, u_flip);                  // back to the texture's own coordinates
  ```

  The feather keeps using `v_uv` (screen side), the blur and the chroma key sample around `uv`
  (their neighbourhoods are symmetric: check `CHROMA_GLSL` in `src/core/chroma.ts` stays so).
- Set the uniform for **every** item in `draw()` (default 0, 0), or a flipped clip leaks its state
  into the next one.

`engine.ts`, `drawList` (line 494): pass `flip` on all three items a clip can produce: the crop
ghost (`ghost:`), the blurred backdrop (`bd:`) and the clip itself. Live animations reach the
compositor as a canvas, so they need nothing of their own.

### A.6 Auto reframe

The analysed track is in the file's own coordinates and must stay so (it is cached per file and
shared by every clip of it). Mirror at the point of use:

- `src/core/reframe.ts`: `ReframeClipInfo` gets `flipH?`/`flipV?`. In `reframeClip` (line 726), mirror
  each sample's box (`[x1, y1, x2, y2]` → `[1 - x2, y1, 1 - x1, y2]` for H; likewise for V) **after**
  `followSubject` found the target (the stored `reframe.target` stays in file coordinates) and
  **before** `aimPoint` and the slack maths. `applyOne` (line 989) passes the clip's flips.
  `reframe-speaker.ts` goes through `applyReframe`, so it follows.
- `web/src/ui/inspector.ts`: after `flipClip` on a clip with `reframe`, when the cached track is at
  hand, run the same recompute the smoothness slider runs (`applyReframe`, around line 1203) in the
  **same** `store.apply`, so the exact camera replaces step 3's approximation in one undo.
- `web/src/ui/reframe-dialog.ts`: the dialog shows the file's frame with the people's boxes and
  the draggable frame. For a flipped clip, show the picture mirrored (a CSS `transform` on `.rf-img`
  and `.rf-mini-img`) and mirror the boxes drawn and hit-tested (around lines 469 and 606), so
  what is dragged matches what the preview shows.
- `src/server/reframe-chat.ts` (`reframe_people`): the numbered frames stay in the file's
  orientation and `target` in file coordinates; add one sentence to the tool description saying so
  ("a flipped clip is mirrored on screen; targets are still given on the file's own picture").

### A.7 Interface

- **Inspector**, Image tab › Motion fold (`clipPanel` / `motionSec`, around line 632): one row with
  two icon toggle buttons, "flip horizontal" and "flip vertical" (`iconButton`, pressed state when
  on, tooltip only: no fixed text, per the "no text clutter" rule). Screens 1 and 2 of `docs/flip-freeze`. Add the two icons to
  `web/src/ui/icons.ts`. The fold's reset button (`resetMotion`) also clears both flips. Not shown
  for audio clips.
- **Shortcuts**: `Shift + H` and `Shift + V` flip the selected clip. Dispatch in `web/src/main.ts`
  (the `Shift + V` branch must come **before** the plain `KeyV` branch, which today also fires with
  Shift); list them in `web/src/ui/shortcuts.ts` ("Editing" group). Ignored with no clip selected,
  on an audio clip, on a locked track, and in the sequence editor.
- **Timeline context menu**: not needed (keep the menu short).
- Texts in the four languages: `src/i18n/messages/inspector.ts` and `shortcuts.ts`.

### A.8 Assistants and documentation

- `src/core/capabilities.ts`: add `flipH`, `flipV` to the `framing` entry's fields
  (`test/capabilities.test.ts` fails otherwise) and mention mirroring in its `what`.
- `src/core/describe-moment.ts` (line 47, next to rotation): say `mirrored` / `flipped vertically`.
- `src/core/project-diff.ts`: check a flip made by hand shows in `<since-last-turn>`.
- `docs/PROJECT-FORMAT.md`: the `transform` table (two rows), one sentence under `crop` ("edges of
  the picture as shown, after a flip") and one under `reframe`.
- `assets/agent-skills/chriscut-framing/SKILL.md`: when to mirror (a selfie video with mirrored
  text, a speaker who should look into the frame) and that the field alone does not swap the crop.

### A.9 Tests

| File | What |
|---|---|
| `test/edit.test.ts` | `flipClip`: toggles and deletes the key; swaps static and keyed crop edges; twice = the original project; reframed clip: `x` keys mirrored about the frame centre; asymmetric static crop: the visible rectangle (`croppedPlacement`) is the same before and after |
| `test/render.test.ts` and `test/crop.test.ts` (they read the filter graph) | `hflip` comes before `crop` and after `alphamerge`; the backdrop chain has it too; no flip → the graph is byte-identical to today's |
| `test/preview.test.ts`, new `describe` | A source with four different corners (make it with ffmpeg in the test). Clips with H, V, both, H + asymmetric crop + rotation, H + chroma key, H + backdrop. (1) the **render alone** has the colours on the mirrored side (`pixelAt`): this stops "both wrong the same way" from passing; (2) preview vs render with `comparePreview`, same limits as the existing blocks |
| `test/reframe-core.test.ts` | Same track, flipped clip: the camera is the mirror of the unflipped one (`x' ≈ W - x`), target chosen in file coordinates still found |
| `test/reframe-ui.test.ts` | The dialog of a flipped clip shows the mirrored picture and the box on the mirrored side |
| `test/inspector-tabs.test.ts` | The two buttons write `transform.flipH`/`flipV`; `Shift + H`; one Ctrl+Z undoes; reset clears |
| `test/doc-version.test.ts`, `test/capabilities.test.ts` | Pass with the updated fingerprint and catalog |

---

## B. Freeze frame

### B.1 What it does

With the playhead inside a **video** clip: the clip is cut there, a still of the frame under the
playhead is put at the cut for 3 seconds, and everything from the cut on moves 3 seconds later.
The still is made from the **original file at its full size** (never the preview copy), so it is
as sharp as the video in the final export. Like CapCut's Freeze.

```
before:  [ clip ............|............ ]            (| = playhead)
after:   [ clip ............][ still 3 s ][............ ]
```

The still is an ordinary image clip: the person trims it, zooms it, animates it like any photo.

### B.2 Decisions

- **Video clips only.** Images have nothing to freeze, audio has no picture; animation clips
  (transparent background, their own renders) are out of scope for this version: the action is
  disabled on them.
- **Which frame**: the one the render shows at the playhead, which is the first frame of the right
  piece. The still must be made at exactly the `in` the right piece gets from `splitClip`
  (`round(left.in + leftLen × speed)`), not at a time computed another way.
- **Playhead at the clip's first frame**: no split; the still goes in front of the clip.
  Playhead outside the clip: nothing happens.
- **Length**: `FREEZE_SECONDS = 3` (a constant in `src/core/edit.ts`); no setting, no dialog.
- **Ripple**: every clip and subtitle starting at or after the cut moves later, on all tracks
  (`insertGap`'s rule, already used for opening stings), so layers stay in sync. A clip on another
  track that spans the cut (music, a long b-roll) is not cut and keeps playing through.
- **Sound**: the still is silent. The engine's seam fade already keeps the cut from clicking.
- **No schema change**: only existing fields are written, so `DOC_VERSION` is untouched by B.

### B.3 Core (pure, `src/core/edit.ts`)

```ts
export const FREEZE_SECONDS = 3;

/** Where a freeze at timeline time `tt` would cut the clip and which source time it shows; null when it cannot. */
export function freezePoint(p: Project, sources: Sources, clipId: string, tt: number):
  { at: number; sourceTime: number; split: boolean } | null

/** Cuts the clip at `tt`, opens `seconds` of room and puts the still (an image asset already in the project) there. */
export function freezeFrame(p: Project, sources: Sources, clipId: string, tt: number, stillAsset: string, seconds = FREEZE_SECONDS):
  { project: Project; stillId: string } | null
```

`freezeFrame`, in order:

1. `freezePoint` (uses `snapFrame`; null for a non-video asset, a locked track, or a playhead
   outside the clip).
2. `splitClip` when `split` (it already shifts keyframes and hands the transitions to the right
   sides).
3. `insertGap(project, at, seconds)`.
4. Add the still clip: `asset: stillAsset`, same `track`, `start: at`, `duration: seconds`, and the
   look of the video **at that instant, made static**:
   - `transform`: `transformAt(clip, local)` from `src/core/animation.ts` for `x`, `y`, `scale`,
     `rotation`, `opacity`; `fit`, `flipH`, `flipV` copied;
   - `crop`: `cropAt(clip, local)` plus `feather`;
   - `chromaKey`, `backdrop`, `cutout`, `autoZoom` copied as they are;
   - **not** copied: `keyframes`, `audio` settings (`voice`, `duck`, fades), `speed`, `reframe`,
     `transcript`, `transitionIn`/`transitionOut`, `variables`, `role`.
   The still has the video's pixel size, so the same `fit` and numbers put it exactly where the
   video was.
5. Insert it in `clips` right after the left piece, id from `nextId`.

### B.4 Server

New module `src/server/freeze-frame.ts` (Node), plus one route and one assistant tool.

**Making the still.** Do not write a new ffmpeg path: reuse the render, so the frame chosen, the
rotation, the HDR tone map and the colours are the final export's own. Build a one-clip project in
memory and render one still of it:

```ts
const still: Project = {            // parsed through the schema like any project
  format: { width: even(info.width), height: even(info.height), fps: lp.project.format.fps, ... },
  assets: [asset], tracks: [{ id: "v1" }],
  clips: [{ id: "c", asset: asset.id, track: "v1", start: 0, in: sourceTime, duration: 1 / fps, transform: { fit: "fill" } }],
};
await render({ ...lp, project: still }, { still: true, draft: false, output, range: { start: 0, end: 1 / fps }, probeCache });
```

`draft: false` is the point: the inputs are the original files, at their own size. PNG (lossless).

- **Where**: `localizedPath(lp.dir, "stills")`, a new `FolderKind` in `src/core/folder-names.ts` with
  its four names (`stills`, `quadros`, `fotogramas`, `定格`; add to `test/folder-names.test.ts`). It
  is project content the `.chris` points at, **not** inside `.chris-cache` (so no `CACHE_KINDS` line,
  and cleaning the cache never breaks a project).
- **Name**: `<asset file stem>-<HH-MM-SS-FF>.png` from the source time (the same pieces
  `frameShotName` in `src/core/markup.ts` builds). Same file and time → same name: when the file and
  an asset pointing at it already exist, reuse both instead of making a second copy.
  *As built:* the PNG carries its source's `fileFingerprint` in a `ChrisCut-Source` text chunk and is
  reused only when it matches; two videos with the same name (`C0001.MP4` from two cards) get
  `<name>-2.png`, never each other's picture.
- **Route**: `POST /api/freeze` `{ clipId, t }` → `{ assetId, clipId }`, errors through `t()`.
  It makes the still, probes it, then registers the asset and applies `freezeFrame` in **one**
  `updateProject` (one undo). The narration tool's `addAsset(file, edit)` in `src/server/server.ts`
  (line 1790) is exactly this shape: lift it into a shared helper and use it for both.
- Two requests for the same clip at once must not interleave: answer the second with a conflict,
  or queue them.
- **Assistant tool** `freeze_frame` (`clip`, `time`, optional `seconds`), a `ChatExtension` like
  `src/server/narration.ts`: same server function. Description: what it does, that it moves
  everything after the cut, that it works on video clips only. Label in
  `src/i18n/messages/assistTools.ts`.

### B.5 Web

- `web/src/api.ts`: `freezeFrame(clipId, t)`.
- `web/src/ui/timeline.ts`: `freezeAtPlayhead()`: the selected clip when it is a video under the
  playhead, else the topmost visible video clip under the playhead on an unlocked track. While the
  request runs, a busy mark (the toolbar's or the cursor's; no sentence on screen) and a second
  press is ignored. An error shows through `showMessage`.
- **Clip context menu** (`onContextMenu`, next to Split): "Freeze frame", key `Shift+F`, disabled
  when the playhead is not inside the clip or the clip is not a video. Screens 3 and 4 of `docs/flip-freeze`.
- **Shortcut** `Shift + F` in `web/src/main.ts` (`Ctrl + F` is the footage search and stays);
  listed in `web/src/ui/shortcuts.ts`, "Editing" group. Texts in the four languages
  (`src/i18n/messages/timeline.ts`, `shortcuts.ts`), a new icon in `web/src/ui/icons.ts`.
- It must work in the browser and in the desktop app alike (nothing here uses `chrisDesktop`).

### B.6 What else it touches

- **Text mode** (`src/core/script.ts`): the two pieces keep their `transcript` id; the still has no
  words. The script's text must be the same before and after a freeze, and edits by text after it
  must still work (cover it in `test/script-core.test.ts`).
- **Captions**: a caption that spans the cut stays where it was and ends over the still; captions
  starting after the cut move with their clips (`insertGap`).
- **Automatic ducking, voice, envelope**: nothing to do (they follow the clips).
- **Capabilities**: a new entry (`freeze`) with the tool, in `src/core/capabilities.ts`
  (`test/capabilities.test.ts`).
- **Skills**: one paragraph in the base skill's feature list (`assets/agent-skills/chriscut`) and in
  `chriscut-framing` (a freeze + zoom on the still is the classic "stop and point" move).
- **Docs**: `README.md` and `docs/guide/editing.md` (flip goes there too); `docs/PROJECT-FORMAT.md` needs nothing for B (no new field).
- **`CLAUDE.md`**: one line for the new module and its tests, like the other features.
- **Terms**: nothing leaves the computer; no change.

### B.7 Tests

| File | What |
|---|---|
| `test/freeze-frame.test.ts` (pure part) | Split in the middle: three clips, right piece `in` = `sourceTime`, later clips and subtitles moved by 3 s on every track, a spanning clip untouched; playhead at the first frame: no split; outside the clip, image, audio, animation, locked track: `null`; keyed zoom/position/crop/opacity become the static value of that instant; speed ≠ 1: `sourceTime` right |
| same file (server part, real small video from `makeSample`) | `POST /api/freeze`: the PNG exists, has the **source's** size (not the proxy's), the asset is in the project, one undo restores the project; the same request again reuses file and asset |
| same file (render) | Final render: a frame inside the still and the first frame of the right piece are the same picture (mean difference under a small limit; both frames come from the same render) |
| `test/preview.test.ts` or the same file | Preview vs render at a time inside the still (`comparePreview`) |
| a Playwright block (`test/freeze-frame-ui.test.ts`) | Context menu → two more clips; `Shift + F`; Ctrl+Z; the item is disabled on an image clip |
| `test/script-core.test.ts` | Script text unchanged by a freeze; a cut by text after it still lands |
| `test/capabilities.test.ts`, `test/folder-names.test.ts` | Pass with the new entry and folder kind |

---

## Done means

- `npm run typecheck`, `npm run build` and `xvfb-run -a npm test` pass.
- `npm run check:doc-version -- --base <latest v* tag>` passes (package A).
- No fixed text added to the inspector; every new text in four languages through `t()`.
- A project without flips renders with a filter graph identical to today's.
- Commit titles a person can read: they become the release notes.
