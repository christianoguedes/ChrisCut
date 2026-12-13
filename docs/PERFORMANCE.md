# Performance manual

How ChrisCut stays fluid while people move things on screen, and what a change must not undo.
Read this before touching the store, the edit core, the timeline, the preview engine, the captions
layer, the inspector, the Text screen, the chat panel or the save path. It is written for whoever
changes the code next, human or agent.

## The one rule

**Work per interaction step is proportional to what changed and what is visible, never to the
length of the project.** A pointermove, a wheel step, a key press or a playing frame on a 60 minute
project (about 900 clips, 1,400 word-timed captions, 700 KB of project JSON) must cost the same as
on a 2 minute one. Idle costs nothing: a paused editor draws no frame and uploads no texture.

Everything below is a consequence of that rule.

## The contracts everything relies on

Break one of these and the fast paths silently draw stale screens or go back to whole-project work.

1. **Projects are immutable.** A project that was handed out (to the store, to a view, to an edit
   function, to the undo history) is never written on again: not the object, not its lists, not the
   objects in them. To change something, copy that one thing and the path to it
   (`{ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, x } } }`).
   Never `structuredClone(project)` in a path that runs per pointermove or per frame.
2. **Unchanged parts keep their identity** (`web/src/state/store.ts`, header comment). Every project
   that enters the store goes through `share(prev, next)` (`src/core/share.ts`), so
   `project.clips[i]`, `project.subtitles`, `subtitles.items[i]`, `subtitles.style`, `project.assets`,
   `project.tracks`, `project.format` are `===` the previous objects exactly when their content did
   not change. Views compare with `===` against what they drew last and redraw only the difference.
   A new `project` object alone means nothing (a view change makes one).
3. **Edit functions are copy-on-write** (`src/core/edit.ts`, header comment; the text edits in
   `src/core/script.ts`). They share every untouched subtree with their input. `syncLinked` returns
   its input when nothing needs syncing.
4. **Memos are keyed on identity** (WeakMap per array: `assetIndex`, `clipIndex`, `linkedClipIds`,
   snap points, `duckPlan`, `buildScript`, the caption phrase list). They are exact only because of
   contract 1. What a memo returns is shared and read-only.
5. **`parseEdit` mirrors `ProjectSchema`** (`src/core/share.ts`): the page validates only the clips
   and captions an edit changed. A new schema rule *between* elements (cross-clip, cross-caption)
   must be mirrored there or made to fall back to the whole parse. The server always validates the
   whole project on a content save.

## How each part keeps the rule

| Part | Where | What it does | What would break it |
|---|---|---|---|
| Store | `web/src/state/store.ts` | `share()` on every incoming project; content compared by identity and by the server's key; no serialization to compare | calling `stableJson`/`JSON.stringify` on the project outside `saveWhole`; mutating a project |
| Saving | store + `src/server/server.ts` | a view change (playhead, selection, zoom) is `PUT /api/editor` with the editor state only, after the view is still; an edit is exactly one `PUT /api/project`, one serialization, answered with a `SaveAck` and not echoed to the saver; the server validates once and skips the media refresh when assets and files are unchanged | routing view state through the whole-project save; a server event that carries the project for a non-content reason (use `media` / `editor` events) |
| Edit core | `src/core/edit.ts`, `ducking.ts`, `script.ts` | copy-on-write edits, `setPropsAt` for one gesture step, O(1) lookups, binary-search ducking | `clone(p)` at the top of an edit; `assets.find` / scanning captions inside a loop; a per-call `new Set(ids)` |
| Timeline | `web/src/ui/timeline.ts`, `waveform.ts` | one element per clip/caption kept with the object it was drawn from; a store change patches by identity; only the viewport plus a margin is in the DOM; sizes and lane boxes are cached, hit-testing is computed from the project; the playhead moves with `transform`; waveforms are fetched 2 at a time and cut per clip from cached peaks | `replaceChildren` of the lanes on a store event; reading layout (`getBoundingClientRect`, `clientWidth`, `scrollLeft`) in pointermove, wheel or the playing frame; querying the DOM for a clip that may be off screen |
| Preview engine | `web/src/engine/*` | a dirty flag decides whether a frame is composed; a video texture is uploaded only when that element has a new frame; a seek in flight lands and is shown before the next one starts; pools do O(clips around the playhead) work (`clip-window.ts`) | drawing every rAF; `texImage2D` without a new frame; restarting a seek per pointermove; a perpetual rAF loop in an overlay (`handles.ts` redraws on change only) |
| Preview drags | `web/src/ui/handles.ts` | one `store.transient` per animation frame (last position wins, the release commits the exact final one); `setPropsAt`; caption drags share everything but `subtitles.style` | chained `setPropAt`; `structuredClone(d.base)`; a transient per pointermove |
| Captions | `web/src/engine/subtitles.ts`, `src/core/captions.ts` | the page holds only the phrase on screen; look, position and size change in place; timing changes update runtime data; phrases have stable ids; `frame(t)` uses a time index | writing inline styles on every phrase; rebuilding the composition for a style or timing change; a synchronous layout over all phrases |
| Inspector | `web/src/ui/inspector.ts` | a full rebuild only when the selection (or its shape) changes; outside changes patch field values in place; the control under the pointer is never rebuilt | `render()` → `replaceChildren` on a transient; a new panel field that `shapeOf()` / the sync functions do not know |
| Wiring | `web/src/main.ts` (store listener) | routes each store event to the views that show what changed (by identity of the parts), at most one redraw per view per frame; with the Text window open the editor behind it is not redrawn until it closes | calling every view's `render()` on every reason; synchronous `fit()` on resize |
| Text screen | `web/src/ui/text-screen.ts`, `caption-bar.ts` | long paragraphs are drawn in pieces near the viewport; a text edit patches the pieces whose words changed; selection, hover and find toggle classes on what changed only; token lookup is a binary search | rendering the whole document on a project event that does not change the text; a loop over every word element |
| Chat | `web/src/ui/chat.ts` | streamed text is drawn once per frame, finished blocks keep their elements, stick-to-bottom without layout reads per delta | `innerHTML` of the whole message per delta |
| Server background | `src/server/jobs.ts`, `src/core/proxy.ts`, `probe.ts`, `waveform.ts`, `whisper.ts` | background work (preview copies, waveforms, local transcription, cutout, VAD) runs in its own lanes, on half the cores at low priority ("balanced", `src/core/performance.ts`); proxies are ordered playhead first; probes persist in `.chris-cache/probes.json`; idle ticks are O(1) | queueing background work in the lane of jobs the person asked for; an `await` before `server.listen` that the first paint does not need; a per-tick sort or folder walk |

## Counters: how regressions are caught

Milliseconds vary by machine; counts of expensive work do not. `perfCount(name)` (`web/src/perf.ts`)
counts them, `window.chrisCut.perf.counters()` / `.reset()` read them, and the UI tests assert them.

| Counter | Counts | Budget |
|---|---|---|
| `timeline.render` | full rebuild of the timeline DOM | 0 for a drag, trim, selection, undo/redo, scroll or playing frame; 1 per zoom step, lane-height or track change |
| `timeline.patch` | one timeline element written | proportional to what changed (a drag step: the dragged clip and its linked captions) |
| `engine.draw` | a composed frame | 0 while paused and nothing changes; about 1 per frame while playing or dragging |
| `engine.upload` | a video frame uploaded to a texture | 0 while paused; at most 1 per visible video element per new frame |
| `subs.rebuild` / `subs.reload` | captions regenerated / composition reloaded | 0 for any caption look, position, size, timing or text edit |
| `subs.patch` | captions updated in place | bounded by the phrases on screen |
| `inspector.render` | full rebuild of the inspector | 0 for a drag step, undo/redo, a playing frame; 1 per selection change |
| `inspector.patch` | inspector fields updated in place | at most 1 per frame |
| `library.render` | full rebuild of the media list | 0 for edits that do not change assets or media state |
| `text.render` | full rebuild of the Text document | 1 at open; 0 for scrolling, a small text edit, a caption style change, a b-roll edit |
| `text.patch` / `text.words` | partial draw / word elements made | bounded by the viewport |
| `chat.render` | a chat message drawn or extended | at most 1 per frame while an answer streams |
| `store.stringify` | whole-project serialization | 0 for view changes, drags, undo/redo; exactly 1 per saved edit |
| `save.full` | `PUT /api/project` | exactly 1 per saved edit |
| `save.view` | `PUT /api/editor` | 1 per burst of view changes (a 30-step scrub is one) |

With the Text window open, edits cause 0 timeline / inspector / library work until it closes.

The tests that hold these budgets: `test/perf-save.test.ts`, `perf-edit.test.ts`,
`perf-server.test.ts`, `perf-timeline.test.ts`, `perf-engine.test.ts`, `perf-captions.test.ts`,
`perf-inspector.test.ts`, `perf-text.test.ts`, `perf-text-core.test.ts`, `perf-chat.test.ts`,
`perf-chat-server.test.ts`, plus `share.test.ts` and `clip-window.test.ts`. The old edit and script
implementations are kept verbatim in `test/fixtures/edit-reference.ts` and `script-reference.ts` as
oracles for randomized comparisons: a deliberate behaviour change to an edit is mirrored there, never
"fixed" there.

## Measuring

`npm run perf -- S,M,L --out <dir> [--only scenario,scenario]` (`scripts/perf-bench.ts`) generates
projects of 2, 15 and 60 minutes, drives the real editor in headless Chrome and prints, per
scenario: frame times, long tasks, texture uploads, timeline nodes added, saves, the counters and the
top self-time functions of a CPU profile. Build first with `npx vite build --minify false` so the
profile has readable names. Headless Chrome has no GPU: absolute times are pessimistic. Compare runs
on the same machine, and trust the counters over the milliseconds.

Run it before and after any change to the files in the table above, on L for the scenarios the
change touches. If a number gets worse, read the "top" list in `results.json` before guessing.

## Checklist for a change

- Does anything you added run per pointermove, per wheel step, per frame or per store event? Then it
  must not loop over all clips, captions, words or DOM elements, read layout, serialize or clone the
  project, or rebuild a container.
- New view state that should be remembered (a panel, a toggle): it is editor state → `store.setView`,
  which travels by the light route. Never make it a project edit.
- New thing a view draws from the project: make sure the view's "did it change" comparison covers it
  (the timeline's per-element inputs, the inspector's `shapeOf()` and sync functions, the wiring's
  `changedViews()` in `main.ts`, the captions' layer input). A missed input is a stale screen, which
  is worse than a slow one. Add a test that changes only that thing.
- New server event: `media` for media state, `editor` for editor state, `project` only when the
  content changed. New media state must be in `mediaKey()` (`web/src/state/store.ts`) or the views
  are never told.
- New background job: its own lane or the background lane, "balanced" threads and priority.
- New cache: keyed on identity or a file signature, bounded, dropped when its subject leaves the
  project.
- New clip property that changes timing: also handle it in `src/core/script.ts` (see `CLAUDE.md`),
  and check `syncLinked`'s fast path still sees the change.
- Add or extend a `test/perf-*.test.ts` assertion with the counter budget for the path you touched.
  Assert behaviour and counts, never milliseconds. Never loosen a budget to get green: find the work
  that should not be happening.
- Tests that read the DOM after a store change poll for it: views update on the next animation
  frame, and elements outside the timeline's viewport do not exist.

## Known limits and trade-offs

- A zoom step is a full timeline rebuild of the visible window (one per frame at most).
- Blocks narrower than 8 px are drawn bare; blocks of 4 px or less that start in the same 4 px of a
  lane are drawn as one.
- A long paragraph on the Text screen breaks into pieces of roughly 160–200 words (at a sentence end
  or pause where there is one), so it can be drawn in parts.
- While the Text window is open, the editor behind it is stale until the window closes.
- The editor state lives in the project file, so a view save still rewrites the file (not validated,
  not re-read).
- Preview copies are encoded one at a time on half the cores: the full set for a new project takes
  longer than before; the one under the playhead comes first.
- A media file replaced on disk is noticed at the next content save or asset change, not at the next
  playhead move.
- If the timeline ever needs to hold several times more than the viewport can window (tens of
  thousands of visible blocks at once), the next step is drawing the lanes on a canvas in
  TypeScript; a rewrite in another language would not remove any cost measured so far.
