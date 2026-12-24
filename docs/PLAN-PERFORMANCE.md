# Performance: diagnosis and plan

What is slow when a person edits and renders, measured on real scenarios, and what to change,
in order. The render in pieces (2.1, step 1) is done and measured below; everything else is
still the measurement and the plan.

- **Where it was measured:** Linux, 4 cores, 15 GB of memory, no graphics card; ffmpeg 6.1 (the
  CI's) and, for the memory findings, also ffmpeg 7.0 (the generation the installers ship).
  Absolute times on a person's Mac or PC differ; the ratios and the way things grow do not.
- **What could not be measured here:** anything on a graphics card (hardware encoders and
  decoders, the preview's real GPU cost) and the local models (SigLIP, OCR, Whisper, YOLOX are
  never downloaded here). Those parts are read from the code and say so.
- **How to measure again:** `scripts/perf/` (by hand, never in `npm test`):

  ```
  npx tsx scripts/perf/make-media.mts        # once: the media
  npx tsx scripts/perf/scenarios.mts         # the projects (again to reset them)
  npx tsx scripts/perf/render-bench.mts b-cuts-150
  npx tsx scripts/perf/proxy-bench.mts
  npx tsx scripts/perf/ui-bench.mts e-ui-long [--cpu 4] [--profile]
  npx tsx scripts/perf/server-bench.mts
  npx tsx scripts/perf/parallel-bench.mts b-cuts-150 --at-once 1,2,3
  npx tsx scripts/perf/render-run.mts b-cuts-150 [--whole] [--balanced]   # the render as the app runs it: time, memory, pieces
  npx tsx scripts/perf/pieces-check.mts b-cuts-150 --seconds 1.3 --at-once 2   # in pieces against one run: frames, times, sound
  ```

## 1. The scenarios

Media (`make-media.mts`): a camera's 1080p30 H.264 (2 min), a 1080p60 screen recording, a camera's
4K30 H.264, a phone's 4K30 HEVC 10-bit HLG (HDR), a 12 MP photo, music. Projects (`scenarios.mts`):

| Scenario | What it stands for |
|---|---|
| `a-*` | one clip, no effects: the floor for each kind of source |
| `b-cuts-010 … 300` | the same 60 s of picture in 10 to 300 jump cuts (cuts by text, silence removal) |
| `b-4k264-cuts-050`, `b-hdr-cuts-050` | 50 cuts of 4K footage |
| `c-*` | one effect each: vertical cover, blurred backdrop, zoom keyframes, reframe pan, 300 captions, picture-in-picture + photo + music, 20 dissolves |
| `d-full-edit`, `d-full-edit-1080` | a whole vertical edit: 100 cuts, 8 b-rolls with backdrop, a photo, music, 150 captions |
| `e-ui-small`, `e-ui-long` | for the interface: 11 clips / 20 captions, and 10 minutes with 363 clips / 800 captions |

## 2. What was found, most serious first

### 2.1 Render: memory grows with every clip, until the system stops it

The plan gives every clip its own ffmpeg input, decoder and filter chain, and ffmpeg opens them
all at the start (each `overlay` needs a first frame of its picture). Final render, 1080p,
x264 medium CRF 17:

| Timeline (60 s of picture) | Time | Memory, ffmpeg 6.1 | Memory, ffmpeg 7.0 |
|---|---|---|---|
| 1 clip | 49 s | 0.6 GB | 0.6 GB |
| 10 cuts | 52 s | 1.3 GB | |
| 50 cuts | 63 s | 4.2 GB | 7.6 GB |
| 150 cuts | 87 s | 11.1 GB | stopped at > 13 GB (already with 100 cuts) |
| 300 cuts | stopped at > 14 GB | | stopped at > 13 GB |
| 50 cuts of 4K H.264 (30 s) | 32 s | 8.4 GB | |
| 10 cuts of 4K HDR (6 s) | 17 s | 7.6 GB | 9.6 GB |
| 20 cuts of 4K HDR | stopped at > 13.5 GB | | |
| `d-full-edit-1080` (118 inputs) | 77 s | 9.2 GB | |
| `d-full-edit` (4K HDR, 118 inputs) | stopped after 6 s | | |

About 75 MB per 1080p cut on ffmpeg 6.1, about 150 MB on ffmpeg 7.0, and 0.75 to 1 GB per cut of
4K HDR phone footage. On a 16 GB computer an edit of 4K HDR phone footage with some twenty cuts
runs out of memory (it swaps heavily, or the system stops it); before that point the computer
already swaps, which is the likeliest reason a render "feels slow" on real projects. A machine with more cores makes it worse (each decoder keeps one frame
per thread). Time grows too: about 0.25 s per cut.

What was tried:

- `-threads 1` on every decoder: half the memory (6.2 GB at 150 cuts) but 45% slower. Not a fix.
- **Rendering in pieces** (`range`, which the plan already has): six 10 s pieces of the 150-cut
  timeline take 90 s in all and 2.3 GB at most. Same time, bounded memory. The sound alone, in
  one pass for the whole timeline, takes 10 s and 0.36 GB.
- **Pieces side by side** (`parallel-bench.mts`, six pieces of the 150-cut timeline, on 4 cores):
  one at a time 92 s, two at once 71 s, three at once 67 s (2.3, 4.7 and 7.0 GB held at once).
  With the encoder taken away (what a graphics card leaves on the processor): 35 s, 24 s, 23 s.
  The gain stops at the number of cores (4 here); a plain one-clip timeline gains nothing with
  x264 (52 s against 49 s), which already uses every core. Memory is multiplied by the pieces
  running, so how many run at once follows the machine's memory and cores.
- **One decoder per source for a run of cuts** (a prototype graph: `select` of the kept ranges +
  `setpts`, picture only): 150 cuts in 56 s with 0.66 GB, 300 cuts in 54 s with 0.66 GB. Flat
  memory, and close to the time of a single clip (49 s).

Plan:

1. **Done** (below). First, so that no render fails: render the picture in pieces of at most N
   inputs (by the memory of the machine), joined by stream copy, the sound in one pass. Pieces
   are independent, so on a machine with many cores several run side by side.
2. Then, for the common case (many cuts of one file on one track, with the same look): one input
   per run of cuts, picked with `select`/`trim` and packed with `setpts`. `preview.test.ts` and
   the frame-exact tests (`SEEK_LEAD`, `videoTiming`) are the gate.

#### Step 1 as built: the render in pieces

`src/render/pieces.ts` and `renderPieces` in `src/render/render.ts` (how it works: "In pieces"
under Render in `docs/ARCHITECTURE.md`). The same machine, ffmpeg 6.1, x264, `render-run.mts`:

| Timeline | One run (before) | In pieces | Pieces, at once |
|---|---|---|---|
| 150 cuts | 87 s, 11.1 GB | 73 s, 4.8 GB | 6, two |
| 300 cuts | stopped at > 14 GB | 96 s, 5.4 GB | 10, two |
| 50 cuts of 4K HDR | stopped at > 13.5 GB (already with 20) | 73 s, 5.0 GB | 17, two |
| 50 cuts of 4K H.264 (30 s) | 32 s, 8.4 GB | 27 s, 6.1 GB | 4, two |
| `d-full-edit` (4K HDR, 118 inputs) | stopped after 6 s | 152 s, 5.8 GB | 34, two |
| `d-full-edit-1080` (118 inputs) | 77 s, 9.2 GB | 63 s, 4.1 GB | 6, two |
| 150 cuts, "balanced" | | 125 s, 2.8 GB | 5, one |
| 1 clip of 1080p (60 s) | 49 s, 0.6 GB | 50 s, 0.7 GB | 2, one |
| picture in picture, logo and music | 40 s | 36 s, 1.4 GB | 3, two |
| vertical with a blurred backdrop | 27.5 s | 24 s, 1.4 GB | 3, two |

- **How many at once is decided while it runs**, not fixed: the pieces running fit half the
  computer's memory, the first ones start by the cores (one for every four) and one more starts
  while the processor shows room (the cores every program keeps busy, read each second). On these
  4 cores that settles at two; a piece of x264 already uses about two cores, so a third finds no
  room. "Balanced" keeps to half the cores: one piece at a time here, with the least memory.
- A simple timeline gains little or nothing (x264 alone fills the processor) and pays one join.
- **The same film.** `pieces-check.mts` renders a scenario in one run and in pieces and compares
  them: the same streams, every frame at the same time and the same picture (no frame under 39 dB
  against the other encode, 99 for ProRes), the sound sample for sample. Passed on cuts, dissolves,
  zoom keyframes, a panned reframe, a backdrop, 300 subtitles, animated captions, HDR, a draft,
  ranges that start and end between frames, and HEVC, ProRes and WebM. The whole test suite also
  passed once with every render forced into pieces of 0.7 s (preview against render included).
- **What it took besides the pieces:** every frame now depends on its own time alone. A clip that
  starts between two frames used to be drawn from the frame before; a subtitle limit exactly on a
  frame fell on either side; a "hold" keyframe exactly on a frame could jump a frame late. Those
  were a frame's difference inside one render too, and they are what made a piece differ from the
  same part of a whole render ("Render" in `docs/ARCHITECTURE.md`).
- **Not measured here:** more than 4 cores (where three or more pieces at once pay) and graphics
  card encoders (two pieces at once at most where the card limits its sessions; a card that
  refuses takes them one at a time, then the processor does them).
- Pieces live in the render's temporary folder until the join: about the size of the output, once more.
- `CHRISCUT_RENDER_PIECES=off` renders in one run, to compare.

### 2.2 HDR phone footage: the tone map runs at the source's size

`toneMapFilters` works in 32-bit float RGB. The proxy, the render, auto reframe and "Remove
background" all run it on every 4K frame and only then make the picture small.

| Job (60 s of 4K HLG unless said) | As shipped | Scaled first, then tone mapped |
|---|---|---|
| Proxy (720p) | 95.5 s (0.63× real time; decoding alone is 14.7 s) | 30.7 s |
| Final render to 1080p, 30 s | 57.9 s | 39.2 s |
| Memory per cut in a render | 0.75 GB | 0.53 GB |
| Auto reframe's frames, 20 s | 44.4 s | 7.1 s (0.5 s read from the proxy) |

An hour of phone footage takes about an hour and a half of proxy on this machine; SDR sources
make their proxy at 5 to 6× real time. Plan: in `proxyArgs`, `buildVideoChain`,
`backdropChain`, `colourFilters` (reframe) and the cutout reader, put `fps` and the scale before
the tone map (or give the size to the first `zscale`); bump `TONE_MAP_VERSION` (the pixels shift
slightly, proxies are made again); auto reframe and cutout read the proxy when it exists.

### 2.3 A photo is decoded and scaled again for every frame

An image clip is `-loop 1 -i photo`, then `scale … lanczos` in its chain: the file is decoded and
scaled for each output frame. A 12 MP photo shown small for 30 s costs **30.4 s** of render by
itself, on one thread (`c-pip-logo-music` takes 36.7 s with no encoder at all); scaled once and
repeated (`loop` filter) the same picture costs **0.14 s**. A full-frame 12 MP photo costs 2 s
per second shown. Plan: for an image without animated geometry, one decoded frame, scaled
once, then `loop`; with animated geometry, decode once and loop before the per-frame part.

### 2.4 The timeline: every mouse move rebuilds everything

While a clip is dragged, each `pointermove` runs `snapPoints`, clones the whole project
(`moveClip`), `syncLinked`, and `store.transient`, whose subscriber rebuilds the engine's
timeline, **every node of the timeline** (`timeline.render()` → `replaceChildren`), the inspector
and the header. A click on a clip (`select`) does the same full render.

| Gesture | 11 clips, 20 captions | 363 clips, 800 captions | the same, processor 4× slower |
|---|---|---|---|
| One mouse move while dragging a clip (script) | 6.7 ms | **70 ms** (p95 100) | 330 ms |
| Frames while dragging (p95) | 33 ms | 117 ms | 600 ms |
| Trim, move to another track, drag a caption | 6 ms | 67 ms | |
| Click to select a clip | 7 ms | 72 ms (p95 125) | 337 ms |
| Split / undo / redo, until painted | 85–130 ms | 240–320 ms | 960–1270 ms |
| Add a clip, until painted | 37 ms | 212 ms | 890 ms |
| Scrub the playhead (per move) | 0.2 ms | 0.1 ms | |

On the long project every move of a drag is a long task: the drag runs at 8 to 10 frames a
second. Where the 70 ms go (CPU profile of 60 moves, unminified build):

- `updateZoomBar`: 32 ms per move. It reads `clientWidth` right after the DOM was replaced, so
  the browser lays out the whole new timeline at once, inside the handler.
- `waveformElement`: 10 ms (every clip's waveform path is built again).
- `replaceChildren` and node building (`trackLanes`, `soundOverlay`, `iconButton`…): about 15 ms.
- `hasLinkedCaptions` (all captions, once per clip), the project clones, `stableJson`: a few ms.
- The preview is drawn again on every move even when its picture did not change
  (`compositor.configure` forgets what is shown). In headless Chrome this is 41 ms per move of
  `texImage2D`; on a real graphics card it is far less, but it is still work for nothing.

Playback on the long project also loses frames that the small one does not (22 frames over
33 ms in 6 s; 12 frames a second with the processor 4× slower): the playhead moves with `left`
inside a layout of 8,000 nodes, and `setTime` reads the scroll's size each frame.

Plan, smallest first:

1. In a drag, never read layout after writing: the zoom bar is updated from numbers the timeline
   already has (or in the next animation frame). `snapPoints` once at pointer down. The inspector
   and the header are not drawn during a `transient`. The preview is not redrawn when the frame
   under the playhead did not change.
2. A drag moves only what moves: the dragged clip's `left`/`width` (and its linked captions),
   the rest of the DOM untouched; a selection only switches classes.
3. Keep waveform paths by `(asset, in, out, width, height, volume)`; build only the clips and
   ruler ticks in view (plus a margin); the playhead with `transform`.
4. `moveClip`/`trimStart`/`trimEnd` copy the clip they change, not the project.

### 2.5 The graphics card: used for encoding H.264, and nothing else

Read from the code (no card here to measure):

- **Used:** the H.264 encoder of the proxy, the final render and the export (`core/gpu.ts`:
  VideoToolbox on the Mac; NVENC, then Quick Sync, then AMF on Windows, each proven with a real
  one-frame encode, with a fall back to x264: this part is sound). ONNX on CoreML / DirectML for
  auto reframe, faces and "Remove background". Metal for Whisper on the Mac.
- **Not used:** decoding (no `-hwaccel` anywhere: 4K HEVC 10-bit is decoded on the processor,
  14.7 s per minute here), every filter (scale, overlay, tone map, blur run on the processor, on
  one filter thread per chain), H.265 and ProRes output (always `libx265` / `prores_ks`), the
  footage search, OCR and meaning models (`executionProviders: ["cpu"]`, one frame at a time, on
  the server's own thread), Whisper on Windows.

What that means, from the renders with the encoder taken away (`--null`), 30 s of timeline:

| Timeline | Whole render (x264) | Decoding + filters only |
|---|---|---|
| One 1080p clip | 24 s | 3–4 s |
| Vertical with blurred backdrop | 27 s | 19 s |
| Zoom keyframes | 45 s | 33 s |
| Picture-in-picture + photo + music | 39 s | 37 s |
| One 4K HDR clip | 58 s | 50 s |

With a plain clip the encoder is 86% of the time, so a hardware encoder makes the render several
times faster. With a photo, an animated zoom, a backdrop or HDR, what is left on the processor is
slower than real time on this machine and the card changes almost nothing. So the answer to
"does it explore the GPU": the detection is right, but most of a real edit's render is not the
part the GPU gets.

Plan: fix 2.2 and 2.3 first (they are the processor cost a card cannot hide); then hardware
decoding for proxies and renders (`-hwaccel videotoolbox` / `d3d11va`, proven like the encoders,
with the software fall back); `hevc_videotoolbox` / `hevc_nvenc` / `hevc_qsv` / `hevc_amf` for
H.265; later the scale on the card for proxies of SDR sources.

### 2.6 The encoder's default: x264 medium, CRF 17

The same 60 s render: medium 48.9 s (128 MB), fast 41.2 s (130 MB), veryfast 20.7 s (120 MB).
At CRF 17 the file is as good as the same either way; on a computer without a usable card,
"veryfast" is 2.4× faster. Plan: a "faster export" choice in the export dialog (or the default
for the processor), keeping medium for who wants the smallest file.

### 2.7 Smaller ones

- **Animated zoom** (`animatedGeometry`: a canvas up to 3× the frame, then `perspective`): 33 s
  of filters per 30 s. A zoom without rotation could use the same crop-and-scale path as
  `coveringPan`.
- **Blurred backdrop:** 19 s of filters per 30 s (`gblur` at full size). Blurring a picture a
  quarter of the size and scaling it up looks the same.
- **Footage and OCR indexes read the original until the proxy exists:** 13.9 s per 2 minutes of
  1080p against 1.6 s from the proxy. They should wait for the proxy.
- **Shot changes** decode every frame of the proxy (2.5 s per 2 minutes): cheap already.
- **Local models run on the server's thread**, which in the desktop app is the main process, one
  frame at a time, on the processor: a worker process, larger batches and the card's providers
  are worth measuring on a real machine (not measured here).

## 3. What is fine

- Saving: 5 ms (small) and 18 ms (363 clips, 117 kB) per `PUT /api/project`, an edit or the
  playhead alone. The server is not what makes editing slow.
- Opening a project: under half a second until editable.
- Importing: 12 files are in the library in 0.6 s; their proxies (12 minutes of 1080p60) are
  done in 114 s, two at a time.
- Waveforms: 0.2 to 0.5 s cold, 2 ms warm.
- Captions burned with ASS (300 items), the reframe pan path and plain vertical cover cost
  nothing to speak of.
- Scrubbing: the handler is under 1 ms; the picture settles in 30–45 ms on proxies.

## 4. Order of work

| # | Change | Why first | Size |
|---|---|---|---|
| 1 | A photo decoded and scaled once (2.3) | minutes saved on any edit with a photo or logo; small change | small |
| 2 | Tone map after scaling; reframe and cutout read the proxy (2.2) | 3× on HDR proxies, the daily wait of phone footage | small, needs `TONE_MAP_VERSION` |
| 3 | The drag's fast path: no layout read, no inspector, no preview redraw, snap points once (2.4, step 1) | removes about half of each move | small |
| 4 | **Done.** Render in pieces with bounded memory, several at once (2.1, step 1) | renders that fail or swap today finish | medium |
| 5 | Drag and selection touch only what changed; waveform cache; only what is in view (2.4, steps 2–4) | the timeline stays light at any size | medium |
| 6 | One decoder per run of cuts (2.1, step 2) | 1.6× to 2× on cut-heavy edits, flat memory | large (frame-exact tests) |
| 7 | Hardware decoding, hardware H.265, a faster-export choice (2.5, 2.6) | needs real machines to measure | medium |

Each step is measured again with `scripts/perf/` before and after, best of a few runs, on the
same machine.
