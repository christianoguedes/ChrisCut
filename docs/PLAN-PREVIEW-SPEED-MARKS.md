# Plan: preview speed, range marks with ears, and the range in the assistant's context

Three things that belong together, written for the agents that will build them. Read `CLAUDE.md`
first: its rules apply to everything here. Line numbers are those of commit `3e7e187` and will
drift; the function names will not. When a line number and a name disagree, trust the name.

| Package | What | Schema change | Size |
|---|---|---|---|
| **A. Engine rate** | The preview's clock can run at 1×, 1.5×, 2×, 2.5×, 3×, 4× with sound; "play from here to there" | no | small, delicate |
| **B. Speed controls** | L / J / K like Premiere, the speed chip and its menu, the badge on the picture | no | medium |
| **C. Range marks** | The marked range drawn as a range (rail, brackets, tint over the tracks), the playhead's head and its two ears, dragging | no | medium to large |
| **D. Play and export the range** | Play In to Out, the range chip, the ruler's menu | no | small |
| **E. The assistant** | The `<editor>` block says the playhead's time and the marked range with what is inside it; the chat shows the range that goes with the message | no (`ChatItem` only) | medium |
| **G. Edit with AI** | Opened from the timeline with a range marked, the journey works on that range and says so | no | small to medium |
| **F. Docs, release notes, review** | Everything kept in step; the final check | no | small |

**The screens** (pictures and a static mock whose CSS is the look to build):
`docs/preview-speed-marks/README.md`.

**Nothing here changes the project file.** `editor.in` / `editor.out` already exist
(`EditorStateSchema`, `src/schema/project.ts:559`). The preview speed is never saved. So: no
`DOC_VERSION` bump, no new fingerprint, no schema regeneration, no new entry in
`src/core/capabilities.ts` (no new field, no new `editor` tool). If you find yourself adding a
field to the schema, stop: you left the plan.

---

## 0. Rules for every agent

1. **Read first:** `CLAUDE.md`, this file's sections 1 to 3, then your package. Look at the
   pictures of your package and open `docs/preview-speed-marks/mock.html` in a browser.
2. **Change only the files your package lists.** If you must touch another, write it under
   "Needs from another package" in your hand-off note and do not edit it.
3. **Do not invent.** Labels, sizes, colours, keys and behaviour are written here. Where this plan
   is silent, copy how the existing code does the closest thing and list it under "Decisions not
   in the plan".
4. **The preview must not get slower** (section 3). This is the owner's hard requirement, not a
   wish. Every package has a "Performance" list: follow it and show the numbers in your note.
5. **Texts:** every text on screen comes from `t()` / `tn()` with the four languages (`en`, `pt`,
   `es`, `zh`) in `src/i18n/messages/<area>.ts`. English and Portuguese are given here; write
   natural Spanish and Simplified Chinese. `test/i18n.test.ts` fails on a missing language.
6. **No text clutter** (the owner's standing rule): no explaining sentences on screen. Tooltips
   (`data-tip`, key in `data-key`), icons, small marks.
7. **Tests never call anything real** (no real assistant, no network). Fake agent:
   `test/fake-agent.ts`. Each new test file uses `freshDir("<file name>")`.
8. **Tests wait for a state, never for a time:** `expect.poll`, `page.waitForFunction`, `boxOf`
   (`test/helpers.ts`). The only fixed waits allowed are the measuring windows of the speed tests
   written below (they measure time itself), each taken as the best of three tries.
9. **Never make a failing test pass by weakening it.** If an existing test fails, find out why.
   If the interface really moved, change only the lines that locate things and say so in your note.
10. **Before you say you are done**, run and paste the results in your note:
    - `npm run typecheck`
    - `npx vitest run <the test files of your package>` (Linux, interface tests:
      `xvfb-run -a npx vitest run <files>`). Do **not** set `CHRISCUT_SKIP_WEB_BUILD=1` after
      changing `web/src`: the tests serve `dist/web`, built by `test/global-setup.ts`.
    - the files under "Must still pass" of your package.
11. **Commits:** clear English titles (they become release notes). No `npm version`, no tags, no
    pull request unless the owner asks. Nothing is pushed over a red test.
12. **Hand-off note**, with exactly these headings: *What I built* · *Files changed* · *Tests run
    and results* · *Performance numbers* · *Decisions not in the plan* · *Needs from another
    package* · *Known gaps*.

---

## 1. Decisions (the owner's, final)

1. **Speeds:** L goes 1× → 1.5× → 2× → 2.5× → 3× → 4× and stays at 4×. Sound plays at every
   forward speed, pitch kept.
2. **Pause goes back to 1×, as in Premiere.** Space, K, the Play button, the end of the timeline,
   a click that seeks: after any stop, the next Play is 1×. The speed is never remembered and
   never saved.
3. **J is Premiere's:** while playing fast, J goes one step down (4× → 3× → … → 1× → pause), and
   from pause it plays backwards (1×, 2×, 4×). Backwards has no sound (as today).
4. **In and Out are marked at the playhead** with I and O, exactly as today and as in Premiere.
5. **Two ears on the playhead, just under the ruler** (not at the top of the line: someone who
   grabs the playhead to move it must not hit them). Pulling the left ear to the left paints the
   range live from the pointer to the playhead; pulling the right ear to the right paints from the
   playhead to the pointer. Releasing sets it.
6. **A new pull replaces the old range, without asking.**
7. **The range is tinted inside**, in ice blue `#a8cdf0`, over the ruler and over the tracks.
8. **"Play the range" is in this version.**
9. **The assistant must know both, always:** where the playhead is, and the marked range when
   there is one. The owner called this essential.
10. **The preview's performance cannot get worse.**
11. **Edit with AI opened from the timeline works on the marked range** when there is one, and
    shows it. The journey a new project opens with has none: the person has not seen the
    timeline yet.

### 1.1 Not in this plan

- Remembering the speed between plays, or a speed setting. (Decision 2.)
- Looping the range. Slow motion (under 1×). Sound while playing backwards.
- The sequence editor's own J / K / L (`web/src/ui/sequence.ts:492`, 1× / 2× / 4× by seeking a
  live composition, another clock): unchanged. The speed chip is hidden while a sequence is open.
- Marks in Text mode's compact timeline (`web/src/ui/text-timeline.ts`): it draws none today and
  stays so. Its "All tracks" view is the real timeline, so ears and range work there.
- Showing the frame under the pointer while an ear is dragged (the playhead stays where it is).
- A new `editor` tool to read the playhead mid-turn: `get_project` already returns
  `project.editor` (section E.4 says so in its description).

---

## 2. Facts measured or read before writing this (do not re-discover them)

**Chromium and `playbackRate`** (measured with a 440 Hz tone on Playwright's Chromium 159:
`node docs/preview-speed-marks/rate-check.cjs` repeats it; the app's Electron 45 is the same
engine family, and the reviewer's checklist repeats the check by ear in the installed app):

| Rate asked | What happens |
|---|---|
| 1 to 4 | plays at that rate **with sound**, pitch kept (`preservesPitch` defaults to `true`; nothing sets it in the pools) |
| 4 to 12 | still plays with sound and keeps up |
| about 14 | sound still there, but the element no longer keeps the rate (measured 12.6×) |
| 16 | accepted, silent |
| over 16, under 0.0625 | **`el.playbackRate = x` throws `NotSupportedError`** |

Consequence: the element's rate is `clip speed × preview rate`. Clip speed goes up to 10
(`MAX_SPEED`, `src/schema/project.ts:52`), so 4 × 10 = 40 would throw inside the engine's
animation frame and stop the preview. Package A adds the guard (`MAX_ELEMENT_RATE = 12`).

**How the preview plays** (`web/src/engine/`):

- `PreviewEngine` (`engine.ts`) owns the master clock: `clockTime()` (line 338) is
  `t0 + (performance.now() − wall0) / 1000`, held on `t0` while `held` (Play was just pressed and
  the elements with sound are starting: `StartGate`).
- Each animation frame `tick` (line 387) calls `pool.sync(...)` (pictures, `video-pool.ts:69`),
  `live.sync(...)` (live animations, seeked to the time: no clock of their own),
  `sounds.sync(...)` (`sound-pool.ts:62`), `subs.update(t)` (stateless on `t`), then draws.
- `follow.ts` makes one media element follow the clock: `follow(f, target, tolerance, rate, leads,
  now)`, `prime(...)` at Play, `rest(...)` when paused. `rate` is "media seconds per clock
  second" and today it is the clip's speed. All its thresholds divide by `rate`, so they are in
  **clock seconds**. If the preview's rate is multiplied into `rate`, they become **wall
  seconds**, which is exactly right (a seek takes wall time). `test/video-pool.test.ts` already
  proves the follower at rate 2 ("does the same on a clip with speed", line 118): for the
  follower, a preview rate is the same thing as a clip speed. **`follow.ts`'s logic needs no
  change.**
- Today's L / J (`web/src/main.ts:760-796`): 1× is `engine.play()`; 2× and 4× are **not
  playback**: the engine is paused and a `requestAnimationFrame` loop seeks. No sound, choppy,
  `engine.playing === false`. That loop stays only for backwards.
- Known bug in the code you will edit: the Play button (`main.ts:730`) calls `engine.toggle()`
  without stopping that loop; and `markFrame` (`main.ts:744`) calls `engine.pause()` only.
  Package B fixes both by routing everything through one controller.

**Marks today:**

- Stored in `project.editor.in` / `.out` (seconds). `store.setView(patch)`
  (`web/src/state/store.ts:115`) saves with an 800 ms delay, is **not** an undo step and **emits
  no event**: whoever changes the marks must redraw by hand.
- Read in one place: `marks()` (`main.ts:87`). Set in `setMark` (`main.ts:832`), cleared at
  `main.ts:929` (Ctrl + Shift + X), followed from the file in `applyView` (`main.ts:607`).
- Drawn only in the ruler: `div.tl-marks` (`web/src/ui/timeline.ts:697-703`, CSS
  `web/src/style.css:537`, orange, `pointer-events: none`). Nothing over the tracks.
- `marksRange(m, duration)` (`web/src/ui/render.ts:93`) turns marks into `{ start, end }` (one
  mark alone means "from the start" or "to the end"). The render dialog and the quick draft use it.
- `.tl-playhead` (`style.css:430`) is 2 px wide, `pointer-events: none`, `z-index: 7`; the class
  is also used by the sequence editor (`sequence.ts:185`). The ruler is sticky (`z-index: 6`).
- `TimelineView.render()` calls `content.replaceChildren(...)` on every change; `this.playhead`
  and `this.guide` are persistent fields that are appended again. New persistent elements follow
  that pattern.
- Every press in `.tl-content` goes to `onPointerDown` (`timeline.ts:1126`), which ends in
  "scrub" (line 1247). `onPointerUp` (line 1365) calls `store.commit()` for every drag kind but
  `"scrub"`. Esc (line 191) cancels through `store.cancel()`.

**The assistant today:**

- Every chat message carries `context` (`web/src/main.ts:271`):
  `{ time: engine.time, selection, marks: marks(), activeTrack, sequence, textScreen }`.
- The server writes the `<editor>` block (`contextBlock`, `src/server/chat.ts:1424`), in both the
  Claude branch (line 2525) and the ACP branch (line 2493): the first line is
  `time: 00:02.000 (2.000 s, frame 60 at 30 fps)` (`describeMoment`,
  `src/core/describe-moment.ts:23`), and with a mark set
  `marked range: 14.600 s → 22.800 s`.
- So the playhead and the range **already reach the assistant**. What is missing: the range's
  length and what is inside it; an explicit line when nothing is marked; any validation of what
  the page sends (`server.ts:2517` spreads `req.body.context` as it comes: a string there makes
  `toFixed` throw); a fallback when no context came; rules for the assistant about what "this
  part" means; any sign in the chat that the range went with the message; **and any test at all**
  (`marked range:` is asserted nowhere).
- `test/chat-flow.test.ts:164` asserts that a second message's prompt does **not contain the
  word `playhead`**. The `<editor>` block says `time:`. Do not write "playhead" in any line of
  the block.
- `src/core/anim-guide.ts:165` tells the model to look for the words `marked range` in the block.
  Keep those two words as the line's start.

**Tests that exist and touch this** (they must stay green):

| Test | What it holds |
|---|---|
| `test/editor.test.ts:482` | I, O → `.tl-marks` count is 1; Ctrl + Shift + X → 0. Line 527: the shortcuts panel has 8 Playback rows; line 528: 16 Editing rows |
| `test/sync.test.ts:53-121` | marks saved to disk, not an undo step, back after reload; an agent writing `editor.in/out` moves them; `.tl-playhead`'s `style.left` in px |
| `test/preview.test.ts:77`, `:103` | plays in real time; the playhead's box and a click on the ruler at `top + 10` |
| `test/timeline-ui.test.ts:491-515` | the ruler stays sticky and scrubs; Space ends a scrub |
| `test/render-ui.test.ts:57-106` | the render dialog's "between the marks" radio |
| `test/video-pool.test.ts`, `test/sound-pool.test.ts` | the followers, with a scripted clock and `test/fake-media.ts` |
| `test/chat.test.ts:127` | the prompt holds `<editor>`, `time: 00:02.000`, the selection |
| `test/chat-flow.test.ts` | the system prompt's size guard (`BEFORE`, `GROWN`); `<since-last-turn>` |
| `test/text-mode-ui.test.ts:82`, `test/sequence-ui.test.ts:514` | where `.transport` sits and that it fits |

There is **no** test of L / J / K today.

---

## 3. Performance: the preview cannot get worse

The preview draws once per animation frame. Anything added to that path is paid 60 times a
second, for ever. The rules:

1. **At 1× the engine does exactly what it does today.** The pools receive the same numbers
   (`rate` is 1, every `× rate` is `× 1`), no new branch runs a seek, no new object is allocated
   per frame, no new DOM read or write happens per frame.
2. **Nothing in this plan is updated from the `time` event** except what already is. The speed
   chip, the badge, the range chip and the chat's chip change only when the rate, the play state
   or the marks change. (`CLAUDE.md`: a per-frame redraw froze the app once.)
3. **The marks are never drawn from `setTime()`** and never by `timeline.render()` when only the
   marks changed: Package C adds `redrawMarks()`, which writes a handful of styles. Marking with
   I / O gets *cheaper* than today (today it rebuilds the whole timeline).
4. **The ears and the head are children of the playhead element**, so they move with the one
   `style.left` write that exists today. No second write per frame.
5. **While an ear is dragged:** no `timeline.render()`, no `store.transient`; the snap points are
   computed once at the start of the drag, not on every move.
6. **Fast playback costs more by nature** (the decoder does up to four times the work), only
   while the person asked for it. It must leave nothing behind: after a pause the elements are
   back at their exact rate, and playing at 1× afterwards is as before.

**The measurement** (Package A makes the tool, Packages B, C and F run it):
`scripts/preview-bench.mts`, run by hand like `scripts/cut-bench.mts`, never in `npm test`.

- It builds nothing: it takes the URL of a running editor (`npm run dev -- …` on the sample
  project made by `examples/make-sample.ts`, long version) and drives it with Playwright
  (`--autoplay-policy=no-user-gesture-required`).
- For each of three runs: seek to 0, play at 1× for 8 s, and collect inside the page
  (a) every `requestAnimationFrame` interval, (b) the seeks of every `#media video` (count the
  `seeking` events), (c) `getVideoPlaybackQuality().droppedVideoFrames` of each, (d) the drift
  `|video.currentTime − expected|` sampled each frame for the base clip.
- It prints, per run and the best of three: frame interval p50 / p95 / max, frames over 25 ms,
  seeks, dropped frames, mean drift. `--rate 2|4` does the same at that speed (after Package B),
  `--json <file>` writes the numbers.
- **Gate:** run it on the commit *before* your package and *after*, same machine, nothing else
  running. At 1×: p95 not more than 5% higher, no more frames over 25 ms than before (best of
  three against best of three), no more seeks, no more dropped frames. Paste both tables in the
  hand-off note. Worse numbers mean the package is not done.

Deterministic guards (in `npm test`):

- `test/video-pool.test.ts` and `test/sound-pool.test.ts` run unchanged and green: they call
  `sync` without a rate, which is rate 1.
- New cases there (A.6) prove that at rate 1 nothing is written that was not written before
  (`rateWrites`, `seeks`), and that a rate change costs no seek.

---

## 4. Order of work

```
A  engine rate ──► B  speed controls ──► C  range marks ──► D  play / export the range ──► G ──► F
                                                         E  the assistant ──────────────► G
```

- **A → B → C → D** in this order, one after the other: B, C and D all edit `web/src/main.ts`.
- **E** has two halves. **E-server** (E.1 to E.5: `src/core`, `src/server`, the skill, their
  tests) touches no file of A to D and can run at any time, in parallel. **E-web** (E.6, E.7)
  edits `web/src/main.ts` and `web/src/ui/chat.ts` and runs after C (it hooks into C's
  `marksChanged()`).
- **G** (Edit with AI) runs after D and after both halves of E: it edits `web/src/main.ts` and
  uses C's marks and E's chip. Its section is after E's.
- **F** is last, by a different agent than the ones who built A to G when possible.
- A package starts when the one before it is merged and `npm run typecheck` passes on the result.

Shared pure code (`src/core/marks.ts`) is created by whoever comes first of C and E-server, with
the whole content of section C.2; the other one only uses it.

---

## A. Engine rate

**Files:** `web/src/engine/follow.ts`, `web/src/engine/shuttle.ts` (new),
`web/src/engine/engine.ts`, `web/src/engine/video-pool.ts`, `web/src/engine/sound-pool.ts`,
`test/fake-media.ts`, `test/video-pool.test.ts`, `test/sound-pool.test.ts`,
`test/shuttle.test.ts` (new), `scripts/preview-bench.mts` (new).

### A.1 `web/src/engine/shuttle.ts` (new, pure: no DOM, no imports)

```ts
/** The speeds the preview plays forward at (L steps through them). */
export const PREVIEW_RATES: readonly number[] = [1, 1.5, 2, 2.5, 3, 4];
export const MAX_PREVIEW_RATE = 4;
/**
 * J … K … L as one ladder. Negative: backwards (played by seeking, silent). 0: paused.
 * L goes one step right, J one step left, and both stop at the ends.
 */
export const SHUTTLE_LADDER: readonly number[] = [-4, -2, -1, 0, 1, 1.5, 2, 2.5, 3, 4];

/** The step after `cur` in direction `dir`. A value that is not on the ladder starts from the nearest step. */
export function shuttleStep(cur: number, dir: 1 | -1): number {
  let i = SHUTTLE_LADDER.indexOf(cur);
  if (i < 0) i = SHUTTLE_LADDER.reduce((best, v, k) => (Math.abs(v - cur) < Math.abs(SHUTTLE_LADDER[best]! - cur) ? k : best), 0);
  return SHUTTLE_LADDER[Math.min(SHUTTLE_LADDER.length - 1, Math.max(0, i + dir))]!;
}
```

### A.2 `web/src/engine/follow.ts`

Add (exported), next to `HARD_DRIFT`:

```ts
/**
 * The fastest an element is asked to play (media seconds per second of wall time: the clip's
 * speed times the preview's rate). Chromium throws on a playbackRate over 16, and over about 12
 * the sound no longer keeps up (measured, Chromium 159).
 */
export const MAX_ELEMENT_RATE = 12;
export const canFollow = (rate: number): boolean => rate <= MAX_ELEMENT_RATE;
```

Change the doc comment of `follow` (line 106) to say what `rate` now is: "`rate` is media seconds
per second of wall time: the clip's speed times the preview's rate". **Change nothing else in
this file.** In particular do not add a `try/catch` around `setRate`: the guard is `canFollow` in
the pools, and a rate over the limit reaching `setRate` is a bug the tests must see.

### A.3 `web/src/engine/engine.ts`

1. `EngineEvents` (line 29): add `rate: number;`.
2. Fields, next to `held` (line 74):
   ```ts
   /** Timeline seconds per second of wall time while playing (1 unless the person sped the preview up). */
   private _rate = 1;
   /** Play stops here (the marked range's end), or null. */
   private stopAt: number | null = null;
   ```
3. Public API, next to `get playing()`:
   ```ts
   /** The preview's speed. It lives only while playing: every stop puts it back to 1. */
   get rate(): number {
     return this._rate;
   }

   setRate(rate: number): void {
     if (!this._playing) return;
     const next = Math.min(MAX_PREVIEW_RATE, Math.max(1, rate));
     if (next === this._rate) return;
     // The clock goes on from where it is, at the new pace.
     if (!this.held) {
       this.t0 = this.clockTime();
       this.wall0 = performance.now();
     }
     this._rate = next;
     this.emit("rate", next);
   }

   /** Plays from `start` and stops on `end`. A pause or a seek ends it early. */
   playRange(start: number, end: number): void {
     if (!this.timeline) return;
     const a = Math.max(0, Math.min(this.duration, start));
     const b = Math.max(0, Math.min(this.duration, end));
     if (b - a < 1 / this.fps) return;
     this.pause();
     this.seek(a); // clears stopAt
     this.stopAt = b;
     this.play();
   }
   ```
   Import `MAX_PREVIEW_RATE` from `./shuttle.js`.
4. A private helper, and its three uses:
   ```ts
   private resetRate(): void {
     if (this._rate === 1) return;
     this._rate = 1;
     this.emit("rate", 1);
   }
   ```
   - `pause()` (line 181): the time must be computed **with the rate still set**, then the rate
     reset, then the events. Final body:
     ```ts
     if (!this._playing) return;
     this._playing = false;
     this.held = false;
     this._time = this.snapToFrame(this.clockTime());
     this.stopAt = null;
     this.resetRate();
     this.emit("state", { playing: false });
     this.emit("time", this._time);
     ```
   - `seek()` (line 195): first line `this.stopAt = null;`. (`playRange` sets it after its seek.)
   - `tick` (line 392): the end of the timeline and the range's end:
     ```ts
     if (this._playing) {
       const t = this.clockTime();
       const stop = this.stopAt !== null && t >= this.stopAt ? this.stopAt : t >= tl.duration ? tl.duration : null;
       if (stop !== null) {
         this._time = stop;
         this._playing = false;
         this.held = false;
         this.stopAt = null;
         this.resetRate();
         this.emit("state", { playing: false });
       } else this._time = t;
       this.emit("time", this._time);
     }
     ```
5. `clockTime()` (line 338):
   `return this.held ? this.t0 : this.t0 + ((performance.now() - this.wall0) / 1000) * this._rate;`
6. `startClock()` (line 347): `prime()` answers in wall seconds, the clock is in timeline seconds:
   `this.t0 = this._time + ahead * this._rate;`
7. `tick`, the two `sync` calls (lines 409 and 413): pass the rate as the **last** argument:
   `const rate = this._playing ? this._rate : 1;` once, above them, then
   `this.pool.sync(…, this.snapshot?.reversed, rate)` and `this.sounds.sync(…, gate, rate)`.
8. `liveSpecs` (line 476): `c.start - t <= LOOKAHEAD * this._rate` (a live animation about to
   start is prepared the same wall time ahead).

Do not touch anything else in `tick`. Do not add a listener, a timer or an allocation there.

### A.4 `web/src/engine/video-pool.ts`

`sync(...)` (line 69): add a last parameter `rate = 1` and document it in the comment above
("`rate`: the preview's speed, timeline seconds per second of wall time"). Inside the loop:

| Line (today) | Change |
|---|---|
| 89 `c.start - t <= LOOKAHEAD` | `<= LOOKAHEAD * rate` (an upcoming clip is loaded the same wall time ahead) |
| 95 `const still = c.reverse && !back;` | `const r = c.speed * rate;` above it, then `const still = (c.reverse && !back) \|\| (playing && !canFollow(r));` with the comment "Too fast for an element (clip speed × preview speed): shown by seeking to every frame, silent." |
| 103 `audioGainAt(c, t, PREVIEW_SEAM_FADE)` | `audioGainAt(c, t, PREVIEW_SEAM_FADE * rate)`: the volume is written once per animation frame, and at 4× a frame is four times as much timeline; the fade keeps its length in wall time. Read `audioGainAt` (`src/core/timeline.ts:380-400`) first and confirm a fade longer than the clip is handled (it must be: tell the reviewer what you found). |
| 127, 128, 131 `c.speed` passed to `prime` / `follow` | `r` (three places) |

`still` already mutes the element (line 101) and already goes through `rest(...)` each frame
(line 126): that is how a reversed clip without its copy plays today. Nothing else is needed.
Import `canFollow` from `./follow.js`.

### A.5 `web/src/engine/sound-pool.ts`

- `sync(clips, t, playing, voice?, duck?, gate?, rate = 1)` (line 62): both `gainAt` closures use
  `PREVIEW_SEAM_FADE * rate` (lines 76 and 94); the last line becomes
  `this.syncSounds(list, t, playing, gate, rate);`.
- `syncSounds(list, t, playing, gate?, rate = 1)` (line 106; the sequence editor calls it without
  a rate at `sequence.ts:586` and stays at 1):
  - `ps.start - t <= LOOKAHEAD * rate`
  - `const r = s.rate * rate;`
  - `if (!active || !playing) rest(slot, target, TOLERANCE);`
    `else if (!canFollow(r)) rest(slot, target, 1);` with the comment "Too fast to sound: kept
    near its place (a seek a second at most), silent."
    `else if (gate) gate.note(prime(slot, target, TOLERANCE, r, now));`
    `else follow(slot, target, TOLERANCE, r, this.leads, now);`

### A.6 Tests

**`test/shuttle.test.ts`** (new, pure):

| # | Case | Expect |
|---|---|---|
| T1 | `shuttleStep(0, 1)` | `1` |
| T2 | L six times from 0 | `1, 1.5, 2, 2.5, 3, 4`, a seventh stays `4` |
| T3 | J from 4 down | `3, 2.5, 2, 1.5, 1, 0, -1, -2, -4`, one more stays `-4` |
| T4 | `shuttleStep(-2, 1)` then again | `-1`, then `0` |
| T5 | a value off the ladder: `shuttleStep(1.2, 1)` | `1.5` (nearest step is 1) |
| T6 | `PREVIEW_RATES` are exactly the positive steps of `SHUTTLE_LADDER` | equal arrays |

**`test/fake-media.ts`:** make the fake as strict as Chromium: setting `playbackRate` over 16 or
under 0.0625 throws an `Error` whose `name` is `"NotSupportedError"`. (If the fake uses a plain
field, turn it into a getter/setter that still counts `rateWrites`.) Run both pool test files
after this change alone: they must stay green.

**`test/video-pool.test.ts`:** give `run` a last parameter `rate = 1`: it passes it as the last
argument of `pool.sync` (after five `undefined`) and advances `t += TICK * rate`. Same for
`press` (`t += ahead * rate`, then `t += TICK * rate`). New cases, in a new `describe("video
pool: the preview's speed")`:

| # | Case | Expect |
|---|---|---|
| V1 | `clips()`, rest 1 s, then `run(list, t, 3, true, 4)` | `el.playbackRate` between 3.8 and 4.2; `Math.abs(el.currentTime - t) < 0.4`; at most 1 seek since the rest |
| V2 | play 2 s at 1, 2 s at 2.5, 2 s at 1 (same `t` carried on) | `el.seeks` did not grow at either change; at the end `el.playbackRate === 1` exactly; `Math.abs(el.currentTime - t) < 0.1` |
| V3 | the same run as an existing 1× case, once without the argument and once with `rate = 1` | the same `seeks` and the same `rateWrites` (rate 1 is today's behaviour) |
| V4 | `clips(4)` at rate 4 (16 > 12), 2 s | never throws; `el.paused === true`; `el.muted === true`; every value ever written to `playbackRate` ≤ 12; `el.currentTime` within one frame of `4 * t` at the end |
| V5 | a clip that starts at 10 s; `sync` once at `t = 4`, playing, rate 4 | an element exists (`FakeVideo.made.length === 1`): 6 s away is inside `LOOKAHEAD × 4`. Same at rate 1: none |
| V6 | `press(list, 0, 2)` with rate 2 | the clock is released; afterwards `el.playbackRate` between 1.9 and 2.1; no seek after the start |

**`test/sound-pool.test.ts`:** S1: a sound followed at rate 2 has `playbackRate` 2 (± 5%) and no
seek after the start. S2: a sound with `rate` 4 at preview rate 4 is paused, and nothing over 12
was ever written. S3: calling `syncSounds` without the last argument behaves as before (the
sequence editor's path).

**`scripts/preview-bench.mts`:** as section 3 describes. Run it before and after this package and
paste the tables.

**Must still pass:** `test/video-pool.test.ts`, `test/sound-pool.test.ts`, `test/preview.test.ts`,
`test/seam-fade.test.ts`, `test/reverse.test.ts`, `test/composition-audio.test.ts`,
`test/sequence-ui.test.ts`.

**Performance:** rule 1 of section 3 is this package's whole job. Check by reading your own diff:
inside `tick` and the two `sync` loops there is no `new`, no array or object literal, no closure
and no DOM access that was not there before.

---

## B. Speed controls

**Pictures:** `docs/preview-speed-marks/s1-speed.png`.

**Files:** `web/src/ui/preview-speed.ts` (new), `web/src/styles/preview-speed.css` (new, imported
by `preview-speed.ts` the way `web/src/ui/footage-search.ts:28` imports its CSS),
`web/index.html`, `web/src/main.ts`, `web/src/ui/shortcuts.ts`, `web/src/ui/icons.ts`,
`src/i18n/messages/top.ts`, `src/i18n/messages/shortcuts.ts`, `test/browser-globals.d.ts`,
`test/preview-speed-ui.test.ts` (new).

### B.1 Behaviour (the whole truth table)

`value` is the step being played: `0` paused, `1 … 4` forward (the engine plays, with sound),
`-1, -2, -4` backwards (the engine is paused and a loop seeks, silent: today's code).

| Action | Result |
|---|---|
| L | `go(shuttleStep(value, 1))` |
| J | `go(shuttleStep(value, -1))` |
| K | stop: `value = 0` |
| Space, the Play button | `value !== 0` → stop; else play at 1× |
| A speed picked in the chip's menu | `go(that speed)`: it plays at it, from pause too |
| The timeline's end (forward) or start (backwards) is reached | stopped, `value = 0` |
| Any stop | the engine's rate is 1 again (the engine does it: A.3) |
| A seek by a click or a scrub, a frame step, Home / End, opening a sequence, marking a frame (P) | as today these pause; so `value = 0` |

`go(v)`:

```ts
private go(v: number): void {
  if (v === this.value) return;
  if (v > 0) {
    this.stopReverse();
    if (!this.engine.playing) this.engine.play();
    this.engine.setRate(v); // does nothing when Play was refused (no timeline)
  } else if (v === 0) this.stop();
  else {
    this.engine.pause();
    this.startReverse(v);
  }
}
```

### B.2 `web/src/ui/preview-speed.ts`

```ts
export interface SpeedEnv {
  engine: PreviewEngine;
  /** The chip (#speed in index.html). */
  chip: HTMLButtonElement;
  /** Where the badge is drawn, over the picture (#viewport). */
  viewport: HTMLElement;
  /** Backwards playback started or stopped (main.ts redraws the Play button). */
  changed(): void;
}

export class PreviewSpeed {
  constructor(env: SpeedEnv);
  /** The step being played: 0 paused, 1…4 forward, −1 / −2 / −4 backwards. */
  get value(): number;
  /** True while playing backwards (the engine itself is paused then). */
  get reversing(): boolean;
  step(dir: 1 | -1): void; // L, J
  pick(rate: number): void; // the menu
  toggle(): void; // Space, the Play button
  stop(): void; // K: stops both ways
  stopReverse(): void; // what stopShuttle() was: ends the backwards loop and lands on a frame
}
```

- `value` is `this.reverse || (engine.playing ? engine.rate : 0)`.
- `startReverse(v)` / `stopReverse()` are the body of today's `shuttle` loop and `stopShuttle`
  (`main.ts:765-792`), moved here unchanged except that the rate comes from `v`.
- The class listens to the engine's `rate` and `state` events and calls one private `draw()`.
  **Never** to `time`. `draw()` writes only what changed (keep the last drawn value and return
  early when it is the same).

**The chip** (`#speed`, a `button.speed-chip`): text `1×` when `value` is 0 or 1 (class `on`
absent), else the step's label with class `on`; backwards: a small left-pointing triangle before
the label. Label: `fmtNumber(Math.abs(v))` + `×` (`fmtNumber` from `src/i18n/index.js`: "1,5×"
in Portuguese). Always set `chip.dataset.rate = String(value)` (the tests read it). A click opens
`openMenu` (`web/src/ui/menu.ts`) above the chip with one item per `PREVIEW_RATES`, `icon:
"check"` on the one being played, `run: () => this.pick(rate)`.

**The badge** (`div.speed-hud` appended once to `#viewport`): hidden (`hidden` attribute) when
`value` is 0 or 1; else the double chevron and the label; backwards adds class `rev` (the chevron
flips) and the `mute` icon. `data-rate` like the chip. **The flash** (`div.speed-flash`, same
content, centred, large): shown for 600 ms on each change to a `value` other than 0, then hidden
by one timer that is cleared when another change comes. Both have `pointer-events: none` (the
preview's handles live in the same box). The tests assert on the badge and the chip, never on the
flash.

CSS: copy the "preview speed" block of `docs/preview-speed-marks/mock.html` into
`web/src/styles/preview-speed.css`, and add:

```css
body.seq-open #speed { display: none; } /* the sequence editor has its own playback */
@container (max-width: 250px) { .transport #speed { display: none; } }
```

In Text mode and in Edit with AI the transport shows only Play
(`web/src/styles/text-shell.css:130`, `journey.css:90`): the chip is hidden there, and the badge
on the picture is what shows the speed. Leave those two rules alone.

### B.3 `web/index.html`

In `<section class="transport">`, right before `<button … id="help">` (the preview zoom button is
inserted before `#help` at runtime and ends up between the two; that is fine):

```html
<button class="speed-chip" id="speed" data-tip="Preview speed" data-i18n-data-tip="top.speed" data-key="L" aria-label="Preview speed" data-i18n-aria-label="top.speed" data-rate="0">1×</button>
```

### B.4 `web/src/main.ts`

Create the controller right after `engine` (line 76), before `seek` (line 81):

```ts
const speed = new PreviewSpeed({
  engine,
  chip: $<HTMLButtonElement>("speed"),
  viewport: $("viewport"),
  changed: () => !sequence.isOpen && setIcon($("play"), engine.playing || speed.reversing ? "pause" : "play"),
});
```

Then delete the whole "J / K / L shuttle" block (lines 760-796: `shuttleRate`, `shuttleFrame`,
`shuttleLast`, `stopShuttle`, `shuttle`, `stop`) and replace every use:

| Line (today) | Today | Becomes |
|---|---|---|
| 82 (`seek`) | `stopShuttle()` | `speed.stopReverse()` |
| 197 (`openSequence`) | `stop()` | `speed.stop()` |
| 343, 363 (`playback.play`) | `(stopShuttle(), engine.play())` | `(speed.stopReverse(), engine.play())` |
| 344, 364 (`playback.pause`) | `stop()` | `speed.stop()` |
| 345, 365 (`playback.toggle`) | `shuttleRate ? stop() : engine.toggle()` | `speed.toggle()` |
| 612 (`applyView`), 631 (`savePlayhead`) | `shuttleRate` | `speed.reversing` |
| 706 (`engine.on("time")`) | `engine.playing \|\| shuttleRate !== 0` | `engine.playing \|\| speed.reversing` |
| 713 (`engine.on("state")`) | `playing ? "pause" : "play"` | `playing \|\| speed.reversing ? "pause" : "play"` |
| 730 (`#play`) | `engine.toggle()` | `speed.toggle()` (fixes the known bug) |
| 731, 732 (`#prevFrame`, `#nextFrame`) | `engine.step(∓1)` | `(speed.stopReverse(), engine.step(∓1))` |
| 744 (`markFrame`) | `engine.pause()` | `speed.stop()` |
| 877, 946 (Space) | `if (shuttleRate) stop(); else engine.toggle();` | `speed.toggle();` |
| 948, 949, 950 (L, J, K) | `shuttle(1)`, `shuttle(-1)`, `stop()` | `speed.step(1)`, `speed.step(-1)`, `speed.stop()` |
| 951-956 (arrows) | `stopShuttle()` | `speed.stopReverse()` |
| `window.chrisCut.seek` (1345…) | `engine.pause()` | `speed.stop()` |
| `window.chrisCut.state()` | | add `rate: speed.value` (also in the `Window` type above it, and in `test/browser-globals.d.ts`) |

When done, `grep -n "shuttleRate\|stopShuttle\|shuttle(" web/src/main.ts` prints nothing.
`textModeKey` (`main.ts:1008`) already lets J, K and L through in Text mode: unchanged.

### B.5 Shortcuts panel and texts

`web/src/ui/shortcuts.ts` keeps its rows (L, J, K): the Playback group still has 8 rows
(`test/editor.test.ts:527`). Only the texts change:

| Key | en | pt |
|---|---|---|
| `shortcuts.playFwd` (reworded) | Play forward (again: 1.5×, 2×, 2.5×, 3×, 4×, with sound) | Play para frente (de novo: 1,5×, 2×, 2,5×, 3×, 4×, com som) |
| `shortcuts.playBack` (reworded) | One step slower; from pause: play backward (again: 2×, 4×, no sound) | Um passo mais devagar; parado: play para trás (de novo: 2×, 4×, sem som) |
| `top.speed` (new) | Preview speed | Velocidade do preview |

`web/src/ui/icons.ts`: add `fastForward` (the double chevron of the mock:
`<path d="M4 6l6 6-6 6"/><path d="M13 6l6 6-6 6"/>`), one line in `PATHS`.

### B.6 Tests: `test/preview-speed-ui.test.ts` (new, Playwright)

Setup as `test/editor.test.ts` (see its `beforeAll`), with `makeSample(dir, { long: true })` (12 s)
and the browser flags `--enable-blink-features=CanvasDrawElement
--autoplay-policy=no-user-gesture-required`. Helpers: `state()` = `window.chrisCut.state()`;
`chipRate()` = `#speed`'s `data-rate`. Before each test: `window.chrisCut.seek(0)`.
`speedOf()` measures inside the page: wait for `playing`, wait until `time` has advanced 0.3 s
(the start is over), then read `time` and `performance.now()`, wait 600 ms, read again, return
Δtime / Δwall. Take the best of three (the one closest to the expected rate).

| # | Steps | Expect |
|---|---|---|
| U1 | press `l` | `playing` true; chip `data-rate` "1"; `.speed-hud` hidden |
| U2 | press `l` again | chip "1.5" with class `on`; `.speed-hud` visible, text `1.5×`; `state().rate === 1.5` |
| U3 | press `l` until 4, once more | chip "4" both times |
| U4 | at 2×: `speedOf()` | between 1.7 and 2.3 (best of three) |
| U5 | at 4×: `speedOf()`; the base clip's element (`#media video`, the audible one) | speed between 3.3 and 4.6; `playbackRate` between 3.8 and 4.2; `!paused`; `!muted` (**sound plays at 4×**) |
| U6 | at 3×: press `j` | chip "2.5"; still `playing` |
| U7 | at 1×: press `j` | `playing` false; chip "0" shown as `1×` |
| U8 | paused: press `j` | chip "-1"; `time` goes down (poll); Play button shows the pause icon; `.speed-hud` has class `rev` |
| U9 | at -1: press `l` | stopped (chip "0"); `time` is on a frame (`time * fps` is an integer ± 1e-6) |
| U10 | at 2.5×: press `k` | stopped; press Space: chip "1" (**pause went back to 1×**); `#media video` `playbackRate === 1` |
| U11 | at 3×: press Space, then Space | first stops; second plays with chip "1" |
| U12 | paused: click `#speed`, click the menu item `2×` | `playing`, chip "2"; open the menu again: the `2×` item carries the check icon |
| U13 | at 4× from `time` near the end (`seek(duration - 2)`) | it stops at the end (`playing` false, `time ≈ duration`); chip "0"; press Space: plays from 0 at chip "1" |
| U14 | at -2: click the Play button | stopped, no loop left running: `time` stays the same over 10 animation frames |
| U15 | at 2×: press `p` (mark frame) | the markup dialog opens and `playing` is false; close it with Escape |
| U16 | open a sequence (`openSequence` helper, a sample with an animation: `makeSample(dir, { animated: true })` in its own `describe`) | `#speed` is not visible; closing the sequence shows it again |
| U17 | Text mode (`openTextMode`); click on the picture first, so the focus is not in the text (the text screen takes its keys first, `main.ts:891`); press `l` twice | `.speed-hud` visible with `1.5×` inside the Text mode's picture; `closeTextMode` |
| U18 | the last test of the file | no page errors (`expect(errors).toEqual([])`, as `editor.test.ts`) |

**Must still pass:** `test/editor.test.ts`, `test/timeline-ui.test.ts`, `test/preview.test.ts`,
`test/text-mode-ui.test.ts`, `test/text-timeline-ui.test.ts`, `test/sequence-ui.test.ts`,
`test/markup-ui.test.ts`, `test/code-editor.test.ts`, `test/journey-ui.test.ts`,
`test/i18n.test.ts`.

**Performance:** the chip and the badge are drawn from `rate` / `state` only. Run
`scripts/preview-bench.mts` at 1× before and after (the gate), and at `--rate 2` and `--rate 4`
for the record.

---

## C. Range marks

**Pictures:** `m0-ears-zoom.png`, `m1-ears-rest.png`, `m2-ear-drag.png`, `m3-marked-menu.png`.

**Files:** `src/core/marks.ts` (new, pure), `web/src/ui/timeline.ts`,
`web/src/styles/marks.css` (new, imported by `timeline.ts`), `web/src/style.css` (only: delete
the old `.tl-marks` rule at line 537), `web/src/ui/render.ts` (only: `marksRange` moves out),
`web/src/main.ts`, `web/index.html`, `web/src/ui/icons.ts`, `src/i18n/messages/timeline.ts`,
`src/i18n/messages/top.ts`, `CLAUDE.md` (add `src/core/marks.ts` to the list of files that must
not import Node), `test/marks-core.test.ts` (new), `test/range-marks-ui.test.ts` (new).

### C.1 What the person sees

- **The range**, when at least one mark is set (one mark alone: from the start, or to the end, as
  `marksRange` already means):
  - in the ruler: a faint ice-blue fill with a 6 px solid rail on top (`div.tl-marks`, the class
    the existing tests count: **exactly one while any mark is set, none otherwise**);
  - a bracket `[` at the In and `]` at the Out (`div.tl-mark-edge.in` / `.out`), only for the
    marks that are set;
  - over the tracks: the tint (`div.tl-mark-shade`), from under the ruler to the bottom.
- **The playhead** gets a red head in the ruler (a pentagon, 14 × 18 px) and, just under the
  ruler, the two ears: a pill split by the line, `[` on the left, `]` on the right. The head and
  the ears stay under the ruler when the tracks scroll down.
- **The transport** shows the range's length between brackets (`#rangeChip`), hidden without a
  range.

### C.2 `src/core/marks.ts` (pure: no Node, no DOM; also used by the server in Package E)

```ts
export interface Marks {
  in?: number;
  out?: number;
}

/** Milliseconds, the precision marks are stored with. */
const ms = (t: number): number => Math.round(t * 1000) / 1000;
/** On a frame, then milliseconds. */
const onFrame = (t: number, fps: number): number => ms(Math.round(t * fps) / fps);

/**
 * Marks as they may be stored or sent: finite numbers ≥ 0 (anything else is dropped), in
 * milliseconds, inside the edit when `duration` is given, and the In before the Out (else the
 * Out is dropped). Takes anything: the server gets them from the page.
 */
export function cleanMarks(m: unknown, duration?: number): Marks;

/** I or O pressed at `t`: that mark moves there; the other one is dropped when they would cross. */
export function markAt(m: Marks, which: "in" | "out", t: number): Marks;

/**
 * An ear pulled from the playhead at `anchor` to `t`. The left ear ("in") makes [t, anchor], the
 * right ear ("out") makes [anchor, t]; `t` is put on a frame and inside [0, duration]. Null when
 * the pull went the wrong way or the range is shorter than one frame.
 */
export function earRange(side: "in" | "out", anchor: number, t: number, fps: number, duration: number): Marks | null;

/** A bracket dragged to `t`: only that mark moves, on a frame, never closer than one frame to the other one, inside [0, duration]. */
export function moveMark(m: Marks, which: "in" | "out", t: number, fps: number, duration: number): Marks;

/** The part these marks name (undefined: nothing marked). One mark alone: from the start, or to the end. */
export function marksRange(m: Marks, duration: number): { start: number; end: number } | undefined;
```

`marksRange` is today's function of `web/src/ui/render.ts:93`: move its body here and leave
`export { marksRange } from "../../../src/core/marks.js";` in `render.ts` so nothing else changes.
`markAt` is today's `setMark` arithmetic (`main.ts:833-834`).

**`test/marks-core.test.ts`:**

| # | Case | Expect |
|---|---|---|
| K1 | `cleanMarks({ in: 1.23456, out: 3 })` | `{ in: 1.235, out: 3 }` |
| K2 | `cleanMarks({ in: "2", out: NaN })`, `cleanMarks(null)`, `cleanMarks("x")`, `cleanMarks({ in: -1 })`, `cleanMarks({ in: Infinity })` | `{}` each |
| K3 | `cleanMarks({ in: 5, out: 2 })`, `cleanMarks({ in: 2, out: 2 })` | `{ in: 5 }`, `{ in: 2 }` |
| K4 | `cleanMarks({ in: 3, out: 50 }, 12)`; `cleanMarks({ in: 20 }, 12)` | `{ in: 3, out: 12 }`; `{}` (an In at or past the end names nothing) |
| K5 | `markAt({ out: 4 }, "in", 2)`; `markAt({ out: 4 }, "in", 6)`; `markAt({ in: 2 }, "out", 1)` | `{ in: 2, out: 4 }`; `{ in: 6 }`; `{ out: 1 }` |
| K6 | `earRange("in", 10, 6.01, 30, 60)` | `{ in: 6, out: 10 }` (6.01 lands on frame 180) |
| K7 | `earRange("out", 10, 14, 30, 60)`; `earRange("out", 10, 99, 30, 60)` | `{ in: 10, out: 14 }`; `{ in: 10, out: 60 }` |
| K8 | `earRange("in", 10, 12, 30, 60)`; `earRange("in", 10, 9.99, 30, 60)`; `earRange("in", 10, -3, 30, 60)` | `null` (wrong way); `null` (under a frame); `{ in: 0, out: 10 }` |
| K9 | `moveMark({ in: 2, out: 8 }, "in", 9, 30, 60)` | `{ in: 7.967, out: 8 }` (one frame before the Out) |
| K10 | `moveMark({ in: 2, out: 8 }, "out", 1, 30, 60)`; `moveMark({ in: 2 }, "in", 5, 30, 60)` | `{ in: 2, out: 2.033 }`; `{ in: 5 }` |
| K11 | `marksRange({}, 10)`, `({ in: 2 }, 10)`, `({ out: 4 }, 10)`, `({ in: 2, out: 4 }, 10)`, `({ in: 12 }, 10)` | `undefined`, `{ start: 2, end: 10 }`, `{ start: 0, end: 4 }`, `{ start: 2, end: 4 }`, `undefined` |

### C.3 `web/src/ui/timeline.ts`

**`TimelineEnv`** (line 44), new members:

```ts
/** Sets the marks (saved in project.editor: not an undo step). */
setMarks(m: { in?: number; out?: number }): void;
/** Stops playback (an ear is pulled from a playhead that stands still). */
pause(): void;
/** The marks drawn right now changed (also while an ear is dragged): the transport's chip follows. */
marksShown?(m: { in?: number; out?: number }): void;
```

**New persistent elements** (fields, made once in the constructor, like `playhead` and `guide`):

| Field | Element | Lives in |
|---|---|---|
| `markRail` | `div.tl-marks` | the ruler, while a range shows |
| `markIn`, `markOut` | `div.tl-mark-edge.in` / `.out`, with `data-mark="in"` / `"out"` | the ruler, each while its mark is set |
| `markShade` | `div.tl-mark-shade` | `.tl-content`, while a range shows |
| `markTip` | `div.tl-mark-tip` | `document.body`, only while a drag moves |
| `phTop` | `div.tl-ph-top` holding `div.tl-ph-head` and `div.tl-ears` with two `button.tl-ear` (`.in` with `data-ear="in"`, `.out` with `data-ear="out"`) | `this.playhead`, always |
| `markDraft` | `Marks \| null`: what is drawn while a drag moves (null: the saved marks) | |

The ear buttons: `aria-label` and `data-tip` from `timeline.earIn` / `timeline.earOut`,
`data-key` "I" / "O", `tabindex="-1"` (they are mouse controls; the keys are I and O), the
bracket glyph of the mock as inline SVG. `.tl-playhead` is also the sequence editor's class: the
new children are added only here, by `TimelineView`, so the sequence editor is untouched.

**Drawing.** In `ruler()` (line 687) delete the `tl-marks` block (lines 697-703) and keep the
new ruler in a field (`this.rulerEl = r`). In `render()` (line 213) the list given to
`replaceChildren` becomes `…, this.dropLane(), this.markShade, this.playhead, this.guide`, and
right after it call `this.drawMarks()`. New methods:

```ts
/** The marks changed and nothing else did: draws them without rebuilding the timeline. */
redrawMarks(): void {
  this.drawMarks();
}

private drawMarks(): void {
  const m = this.markDraft ?? this.env.marks();
  const r = marksRange(m, this.duration());
  // Attached only while there is something to show: tests count `.tl-marks`.
  const put = (el: HTMLElement, host: HTMLElement, on: boolean) => (on ? el.parentElement !== host && host.append(el) : el.remove());
  put(this.markRail, this.rulerEl, !!r);
  put(this.markShade, this.content, !!r);
  put(this.markIn, this.rulerEl, !!r && m.in !== undefined);
  put(this.markOut, this.rulerEl, !!r && m.out !== undefined);
  if (r) {
    for (const el of [this.markRail, this.markShade]) {
      el.style.left = `${r.start * this.pps}px`;
      el.style.width = `${(r.end - r.start) * this.pps}px`;
    }
    this.markIn.style.left = `${r.start * this.pps}px`;
    this.markOut.style.left = `${r.end * this.pps}px`;
  }
  this.env.marksShown?.(m);
}
```

(`markShade` must stay before `this.playhead` in the DOM: `render()` puts it there; `drawMarks`
alone re-attaches it with `this.content.insertBefore(this.markShade, this.playhead)` instead of
`append` when it has to. Write `put` accordingly.)

**The left edge.** At time 0 the left ear would be cut off by the scroll area. In `setTime()`
(line 226), after the `left` write: when `x < 17` the ears are shifted right by `17 − x` px
(`this.ears.style.transform`), else no transform. Keep the last value in a field and write the
style **only when it changes** (`setTime` runs every frame).

**Dragging.** Add to the `Drag` union (line 87):

```ts
| { kind: "mark"; side: "in" | "out"; from: "ear" | "edge"; anchor: number; before: Marks; x0: number; moved: boolean; points: number[] }
```

`onPointerDown` (line 1126), right after `if (e.button !== 0) return;` and before everything else:

```ts
const ear = target.closest<HTMLElement>("[data-ear]");
const edge = ear ? null : target.closest<HTMLElement>("[data-mark]");
if (ear || edge) {
  if (ear) this.env.pause(); // the playhead is the anchor: it stands still
  const side = (ear ? ear.dataset.ear : edge!.dataset.mark) as "in" | "out";
  // The places an edge snaps to, worked out once for the whole drag.
  const points = snapPoints(this.store.project, this.store.media, { playhead: edge ? this.env.time() : undefined });
  this.drag = { kind: "mark", side, from: ear ? "ear" : "edge", anchor: this.env.time(), before: this.env.marks(), x0: e.clientX, moved: false, points };
  this.content.setPointerCapture(e.pointerId);
  e.preventDefault();
  return;
}
```

`onPointerMove` (line 1256), after the `e.buttons === 0` check and before the `scrub` branch:

```ts
if (d.kind === "mark") {
  if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
  d.moved = true;
  this.autoScroll(e.clientX);
  const fps = this.store.project.format.fps;
  const duration = this.duration();
  const s = this.magnet && !e.altKey ? snapTo(this.timeAt(e.clientX), d.points, SNAP_PX / this.pps) : { t: this.timeAt(e.clientX), snapped: null };
  // An ear starts a new range (the old one is gone while it is pulled); a bracket moves its own mark.
  this.markDraft = d.from === "ear" ? (earRange(d.side, d.anchor, s.t, fps, duration) ?? {}) : moveMark(d.before, d.side, s.t, fps, duration);
  this.showGuide(s.snapped);
  this.drawMarks();
  this.showMarkTip(e.clientX);
  return;
}
```

`onPointerUp` (line 1365), before the `store.commit()` line:

```ts
if (d?.kind === "mark") {
  const draft = this.markDraft;
  this.markDraft = null;
  this.markTip.remove();
  if (!d.moved) {
    // A click: the ear marks at the playhead (as I / O do); a bracket takes the playhead to its mark.
    if (d.from === "ear") this.env.setMarks(markAt(d.before, d.side, d.anchor));
    else this.env.seek(d.before[d.side]!);
  } else if (draft && (draft.in !== undefined || draft.out !== undefined)) this.env.setMarks(draft);
  else this.drawMarks(); // pulled the wrong way or back to nothing: the old range is back
  return; // never store.commit(): marks are not an undo step
}
```

Esc (line 191): a `mark` drag is cancelled by hand, never through `store.cancel()`:

```ts
if (e.key === "Escape" && this.drag?.kind === "mark") {
  this.drag = null;
  this.markDraft = null;
  this.markTip.remove();
  this.showGuide(null);
  this.drawMarks();
  return;
}
```

`showMarkTip(clientX)`: text `<time of the dragged edge> · <length of the range>`, both with
`fmtTime(…, fps)` (the function at the end of this file); `position: fixed`; `left` = the dragged
edge's x on screen (`content.getBoundingClientRect().left + edge * pps`), `top` = the ruler's
bottom + 26 px. Appended to `document.body` on the first move. With no range (wrong way): removed.

**Rules that fall out of the above** (each is a test in C.6):

- A click on an ear, without moving, is I or O at the playhead.
- Pulling an ear **starts a new range**: the old one is not shown during the pull and is replaced
  on release, without asking. Pulled the wrong way, or released on the playhead: nothing changes.
- The playhead does not move while an ear is pulled. If the preview was playing, it pauses first.
- A bracket can be dragged alone; a click on a bracket moves the playhead to it.
- Snapping (magnet on, Alt off) to clip and caption edges, and for a bracket also to the
  playhead; the pink guide shows.
- Esc during the pull puts everything back.
- The ruler everywhere else, the head included, still only moves the playhead.

### C.4 `web/src/main.ts`

```ts
/** Every change of the marks goes through here: saved in project.editor (not an undo step) and drawn. */
function setMarks(m: Marks): void {
  store.setView({ in: m.in, out: m.out });
  marksChanged();
}
/** The marks are not the store's business to announce: whoever shows them is told here. */
function marksChanged(): void {
  timeline.redrawMarks();
  rangeChip.update();
}
```

- `setMark(which)` (line 832) becomes `setMarks(markAt(marks(), which, engine.time))`.
- Ctrl + Shift + X (line 929) becomes `setMarks({})`.
- `applyView()` (line 607): call `rangeChip.update()` at its end (the timeline is already
  rendered there; marks written by the assistant or loaded from the file arrive this way).
- The timeline's env (line 93): `setMarks`, `pause: () => speed.stop()`,
  `marksShown: (m) => rangeChip.update(m)`.
- `rangeChip`: a tiny object in `main.ts` (or `web/src/ui/range-chip.ts` if you prefer a file)
  with `update(m = marks())`: computes `marksRange(m, engine.duration)`; no range → `hidden`;
  else text = `fmtTime(end − start, engine.fps)` between the two bracket glyphs, `data-tip` =
  `t("top.rangeTip", { in: fmtTime(start, fps), out: fmtTime(end, fps) })`. It writes the DOM
  only when the text changed. Also `dataset.in` / `dataset.out` (seconds, for the tests).
  Call it once more from `engine.on("timeline", …)` (line 716): a mark alone runs to the edit's
  end, which changes when the edit does.

### C.5 `web/index.html`, CSS, texts

In the transport, after `<div class="time">…</div>`:

```html
<button class="range-chip" id="rangeChip" hidden></button>
```

`web/src/styles/marks.css`: the "range marks" block of the mock, plus:

```css
@container (max-width: 360px) { .transport #rangeChip { display: none; } }
.tl-mark-edge[hidden], .range-chip[hidden] { display: none; }
```

Delete the old rule `web/src/style.css:537` (`.tl-marks { … #c8622e33 … }`).

| Key | en | pt |
|---|---|---|
| `timeline.earIn` (new) | Mark in here; pull left to mark a range | Marcar entrada aqui; puxe para a esquerda para marcar um trecho |
| `timeline.earOut` (new) | Mark out here; pull right to mark a range | Marcar saída aqui; puxe para a direita para marcar um trecho |
| `top.rangeTip` (new) | Marked range: {in} → {out} | Trecho marcado: {in} → {out} |
| `timeline.range` | no longer used once the old block of `ruler()` is gone (it was its only user, `timeline.ts:701`): delete the key | |

`web/src/ui/icons.ts`: `markIn` (`<path d="M15 4H9v16h6"/>`) and `markOut`
(`<path d="M9 4h6v16H9"/>`).

### C.6 Tests: `test/range-marks-ui.test.ts` (new, Playwright)

Setup as `test/editor.test.ts`, `makeSample(dir, { long: true })`, viewport 1440 × 900. Before
each test: `store.setView({ in: undefined, out: undefined })`, Escape, `seek(0)`.
Helpers: `view()` = `window.chrisCut.store.view`; `pps()` = after `seek(1)`,
`parseFloat(document.querySelector(".tl-playhead").style.left)`; `xAt(t)` =
`(await boxOf(page, ".tl-content")).x + t * pps`. Positions always from `boxOf`. Drag with
`page.mouse.move / down / move(…, { steps: 8 }) / up`, as `test/timeline-ui.test.ts:28`.
Times are compared with `toBeCloseTo(x, 1)` unless a frame-exact value is named.

| # | Steps | Expect |
|---|---|---|
| M1 | `seek(2)`, press `i`; `seek(6)`, press `o` | `view()` is `{ in: 2, out: 6 }`; one `.tl-marks`; one `.tl-mark-shade` whose box starts at `xAt(2)` and ends at `xAt(6)` (± 1 px); both `.tl-mark-edge` visible; `#rangeChip` visible with `data-in="2"`, `data-out="6"` and the text of 4 s (`fmtTime(4, fps)`) |
| M2 | Ctrl + Shift + X | no `.tl-marks`, no `.tl-mark-shade`, no `.tl-mark-edge`; `#rangeChip` hidden |
| M3 | only `i` at 3 | the shade runs from `xAt(3)` to the edit's end (the `.tl-end` line); only `.tl-mark-edge.in` is there |
| M4 | `seek(6)`; drag the left ear (`.tl-ear.in`) to `xAt(2)` | while the mouse is down and moved: `.tl-mark-shade` and `.tl-mark-tip` are visible and `view().in` is still undefined; after release: `in ≈ 2`, `out` = 6 exactly; `state().time` is still 6; no `.tl-mark-tip` |
| M5 | `seek(3)`; drag the right ear to `xAt(8)` | `in` = 3 exactly, `out ≈ 8`; `time` still 3 |
| M6 | marks `{ in: 1, out: 2 }` set; `seek(6)`; drag the right ear to `xAt(9)` | during the pull the shade starts at `xAt(6)` (**the old range is not shown**); after: `{ in: 6, out ≈ 9 }`: the old range is gone, nothing was asked (no dialog in the page) |
| M7 | marks `{ in: 1, out: 2 }`; `seek(6)`; drag the left ear to the **right**, to `xAt(8)`, release | `view()` is still `{ in: 1, out: 2 }` |
| M8 | marks `{ in: 1, out: 2 }`; `seek(6)`; pull the left ear to `xAt(3)`, press Escape, release | `view()` is still `{ in: 1, out: 2 }`; no `.tl-mark-tip`; the shade is back at 1 to 2 |
| M9 | `seek(4)`; click the left ear without moving; `seek(7)`; click the right ear | `{ in: 4, out: 7 }` (the same as I and O) |
| M10 | marks `{ in: 2, out: 6 }`; drag `.tl-mark-edge.out` to `xAt(9)`; then drag `.tl-mark-edge.in` to `xAt(11)` | first: `{ in: 2, out ≈ 9 }`; then `in` is one frame before `out` (the In cannot cross) |
| M11 | marks `{ in: 2, out: 6 }`, `seek(0)`; click `.tl-mark-edge.out` without moving | `time` is 6; marks unchanged |
| M12 | magnet on; a clip edge of the sample at a known time `e` (read it from `store.project.clips`); `seek(e + 4)`; drag the left ear to `xAt(e) + 5` px | `in` equals `e` exactly; repeat holding Alt (`page.keyboard.down("Alt")`): `in` is not `e` |
| M13 | press on the ruler at `xAt(5)`, `y` = the ruler's middle, and drag to `xAt(7)`; then click on the playhead's red head (`.tl-ph-head` box centre) | `time` follows to 7; marks untouched; the click on the head does not mark anything (**the head only moves the playhead**) |
| M14 | `seek(5)`; read `.tl-ear.in`'s box and the ruler's box | the ear's top is ≥ the ruler's bottom (**the ears are under the ruler**) and ≤ ruler bottom + 6; the two ears' boxes are on each side of the playhead's x, within 2 px of it |
| M15 | `seek(0)` | the left ear's box is fully inside `.tl-scroll`'s box (not cut off at the left edge) |
| M16 | add tracks until the timeline scrolls (`store.apply` with `addTrack`, or reduce the window height), scroll `.tl-scroll` down by 80 px | the ears' and the head's boxes did not move (they stay under the sticky ruler) |
| M17 | play (`engine.play()`), then press the left ear and pull it left | `playing` is false as soon as the press lands; the range ends at the time the playhead stopped at |
| M18 | marks set; `Control+z` | marks unchanged (not an undo step); reload the page: the range is drawn again (`.tl-marks` count 1, shade there) |
| M19 | a selected clip under the range | the shade's box covers it and a click on the clip through the shade still selects it (`pointer-events: none`) |
| M20 | `sync.test.ts`'s agent path: write `editor: { in: 0.5, out: 3.5 }` to the file with `PUT /api/project` | the shade moves to 0.5 … 3.5 and `#rangeChip` shows 3 s, without a reload |
| M21 | the last test | no page errors |

**Must still pass:** `test/editor.test.ts` (line 482 unchanged: it counts `.tl-marks`),
`test/sync.test.ts`, `test/preview.test.ts:103`, `test/timeline-ui.test.ts`,
`test/render-ui.test.ts`, `test/footage-ui.test.ts`, `test/text-mode-ui.test.ts`,
`test/sequence-ui.test.ts`, `test/anim-guide-ui.test.ts`, `test/i18n.test.ts`.

**Performance:** rules 3, 4 and 5 of section 3. `drawMarks()` is called from `render()`, from
`redrawMarks()` and from a drag's moves, and from nowhere else. Run the bench at 1× before and
after **with a range marked across the whole edit** (the tint is on screen while the playhead
runs over it): same gate.

---

## D. Play and export the range

**Files:** `web/src/main.ts`, `web/src/ui/timeline.ts` (the menu), `web/src/ui/render.ts`
(`open` takes the part), `web/src/ui/shortcuts.ts`, `src/i18n/messages/timeline.ts`,
`src/i18n/messages/shortcuts.ts`, `test/range-marks-ui.test.ts` (more cases).

1. **`playRange()` in `main.ts`:**
   ```ts
   /** Plays the marked range from its start and stops on its end. */
   function playRange(): void {
     if (sequence.isOpen || !store.project) return;
     const r = marksRange(marks(), engine.duration);
     if (!r) return showMessage(t("timeline.noRange"), "info");
     speed.stopReverse();
     engine.playRange(r.start, r.end);
   }
   ```
   It always starts at the range's start (Premiere's "Play In to Out"), at 1×. L while it plays
   speeds it up and it still stops on the end. Any pause or seek ends it (the engine does: A.3).
2. **Three ways in:**
   - the key **Ctrl + Shift + Space** (Cmd on a Mac): in the `if (mod)` chain of the keydown
     handler (`main.ts:921…`), before the final `else return;`:
     `else if (e.key === " " && e.shiftKey) playRange();`. Check that the handler's
     `preventDefault` covers it like the other keys of the chain.
   - a click on `#rangeChip`; its tooltip gets `data-key="Ctrl + Shift + Space"`;
   - the ruler's menu (below).
3. **The ruler's menu.** `onContextMenu` (`timeline.ts:327`), before the
   `if (!clipEl && !subEl) return;` line: when the target is inside `.tl-ruler` (or is an ear)
   **and** a range is marked **and** the pointer's time is inside it (or the target is a
   bracket): `preventDefault()` and
   ```ts
   openMenu(e.clientX, e.clientY, [
     { label: t("timeline.playRange"), icon: "play", key: "Ctrl+Shift+Space", run: () => this.env.playRange() },
     { label: t("timeline.exportRange"), icon: "render", key: "Ctrl+M", run: () => this.env.exportRange() },
     "-",
     { label: t("shortcuts.clearInOut"), icon: "close", key: "Ctrl+Shift+X", run: () => this.env.setMarks({}) },
   ]);
   ```
   Outside a range the ruler has no menu, as today. `TimelineEnv` gets `playRange(): void` and
   `exportRange(): void`.
4. **Export only the range:** `RenderDialog.open()` (`render.ts:139`) gets an optional argument
   `{ part?: "marks" }`; when given and the marks make a range, `this.choices.part = "marks"`
   before the dialog paints. `main.ts`: `exportRange: () => void renderDialog.open({ part: "marks" })`.
5. **Texts and the shortcuts panel.** New row in the Marks group of `web/src/ui/shortcuts.ts`,
   after "Shift + I / O": `["Ctrl + Shift + Space", t("shortcuts.playRange")]` (the Marks group's
   row count is not asserted anywhere).

| Key | en | pt |
|---|---|---|
| `timeline.playRange`, `shortcuts.playRange` (new; one key if the wording is the same: then use `timeline.playRange` in both places) | Play the marked range | Tocar o trecho marcado |
| `timeline.exportRange` (new) | Export only the range… | Exportar só o trecho… |
| `timeline.noRange` (new) | Mark a range first (I and O) | Marque um trecho primeiro (I e O) |
| `shortcuts.markInOut` (reworded) | Mark in / out at the playhead (or pull the playhead's ears) | Marcar entrada / saída no cursor (ou puxe as orelhas do cursor) |
| `render.rangeHint` (reworded, `src/i18n/messages/render.ts:30`) | mark them with I and O, or pull the playhead's ears | marque com I e O, ou puxe as orelhas do cursor |

**Tests** (added to `test/range-marks-ui.test.ts`; sample the time on every animation frame into
an array, as `test/text-cuts-ui.test.ts:519` does):

| # | Steps | Expect |
|---|---|---|
| P1 | marks `{ in: 2, out: 4 }`, `seek(8)`; `Control+Shift+Space` | it plays; the first sampled time ≥ 2 − 1 frame and < 2.3; it stops by itself; the last time is 4 (± 1 frame) and **no sample is over 4 + 1 frame**; `playing` false |
| P2 | the same by clicking `#rangeChip` | the same |
| P3 | right-click on the ruler at `xAt(3)` (inside the range) → the menu's first item | the same; right-click at `xAt(9)` (outside): no `.ctx-menu` |
| P4 | only `{ in: 9 }` on the 12 s sample | plays from 9 and stops at the end |
| P5 | during the range's playback press `l` twice | chip "1.5"; it still stops at 4 and the chip is back to "0" |
| P6 | during the range's playback click the ruler at `xAt(10)` | playback stopped at 10 (a click pauses, as today) and pressing Space plays past 4 without stopping there (**the range's stop is forgotten**): poll `time > 10.5` |
| P7 | no marks, `Control+Shift+Space` | nothing plays; the message `t("timeline.noRange")` shows |
| P8 | menu → "Export only the range…" | the render dialog opens with the `rd-part` radio `marks` checked; close it |
| P9 | menu → "Clear the marks" | no `.tl-marks` |

**Must still pass:** as Package C, plus `test/render-ui.test.ts`.

**Performance:** `stopAt` is one comparison per frame in `tick` (A.3). Nothing else per frame.

---

## E. The assistant knows the playhead and the range

**Pictures:** `a1-assistant.png`.

**Files (E-server):** `src/core/marks.ts` (C.2; create it if C has not yet),
`src/core/describe-moment.ts`, `src/server/chat.ts`, `src/server/server.ts`,
`src/server/types.ts`, `assets/agent-skills/chriscut/SKILL.md`, `test/marks-core.test.ts`,
`test/chat-flow.test.ts`.
**Files (E-web):** `web/src/ui/chat.ts`, `web/src/main.ts`, `web/src/style.css`,
`src/i18n/messages/chat.ts`, `test/chat.test.ts`.

### E.1 What the model reads (the contract; the tests assert these exact shapes)

The `<editor>` block of **every** message keeps its first line, the time of the playhead:

```
time: 00:24.500 (24.500 s, frame 735 at 30 fps)
```

and after the selection and the active track it now **always** has the range lines. Nothing
marked:

```
marked range: none
```

Both marks:

```
marked range: 00:14.600 → 00:22.800 (14.600 s to 22.800 s, 8.200 s long, frames 438 to 684 at 30 fps)
the time above is after the marked range
in the marked range (top to bottom):
- clip "c3", video "b-roll-city.mp4", track "V2", 16.00–22.50 s
- clip "c2", video "interview-02.mp4", track "V1", 8.90–21.90 s
- clip "m1", audio "music.mp3", track "A1", 0.00–58.00 s
subtitles in the marked range: 4 to 6 (3), from "to look at the numbers" to "and then decide"
```

One mark only (`marksRange` fills the other side); the first line ends with which one is set:

```
marked range: 00:14.600 → 00:58.000 (14.600 s to 58.000 s, 43.400 s long, frames 438 to 1740 at 30 fps), only the In is marked: it runs to the end of the edit
marked range: 00:00.000 → 00:22.800 (…), only the Out is marked: it runs from the start of the edit
```

Rules of the text:

- The second line is one of `the time above is before the marked range` / `… inside …` /
  `… after …` (inside: `start ≤ t ≤ end`). **Never the word "playhead"** in the block
  (`test/chat-flow.test.ts:164`).
- Clips: every resolved clip that overlaps the range (`c.start < end && c.end > start`), visual
  ones top first then the audio ones, the kind named as `describeMoment` names it (video, image,
  audio, HyperFrames animation, Remotion animation), each with its own span on the timeline. At
  most 12; more: a last line `- and N more`. No clip: `in the marked range: no clip`. Timeline
  unavailable (`tl` is null): the two clip lines are left out.
- Subtitles (skipped when `subtitles.hidden`): the indices that overlap, their count, and the
  first and last text cut to 40 characters. None: `subtitles in the marked range: none`.
- Times: `timecode()` and `toFixed(3)`, as the `time:` line. Frames: `Math.floor(t * fps + 1e-6)`.

### E.2 `src/core/describe-moment.ts`

Add `describeRange(project, tl, marks, t): string[]` (pure, next to `describeMoment`), which
returns the lines above. It takes `marks: Marks` already cleaned and uses `marksRange(marks,
tl?.duration ?? project.duration ?? 0)`; when `tl` is null and no duration is known, a mark alone
is described without the other end (`→ the end of the edit`) and without frames for it. Reuse
`timecode`, `n2`, and the kind naming of `describeMoment` (pull the kind expression into a small
function used by both; do not change `describeMoment`'s output: `test/chat.test.ts:127` reads it).

### E.3 `src/server/chat.ts`, `src/server/server.ts`, `src/server/types.ts`

1. `ChatHost` (`chat.ts:118`): add
   ```ts
   /** The marked range (I / O) and what is inside it, for the `<editor>` block (core/describe-moment.ts). */
   range(marks: Marks, t: number): string[];
   ```
   Implemented in `server.ts` next to `moment` (line 2181), with the same
   `resolveTimeline(lp.project, media, { skipMissing: true })` in a `try`; make one small local
   function that both use.
2. `contextBlock` (`chat.ts:1424`): replace the two `marked range` lines with
   ```ts
   lines.push(...h.range(marksOf(p, c), t));
   ```
   and add, exported (the tests call it):
   ```ts
   /**
    * The marks a message goes with. What the page sent, cleaned (it may send anything); a page
    * that sent a context without marks has none to show (Edit with AI working on something else
    * than the marked range: Package G); with no context at all, the ones saved in the project.
    */
   export function marksOf(p: Project, c: ChatContext | undefined): Marks {
     return cleanMarks(c ? c.marks : { in: p.editor?.in, out: p.editor?.out });
   }
   ```
3. `types.ts`, the user `ChatItem` (line 255): add
   `/** The marked range the message went with (I / O), when there was one. */ range?: { in?: number; out?: number };`
   and in `ChatSession.send` (`chat.ts:2440`), in the item pushed:
   `...(range.in !== undefined || range.out !== undefined ? { range } : {})` with
   `const range = marksOf(this.host.project(), context);`. Items are saved whole
   (`save()`, line 1800): nothing else to do; old conversations simply lack the field.
4. **The system prompt** (`chat.ts:1169`): replace the bullet that starts "Each user message
   starts with an <editor> block" with:

   > - Each user message starts with an <editor> block: the EXACT time of the playhead on the
   >   timeline and what is on screen at that instant (clips top to bottom, subtitle, audio), the
   >   selection (the clip, subtitle or transition selected on the timeline, with track and
   >   times), the active track (the layer the user is working on) and the marked range: the
   >   stretch the user marked with In and Out, with its length and the clips and subtitles inside
   >   it, or "marked range: none". "Here", "now", "this clip" and "on this layer" refer to the
   >   block: what you create without other directions goes on the active track, and "this clip"
   >   is the selected one. With a range marked, "this part", "this stretch", "this range", "the
   >   selection" and a request that names no place ("cut this", "caption this", "what is said
   >   here?") are about the marked range: not the whole edit, and not only the playhead's
   >   instant. With none marked they are about the selected clip, else the playhead's instant.

   The size guard of `test/chat-flow.test.ts` ("the base skill is in every system prompt…") will
   need its `GROWN` raised by what this and E.5 add: measure it, raise it by that, and say why in
   the comment next to it, as the earlier features did.
5. **`get_project`'s description** (`chat.ts:299`): add one sentence at its end: "`project.editor`
   holds the user's playhead and In / Out marks as last saved (up to a second behind; the playhead
   is not saved while playing)."

### E.4 What is deliberately not done

- No new tool. Mid-turn, `get_project` gives `project.editor` (marks are saved 0.8 s after they
  change); the `<editor>` block of the next message is exact.
- `src/core/project-diff.ts` keeps ignoring `editor` (`<since-last-turn>` is about the video).
- Nothing new leaves the computer: times and clip names of the edit already go with every
  message. `assets/terms/terms.txt` needs no change.

### E.5 The base skill: `assets/agent-skills/chriscut/SKILL.md`

After the section "## Marked frames" add (the prompt says what the block holds; the skill says
what to do with it; do not repeat one in the other):

```md
## The marked range

The person marks a stretch of the timeline with In and Out (the keys I and O, or by pulling the
two ears of the playhead). Every `<editor>` block has it as `marked range:` with what is inside.
It is how they point at a part of the edit without describing it.

- A request about "this part" with a range marked is about that range only. Work inside its
  times: read what is said there (`get_script`, the words between its two times) before cutting,
  caption only it, put the music or the animation over exactly it. Say the range back in your
  answer as a time link.
- "Export this part" is `render_video` with the range's `start` and `end`.
- `marked range: none` and the request needs a stretch ("cut this part"): use the selected clip
  when there is one; else ask which part, in one line.
- The marks are the person's. Change `editor.in` / `editor.out` only to show them a stretch you
  are talking about, or to clear them in the same change that removed or moved what they marked
  (the times would point at something else).
```

Everything it names exists today (`get_script`, `render_video` with `start` / `end`, the `editor`
fields): keep it so (`test/agent-skills.test.ts`).

### E.6 The chat shows what goes with the message (`web/src/ui/chat.ts`, `web/src/main.ts`)

- **`ChatEnv`** (`chat.ts:39`): add
  `/** The marked range as the timeline shows it, with its label (main.ts formats the times). */ markedRange?(): { label: string } | null;`
  `main.ts` gives it: `markedRange: () => { const r = marksRange(marks(), engine.duration); return r ? { label: `${fmtTime(r.start, engine.fps)} → ${fmtTime(r.end, engine.fps)}` } : null; }`.
- **The composer's chip:** a field `private rangeChip = h("div", { class: "chat-range", hidden: true })`,
  placed in the composer between `this.chips` and `this.input` (`chat.ts:219-220`); content: the
  `markIn` icon, the label, the `markOut` icon; `data-tip` = `t("chat.rangeTip")`. A public
  method `marksChanged()` reads `this.env.markedRange?.()` and shows or hides it, writing the DOM
  only when the label changed.
- **`context()`** (`chat.ts:343`) is not changed: it passes the `marks` that `main.ts` gives.
  Which marks those are inside Edit with AI is Package G's job (until G is built, the journey's
  messages carry the timeline's marks, as today).
- **`main.ts`:** `marksChanged()` (C.4) also calls `chat.marksChanged()`; `applyView()` and
  `engine.on("timeline")` call it too (next to `rangeChip.update()`). **Not** from the `time`
  event: the chip does not show the playhead (it would change 60 times a second for nothing; the
  tooltip says the playhead's position goes too).
- **The sent bubble** (`itemEl`, `case "user"`, `chat.ts:1371`): after the guide tags
  (line 1396), when `item.range` has a mark, a `div.msg-tags` with one `span.range-tag`:
  icon, `<in> → <out>` (a missing side is left empty: `00:14:18 →`), icon. Times with the
  project's fps through a new `ChatEnv.timeLabel?(t: number): string`
  (`main.ts`: `(t) => fmtTime(t, engine.fps)`; without it, `timecode(t)` from
  `src/core/describe-moment.js`).
- CSS: the "assistant" block of the mock, in `web/src/style.css` next to `.chat-guide-tags`
  (line 727).

| Key | en | pt |
|---|---|---|
| `chat.rangeTip` (new) | Goes with your message: the assistant sees this marked range and where the playhead is | Vai junto com a mensagem: o assistente vê este trecho marcado e onde o cursor está |

### E.7 Tests

**`test/marks-core.test.ts`** (pure, `describeRange` on a small project built in the test:
three clips on two tracks and four subtitles, `resolveTimeline` for `tl`):

| # | Case | Expect |
|---|---|---|
| R1 | no marks | exactly `["marked range: none"]` |
| R2 | `{ in: 1, out: 3 }`, `t = 0.5` | line 1 matches `^marked range: 00:01\.000 → 00:03\.000 \(1\.000 s to 3\.000 s, 2\.000 s long, frames 30 to 90 at 30 fps\)$`; line 2 is `the time above is before the marked range` |
| R3 | the same with `t = 2` and `t = 3.5`; `t = 1` and `t = 3` | `inside`, `after`; the two ends are `inside` |
| R4 | only `{ in: 1 }` on a 4 s edit; only `{ out: 3 }` | the first line ends with `, only the In is marked: it runs to the end of the edit` and holds `→ 00:04.000`; the other with `only the Out is marked: it runs from the start of the edit` and starts at `00:00.000` |
| R5 | the clips | one `- clip "<id>"` line per clip that overlaps, none for a clip outside; a clip that only touches the range's end (`c.start === end`) is not listed; top track first |
| R6 | 15 overlapping clips | 12 clip lines and `- and 3 more` |
| R7 | subtitles | `subtitles in the marked range: 1 to 2 (2), from "…" to "…"`; a range over none: `subtitles in the marked range: none`; `subtitles.hidden`: no subtitle line |
| R8 | `tl = null` | the first two lines only |
| R9 | no line of any case contains `playhead` | |

**`test/chat-flow.test.ts`** (server only, with its `say()` helper; `makeSample(dir, { long: false })`
is 4 s with clips `c1` 0–2, `c2` 2–4, `c3` 1–3):

| # | Message | The prompt the fake agent received |
|---|---|---|
| F1 | `context: { time: 2.5, marks: { in: 1, out: 3 } }` | contains `time: 00:02.500`, and `marked range: 00:01.000 → 00:03.000 (1.000 s to 3.000 s, 2.000 s long`, and `the time above is inside the marked range`, and a line `- clip "c1"` and one `- clip "c3"`; `<editor>` is before the user's text |
| F2 | `context: { time: 0.5, marks: {} }` | contains `marked range: none`, and `time: 00:00.500` |
| F3 | `context: { time: 1, marks: { in: 3 } }` | `only the In is marked` |
| F4 | no `context` at all, after `PUT /api/project` wrote `editor: { playhead: 1.5, in: 0.5, out: 3.5 }` | `time: 00:01.500` (the saved playhead) and `marked range: 00:00.500 → 00:03.500` (**falls back to the file**) |
| F5 | `context: { time: 1 }` (a context without marks), same file as F4 | `marked range: none` |
| F6 | `context: { time: 1, marks: { in: "x", out: null } }`, then `{ marks: { in: 5, out: 2 } }`, then `{ marks: "boom" }` | status 202 each time, the turn ends (`idle()`), `marked range: none` / `only the In is marked` / `none`: **a bad value never breaks a message** |
| F7 | `GET /api/chat` after F1 | the user item has `range: { in: 1, out: 3 }`; after F2 the item has no `range` |
| F8 | the system prompt (`agent.calls.at(-1).options.systemPrompt.append`) | contains `"marked range: none"` and `are about the marked range`; contains `## The marked range` (the base skill) |
| F9 | the existing assertion `expect(second).not.toContain("playhead")` | still passes untouched |
| F10 | the ACP branch | the fake ACP agent (`test/fake-acp-agent.mjs`) writes every message it receives to the file named by `FAKE_ACP_LOG`; `test/markup-server.test.ts` and `test/auto-edit.test.ts` already read a prompt that way. Add, in the one that is simpler to extend, one message with `context: { time: 2, marks: { in: 1, out: 3 } }` and assert that the `session/prompt` it logged contains `time: 00:02.000` and `marked range: 00:01.000 → 00:03.000`. Both branches call the same `contextBlock`; this test is what keeps it so |

**`test/chat.test.ts`** (the real interface; add **after** the test at line 127, which reads
`agent.calls[0]`; use `agent.calls.at(-1)`):

| # | Steps | Expect |
|---|---|---|
| W1 | `seek(1)`, press `i`, `seek(3)`, press `o`, `seek(2)` | `.chat-range` is visible and its text holds the two times as the transport shows them (`fmtTime(1, 30)`, `fmtTime(3, 30)`) |
| W2 | type a message, Enter, wait idle | the prompt contains `time: 00:02.000` and `marked range: 00:01.000 → 00:03.000` and `the time above is inside the marked range`; the user's bubble has a `.range-tag` with the same two times |
| W3 | `Control+Shift+x` | `.chat-range` is hidden; send another message: the prompt has `marked range: none`; the new bubble has no `.range-tag` |
| W4 | marks set, then pull the right ear (after Package C) to make another range, send | the prompt holds the **new** range (what is on the timeline at the moment of sending) |
| W5 | play at 1× and send while it plays | the prompt's `time:` is not `00:00.000` and is within 1 s of `state().time` read right after sending |
| W6 | reload the page, open the same conversation | the `.range-tag` of W2 is still on its bubble |

**Must still pass:** `test/chat.test.ts`, `test/chat-flow.test.ts`, `test/chat-text.test.ts`,
`test/chat-steps-ui.test.ts`, `test/auto-edit.test.ts`, `test/journey.test.ts`,
`test/anim-guide.test.ts`, `test/anim-guide-ui.test.ts`, `test/markup-server.test.ts`,
`test/agent-skills.test.ts`, `test/capabilities.test.ts`, `test/tool-caller.ts`'s users
(`test/narration.test.ts`, `test/beats.test.ts`), `test/i18n.test.ts`.

**Performance:** `chat.marksChanged()` runs when the marks change, never per frame. Open the
assistant, play at 1× and run the bench: same gate.

---

## G. Edit with AI works on the marked range

**The owner's decision:** Edit with AI opened from the timeline, with a range marked, works on
that range and shows it. The journey of a new project shows none (the person has not seen the
timeline yet).

**Runs after** C (the marks are drawn, `src/core/marks.ts` exists) and E-web (the chat's chip and
`chat.marksChanged()` exist), and after D (it edits `web/src/main.ts`).

**Files:** `src/core/journey-draft.ts`, `web/src/ui/journey/journey-mode.ts`,
`web/src/ui/journey/types.ts`, `web/src/ui/journey/screens/request.ts`, `web/src/main.ts`,
`src/i18n/messages/journeyUi.ts`, `docs/AI-JOURNEY.md`, `test/journey-draft.test.ts`,
`test/journey.test.ts`, `test/journey-range-ui.test.ts` (new). **No server file changes.**

### G.1 How it rides on what exists

The Request screen already has "Where": *What is on the timeline* · *A new stretch* · *The
selection* (`paintWhere`, `web/src/ui/journey/screens/request.ts:183-211`). "The selection" is
stored as `request.scope = "stretch"` with `request.range` (the selected clips' span) and
`request.material` (their files); the plan request carries them
(`web/src/ui/journey/screens/waiting.ts:102`), the server tells the model
`scope: stretch (0:14–0:22)` (`src/server/journey.ts:1229`), and the Text step shows only the
words inside the range (`textDoc`, `src/core/journey-draft.ts:316`).

**The marked range is a fourth choice that uses exactly that path.** The only new data is which
of the two a range came from: `request.rangeFrom?: "marks"`.

| Situation when the green button is pressed | The Request screen | The assistant |
|---|---|---|
| A range is marked, no request begun yet | a fourth choice, **The marked range**, is there and **chosen**; its tooltip says the two times; the files of the clips the range crosses are the marked material | the plan is asked with `scope: "stretch"` and the `range`; in the journey every chat message (the build too) carries the range as its marks, so the `<editor>` block has the `marked range:` lines; the chat's chip shows it |
| Nothing is marked | as today: three choices, the fourth is not drawn | `marked range: none` |
| A request was already begun and kept (the "continue" bar) | its own choice stays as it was; the fourth choice is offered when a range is marked now | by its choice |
| The person picks another choice | the range is dropped from the request | `marked range: none`: the assistant is not told of a range the person chose not to work on; the chip hides |
| A new project (`newVideo`, or no clip on the timeline) | as today (that screen has no "Where") | none |
| A stretch opened again from the Stretches lane, "Redo this stretch" | as today | none |

### G.2 `src/core/journey-draft.ts` (pure)

1. The draft's request (line 75): add
   `/** The range is the timeline's marked range (I / O), not the selection's. */ rangeFrom?: "marks";`
2. `newDraft` (line 127): its options take `rangeFrom?: "marks"`, written to the request only
   together with a `range`.
3. New, exported:
   ```ts
   /**
    * The marked range as a journey works on it: its times, and the files of the clips it crosses
    * (video, audio and images, in timeline order). Null when nothing is marked or no such clip
    * crosses it: there is nothing to work on.
    */
   export function markedStretch(p: Project, sources: Sources, marks: unknown): { range: { start: number; end: number }; material: string[] } | null;
   ```
   The edit's end is `Math.max(0, ...p.clips.map((c) => c.start + lengthOf(c, sources, p.assets)))`
   (as `paintWhere` computes `tlEnd`); the range is `marksRange(cleanMarks(marks, end), end)`; a
   clip crosses it when `c.start < range.end && c.start + length > range.start` (touching is not
   crossing).

### G.3 `web/src/ui/journey/journey-mode.ts`, `types.ts`

1. `JourneyModeEnv` (line 67): add
   `/** The timeline's marks (I / O). */ marks(): { in?: number; out?: number };` and
   `/** The range this journey works on changed, or the journey opened or left: the chat's chip follows. */ marksChanged(): void;`
   The screens' context (`types.ts:53`, wired at `journey-mode.ts:1031`) gets
   `marks(): { in?: number; out?: number }` too.
2. `open()` (line 268), where the new draft is made (lines 298-306):
   ```ts
   const marked = newVideo ? null : markedStretch(p, this.sources(), this.env.marks());
   d = marked
     ? newDraft(this.file, { at: this.env.playback.time(), scope: "stretch", range: marked.range, rangeFrom: "marks", material: marked.material })
     : newDraft(this.file, { newVideo: !!o.newVideo, at: this.env.playback.time(), scope: "video", material });
   ```
   And right **before** that `if (!d || !draftBegun(d))`: a kept request on the marked range
   follows the marks as they are now, until a plan was made for it:
   ```ts
   if (d && !d.plan && d.request.rangeFrom === "marks") {
     const m = markedStretch(store.project, this.sources(), this.env.marks());
     const request = m
       ? { ...d.request, range: m.range, material: m.material }
       : { ...d.request, scope: "video" as const, range: undefined, rangeFrom: undefined, material: [...new Set(store.project.clips.map((c) => c.asset))] };
     d = this.drafts[this.file] = { ...d, request };
   }
   ```
   A draft that already has a plan keeps the range the plan was made for.
3. New public method:
   ```ts
   /** The marked range this journey works on, as the marks its messages go with (undefined: it works on something else). */
   marks(): { in: number; out: number } | undefined {
     if (!this.open_ || this.stretch_) return undefined;
     const r = this.drafts[this.file]?.request;
     return r?.rangeFrom === "marks" && r.range ? { in: r.range.start, out: r.range.end } : undefined;
   }
   ```
4. Call `this.env.marksChanged()`: at the end of `open()`; at the end of `leave()` (line 322); in
   `update()` (line 443) when `before.request.range !== after.request.range`; and after the
   draft's own undo and redo put another draft in place (the two places that use `this.past` /
   `this.future` to restore). Never from anything that runs while playing.

### G.4 `web/src/ui/journey/screens/request.ts`

In `paintWhere` (lines 183-211):

```ts
const marked = markedStretch(p, ctx.sources(), ctx.marks());
const scope = d.request.scope === "stretch" ? (d.request.range ? (d.request.rangeFrom === "marks" ? "marks" : "selection") : "stretch") : "video";
```

- the options get a fourth entry **only when `marked` is not null or `scope === "marks"`**:
  `{ value: "marks", label: t("journey.where.marks"), tip: marked ? `${fmtClock(marked.range.start)} → ${fmtClock(marked.range.end)}` : undefined }`;
- the pick handler: `if (id === "marks") return { ...x, request: { ...x.request, scope: "stretch", range: marked!.range, rangeFrom: "marks", material: marked!.material } };`
  and the three existing branches also write `rangeFrom: undefined`;
- line 99 (the request started over, which rebuilds the draft with `newDraft`): pass
  `rangeFrom: x.request.rangeFrom` along with `range`.

| Key | en | pt |
|---|---|---|
| `journey.where.marks` (new) | The marked range | O trecho marcado |

Four choices must still fit on one line (test JU9). If they do not at 1280 × 720, do not shorten
the other labels and do not invent a layout: report it under "Decisions not in the plan" with a
picture.

### G.5 `web/src/main.ts`

One function says which marks go to the assistant, and the two users of E.6 call it:

```ts
/** The marks a chat message goes with: the timeline's, or in Edit with AI the range that journey works on (none when it works on something else). */
const assistantMarks = (): Marks => (journeyMode?.isOpen ? (journeyMode.marks() ?? {}) : marks());
```

- the chat's `context` (line 271): `marks: assistantMarks()`;
- the chat's `markedRange` (E.6): computed from `assistantMarks()` instead of `marks()`;
- the journey's env (line 358): `marks`, and `marksChanged: () => chat.marksChanged()`.

`chat.ts` needs nothing for this: its `context()` already passes what `main.ts` gives, and the
chip shows whatever `markedRange()` answers, on every screen.

### G.6 `docs/AI-JOURNEY.md`

Section 9 (S1, the "Where" control): the fourth choice, when it is drawn, that it is chosen when
the journey opens with a range marked, and that a new project never has it. Line 198 (the
draft's `range`): "The selection, or the marked range (`rangeFrom: "marks"`)". Section 21.2,
item 2: add the marked range to the list.

### G.7 Tests

**`test/journey-draft.test.ts`** (pure; a project with clips `c1` 0–2 of file `a1`, `c2` 2–4 of
`a2`, `c3` 6–8 of `a3`, and a title or animation clip over 0–8 that is not media):

| # | Case | Expect |
|---|---|---|
| J1 | `markedStretch(p, sources, {})`, `(…, null)`, `(…, { in: "x" })` | `null` each |
| J2 | `{ in: 1, out: 3 }` | `{ range: { start: 1, end: 3 }, material: ["a1", "a2"] }` |
| J3 | `{ in: 3 }` | range `{ start: 3, end: 8 }`, material `["a2", "a3"]` |
| J4 | `{ in: 4.5, out: 5.5 }` (only the non-media clip is there) | `null` |
| J5 | `{ in: 2, out: 4 }` | material `["a2"]` only: `c1` ends where the range starts, it does not cross |
| J6 | `newDraft(file, { scope: "stretch", range, rangeFrom: "marks" })`; the same without `rangeFrom`; `rangeFrom` without a `range` | `request.rangeFrom` is `"marks"`; `undefined`; `undefined` |
| J7 | `textDoc` on a draft with `rangeFrom: "marks"` and a range that starts in the middle of a clip with words | only the words wholly inside the range are in the doc (the range need not sit on clip edges) |

**`test/journey.test.ts`** (server, next to the test that reads `calls[0].text`, line 217):
S1: `POST /api/journey/plan` with `scope: "stretch", range: { start: 1, end: 3 }` on a project
with clips → the scripted query's text contains `scope: stretch (0:01–0:03)`. (This path exists
today and has no test.)

**`test/journey-range-ui.test.ts`** (new, Playwright; copy the setup and the helpers `button()`,
`isOpen`, `screen`, `draft()` of `test/journey-ui.test.ts`; `makeSample(dir, { long: true })`;
the fake agent; a `leave()` helper that closes the journey the way that file does). Marks are
set with the keys I and O after `window.chrisCut.seek(t)`.

| # | Steps | Expect |
|---|---|---|
| JU1 | marks 2 → 6; click the green button | the Request screen; `[data-act="where"][data-value="marks"]` exists and has class `on`; `draft().request` has `scope: "stretch"`, `range: { start: 2, end: 6 }`, `rangeFrom: "marks"`, and `material` equal to the files of the clips that cross 2–6 (computed in the test from `store.project.clips`) |
| JU2 | the same button's `data-tip` | holds the two times (`0:02` and `0:06`) |
| JU3 | type a request, press Propose; `page.waitForRequest` on `/api/journey/plan` | its `postDataJSON()` has `scope: "stretch"` and `range: { start: 2, end: 6 }` |
| JU4 | go on to the Summary and build (as `journey-ui.test.ts:157-181` does) | `agent.calls.at(-1).prompt` contains `<journey-plan` **and** `marked range: 00:02.000 → 00:06.000` |
| JU5 | on a step where the assistant is docked (after the plan) | `.chat-range` is visible with the times of 2 s and 6 s |
| JU6 | a new journey with the range marked; click `[data-value="video"]` | `draft().request`: `scope: "video"`, no `range`, no `rangeFrom`; the fourth choice is still drawn, not `on`; pick it again: back to JU1's values |
| JU7 | no marks; open | no `[data-value="marks"]` button; `scope: "video"` |
| JU8 | marks 2 → 6, open, type a request (so the draft is kept), leave keeping it; on the timeline mark 3 → 5; open | `range: { start: 3, end: 5 }`. Leave, clear the marks (Ctrl + Shift + X), open: `scope: "video"`, no `range` |
| JU9 | marks set, open, viewports 1440 × 900 and 1280 × 720 | the four choices' boxes have the same `y` and all lie inside the control's box |
| JU10 | no marks, one clip selected, open, pick "The selection" | `range` is that clip's span and `rangeFrom` is undefined (the selection works as before) |
| JU11 | a second server on a project with files in the library and **no clips**, whose file has `editor: { in: 1, out: 3 }`; open `/?journey=new` | the journey opens by itself; no `[data-value="marks"]`; `draft().newVideo` is true and `draft().request.range` is undefined (**a new project has no range**) |
| JU12 | the last test | no page errors |

**Must still pass:** `test/journey-ui.test.ts`, `test/journey-steps-ui.test.ts`,
`test/journey-text-ui.test.ts`, `test/journey-edit-text-ui.test.ts`,
`test/journey-summary-ui.test.ts`, `test/journey-chips-ui.test.ts`, `test/journey-layout-ui.test.ts`,
`test/journey-draft.test.ts`, `test/journey-core.test.ts`, `test/journey.test.ts`,
`test/chat.test.ts`, `test/i18n.test.ts`.

**Performance:** nothing here runs while the preview plays. `marksChanged()` is called on
open, on leave and when the request's range changes.

---

## F. Docs, release notes, review

**Files:** `docs/ARCHITECTURE.md`, `docs/guide/editing.md`, `docs/guide/ai-assistant.md`
(also: Edit with AI works on the marked range), `docs/PROJECT-FORMAT.md`, `CLAUDE.md`, `release-notes/next.json`, `test/durations.json` only if
measured from a CI run (never by guess).

1. **`docs/ARCHITECTURE.md`**: line 252 (the `<editor>` block: add the range lines and
   `describeRange`); line 401 (the screen state); the preview engine's section: the rate on the
   master clock, `MAX_ELEMENT_RATE`, that backwards is still played by seeking.
2. **`docs/guide/editing.md:13`** (the I / O row: the ears, the brackets, play the range) and the
   playback keys; **`docs/guide/ai-assistant.md:9`** (the range goes with every message and is
   shown above the message box).
3. **`docs/PROJECT-FORMAT.md:423`**: `in` / `out`: "the marked range: drawn on the timeline, used
   by the render buttons, and told to the assistant with every message". No version line: the
   format did not change.
4. **`CLAUDE.md`**: add `src/core/marks.ts` to the no-Node list (if C did not), and one bullet:

   > - Preview speed and range marks (plan: `docs/PLAN-PREVIEW-SPEED-MARKS.md`): the preview's
   >   clock has a rate (`PreviewEngine.setRate`, 1 to 4, only while playing: every stop puts it
   >   back to 1; never saved), multiplied into what the pools pass to `follow.ts` (clip speed ×
   >   rate, never over `MAX_ELEMENT_RATE`: Chromium throws past 16); J / K / L, the chip and the
   >   badge are `web/src/ui/preview-speed.ts` over the pure ladder `web/src/engine/shuttle.ts`;
   >   backwards is still played by seeking, silent. Nothing of it may run per frame
   >   (`scripts/preview-bench.mts` is the gate, by hand). The marked range (`editor.in`/`out`,
   >   pure rules in `src/core/marks.ts`) is drawn by `TimelineView.drawMarks()` (never by a full
   >   render, never from `setTime`), set by I / O, by the playhead's ears and by the brackets;
   >   every change goes through `setMarks()` in `web/src/main.ts`, which tells the timeline, the
   >   transport's chip and the chat. The assistant reads it in every `<editor>` block
   >   (`describeRange` in `src/core/describe-moment.ts`; never the word "playhead" there) and
   >   the base skill's "The marked range" says what to do with it: keep the three in step.
   >   Edit with AI opened with a range marked works on it (`markedStretch` in
   >   `src/core/journey-draft.ts`, the Request screen's fourth "Where" choice,
   >   `request.rangeFrom: "marks"`, `JourneyMode.marks()` for the chat's context); a new
   >   project's journey never does.
   >   Covered in `test/shuttle.test.ts`, `test/video-pool.test.ts`, `test/sound-pool.test.ts`,
   >   `test/preview-speed-ui.test.ts`, `test/marks-core.test.ts`, `test/range-marks-ui.test.ts`,
   >   `test/chat-flow.test.ts`, `test/chat.test.ts`, `test/journey-draft.test.ts` and
   >   `test/journey-range-ui.test.ts`.

5. **`release-notes/next.json`** already has six highlights, the maximum
   (`test/app-update-core.test.ts`: at most 6, titles ≤ 60 characters, texts ≤ 200, four
   languages). **Ask the owner** which to merge; the proposal, if they have no preference:
   - highlight 5 becomes "Flip, freeze, reverse and a faster preview": "Mirror a clip, hold a
     frame (Shift+F) or play it backwards. Press L again to watch at 1.5× up to 4×, with sound."
   - highlight 6 becomes "Show the assistant what you mean": "Press P to mark a frame, or pull
     the playhead's ears to mark a stretch: the assistant sees it."
6. **The public site** (`chriscut-site`) has nothing to change (no new data leaves the computer).

### F.1 The reviewer's checklist

Run on the merged result, on a real machine, with a real video of a few minutes with speech:

- [ ] `npm run typecheck`, then the whole suite (`xvfb-run -a npm test` on Linux), green.
- [ ] `scripts/preview-bench.mts` at 1× on `main` before the work and on the result: the gate of
      section 3 holds. Numbers in the note.
- [ ] L five times: 1.5×, 2×, 2.5×, 3×, 4×, speech understandable at 2×, sound present at 4×.
- [ ] J from 4× walks down to pause; J again plays backwards, silent.
- [ ] Space at 3×, Space again: 1×. K the same. The chip says 1×.
- [ ] After playing at 4× and pausing, playing at 1× sounds and looks as before (no stutter, no
      pitch change): the elements are back at their exact rate.
- [ ] A clip with `speed: 4` on the timeline, preview at 4×: no error in the console, the picture
      moves (by seeking), that clip is silent; at 2× it has sound.
- [ ] The ears are under the ruler; grabbing the playhead in the ruler never touches them.
- [ ] Pull the left ear left: the tint follows the mouse; release: marked. Pull the right ear
      elsewhere: the old range is gone, the new one is there, nothing was asked.
- [ ] I and O at the playhead still work, playing or paused. Ctrl + Shift + X clears.
- [ ] Ctrl + Shift + Space plays the range and stops on its end.
- [ ] Mark a range, write "what is said in this part?" to the assistant: it answers about that
      stretch only. Clear the marks and ask again: it asks which part or uses the selected clip.
- [ ] The chip above the message box shows the range; the sent message keeps its tag.
- [ ] Text mode ("All tracks" on): ears and range work.
- [ ] Mark a range, press Edit with AI: "The marked range" is chosen on the Request screen, the
      plan and the Text step are about that stretch only, the chat's chip shows it. Pick "What is
      on the timeline": the chip goes and the plan is about everything. With nothing marked the
      choice is not there. A new project's journey never shows it.
- [ ] The sequence editor: the speed chip is hidden, J / K / L work as before.
- [ ] Portuguese, Spanish and Chinese: every new text is translated, nothing is cut off.
- [ ] Windows and an Apple Silicon Mac (the installers' Electron): sound at 4×, the ears' drag,
      Ctrl / Cmd + Shift + Space.

---

## Found on the way (not part of this plan; for the owner to decide)

- `PreviewEngine.pause()` clears `held` **before** it reads `clockTime()` (`engine.ts:181-185`).
  Pausing during the short hold right after Play (the clock waiting for the sound to start) then
  counts the held time as played: the playhead lands up to that much later than where Play was
  pressed. Reading the time first and clearing `held` after would fix it. It exists today and
  this plan does not change it.
- The sequence editor's help text says its playback keys are "as on the timeline"
  (`shortcuts.seqPlayback`); after this plan the timeline has six speeds and the sequence three.
