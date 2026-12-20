# 3D animations ("toy 3D" explainer shorts): analysis and plan

> **Status: analysis and Phase 0 (prototype) done in December 2026; nothing implemented in the app yet.** Reference: a vertical short (1080×1920, 2 min 29 s) made of cute 3D "toy" characters in rooms, with a handheld camera that sways, punch-in cuts on every phrase and one-word captions. Research with three.js **0.187.0** (the version the editor ships), HyperFrames **0.10.23** and Playwright's Chromium on a 4-core machine **without a graphics card** (SwiftShader). The prototype, its numbers and the videos are in section 12.

## 1. Summary

The goal is that the AI in ChrisCut can make videos like the reference: a few minutes of 3D scenes timed to the narration, with characters that act, sets with props, soft light and a camera that feels hand-held. This plan covers three items:

1. **A 3D kit plus a skill**, so the AI builds from tested pieces instead of starting from an empty three.js scene each time.
2. **More three.js addons** in the bundled library: ambient occlusion, depth of field, environment light and better antialiasing.
3. **Rendering on the graphics card**, with quality levels, so heavier scenes still export in reasonable time.

What the reference video is, and what it is not:

- **It is real-time-style 3D, not AI video.** Between frames 0.0 s and 1.2 s the perspective really changes: the side of the counter appears, the floor lines turn and the horizon rolls. Text textures stay sharp and identical for the whole video. A continuous shot goes from inside the pharmacy, out through the facade, to the street.
- **Everything is made of primitives.** Spheres, capsules, rounded boxes and canvas textures. Characters are rigid hierarchical rigs (no skinning), and faces are textures swapped per expression. Crowds are instanced. The look comes from environment light, soft shadows, ambient occlusion and depth of field. It is most likely Blender (Eevee) or a similar renderer driven by code; the pixels alone cannot say which.

**ChrisCut already has the engine for this: HyperFrames plus three.js.** The prototype (section 12) rebuilds the first seconds of that style with three.js r187 inside a HyperFrames-compatible page. On software WebGL it takes **0.47 s per frame** at "draft" and **~3.5 s** at "high" (1080×1920). What is missing:

- **A kit and a skill (the biggest gap).** The current skill teaches a cube. Every request starts from nothing, so the results are poor and inconsistent.
- **Addons:** `RoomEnvironment`, `GTAOPass`, `BokehPass`, `SMAAPass` and a few utilities. About +120 KB on `three.min.js`.
- **The graphics card, quality tiers and honest render estimates.** The editor already asks HyperFrames to use the graphics card when the user picked it (`hyperframesPerfArgs`). But nobody has measured 3D renders on Windows and Mac, `libs.md` tells the AI "software WebGL: keep scenes light", and nothing scales a heavy page down for the live preview.

**Blender as its own engine** (Eevee or Cycles, Python written by the AI) is the path to exactly the reference's finish. It stays out of this plan; section 11 lists it as a later decision.

## 2. Where we are

| Piece | Today | File |
|---|---|---|
| three.js | 0.187.0, bundled as one script with `GLTFLoader`, `RoundedBoxGeometry`, `EffectComposer`, `RenderPass`, `UnrealBloomPass`, `ShaderPass`, `OutputPass` (817 KB) | `scripts/animation-libs.mjs`, `assets/animation-libs/three.min.js` |
| Installing it in an animation | `add_animation_libs` copies `lib/three.min.js` into the folder | `src/server/animation-libs.ts`, `src/server/chat.ts` |
| Teaching the AI | One cube with two lights; "the render uses software WebGL: keep scenes light (a few thousand triangles, few lights, no big shadow maps)" | `assets/agent-skills/chriscut-hyperframes/references/libs.md` |
| Official HyperFrames guidance | `types/3d.md` (determinism, camera, light), `path-tracing.md` (opt-in path tracer, 75× slower), the seek protocol in `runtimes.md` | `hyperframes/dist/skills/hyperframes/references/` |
| Graphics card in the render | With acceleration "gpu", nothing is passed: HyperFrames probes the hardware GPU (`--browser-gpu` auto) and falls back to SwiftShader. With "cpu": `--no-browser-gpu` | `src/core/hyperframes.ts` (`hyperframesPerfArgs`) |
| Live preview | An iframe per animation, captured with HTML-in-Canvas at the preview's scale; the WebGL canvas inside still draws at full size | `web/src/engine/live-layer.ts` |
| Narration timing | `get_script` gives every word with its timeline second | `src/server/chat.ts` |
| Subtitles | Word-by-word animated captions, the same style as the reference | `chriscut-subtitles`, `src/core/captions.ts` |

The kit can also use what the editor already has: the script's word times can drive the shot list, and the reference's captions are a style ChrisCut already makes. **The 3D animation draws no captions; the subtitles stay the editor's job.**

## 3. Research: skills and tools we can adapt

Full report in the session's research notes. "Read" means the files were downloaded and read; the rest comes from search results.

| # | Candidate | License | What to take | Effort |
|---|---|---|---|---|
| 1 | **artemnovitckii/claude-animation-skills**, a three.js engine for 9:16 cartoon shorts timed to narration (read) | MIT | **Structure:** a shot list (`SHOTS[{start, end, build}]`, where `build` returns `{scene, camera, update(t)}` and `update` returns `{dof, bloom, exposure}`). **Motion and rig:** `kf()` keyframes, a seeded sum-of-sines `shake(t, amp, seed)`, a 2-bone `ikArm`, a `makeHuman` rig with `setPose`, `setMouth` and brows. **Look:** a PMREM "studio" made of emissive panels, and a post chain that ends in grade/vignette/grain seeded by `t`. **Captions:** word timings → 1–3 word captions | Low–medium: replace its `renderAt` + Playwright loop with `hf-seek`, and drop the shot that keeps state between frames |
| 2 | **jjietay/clayducation** (read) | MIT | **Clay modelling:** shapes built from SDF smooth-unions, meshed and cached. **Mascot:** 9 expressions, `blendExpression`, `blendPose`, `blink`, and contact helpers (`carry`, `grip`, `sitOn`, `walkPath`, `jump`). **QA:** collision and "hand misses the object" checks per frame, an ID-pass mask so text never overlaps 3D, and a render blocked until every review strip has been read | Medium: 16:9 with its own runtime; port the mascot API and the QA ideas |
| 3 | **PHANTOMTONYT/motion-design-skills**, skill `3d-toy-character` (read) | MIT | A HyperFrames + three.js toy-character style skill with numbers. **Proportions and material:** head 55–70% of the height; roughness 0.35–0.5, clearcoat 0.3. **Lights:** fill ≈ 30% of key, rim ≈ 60%. **Motion:** a timing table, squash that keeps volume, a contact shadow that fades with height. **Review:** a failure-mode table and a self-critique loop where stills scored ≤ 7 get fixed | Low: our style reference |
| 4 | **HyperFrames official skills** (read) | Apache-2.0 | `types/3d.md`, `types/character.md` (keyed mood states, parts offset in time), `path-tracing.md` and the `path-traced-3d` example. **Contract:** `buildReady`, `waitUntil` with a seek queue, `Math.random` seeded while building, `readPixels` to make the GPU finish | Already in the app |
| 5 | **remotion-dev/skills** `remotion-markup/3d.md` (read) | n/a | `ThreeCanvas` rules, if 3D is ever done in Remotion | Trivial |
| 6 | **CloudAI-X/threejs-skills** (README read) | MIT | Keeps the AI on the current three.js API (r186+), with a common-mistakes list | Low |
| 7 | **remi-kailli/blender-procedural-animation-skill** (README read) | MIT (code) | For the future Blender engine. Skills: modelling, rigging, staging, look development and review. Checks: a "golden pose" checklist and gate scripts | Medium (later) |
| 8 | **ahujasid/mcp-for-blender** (README read) | GPL-3.0 | `execute_blender_code` and asset search. A headless pipeline only needs `blender -b -P script.py`; because of the GPL, only as a separate process | Reference |

Libraries to evaluate in Phase 1 (versions and licenses checked on npm):

| Library | Version | License | Note |
|---|---|---|---|
| `n8ao` | 2.1.1 | ISC | AO that is stable over time |
| `postprocessing` (pmndrs) | 6.39.6 | Zlib | Supports three 0.168 up to 0.187 |
| `three-gpu-pathtracer` | 0.0.31 | MIT | Needs three ≥ 0.187; about 75× the raster time |
| Kenney / Quaternius assets | | CC0 | Rigged characters and props, usable offline |

Path tracing costs too much for "every frame of a 2-minute short". Built-in GTAO looked good in the prototype, so the extra libraries only come in if built-in GTAO falls short in Phase 1.

**About the reference style:** we copy techniques (rigs, shot structure, camera noise, light recipes), never a channel's characters or name. The kit's defaults are our own characters and sets.

## 4. Item 1: the "toy 3D" kit and its skill

### 4.1 The kit (`toy3d.js`, one more bundled library)

A browser script that defines `TOY` on top of `THREE`, built and shipped like the other libraries (`id: "toy3d"`, which requires `three`). It is **our own source**, kept in `assets/animation-libs-src/toy3d/` and bundled by `scripts/animation-libs.mjs` into `assets/animation-libs/toy3d.min.js`. Every function is a pure function of `t`: no `Math.random`, no clock.

| Module | What it gives the AI | Prototype |
|---|---|---|
| `stage({ quality })` | Renderer, scene, camera, environment light (PMREM `RoomEnvironment`), key/fill/hemisphere lights, soft shadows (VSM), and post-processing by quality tier (section 6.2): MSAA → GTAO → Bokeh DOF → `OutputPass`. Neutral tone mapping for pastel colours | ✅ |
| Materials | `clay(color)` (MeshStandard, roughness 0.62, cached) and canvas textures with fonts from `assets/fonts` | ✅ |
| `character(opts)` | A rig of 12 joints (body, hips, spine, neck, head, two arms with elbows, two legs with knees). **Face:** 3D eyes with a highlight, 3D brows and a canvas "face shell" for mouth and blush (8 mouths). **Wardrobe:** shirt, pants, lab coat, hair (tuft, bald, bun), mustache, glasses, bowtie. `handWorld()` for props | ✅ |
| Actions | `idle`, `tug`, `shock`, `point`, `fall`, `cheer`, `walk`. Each takes local time and options and returns a pose. To add: `sit`, `run`, `talk` (mouth from the word times), `think`, `wave`, `carry`, `jump`, `facepalm`, `dance` | 7 of ~16 |
| `timeline(keys)` | Keys `{ t, action, opts, expr, blend }` → pose and expression at `t`, with cross-fades and seeded blinks | ✅ |
| Contacts (from clayducation) | 2-bone IK so a hand reaches a point (`reach`), `carry(prop, hands)`, `sitOn`, `lookAt(target)` and feet that stay on the ground | Only "box between the four hands" |
| Props | Sign with text, medicine box, counter, instanced shelf, window with sky, clock with moving hands, tiled floor, blob shadow, ladder, plant. To add: doors, tables, chairs, bed, phone, laptop, car, building facades, trees, clouds, speech bubble, 3D icons (✓ ✗ ?), arrows, a calendar with a year, money, pills | 10 |
| Sets | Room presets built from props: pharmacy, house (living room, bedroom), office, classroom, lab, street with facades, hospital, a stage with curtains, blood vessel and cells (macro), a "map/globe" set. Each is a function `(opts) → Group` with named anchors (`counter`, `door`, `window`) | 24 (0.2.0): pharmacy, room, studio, crowd + 20 everyday sets (kitchen, bedroom, bathroom, homeOffice, houseFront, office, meeting, bank, clinic, classroom, supermarket, shop, cafe, gasStation, shopStreet, park, carInterior, bus, stage, desk), each with `time` day/dusk/night and seat anchors (`sit` action) |
| Crowds | One `InstancedMesh` per part (body, head, hair, eyes) with seeded variety, idle bob and turn. The prototype draws 126 pawns + 1 hero cheaply | ✅ |
| `cameraRig(shots)` | Shots `{ t0, t1, from, to, ease, shake, dutch, punch, focus, aperture }`. **Cut and settle:** each shot starts with a hard cut and a short "operator settle". **Handheld:** sum-of-sines noise on yaw, pitch, roll and x, seeded and seekable. **Focus:** depth of field follows the look-at point. To add: whip pan, dolly zoom, orbit, follow (track a point), a "through the window" flight between sets, and transitions (flash, wipe, zoom blur) | Basic set |
| `film(beats)` (to do) | The shot list as data: `[{ from: word index or seconds, set, cast, camera, actions }]`, resolved against the script's word times, so the AI writes **a beat sheet, not code** for most of the video | Not done |

### 4.2 The skill: `chriscut-3d`

A new skill under `assets/agent-skills/chriscut-3d/`. It is visible only when HyperFrames is enabled, like `chriscut-hyperframes`, and the system prompt's "which engine" section points to it for "3D, characters, a 3D explainer". The structure follows the workflow we already use for the script and the subtitles: **the script comes first, and everything is timed to it.**

1. **Read the script:** `get_script` gives the words with their times. If there is no narration yet, ask for it or suggest generating it.
2. **Beat sheet:** split the script into beats of 1–3 s, one idea and one shot each, with the longest shot on what explains the point. Write it to `beats.json` in the animation's folder: the words, the visual metaphor, the set, the cast and the camera move. Show it to the user as a short list before building, the way transcript cuts are proposed today.
3. **Build with the kit:** `add_animation_libs(["three", "toy3d"])`, then one `index.html` that declares `beats.json` as its shot list. New props or actions go into the animation's own `lib/` (not the shared kit) and are reported.
4. **Check:** snapshots at each beat's peak, then a contact sheet. Score each still 1–10 against the checklist and fix anything ≤ 7. Mechanical checks:
   - hands touch what they hold;
   - no limb goes through the counter;
   - faces are visible in close-ups;
   - nothing important sits under the subtitle area or outside the 9:16 safe zone;
   - the same time seeked twice gives the same frame.
5. **On the timeline:** `add_hyperframes`, placed at the narration's start so the beats line up. The subtitles come from the editor (`chriscut-subtitles`), not from the 3D page.

References inside the skill:

- `references/kit.md`: the API, with one example per module.
- `references/style.md`: proportions, palette, light ratios, timing table and the failure-mode table.
- `references/shots.md`: a camera grammar for 9:16, with when to punch in, roll or pull back.
- `references/beats.md`: from script to beat sheet, with examples.
- `references/review.md`: the checklist and the contact-sheet loop.

### 4.3 Editable without code (later)

A 3D page is canvas, so the sequence editor cannot reach inside (see "What stays locked"). Two cheap steps keep it adjustable:

1. **The beat sheet as composition variables.** Times, texts on signs, colours and the quality tier become inspector fields (`data-composition-variables`).
2. **Shots as markers in the sequence editor.** Moving a marker rewrites `beats.json`, so a shot's start can be moved without asking the AI.

Both reuse the variables mechanism (`docs/PLAN-SEQUENCES.md`, section 15).

## 5. Item 2: more three.js addons

Change `THREE_ADDONS` in `scripts/animation-libs.mjs`; the build stays the same. The prototype's bundle is 940 KB, up from 817 KB.

| Addon | Why |
|---|---|
| `RoomEnvironment` (+ `PMREMGenerator`, already in core) | The soft "clay" light from every side, with no HDR file. It is the biggest single quality jump, and it costs nothing per frame |
| `GTAOPass` | Ambient occlusion: contact darkness where things meet |
| `BokehPass` | Depth of field: close-ups and crowds |
| `SMAAPass`, `FXAAPass` | Antialiasing after post-processing, where MSAA is not available |
| `BufferGeometryUtils` (namespace) | Merge static props into few draw calls |
| `SkeletonUtils` (namespace) | Clone rigged glTF characters (CC0 assets) |
| `SimplexNoise` | Organic motion (camera, crowds, cells) |

Each one is checked by `test/animation-libs.test.ts`, which renders a real animation. `libs.md` gains a section on post-processing and transparency: GTAO and Bokeh need an opaque background, which a full-screen 3D shot has.

## 6. Item 3: the graphics card, quality tiers and render times

### 6.1 What is true today

- **Render:** with acceleration "gpu" the editor already lets HyperFrames try the hardware GPU (`--browser-gpu` auto). The CLI prints the mode it used (`beginframe capture · software gpu · …`). Nobody reads that line, so we do not know what users' machines do with WebGL.
- **Preview:** the live layer runs in Electron, which has the graphics card. But each 3D page draws its canvas at 1080×1920 every frame, whatever the preview scale.
- **Skill:** `libs.md` assumes software WebGL for every render. It keeps the AI from using shadows and AO even where the card would handle them easily.
- **Determinism:** HyperFrames bans hardware GL in distributed renders ("bitwise unstable across drivers"). For a local render on one machine that does not matter: the risk is only a tiny difference between the idle render and the export, which uses the same driver.

### 6.2 Quality tiers (a composition variable `quality`)

| Tier | What | Software WebGL (measured, 1080×1920, 4 cores) | For |
|---|---|---|---|
| `draft` | Environment light, blob shadows, MSAA; no shadow maps, no post | **0.47 s/frame** (10 s video: 2.8 min) | Live preview and the idle render on a machine without a card |
| `standard` | + soft shadow maps (VSM 1024), MSAA through the composer | **0.68 s/frame** | Export without a graphics card |
| `high` | + GTAO, depth of field, shadows at 2048 | **3.57 s/frame** (10 s: 18 min on one worker; see section 12) | Export with a graphics card |

- **Preview:** the live layer passes its scale. The kit reads it through a `?preview=<scale>` or `__chrisPreviewScale` hook and draws the canvas at that size, in `draft`.
- **Render:** `high` when HyperFrames reports `hardware gpu`, `standard` otherwise. The person can override this in the clip's inspector (variable `quality`).
- **The AI writes once** and the tier decides the cost, so `libs.md` stops telling it to keep scenes poor.

### 6.3 Work

1. **Read and keep the capture line.** Parse the CLI summary (`software gpu` / `hardware gpu`, capture time) and store it in the clip's render info, as a `stateBadge` tooltip and in `hyperframes_status`. That way the AI and the person know what ran.
2. **Measure on real machines** (Phase 0b): the prototype page at the three tiers on a Windows PC with an NVIDIA or Intel card and on an M-series Mac, through `renderHyperframes` itself, plus fps in the live layer.
3. **Choose the tier** from (1), with the person's override.
4. **Timeouts and workers.** A 3D page with a slow first compile needs `--player-ready-timeout` and the `buildReady` promise (the kit registers it). **Workers do not help WebGL in software.** SwiftShader already spreads one frame over every core: the prototype took 192 s with 1 worker, 178 s with 2 and 209 s with 4, at a load average of 13 on 4 cores (section 12). With a hardware GPU, more workers also fight over the same card. So use 1–2 workers for WebGL animations (detect `<canvas>` + `three` in the folder) instead of `hyperframesWorkers()`.
5. **Estimate before rendering.** Seconds per frame × frames, from a one-frame probe, so "17 minutes" is said before it starts.
6. **Fallback.** If the GPU path fails, re-render in software at `standard`, as HyperFrames already does for its own probe.

## 7. Phased plan

Effort: **S** ≈ 1 to 3 days, **M** ≈ 1 week, **L** ≈ 2 weeks or more.

| Phase | Deliverable | Effort | Done when |
|---|---|---|---|
| **0. Prototype** ✅ | Kit draft, extended bundle, pharmacy scene, three tiers measured in software (section 12) | S | Done |
| **0b. Graphics card numbers** | The prototype rendered through `renderHyperframes` on Windows and Mac at the three tiers; live-layer fps; the capture line read | S | Seconds per frame per tier on two real machines |
| **1. Addons** 🟡 | `THREE_ADDONS` extended, `libs:build`, test, a `libs.md` post-processing section | S | The test renders GTAO + Bokeh with three r187 |
| **2. Kit core** 🟡 | `toy3d` as a bundled library: stage + tiers, materials, character with ~16 actions, IK contacts, timeline, camera rig with the full move set, crowds, 4 sets, ~30 props, preview scaling | L | The prototype scene rebuilt from the bundled kit; "same time twice → same pixels" test |
| **3. Skill `chriscut-3d`** 🟡 | SKILL.md + 5 references, prompt routing, the beat-sheet flow from `get_script`, the review loop | M | From a 30 s narration, "make a 3D explainer" gives a beat sheet, then a video that passes the checklist without a second request |
| **4. GPU and tiers in the app** | Capture line → status, automatic tier, workers for WebGL, estimate, fallback | M | Export picks `high` on a machine with a card and says how long it will take |
| **5. Editable beats** | Variables from `beats.json`, shot markers in the sequence editor | M | Move a shot's start in the editor without the AI |
| **6. Content breadth** | More sets (street, house, lab, macro), assets from Kenney/Quaternius (CC0, offline) with `SkeletonUtils`, talk/lip-sync from word times | M to L | A 2-minute short with 6+ sets |
| **7. Tests, documentation, release** | Kit unit tests (poses, determinism), a render test per tier, ARCHITECTURE, guide page, README | M | Suite green locally and in CI |

🟡 = a first version is on the branch (section 13); "done when" not reached yet.

**Suggested order:** 0b → 1 → 2 → 3, then 4 and 5 in parallel, and 6 to grow content. Phases 1 to 3 already give the person a "3D explainer" request that works; 4 makes it fast on good machines.

## 8. Risks

| Risk | Mitigation |
|---|---|
| The AI's choreography is stiff or physically wrong (hands not touching, feet sliding, limbs through furniture) | Contact helpers instead of free coordinates, mechanical checks per frame and the contact-sheet review loop (clayducation lost 4 review rounds before adding contact helpers) |
| Hardware GL gives slightly different pixels between the idle render and the export | Same machine and driver; the export re-renders anyway. Never distribute a 3D render across machines |
| Software render of `high` is slow (~17 min per 10 s) | Automatic tier and the estimate before starting; `standard` without a card |
| Live preview of a 3D page is heavy | Preview scale and `draft` in preview; one page per animation, as today |
| Canvas text needs fonts that load before drawing | The kit awaits `document.fonts` for the app's bundled fonts inside `buildReady` |
| Code borrowed from MIT skills | Keep the notices in the kit's source and in the copied files |
| Imitating a real channel's look | Our own characters and sets by default; the skill copies techniques, not identities |
| GTAO/Bokeh flatten transparency | 3D shots are opaque full-screen clips; for 3D overlays the kit turns post-processing off |

## 9. What this does not cover

- **Blender as an engine:** headless `blender -b -P`, Eevee or Cycles, Python written by the AI. It needs a separate install (~1 GB), has no live preview (it renders previews) and shares no pipeline with HyperFrames. Worth it only if the three.js kit is not enough (decision 4).
- **Generative AI video** (Veo, Sora, Kling) for shots: a different product.
- **Lip-sync with phonemes:** the kit opens and closes the mouth from word times; visemes come later.

## 10. Decisions for you

1. **Where the 3D guidance lives:** a separate `chriscut-3d` skill (recommended: long and specific, it would bloat `chriscut-hyperframes`), or a reference inside `chriscut-hyperframes`.
2. **Beat-sheet approval — decided:** the assistant always shows the beat sheet (time, narration, what we see, camera) and waits for an OK before building, unless the user asks to build directly (or a memory says so). Written into `chriscut-3d` and the prompt's routing line.
3. **Assets:** our own primitives only (recommended to start: one consistent look, offline, no license tracking), or also CC0 packs (Kenney, Quaternius) from Phase 6.
4. **Blender:** decide after Phase 3, by comparing a 3D explainer made with the kit against the reference.

## 11. Sources

- Reference video: the user's upload (1080×1920, 30 fps, 148.7 s). Analysed by contact sheets at 2 fps and full frames at 0.0/0.4/0.8/1.2/1.6 s.
- HyperFrames 0.10.23 (npm), read: `dist/skills/hyperframes/references/types/3d.md`, `path-tracing.md`, `runtimes.md`, `format.md`; `dist/skills/hyperframes-cli/references/preview-render.md` (`--browser-gpu`, the capture summary line); `dist/chunk-*.js` (`browserGpuMode`, hardware GL banned in distributed mode).
- three.js 0.187.0 (npm): `examples/jsm/environments/RoomEnvironment.js`, `postprocessing/GTAOPass.js`, `BokehPass.js`, `SMAAPass.js`.
- Skills and tools (GitHub, December 2026):
  - <https://github.com/artemnovitckii/claude-animation-skills>
  - <https://github.com/jjietay/clayducation>
  - <https://github.com/PHANTOMTONYT/motion-design-skills>
  - <https://github.com/heygen-com/hyperframes>
  - <https://github.com/remotion-dev/skills>
  - <https://github.com/CloudAI-X/threejs-skills>
  - <https://github.com/remi-kailli/blender-procedural-animation-skill>
  - <https://github.com/ahujasid/blender-mcp>
- Papers (search results only): SceneCraft (ICML 2024: scene graph → constraints → bpy, with a vision model criticising renders), 3D-GPT, BlenderLLM, BlenderGym (CVPR 2025).

## 12. Phase 0: prototype (Dec 2026)

Done in a scratch folder with three.js 0.187.0 (the same version as the editor), esbuild and Playwright's Chromium, on 4 CPU cores **without a graphics card**: ANGLE on SwiftShader (Vulkan). The page follows the HyperFrames contract: `data-duration` on the root, `hf-seek` → `renderAt(t)`, a `buildReady` promise with `compileAsync`, and a `quality` variable.

**What was built:**
- **`three.min.js` with the item 2 addons** (940 KB).
- **`toy3d.js`** (~600 lines). It has stage and tiers, clay materials, canvas textures, a character with a 12-joint rig, 3D eyes and brows, a canvas face (8 mouths), hair, mustache, coat and bowtie, 7 actions, a timeline with cross-fades and seeded blinks, 10 props, an instanced shelf, blob shadows and a camera rig (shots, hard cuts with settle, seeded handheld noise, dutch roll, DOF focus on the look-at point).
- **A 10 s scene in 4 shots** timed to an invented narration:
  1. Tug of war over a medicine box at the counter, with a handheld camera and dutch roll.
  2. A punch-in close-up on the customer's face, with the expression changing on a word.
  3. A pull-back as the box flies off in a ballistic arc and the customer falls.
  4. "1 em 127": a hex of 127 people (126 instanced pawns and one rigged hero who cheers), with depth of field and a billboard sign.

**Numbers:**

| Tier | Setup | Draw per frame (6 times across the 4 shots) | Full 10 s at 30 fps |
|---|---|---|---|
| `draft` | 2.8 s | 352–608 ms (avg **466 ms**) | 170 s wall (frame + screenshot) |
| `standard` | 4.1 s | 545–821 ms | — |
| `high` | 9.4 s | 3.0–3.9 s | 1,103 s wall (18.4 min), draw avg **3.57 s** |

**Through the real HyperFrames CLI** (`hyperframes render`, chrome-headless-shell, `--variables '{"quality":…}'`, the whole 10 s):

| Tier | Workers | Rendered in | Summary line |
|---|---|---|---|
| `draft` | 1 | 3 min 12 s | `beginframe capture · software gpu` |
| `draft` | 2 | 2 min 58 s | same |
| `draft` | 4 | 3 min 29 s | same; load average 13 on 4 cores |
| `standard` | 4 | 4 min 49 s | same |

- **The page works unchanged in the CLI:** the same seek protocol, `buildReady`, and the `quality` variable read through `getVariables()`. The summary line prints the GPU mode, which is what section 6.3 (1) parses.
- **`hyperframes lint` reports `missing_timeline_registry`**, because a page with only three.js registers no `window.__timelines`. The render goes on, but the kit's template must register an empty paused timeline so `check` passes.

**Findings:**
- **Environment light is the biggest jump in quality.** `RoomEnvironment` through PMREM costs nothing per frame. With it and blob shadows, `draft` already reads as "clay 3D"; shadow maps, GTAO and depth of field add contact and depth, not the style.
- **Most of `high`'s cost is GTAO and Bokeh in software.** Shadow maps alone (`standard`) cost +45%. On a graphics card these passes take milliseconds (to be confirmed in Phase 0b).
- **Instancing makes crowds cheap.** 127 people in one shot cost about the same as the pharmacy shot.
- **Characters from primitives are enough for the reference's style.** No modelling, no skinning; a rigid rig plus a face texture carries the expressions.
- **What needs work:** contact (the box sits between the hands' average point, with no IK), poses that read in profile, more actions and sets, and a font loaded before the canvas texts are drawn (the prototype used the system font).

## 13. Phases 1 to 3: first version (Dec 2026)

What is on the branch, and what each phase still lacks.

**Phase 1 (addons).** `THREE_ADDONS` adds `RoomEnvironment`, `GTAOPass`, `BokehPass`, `SMAAPass`, `FXAAPass`, `SimplexNoise` and, as namespaces, `BufferGeometryUtils` and `SkeletonUtils` (three.min.js 817 → 940 KB). `libs.md` lists them, with the environment-light recipe and the tier rule. Missing: a render test that runs GTAO + Bokeh (today the test only checks they load).

**Phase 2 (kit).** `toy3d` is the fifth bundled library (`assets/animation-libs-src/toy3d.js` → `assets/animation-libs/toy3d.min.js`, 41 KB, version from its header, MIT). `add_animation_libs(["toy3d"])` copies `three` with it. Beyond the prototype it has:
- `TOY.film(spec)`: the whole animation from `beats.json` (sets, cast, props, labels, camera per beat); registers `buildReady.toy3d`, extends the registered timeline, waits for the font, compiles, answers `hf-seek`; unknown names fail with the beat's id;
- sets `pharmacy`, `room`, `studio`, `crowd` with named anchors and an open side the camera never leaves;
- `TOY.shot(words)`: size by how much fits across the frame (so 9:16 and 16:9 both frame right), group shots widen to keep everyone in, angles, seven moves, shake, dutch, punch;
- two-bone IK (`reach`): hands on a held prop, one or two holders; thrown props with gravity and a landing;
- labels that pop, face the camera, shrink to 70 % of the frame and stay inside the safe area;
- 12 actions, 10 expressions, mouths following the narration's words (`talk`).

Missing for "done": ~30 props (has 14), ~16 actions (has 12), live-preview scaling, a unit test of poses.

**Phase 3 (skill).** `chriscut-3d` (SKILL.md + `beats.md`, `kit.md`, `review.md`): narration → beat sheet for approval → `beats.json` → `TOY.film` → snapshots per beat → `add_hyperframes`. The prompt routes "3D scene with characters" there. Missing: the 30 s end-to-end run with a real assistant, and a `style.md` with more looks.

**Demo.** A 10 s, five-beat pharmacy sketch written only as `beats.json` (no scene code) rendered through the HyperFrames CLI in draft: 3 min 3 s for 300 frames on software GPU, 2 workers; stills in draft ~0.35–0.53 s per frame.

**Tests.** `animation-libs.test.ts`: five libraries, toy3d's version from its header, toy3d brings three, the new addons load, `TOY.film` draws four beats (two sets, IK, flight, labels) with four different frames and the same pixels for the same time twice, an unknown set fails with the beat id. Skill lists updated in `agent-skills`, `chat` and `agents` tests.

**Everyday sets (toy3d 0.2.0).** Twenty sets of daily life, chosen to cover generic explainers (home, work and services, shops and the city, transport, and two abstract ones), built only from primitives and canvas textures (no files) and sized for the kit's characters (seat 0.3 m, table 0.58 m, counter 0.86 m). About 60 reusable props come with them (furniture, screens with `draw`, vehicles, trees, street furniture, a house with optional solar panels). Each set takes `time` (`day`, `dusk`, `night`): the stage's lights follow a per-set mood, exteriors get a sky dome, and lamps, windows and street lights glow with a few point lights at night. Anchors marked `sit` seat a character by themselves (the new `sit` action: lap, talk, type, wheel). The skill's references list every set, option and anchor; `test/animation-libs.test.ts` builds each documented set by day and night, checks its anchors and draws one film through all of them. Custom sets and variations are documented in `references/kit.md` (`TOY.sets.myPlace = (o) => …` in the page, before `film`).

**Sets and people of the assistant's own (toy3d 0.3.0).** The kit's sets and characters are examples, not limits: the assistant builds what a story needs with the same blocks the kit uses. `TOY.build` exposes them (rounded box, cylinder, sphere, `put`, canvas pictures and text, glass, speckled ground, the room shell, street, sky dome, night lights, sliding landscapes, `set()` to finish a set with its mood), `TOY.palette` the house colours and `TOY.size` the measures made for the characters. Characters gained `build`, `beard`, `skirt`, `hat` and three hair styles, ready-made people (`TOY.characters`) and a `type` in the cast; anything else is attached to a joint. `TOY.lint` states what would not look like the kit (non-clay materials, metal, mirror finishes, picture files as textures, too many meshes, triangles or lights, missing anchors) and `film()` prints it as `toy3d style:` warnings for every set and character that is not the kit's own. The rules and three worked recipes (a new set with its own prop, a new character, a variation of a kit set) are in the skill's `references/style.md`; `test/animation-libs.test.ts` runs the recipes exactly as written and checks they pass the style check.
