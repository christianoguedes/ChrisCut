# Tests: how they run, how to read them, how to fix them

The standing rules for every change to ChrisCut, whoever makes it. `CLAUDE.md` ("Tests") holds the short form.

## The rule

**Nothing is pushed over a red test, related to the change or not.** A test that fails on `main` or on the branch is fixed before (or in) the push, even when the change at hand did not touch what it covers: a red `main` hides the next real break, and "it was already red" is how a suite stops being read.

- Before starting: look at the last runs of `main` (`npm run test:history`). If one is red, that comes first.
- Before pushing: the whole suite on the branch is green in CI (run it with *workflow_dispatch* on the branch, `.github/workflows/build.yml`), not only the files the change touched.
- Fixing means finding why. Never skip, `.only`, quarantine or delete a test to get green, never raise the retry count, and never loosen an assertion (a threshold, a timeout, an equality turned into "at least") without knowing what the test saw and why the new value is right. When the test is wrong (it checked an intermediate state a busy machine can skip, it read a box once), fix the test; when the app is wrong, fix the app and keep the test.
- If a fix really cannot be made in the same push, say so plainly to the person, with the failure and what is known; never present a red suite as done.

## How CI runs them

`.github/workflows/build.yml` runs `scripts/test-ci.mjs --shard N/4` on four machines (4 vCPUs each), two test files at a time per machine (`TEST_WORKERS=2`):

- **Split by time**: `test/durations.json` holds each file's time with two files at a time; files are dealt longest first to the machine with the least, so the four end together. A file missing from it counts as the median. When test files are added or get much slower, measure again: `node scripts/test-ci.mjs --durations <reports>` from the `test-report-*` artifacts of a run (or from its logs), and commit the table.
- **Retry**: vitest retries a failed test once in CI (`retry` in `vitest.config.ts`).
- **The file again, alone**: a file that still failed runs once more at the end, alone on the machine with one worker (at most 6 files; more is a broken build). UI test files share one page between their tests, so a retry over what the failed test left behind rarely recovers; the whole file from the start does. A real bug fails again.
- **The summary** (job summary and the end of the log), from `test/ci-reporter.ts`: `Failed`, `Unstable: passed only when the file ran again alone`, `Unstable: passed only on a retry`, each test with its first error and the line in the test file. The JSON report of each machine is kept 30 days as the `test-report-<shard>-<attempt>` artifact (`include-hidden-files`: `test/.tmp` is a hidden folder).

A green run with names under **Unstable** is not clean: those tests are to be fixed, not left to the retry.

## Reading the history

```
npm run test:history              # the last 20 runs of main
npm run test:history -- 40        # the last 40
npm run test:history -- 20 <branch>
```

`scripts/test-history.mjs` (needs the `gh` CLI signed in) lists each run (commit, result, the slowest machine's minutes, ✗ failed / ~ unstable) and then every test that failed or was unstable, the most frequent first, with how, the commits and its last error. Read it as:

| What the history shows | What it is | What to do |
|---|---|---|
| Fails in every run since one commit, in both tries and alone | A real break (in the app, or the test no longer fits the app) | Look at that commit's diff; fix now |
| Fails in CI every time, passes locally | A difference of environment: fonts, Chromium version (CI's Playwright Chromium vs the app's Electron), ffmpeg 6 vs 9, display size | Reproduce by changing the local condition (a smaller viewport, another font size); never "works on my machine" |
| Fails sometimes with **the same wrong value** each time | A deterministic wrong state reached by a race, not noise | Find which state; the threshold is not the problem |
| Passed only on a retry or when its file ran again | Intermittent | Fix the cause (below) |
| The same test unstable in two or more of the last ~10 runs, or several tests at once | A pattern | Stop and investigate before anything else |
| Many tests failing together in one file | One failure that left the shared page dirty | Fix the first; make the file's tests independent (`beforeEach` cleanup) |

## Finding the cause of an intermittent test

1. **Get the facts from CI before guessing.** When the error does not say what the app was doing, make the test's failure say it: catch the timeout and throw with the state (the server's jobs, the snapshot, what the screen shows, the internal state of the component). Push that to the branch and run CI on it a few times (*workflow_dispatch*). The summary will carry it.
2. **Reproduce locally under the same pressure.** Load the machine (`for k in 1 2 3 4; do (while :; do :; done) & done`), run the file in a loop, run it beside the heavy files (`preview`, `live`, `hyperframes`, `remotion`, renders) with `TEST_WORKERS=4`, shrink the viewport, slow a request with `page.route` (hold the answer until a later event arrived).
3. **Suspect the app too.** An intermittent test is often a real race the person will meet on a slow computer: an answer that crosses a newer event (fixed with `ProjectSnapshot.seq`), a redraw between a hover and a click, a late save. When it is the app, fix the app and add a test that forces the order (hold one answer with `page.route`), and check that test fails without the fix.
4. **Confirm the fix with several CI runs** on the branch (three to five in a row green and with nothing under Unstable) before pushing to `main`.

## Patterns seen here, and their fixes

- **One read instead of a wait.** `(await l.boundingBox())!`, `count()`, `textContent()` or `isVisible()` read once, while the page is still redrawing. Wait for the state: `expect.poll(...)`, `locator.waitFor()`, `boxOf` (in `test/helpers.ts`, or the file's own that retries until the element is on screen).
- **A control that shows only on hover, in a part that is redrawn** (the ✕ of an Auto edit option): hover and click inside `expect.poll` until the result is there.
- **An element at the edge of a scrolling panel** (the inspector): `scrollIntoViewIfNeeded()` before dragging or clicking by coordinates; mouse events outside the visible part land on something else. Different fonts in CI move it.
- **"Settled" judged by two equal screenshots.** A video still seeking keeps its last picture, so two shots can be equal and wrong. Wait for `window.chrisCut.engine.ready()` (every clip at its frame) before comparing (`test/compare.ts`).
- **An intermediate state a busy machine skips** (a conversation replaced by a newer one before the check). Assert the final state, or "at least", with a comment that says why.
- **An event that arrives before the page knows what it is for.** The export and render dialogs learned their job's id from the answer to their request, and dropped the job's events that came first over the WebSocket: an export of a few milliseconds stayed on its progress bar forever (seen as `drive-ui` timing out, then its retry finding the dialog still busy). After learning an id, read the current state once (`api.job`). Found by making the test's timeout print the server's jobs: the job was `done`.
- **Another process finishing its work** (the update helper writes its result, then removes the old app): when the test cannot wait for that process to end, poll each final state (`expect.poll`), never read it right after the step that precedes it.
- **A read passed on by the test (`route.fetch()`) that ends in `ECONNRESET`.** The server closes an idle connection at the moment Playwright uses it again; browsers ask again by themselves, `route.fetch()` does not. For a GET, pass `maxRetries` (it only covers that error); never for a request that changes something.
- **A helper tested in a way the app never starts it.** The update helper was a child the test waited for, while the app starts it detached: on Windows it never ran. Test the real start too, and make the failure say how far it got.
- **One page shared by a file's tests.** A failed test leaves a dialog open, a selection, a mode: every next test fails. Close dialogs and reset in `beforeEach`.
- **A check, then the read it was meant to protect.** The Remotion build refused an empty code file (one being written) in a plugin that read the file, and esbuild then read it again: emptied in between, the import compiled to `undefined` and the live page threw "A value of `undefined` was passed to the `component` prop" (`no errors in the page`, failed twice in one CI run, never alone here). And the drag's preview build had no such check. One read per file, handed to esbuild, in every build (`sourceFiles` in `src/core/remotion.ts`). A page-error list in a test says which test was running and the stack (`expect.getState().currentTestName`): "an error" alone never says which step threw.
- **A state read from the thing being replaced.** The sequence editor's Play, pressed while the animation's page was loading, started the page still in the frame; the clock ran from that old page, then went back when the new one started from the asked time, and a test that had seen `time > 0.3` stopped at 0.2 on a busy machine. The fault was the app's (`loading` in `web/src/engine/live-composition.ts`: Play and the clock wait for the new page). When a value goes backwards after a wait saw it, look for two sources of it.
- **A fake clock that still runs.** Playwright's `page.clock.install()` alone leaves the page's time flowing; a test that moves it with `runFor` and checks 100 ms before a timer fails when the machine spends those 100 ms between two reads. Pause it (`pauseAt`) so only the test moves the time.
- **A wait for the first of two things, then a look at the second.** Saving a setting writes `settings.json` and then tells the rest of the app; saving a memory writes its file, then `learning.json`, then puts its line in the chat. A test that waited for the file and read the other at once failed on a machine with a slow disk, twice in a row (a file's new contents can be read before the write that put them there has answered). Wait for each state the test checks (`expect.poll(() => getAcceleration())`, the chat's line), never for one in the place of the other.
- **A wait counted in tries.** `for (i < 400) { …; sleep 25 ms }` is "about ten seconds" alone and less than the work takes with every file of the suite beside it (a job that starts two processes: one second alone, twelve on four busy cores). Wait by the clock, as long as the suite's other waits, and make the error say where the work was (the job's status, progress and stage).
- **Fixed waits.** Never `waitForTimeout` to "give it time": wait for the state. A timing budget (how fast something must be) is measured as the best of a few tries and leaves room for a loaded machine.
- **Thresholds of pixel comparisons.** Print the measured value (`console.log` in the test, shown with `--silent=false`) and compare it with the usual one before touching a threshold: in `sync.test.ts` the usual difference was 6.5 and the failing one always 12.3, so the frame was wrong, not the threshold too tight.

## Speed

- Keep the four machines balanced (`test/durations.json`, above); the slowest one is the run's time.
- A single long test file sets a floor on its machine: split a file that grows past about three minutes into files by subject.
- Files are independent (own `freshDir`, own settings per worker): never share state between files.
- Locally: `npm test` uses up to four workers; `TEST_WORKERS` changes it, `CHRISCUT_SKIP_WEB_BUILD=1` skips the interface build when it is already built, and `npx vitest run <files>` runs only some.
