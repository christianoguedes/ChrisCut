# Semantic search in the footage: analysis and plan

> **Status: built** (visual log, footage index and search, the import journey; see `docs/PLAN-BUILD.md` for what was delivered and `docs/ARCHITECTURE.md` for how it works). This document is the research and the journey it started from; where the two differ, the code and the architecture notes are right. The model is **SigLIP 2** (Google, Apache 2.0, multilingual: Portuguese queries work without translation). The moment dots on the ruler were set aside.
> Research done in December 2026.

## 1. Summary

A CLIP-like model turns images and texts into vectors in the same space. Search = encode the query, compare with the vectors of frames sampled from the footage (cosine), merge neighbouring hits into ranges. No labels, no training.

ChrisCut already has most of the plumbing: `onnxruntime-node` with DirectML/Core ML (`src/core/cutout.ts`), proxies with a keyframe every 10 frames (`src/core/proxy.ts`), `.chris-cache`, on-demand model download (whisper), transcripts, and the `editor` MCP tools. Missing: the model, an index and the UI.

## 2. Models and licenses

| Piece | Choice | License | Notes |
|---|---|---|---|
| Image + text | **SigLIP 2 base** (patch16, 224/256) — first to test | Apache 2.0 | Multilingual; sigmoid scores allow a "not found" threshold. ONNX: `onnx-community/siglip2-base-patch16-256-ONNX`. |
| Alternative | Perception Encoder PE-Core B16 (Meta) | Apache 2.0 | Strong; compare with SigLIP 2 on our footage. |
| Lighter fallback | OpenAI CLIP ViT-B/32 | MIT | English only (the assistant could translate). |
| Video (actions, motion) — optional, later | Qwen3-VL-Embedding-2B | Apache 2.0 | ~2B params: GPU-class machines only. |
| Speech meaning | gte-multilingual-base int8 (multilingual-e5-small and BGE-M3 were measured and set aside) | Apache-2.0 | On the transcripts we already cache. Built: `docs/PLAN-MEANING-SEARCH.md` (model chosen: gte-multilingual-base int8). |
| Sounds | LAION CLAP (htsat-fused) | Apache 2.0 | Check the license of any other variant. |
| **Not usable** | MobileCLIP / MobileCLIP2 (Apple, research only); jina-clip-v2 and nomic-embed-vision (CC BY-NC) | — | Not in a product. |
| Faces | — | — | Avoid for now: the good face models (InsightFace) are non-commercial, and faces are sensitive personal data (LGPD/GDPR). |

Runtime: `onnxruntime-node` (already shipped); tokenizer and preprocessing via `@huggingface/transformers` (Apache 2.0) or hand-written (resize + normalize is trivial; the Gemma tokenizer is not).

Weight (estimates, to be measured in the first test): SigLIP 2 base ~200–400 MB quantized, ~0.5–1 GB RAM while indexing, ~15–40 ms per frame on Apple Silicon, ~40–100 ms on a mid-range Windows CPU. Index on disk: ~3–6 MB per hour of footage. Query: < 100 ms. The model is downloaded in Settings (like the whisper model), never in the installer.

## 3. User journey (scenarios under discussion)

1. **Index on import.** A setting "index new media automatically" (see section 4). The vectors are not handed to the language model as numbers (they mean nothing to it): the assistant reaches them through tools — `search_footage(query, scope)`, `find_similar(asset, time)`, `list_moments(asset)` — and through text derived from them (moment labels).
2. **Auto edit.** Moved to its own plan: `docs/PLAN-AUTO-EDIT.md` (green button on the timeline, request and option chips in the chat, prepares transcripts and visual logs, uses every editor feature). Visual search adds the b-roll and the choice of the best shot.
3. **Key moments** (decided: dots on the clips, not on the ruler; see below). First idea was marks on the ruler (like Premiere markers): a mark over the ruler, tooltip with a short text. Moments belong to the **media file** (source time) and are shown on the timeline mapped through the clips (only where that part of the file is in the edit). Detected from shot changes, embedding jumps, topic changes in the transcript and sound events. They live in the cache (derived data); the person can promote one to a real marker (that would be a schema change: `DOC_VERSION`).
   - The short text needs words: zero-shot labels from a fixed vocabulary (local, cheap), the transcript at that instant, or a caption of the keyframe (local captioner such as Florence-2 / SmolVLM2, or Claude vision on a few dozen thumbnails).
   - **Decided: a dot of their own colour on the clip** (not a diamond: that is the keyframe), placed at file time inside the clip's in/out range. Moving, trimming, speeding up or duplicating a clip moves its dots for free; a moment cut out of the edit simply disappears; two clips from the same moment both show it. The ruler stays for the person's own markers and for search hits.
   - **Colour: green** (`#4cc38a`, round, with a dark ring), drawn a little above the clip's bottom edge, where the yellow keyframe diamonds sit (`.tl-kf`).
   - **How many show (density by zoom).** Each moment has an importance (0–1) from the visual log: key moment, size of the shot change, topic change. Each one gets an *entry zoom* once per file: the zoom (px/s) at which it is at least **28 px** from every more important moment. Below that zoom it is hidden. A clip also hides dots less than **8 px** from its ends (trim handles) and shows at most one dot per **56 px** of clip on average. Zooming in only adds dots, zooming out removes the least important first; the full list stays in the inspector and the chat. With the 16 moments of the skate test: 5 at 2.6 px/s (whole 2-minute clip in 315 px), 9 at 5.5 px/s, 12 at 11 px/s, 15 at 21 px/s. Board 7 of the canvas shows it.
4. **Search in the timeline.** Results are in file time; each one is mapped through every clip that uses that part of the file (timeline time = clip start + (file time − in-point), with speed), so one file moment can give several timeline hits and a moment cut out of the edit goes to "in the media, unused parts" (opens the media window). The list shows the timeline time first and the file time after it. A search field; one hit → the playhead jumps there; several → a dropdown (thumbnail + time), ↑/↓ and Enter, "next hit" shortcut. Searches only the source ranges used by the clips, plus the subtitles. Shortcut in `web/src/main.ts` and `web/src/ui/shortcuts.ts`.
5. **Search in media not on the timeline.** A window (same floating pattern as the Text screen, `textWin`) with a source player, the assistant docked (`dock(host, { context: "media" })`) and the search. Results as a relevance heat strip over the scrubber; In/Out (I/O) and "insert into timeline".

**Where auto edit lives:** a green "Auto edição" button with a wand on the timeline toolbar; it opens the chat with the auto edit card. See `docs/PLAN-AUTO-EDIT.md`.

Extra ideas: "find similar" from a frame (right click); grouping takes of the same scene; duplicate import warning; index the Recursos folder once for every project; hybrid ranking (image + speech + sound); Claude vision re-checks the top hits only.

### 3.1 Visual log (text summary of what is seen)

Not the transcript: a list of scenes with times and what is on screen, plus a short summary, which the assistant reads like a transcript (`read_visual_log(asset)`), and which feeds the ruler marks and the text part of the search.

1. **Scenes**: shot changes (ffmpeg `scene`) + jumps between consecutive SigLIP embeddings; one to three keyframes per scene.
2. **Tags** (always, local, free): SigLIP zero-shot against a fixed vocabulary (shot size, indoor/outdoor, place, person speaking, text on screen, logo, drone…).
3. **Description** of each scene, two engines (like transcription):
   - **Claude** (default when signed in): keyframes in contact sheets (a grid of ~9 frames with the time burned in) → few images per hour; best quality, any language, and it can use the transcript as context. Frames leave the machine: explicit, like ElevenLabs.
   - **Local** (offline): a small captioner (Florence-2, MIT; SmolVLM2, Apache 2.0); English output, slower, simpler sentences.
4. **Summary**: Claude joins scenes + tags + transcript into chapters and key moments.

Cached per file (`.chris-cache`, keyed by content): `scenes[] {start, end, tags, caption, keyframe}` + the summary.

## 4. Indexing policy

Recommendation: **automatic by default once the model is downloaded**, as a low-priority background job, with a setting to turn it off.

- Read the **proxy**, not the original: it is 720p and has a keyframe every 10 frames, so `-skip_frame nokey` decodes ~3 frames per second of footage almost for free. Index after the proxy job ends.
- Two passes: a quick one (one frame per shot + every ~2 s) right after import; a denser one only where needed (on a search, or when idle).
- One job at a time, paused while playing or rendering, and on battery (Electron `powerMonitor`); cancellable; progress via `stateBadge`.
- Keyed by the file, not by the project: see section 7 (today's caches use `fileKeyOf` = path + size + mtime, inside each project's `.chris-cache`, so a moved or shared file would be indexed again). A model change re-indexes.

**Visual log (Claude) — recommended: on demand, not on import.** Unlike the local index it costs tokens (~100k input per hour of footage), sends frames out of the machine and needs a sign-in, and many imported files are never used. What runs on import is the local part only (cuts, embeddings, zero-shot tags), so marks on the ruler appear at once with tags; Claude's descriptions fill in later. Triggers:
1. The assistant needs it (`read_visual_log` on a file without one): made there, with progress in the chat.
2. The person asks (button on the media item, or the media window).
3. Auto edit: for the files it will use.
4. Setting "describe media automatically": **default "media in the timeline"** (decided with the user); other options "only when I or the assistant ask" / "everything I import".
The first time frames would be sent, ask once (like ElevenLabs). Cached by content: never made twice.

## 5. Architecture sketch

- `src/core/visual-index.ts` (Node): frame sampling with ffmpeg, ONNX encoder (same providers as `cutout.ts`), cache in `.chris-cache/<index>` (a new `FolderKind` with its four names).
- `src/core/semantic-search.ts` (pure, runs in the browser): cosine, merging hits into ranges, hybrid ranking, moments.
- `src/server/visual-search.ts`: jobs, snapshot state, routes (pattern of `voice.ts`, `cutout.ts`, `speech.ts`).
- MCP tools in `src/server/chat.ts` and a section in the relevant `chriscut-*` skill.
- Tests: a fake encoder and a fake model server (as with whisper and deep-filter); never download the real model in tests.

## 6. First experiment (SigLIP 2)

1. Export / fetch the ONNX (vision and text towers), fp32 and int8.
2. Benchmark on a Mac M-series and a Windows laptop: ms per frame (CPU, Core ML, DirectML), RAM, time to index 1 h of proxy.
3. Quality on real footage (UFCAT videos): 20–30 queries in Portuguese and English, precision of the top 5; compare with PE-Core B16 and CLIP B/32.
4. Decide the score threshold for "not found" and the sampling rate.

### 6.1 Results so far (December 2026, Linux container, 4 x86 cores; Mac and Windows still to measure)

Model built from Google's own checkpoint (`storage.googleapis.com/big_vision/siglip2/siglip2_b16_256.npz` + `gemma_tokenizer.model`) with transformers' SigLIP converter, exported to ONNX (vision and text towers, L2-normalised outputs). 375 M params: vision 93 M, text 282 M (the 256k Gemma vocabulary). Text preprocessing: lowercase, SentencePiece, EOS (id 1), pad with 0 to 64. Image: resize to 256×256 (squash, bilinear), scale to [-1, 1].

Test footage: a 2:01 1080p skate video (fast cuts, no speech), proxy made like ChrisCut's (720p, keyframe every 10 frames). 11 queries with a hand-made ground truth, each in Portuguese and English, plus 2 that are not in the video.

| | Size (vision + text) | ms/frame | hit@1 PT / EN | hit@3 PT / EN |
|---|---|---|---|---|
| fp32 | 372 + 1130 MB | 110–140 (Python and onnxruntime-node 1.31.1) | 73% / 82% | 91% / 82% |
| **fp16** | **186 + 565 MB** | 128–153 (no native fp16 on this CPU) | **same as fp32** | **same** |
| int8 dynamic (any setting) | 99–102 MB vision | 38–45 | 55–64% / 64–73% | 73% / 73% |

- **Quantization:** fp16 is lossless; int8 hurts the ViT badly (cosine to fp32 0.77–0.95). Ship fp16 (~750 MB download, like the whisper model); int8 text alone also hurts Portuguese.
- **Sampling:** keyframes of the proxy decode in 3.8 s for 2 min (~3.2 frames/s). 1 frame/s gives the same hits as 3.2; 0.4 frames/s loses a little. → sample ~1 frame/s (plus one per shot).
- **Portuguese works** without translation (a little below English).
- **Weak spots:** global colour/style ("red tinted picture") and small objects ("blue car") fail; "not found" cannot be told by a fixed threshold (absent queries score 0.07–0.08, some true hits 0.08–0.09). → show ranked results, let the assistant verify the top ones with vision.
- **Shots:** embedding jumps find "topic" changes but miss cuts between similar shots (18 vs ffmpeg's 32 at `scene>0.3`); use ffmpeg for cuts, embeddings for grouping. Zero-shot tags per shot are coarse but right (logo, close, sunset, people sitting).
- **Visual log by Claude:** 2 contact sheets (36 frames each, time burned in, ~1.9k tokens each) were enough to write an accurate scene list with key moments for the 2-minute video.

## 7. The import journey: what dragging media feels like, and what is missing

Study of the day-to-day experience (Dec 2026). No code yet; this section is the list of rules and gaps to settle before building.

### 7.1 What happens today when a file is dragged in

- **Drag from the file manager:** the bytes are **copied** to `<project>/media/` (`POST /api/upload`), in the desktop app too. The "＋" dialog only registers the path. A 10 GB card dump dragged in is copied first: time and double the disk.
- **Proxy:** starts at once, for every video, at normal priority and with all the cores (only animation renders use the "balanced" mode).
- **One job queue with 2 slots** (`JobQueue(2)`) shared by proxies, transcription, voice, speech, cutout, render and export.
- **Nothing looks at battery or heat**; there is no pause when the laptop is unplugged.
- **Caches live inside each project** (`.chris-cache`), keyed by path + size + mtime. No screen shows their size or cleans them.
- The clip is usable before its proxy is ready, and the media item shows a small "proxy" mark.

### 7.2 What the index adds (measured on 4 x86 cores, CPU only; Mac and Windows GPUs still to measure)

| | Measured |
|---|---|
| Model download | 751 MB (vision 186 + text 565), once |
| Indexing, 1 frame/s | 113 ms/frame with 4 threads, 206 with 2, 417 with 1 → 1 h of footage ≈ 7 / 12 / 25 min |
| RAM while indexing (vision tower) | ≈ 0.6 GB |
| RAM while searching (text tower) | ≈ 1.2 GB; both loaded ≈ 1.8 GB |
| First search of a session | 1.5 s to load the text tower from a warm disk, 16 s from a cold one; then ≈ 50 ms per query |
| Index size | ≈ 5.5 MB per hour of footage (768 numbers per second, fp16) |

### 7.3 Day-to-day scenarios

1. **One phone clip (1 min).** Index in ~10 s. Invisible. Fine as planned.
2. **A shoot (30 clips, 2 h).** Copy, then proxies two at a time at full power, then 15–50 min of indexing. Without rules the laptop is hot and loud for an hour and playback stutters. This is the scenario that decides whether people leave the feature on.
3. **One long recording (2 h lecture).** Same cost in one file: needs partial results and resume inside a file, or a search finds nothing for 20 min.
4. **On battery.** Indexing a shoot can cost a large part of a charge. Must wait for power by default.
5. **First time.** No model yet: the first import cannot index. When to offer the 751 MB download is a journey decision (7.5).
6. **Searching right after importing.** The index is partial. A search that silently returns nothing (or only from finished files) reads as "the feature does not work" (a reviewer's exact complaint about Final Cut's visual search).
7. **Same file in another project, or moved/renamed.** Indexed again today's way. Wasteful and surprising.
8. **Closing the app mid-index.** Must resume, not restart.
9. **8 GB machines.** 1.2 GB for the text tower on top of the app, ffmpeg and a whisper run is felt. Load on demand, unload when idle.

### 7.4 What other editors do

- **Premiere Pro (Media Intelligence):** local, a preference "analyze all imported media", progress in the Progress panel, cancelling there turns the feature off until re-enabled; writes a sidecar file next to each media file so other people skip the analysis; Adobe says descriptive phrases work best and single words worst.
- **DaVinci Resolve (IntelliSearch):** two models (≈1 GB "Faster", ≈4 GB "Better"); a review reports the download blocks the app; analysis once, on import or when opening a project; "leave it overnight" advice for the better model.
- **Final Cut Pro:** background analysis with options at import; a review found visual search returned nothing until the reviewer discovered the clips had to be analyzed.

### 7.5 Gaps, in order of how much they affect the person

1. **Background work has no manners.** Needed: the index in its own lane (one file at a time, half the cores, low priority), never taking a slot from proxies, transcription, cutout, voice, render or anything the person asked for; paused while playing, rendering or exporting, and on battery (setting: "also on battery"); resumes by itself. The same manners should apply to proxies of a large import.
2. **Search before the index is ready.** Always answer with what exists and show coverage as a small mark with a tooltip ("62% of the footage searched"); the file being searched, the files on the timeline and the selected ones jump the queue; results update as the index grows. Until the model exists, the same field searches transcripts and file names.
3. **Order of a large import.** Files on the timeline first, then selected, then shortest first, so most files become searchable early. One global activity mark (count + %, pause, tooltip with the list) instead of thirty spinners.
4. **The first-time download.** Offer once, non-blocking, at the first video import ("Search in the footage: 751 MB, runs on this computer"), resumable and removable in Settings like the whisper model. Never block the app. Declined: offer again only where the person reaches for it (search field, auto edit).
5. **File identity and where the index lives.** Key by the file's content (size + a hash of the head and tail), not its path; keep the index in the app's data folder, shared by every project; a view of its size and a "clean" action. Decide whether exported/zipped projects carry it (small: 5.5 MB/h).
6. **Copy on drag.** In the desktop app a dropped file's path is known: reference it in place (as "＋" does) with "copy into the project" as a choice. Indexing a file that is still being copied or sits on a removable drive must wait or fail softly.
7. **Honest results.** No fixed "not found" threshold works (6.1), so every query returns something: rank hits against the file's own score distribution, show relevance, and show "nothing clearly matches" when the best hit is not above the file's baseline. Colours, style and small objects are known weak spots: do not promise them. *As built, after measuring two more videos with hand-checked hits (the header of `src/core/footage-search.ts` has the numbers):* a text query's hit is marked weak by its cosine (under 0.075), which tells right from wrong better than the lift over the baseline did; the list still always answers.
8. **Memory.** Load the text tower on the first search (show a spinner in the field), keep it for some minutes, unload when idle; never load it while a render or a whisper run is on a small machine. Cache recent query vectors.
9. **Other media types.** Photos: one vector each, instant, worth it. Audio: no visual index (sound search is a later model). Animations: skip. Screen recordings and slides: SigLIP reads little text; say so or add OCR later.
10. **Visual log with other assistants.** The log is made by the assistant's vision; with Codex, Gemini or OpenCode the frames would go to another vendor. The consent must name the vendor, and the log's cache must say who made it.
11. **Failures.** A broken file, a graphics provider that crashes (fall back to the CPU), a full disk, a model whose checksum fails: one small warning mark on the item with the reason in its tooltip and "try again"; never a dialog.
12. **Dots popping in.** Moments appear as files finish. Fade them in; no notification per file.
13. **Not measured yet:** Core ML and DirectML speed, RAM on a Mac, behaviour with a 4K 2 h file, proxy + index together on an 8 GB machine. Needed before fixing the defaults.

### 7.6 Rules to hold the design to

1. Dragging a file is never slower, and the clip is usable at once.
2. What the person asked for always runs before what the app does on its own.
3. The index never makes playback stutter and never drains a battery unasked.
4. Search always answers and says how much it looked at.
5. One activity mark for all background work; the person can pause it.
6. Nothing leaves the computer without a one-time, named consent.
7. A file is analyzed once, whatever project it is in and wherever it moves.

### 7.7 Decisions (with the user, Dec 2026)

1. **Drag references the file in place** in the desktop app (no copy to `media/`); copying into the project stays as a choice. A file on a drive that went away shows as missing, as "＋" imports already do.
2. **The index lives in the project** (`.chris-cache`), not in a shared folder. It travels with the project folder; the same file in two projects is indexed in each. Identity inside the project should still survive a rename or move (content fingerprint), and Settings should show the cache size and clean it.
3. **Model download is offered in the onboarding** (`web/onboarding.html`) **and at the first search**, never at import. Non-blocking, resumable, removable.
4. **The visual log works with every assistant** (Claude, Codex, Gemini, OpenCode), and the automatic one (default "media in the timeline") needs no gate of its own: ChrisCut is an AI video editor, and sending the project's data, images included, to the chosen AI is part of what it is. That is stated in **the app's terms**, plus a short notice on the chat's start screen naming the assistant. **Done:** the terms (`assets/terms/terms.txt`, English, adapted from the site's terms and privacy pages that Google's verification asked for) say what goes to the AI (project file, transcripts, frames and screenshots, attachments, memories), to which vendor (the assistant chosen) and that automatic features such as the visual log send frames too; the installers ask to accept them and About shows them. The notice on the chat's start screen is still to do.
5. **Moment dots are set aside for now.** The canvas still shows them (boards 1 and 7); nothing about them is to be built until asked.

## 8. Is the feature good, and what is still unexplored

**Where the value is, in order:**

1. **Visual log + assistant + auto edit.** The assistant acting on what is in the footage is what other editors do not have. It needs **no local model**: the log is made from contact sheets by the assistant's vision. It can ship before the index.
2. **Search.** Expected (Premiere, Resolve and Final Cut have it), and its value grows with the amount of footage: little for a three-clip project, a lot for a shoot or an archive. Needs the 751 MB model.
3. **Moment dots.** The smallest gain and the easiest to turn into noise. Last, and judged with real projects.

**Ideas: requests to the assistant, not app features (decided with the user).** None of these gets a screen, a button or a setting. The app's job is to give the assistant the tools and the knowledge; the person asks in the chat (or auto edit does it).

| Request | What the assistant needs |
|---|---|
| "Cover this sentence with footage" | `search_footage` with the sentence; the Text screen's selection already reaches the chat in the `<editor>` block |
| "Use only the best takes", "remove the shaky ones" | take quality and near-duplicate groups in the visual log / `list_moments` |
| "Cut it on the beat" | a beat list for a music file (a small new tool) |
| "Write the audio description", "alt text", "chapters", "suggest a cover" | `read_visual_log` + transcript; narration when it exists |
| "Edit it like this reference video" | the visual log of the reference file |
| "Pick music that fits" | the log's mood words + `search_music` |

So the list to build stays short: the visual log, the footage index and its search, and the tools above; the recipes go in the `chriscut-auto-edit` skill.
