# Text workspace: final review

Reviewed: worktree at `54ab890` against base `b811234` (latest release tag `v0.5.0`). Four slices: process, journey (S0–S3), editor (S3, E1–E4), quality (core, render parity, performance).

## Verdict

**Not ready to merge.** After merging the duplicate findings from the four reviewers, there are **2 blockers** and **10 majors**, plus 19 minors.

The blockers:
- S1b never transcribes a file that has no transcript yet. It spins forever.
- In Text mode, no focused button, switch or radio can be activated with Enter or Space, so a keyboard-only person cannot finish the journey.

The 4.2 test command is also red. The E2 Captions tests fail in about 1 of 3 runs, and a `live.test.ts` case was already failing before the redesign. Section 4.4 forbids merging while that is so.

Most other items pass:
- Process, file ownership, tests, format, pure modules, shortcuts and docs all pass.
- Undo works: one undo per decision, and undoing the whole journey restores the project by value.
- The project is never changed before the person confirms.
- Layout widths and footers are correct.

The majors are in these areas:
- The shell: caption bar, job list and chat intro shown in Text mode.
- Failure handling of the AI pass.
- Sound events turned into captions.
- Cut head and tail of a clip without a `transcript` id disappear from the text.
- Caption generation is quadratic and freezes the UI for 60-minute projects.
- Tests too weak to catch these defects.

## Commands

| Command | Result |
|---|---|
| `npm run typecheck` | EXIT 0 (tsc node + web clean) |
| `npm run build` | EXIT 0 ("licenses: 256 npm packages and 10 components") |
| `TEST_WORKERS=2 xvfb-run -a npx vitest run` | **EXIT 1**: "Test Files 2 failed \| 71 passed (73) / Tests 5 failed \| 977 passed \| 2 skipped (984) / Duration 805.06s" |
| `git fetch --tags` → `npm run check:doc-version -- --base v0.5.0` | EXIT 0: "Since v0.5.0: format 0.0.1 → 0.0.2 (not released yet). Project format 0.0.2 (schema 58eda3de8032…): ok." |
| `grep -R "not implemented" src web/src` | no output (exit 1), so there are no stubs |

The 5 failing tests:
- `test/text-captions-ui.test.ts`, 4 E2 tests: typing fixes the text (line 481, `items[0].text.startsWith("Oi ")` is false), Enter splits, Next long line, Key words only.
  - Alone, the file failed 1 of 5 runs ("4 failed | 17 passed"). Counting the full run, it fails about 2 of 6 runs.
- `test/live.test.ts` "a passing capture failure (no picture yet) is tried again, never drawn unscaled".
  - Alone on `54ab890`: 1 failed | 12 passed.
  - Alone on base `b811234`: 2 failed | 11 passed. So it was already failing before the redesign.

## Checklist

| Item | Status | Evidence |
|---|---|---|
| 4.2 commands | **fail** | typecheck, build, doc-version and grep are clean. vitest is red: E2 captions tests fail intermittently, and `live.test.ts` was already failing on base. |
| 1 File ownership | pass | Per package `git diff --name-only M^1...M^2`. Every file outside a package's list has a reason in its hand-off (P1, P5, P12, P13d). Orchestrator commits (prep2 merge, 1d6513a, 7ccdd5c, 5dd811a) have only commit messages (minor). |
| 2 No deleted/skipped tests or removed assertions | pass | No file deleted. No skip/todo/only added (only `it.runIf(!!SHOTS)` on a new screenshots test). it/expect counts never fell. The 3 intentional assertion changes are tied to W9/W16/W17. |
| 3 No real services in tests | pass | All fetches are local or fake. Exception: `test/text-more-ui.test.ts:102` starts the server without `agentQuery` (minor). |
| 4 Hand-offs and decisions | pass | 19 notes, each with "Decisions not in the spec". All read and judged. Rejections are listed below. |
| 5 Screen control tables (S0–S3, E1–E4) | **fail** | Inventories match the tables. Gaps: S1b blocker on untranscribed files; caption bar, job list and chat intro shown where no table lists them; S1b find field visible early; Words per line opens on 5. E3 and E4 pass. |
| 6 Layout widths | pass | 1360 px: content 800, preview 270, assistant 290. 1100 px: content 540 (min 520), nothing wraps. S3 scrolls sideways at 1100 as 3.3 allows. |
| 7 Footers | pass | Every footer text matches the spec. Cuts opens on Manual at every entry. Minor: the next button keeps its loading look after an S2b failure. |
| 8 Cancel and failure | **fail** | Cancel works everywhere (DELETE sent, agent abort seen). Failure works on S1b and S2b. On S0b/S1c a failed AI pass is shown as success, or freezes for over 90 s. A failed re-pass empties the later review. |
| 9 Nothing applied without confirmation | pass | Project unchanged by value and undo depth unchanged on S2c entry, on toggles, on Keep, in Automatic S2c and on Cut nothing. Review next adds exactly +1 undo. |
| 10 Undo of a whole journey | pass | Ctrl+Z after flows A, C and E restores the start by value (3, 2 and 1 presses). An untouched S1 adds no undo. |
| 11 Edit by text keeps captions in step | partial | Clip times and captions are correct after deleting a head or tail. But on clips without a `transcript` id the deleted words vanish from the text (no strike, no pill, so Restore cannot reach them). |
| 12 Text selection and E1 tools | pass | Plain drag selects. I-beam cursor. The selection row does not move. Cut, Paste and Trash work. As spoken/Clean is view-only (project byte-identical, undo depth unchanged). |
| 13 Live previews and D2 last look | partial | Hover previews change nothing. Switches remember their values. Font menu works. Save/apply look works, and D2 carries the look to a new project. Gaps: no frame on existing captions in S3/E2 until clicked; transcribe-in-place captions ignore the last look. |
| 14 AI suggestions per step, carried across files | pass | Chips appear on the right screens. The second file's prompt contains the first file's suggestions. Not asserted end to end (only in `transcribe.test.ts:451`). |
| 15 No rejected features | pass | No glossary, speaker, take picker or outline UI. The hits are only comments, prompt text and the old diarization mark. |
| 16 Languages | **fail** | `i18n.test.ts` green. No key names and no English text in pt-BR/es/zh-CN. Text is cut off in S3: es "Mi estilo" shows as "M"; style meta lines and animation names are clipped in pt, es and en. |
| 17 No text clutter | **fail** | The screens add no fixed text of their own. The docked chat empty state adds an intro, a credits box and 5 more "Try:" prompts on every screen. |
| 18 Render matches preview | partial | `preview.test.ts` 23/23. A rendered journey result matches the preview (zoom alternation, caption text and place). The render is one frame ahead after a text cut. This comes from seek rounding in render code that the redesign did not change. |
| 19 Format | pass | 0.0.2 is unreleased, and both fields went into it. Fingerprint, table and schema are regenerated and identical. A 0.0.1 file opened through Text mode stays unchanged (no new keys, undo 0). |
| 20 Pure modules and paths | pass | Core and schema files import no Node modules. Server code uses `path`. Web code splits file names on both separators. |
| 21 Keys vs "?" list | pass | The Text group lists T, Esc, ←/→, clicks and the S2c keys. Dispatch matches. Esc does not leave Text mode (A5). |
| 22 Skill and docs current | pass | No references to the floating window remain. The chriscut-subtitles skill, ARCHITECTURE.md, the transcription guide and CLAUDE.md are updated. PLAN-TEXT.md is marked superseded. |
| 23 Windows/Mac | partial | Static checks pass, and the `packaged.test.ts` "packaging" test is green. The "packaged app" test was skipped (no packaged build here). |
| 24 Performance, 60 minutes | **fail** | Editor first paint 305–388 ms and review first paint 230–309 ms (both pass). Review → Captions freezes 9.2–10.2 s, and each S3 "Everything" click takes about 4 s (quadratic `nextId`). A correction commit takes 251–285 ms. |
| 25 Keyboard and accessibility | **fail** | Tab order and roles are right. Enter/Space cannot activate buttons, switches or radios in Text mode. Arrows on the cap-what radios step the video. No focus ring on the text area or the colour/scrub inputs. |
| 26 Core correctness | partial | Invariant script and 90/90 core tests green. Decisions are one `store.apply` each. Gaps: the W1 hole in the web draft, and a stale `autoZoom` marker after manual scale edits. |

## Send-backs

### Blockers

**B1 — steps: S1b never transcribes an untranscribed file**
- Where:
  - `web/src/ui/text-steps/passages.ts:305` and `:321` (`showTranscribing`)
  - `web/src/ui/text-steps/transcribing.ts:46` (`fileState`)
- Problem:
  - `fileState()` returns `{kind:'queue'}` for a file with no job and no transcript.
  - `showTranscribing()` treats that as a running job, so `begin()` is never called.
  - No `GET /api/transcribe/engines` and no `POST /api/transcripts/:id` are ever sent.
  - The busy card spins forever (3:32 observed, 0 requests).
  - Marking passages of a new library file, the screen's main case, is impossible.
- Expected:
  - S1b: "If the file has no transcript yet, it is transcribed right here": busy card (pattern 2), then the text as it becomes ready.
  - Add a UI test on an untranscribed file that asserts the POST is sent.

**B2 — shell: Enter/Space cannot activate controls in Text mode**
- Where:
  - `web/src/main.ts:712`: `if ((e.key === " " || e.key === "Enter") && el.closest("button, input, label")) e.preventDefault();`
  - `textModeKey` (`main.ts:816`), which sends Space and the arrows to the transport.
- Problem:
  - Enter does nothing on journey-next, cap-upper, cap-font, text-more or text-finish.
  - Space on journey-next plays the video.
  - ArrowLeft/Right on the cap-what radios step the video.
  - The line was written for Timeline mode and predates the redesign, but Text mode depends on it.
- Expected:
  - Item 25: every screen can be completed with Tab, arrows, Space and Enter.
  - In Text mode, Enter/Space activate the focused button, switch or radio. Space means play only when focus is on the text, the body or the transport.
  - Arrows move between the radios of a `role=radiogroup`.

### Majors

**Shell**

- **M1 — Caption toolbar shown on every Text mode screen.** (Found by all three UI reviewers.)
  - Where: `web/src/ui/text-mode.ts:396`, `:405` (`enter()` moves `#captionBar` into the preview column and calls `captionBar.show(true)`). Also P1's decision.
  - Problem:
    - The Timeline caption bar (font, size, B, colour, letter spacing, lines, animation, looks, star, reset) sits above the preview on S0–S3 and E1–E3, including on projects with no captions.
    - It pushes the video down.
    - On S3 it contradicts the panel: the bar shows "Inter" and "No animation", the panel shows "Work Sans" and "Highlight".
    - `data-act="cap-font"` appears twice.
  - Expected:
    - 3.4 and every prototype picture show only Preview, the preview, and play + time. 3.3's node list only says where the node lives.
    - Keep it moved but hidden in Text mode (or ask the owner about E1/E2).
    - Update only the locate lines in `script-ui.test.ts:128` and the transcription-ui caption-bar test.
- **M2 — The job list floats over the assistant column.**
  - Where: `web/src/styles/text-shell.css:63` (`body.texto .jobs { right: 12px; }`). Seen on S0b, S1c and S2b.
  - Problem: the transcription and analysis toasts cover the assistant header, the chips line and the first chip. They also repeat the loading state already shown in the content column.
  - Expected:
    - Rule 4 and 3.5: the assistant column and its chips are always visible.
    - Pattern 5: work that continues shows as a top chip left of the Assistant button.
    - Hide or move `.jobs` in Text mode.
- **M3 — The chat empty state adds fixed text and extra prompts.**
  - Where: `web/src/ui/chat.ts` intro and examples, docked by `text-mode.ts:404-406` with `{context:'text'}`.
  - Problem:
    - A second header ("… · Text" with history and new-chat buttons).
    - The intro "… works on the text with you:" plus 3 lines.
    - The credits box.
    - A "Try:" list of 5 more prompt buttons.
    - The assistant, model and effort selects.
  - Expected:
    - 3.5: header, caption line, up to 3 chips, then the conversation with the field at the bottom.
    - Rule 7 and CLAUDE.md "no text clutter".
    - In context `text`, hide the intro, the examples and the duplicate header.

**Steps**

- **M4 — A failed AI pass looks like success on S0b and S1c.**
  - Where:
    - `web/src/ui/text-steps/auto.ts:118-125` (`analysed()`), `paint`, `failedFile`
    - `web/src/ui/text-steps/transcribing.ts` rows
    - Server: `src/server/transcribe.ts:353-358` keeps the transcript, writes `analysisError` and ends the job as done.
  - Problem:
    - S0b and S1c never read `analysisError`; only `finding.ts` does.
    - With a failing agent, Automatic opened S2c by itself showing "0:11 → 0:11" and every kind "0 · stays", with no reason and no Try again.
    - In another run, S0b sat on "reading take1.mp4 · 0" for over 90 s.
    - S1c shows such a file as "ready".
  - Expected: S0b "If a job fails: pattern 6 inside the busy card" (reason in plain words, Try again, a way forward without the AI). Rule 5: never a frozen screen.
- **M5 — A failed re-pass with instructions empties the review.**
  - Where:
    - `web/src/ui/text-steps/finding.ts:203-206` (failure path) vs `:321` (cancel)
    - `web/src/ui/text-steps/cuts.ts:186-194` (`reviewScripts`)
  - Problem:
    - On failure the file stays in `cutsSession.fresh` with an empty partial. Only `cancel()` clears it.
    - `reviewScripts()` then replaces the stored cuts with `[]`.
    - Back, then Standard without instructions, gives S2c with 0 cuts (6 before) and every switch disabled. Only a reload brings them back.
  - Expected:
    - Section 4: "Nothing found by a cancelled or failed job is lost".
    - X9: a failed or cancelled re-pass brings back the earlier full analysis.
    - Clear `fresh` on failure, as cancel does.

**Core**

- **M6 — Sound events become captions.**
  - Where: `src/core/script.ts` `captionsFromScript` (token filter near line 1098 skips only cut and pause tokens).
  - Problem:
    - S3 "Everything" produced `[Música]` caption words, and "(cough)" merged into "(cough) It is very".
    - The behaviour is old, but the journey now makes it the default result of S3 and Automatic.
    - P13d left this open.
  - Expected:
    - S3 "Everything: Every spoken word is captioned". 6.1/E1.1: Clean hides sounds.
    - Skip `event` tokens. Cover it in `test/script-core.test.ts` and text-journey-ui.
    - The owner may confirm.
- **M7 — A deleted head or tail vanishes from the text on clips without a `transcript` id.**
  - Where:
    - `src/core/script.ts` `buildScript` around line 107 (`fromTranscript.has(c.asset) && c.in > EPS`) and `gapAfter`
    - `test/script-ui.test.ts` section-7 test, whose clip has `transcript: "t1"`
  - Problem:
    - Deleting the first or last sentence leaves no strike and no "✂ N s removed" pill, so Restore cannot reach the words. Only Ctrl+Z can.
    - These clips are the normal case: library clips, and every file kept or added by S1 (`applySources` deletes `transcript`).
  - Expected:
    - E1.3: removed words shown struck or as a pill, and selecting them enables Restore.
    - Spec 7: the first sentence shows struck after Delete.
    - Show the cut opening and tail for every speech clip, and add the UI test on a clip without `transcript`.

**Captions**

- **M8 — The E2 Captions tests fail intermittently (4.2 red).**
  - Where:
    - `test/text-captions-ui.test.ts:481`
    - Code: `web/src/ui/caption-lines.ts`, typing commit around line 968 (per P13b.md)
  - Problem:
    - Four E2 tests fail together. After typing "Oi" over word 0 and pressing ↓, `items[0].words[0].text` is "Oi" and `transcriptEdits` is `{"0":"Oi"}`, but `items[0].text` does not start with "Oi ".
    - So either the commit desyncs the caption's text from its words, or state leaks from the earlier S3 tests' last look.
    - It also fails without other files running in parallel.
  - Expected:
    - 4.4: never merge with a red 4.2 command.
    - One `store.apply` that keeps `items[].text` and `items[].words` consistent.
    - Find the cause. No retries, no weaker assertion.
- **M9 — Caption generation is quadratic, so 60-minute projects freeze.**
  - Where:
    - `src/core/script.ts:1140` (`nextId("s", ids)` inside `groups.forEach`)
    - `src/core/edit.ts:44` (`nextId` builds a new Set on every call)
    - Reached through `web/src/ui/caption-lines.ts:56/67` from `captions-step.ts:128-135`, `:193`, `:201` and `review.ts:89`.
  - Problem:
    - 9 000 words: Review → Captions takes one long task of 8 988–9 949 ms, with 8.5 s of self time in `nextId`.
    - Each S3 "Everything" click takes 4 066 and 4 314 ms.
    - The preview map closure is new on every call, so the `shownProject` memo never hits.
  - Expected:
    - Item 24: no visible freeze.
    - Make ids in O(n) (one Set plus a running counter).
    - Memoise the S3 draft per (project, look, doc).

**Tests**

- **M10 — The suite asserts too little to catch B1, M4, M5 and M7.**
  - Where: `test/text-sources-ui.test.ts:243` (uses a transcribed file), `test/text-cuts-ui.test.ts`, `test/text-journey-ui.test.ts`, `test/script-ui.test.ts` section 7.
  - Problem: no test covers any of these:
    - S1b on an untranscribed file.
    - An AI-pass failure in S0b or S1c.
    - The review after a failed re-pass.
    - The second file receiving the first file's suggestions, end to end.
    - A text cut on a clip without `transcript`.
  - Expected: rule 13 and items 8/14. Add these cases.

### Minors

**Tests and process**

- **m1 — `test/live.test.ts:258` was already failing on base.** "a passing capture failure…" fails on `b811234` too, but keeps 4.2 red. Fix it in its own change (live preview engine), or have the owner accept it explicitly. Do not skip it.
- **m2 — `test/text-more-ui.test.ts:102` has no fake agent.** The server starts without `agentQuery`, and the highlights route is only mocked with `page.route`. Pass `agentQuery: fakeAgent().query`.
- **m3 — Orchestrator changes have no hand-off note.** Prep2 merge `313461d`, `1d6513a`, `7ccdd5c` and `5dd811a` have only commit messages. `5dd811a` changes the P13c-owned `text-screen.ts` and `captions-step.ts` (X8 recompute, X10 drag-at-Next). Add a note (for example `docs/text-journey/handoff/ORCH.md`) that lists them with reasons (AGENTS 4.3 items 1 and 4).

**Server**

- **m4 — "Transcription: Transcription: <file>" in the job list** (found by three reviewers; already in the code before the redesign).
  - Where: `src/server/transcribe.ts:185` and `web/src/main.ts:902` both add the prefix.
  - Fix: one prefix. Either the server sends the bare file name, or the client does not wrap it again.

**Steps**

- **m5 — `[hidden]` is overridden by display rules.**
  - Where: `web/src/styles/text-steps-a.css:81` (`.tsa-find-row`) and `:9` (`.tsa-btn`).
  - Problem: the S1b find field shows before pas-find is pressed. The original Suggest button stays visible and clickable next to its busy pill. A second click orphans the first job, which is then never cancelled.
  - Fix: add `[hidden]{display:none}` for these classes.
- **m6 — The S2b footer after a failure.**
  - Where: `web/src/ui/text-steps/finding.ts:457-460` and the step note.
  - Problem: the grey busy next button, "Opens by itself when ready" and "Cuts 100%" stay. The red card shows the raw "ECONNREFUSED: …".
  - Fix: drop the loading look after a failure (3.7), and show the reason in plain words (pattern 6).
- **m7 — The S1b count line shows a total.** `passages.ts` `paintMarks` writes "1 passage marked · 0:56 of 2:20". X4 says "count only, no total length". Confirm with the owner whether "· 0:56" may stay.
- **m8 — S1c × removes the row.**
  - Where: `web/src/ui/text-steps/transcribing.ts` (trn-cancel).
  - Problem: the file stays on the timeline untranscribed, with no mark and no way to restart it.
  - Fix: keep the row as "cancelled" with Try again.
- **m9 — S2c repeats the file name.** The nav row in `review.ts` repeats the name the first file header shows right below. Do not repeat it when the header is directly below.
- **m10 — W1 hole in the web draft.**
  - Where: `web/src/ui/text-steps/sources.ts:209-216` (`ensureDraft`).
  - Problem: `startChecked` is re-derived on every reconcile. A music bed that gets a transcript while a draft is kept is removed by S1 next. Reproduced: "bed still there: false".
  - Fix: `startChecked: r.startChecked ?? f.startChecked`, plus a test.
- **m11 — `speechSeconds` counts an untranscribed music bed.**
  - Where: `web/src/ui/text-steps/sources.ts:59-71`.
  - Problem: Automatic's "mm:ss of speech" and the usual-time estimate include the bed, while `autoFiles` leaves it out.
  - Fix: use the same row filter (W1).

**Captions**

- **m12 — "Words per line" opens on 5** (found by two reviewers). `src/core/captions.ts:332` builds "My style" with `wordsPerGroup` 5. Ship it with `WORDS_AUTO` (12), as S3.2 and 6.3 say.
- **m13 — Text cut off in S3.**
  - Where: `web/src/ui/caption-style.ts` (`.csp-sname-t`, `.csp-meta`, `.cs-anim-name`) and `text-captions.css`.
  - Problem: es "Mi estilo" shows as "M". Meta lines are clipped. Animation names are clipped in pt/es/en.
  - Fix: let names wrap to 2 lines, or move the default badge or make it icon-only (item 16).
- **m14 — No frame or handles on existing captions.**
  - Where: `web/src/ui/handles.ts` `framedIndex()` and the row click in `caption-lines.ts`.
  - Problem: S3 and E2 show no dashed frame or corners until the person clicks the caption on the preview. An E2 row click leaves `store.selection` null.
  - Fix: selecting an E2 row selects its caption, and S3 frames the caption on screen.

**Editor**

- **m15 — Transcribe-in-place ignores the last look.**
  - Where: `web/src/ui/text-screen.ts` `captionNew()`/`applyCaptions()`.
  - Problem: on a project with no captions, the new captions use the schema default style, not `captionStyleLast`.
  - Fix: D2. Use `applyLastOrDefaultCaptionStyle` in the same `store.apply`.
- **m16 — Cut and Paste drop the moved words' captions** (already in the code before the redesign).
  - Where: `src/core/script.ts` `pasteSegments`.
  - Problem: the moved stretch has no captions afterwards.
  - Fix: linked captions follow the words, as `moveBlock` already does.
- **m17 — Word corrections are slow on 60-minute projects.**
  - Where: `web/src/ui/text-screen.ts:1201-1215` and `:1171`.
  - Problem: the Enter commit takes 251–285 ms. A keystroke takes 51–96 ms, because the input width relays out 9 000 words. The rev-pause input takes 145 ms.
  - Fix: re-render only the changed word or paragraph, and set the width with a fixed min-width or in rAF (item 24: under 100 ms).

**Core and render**

- **m18 — `autoZoom` survives manual scale edits.**
  - Where: `src/core/text-journey.ts:303-312` with the inspector's `updateClip`.
  - Problem: set the scale back to 1, then turn Hide the jumps off. The scale becomes 0.925926 and borders show.
  - Fix: drop `autoZoom` when scale or scale keyframes are edited (or store the base scale), and add a test.
- **m19 — The render is one frame ahead after a text cut** (already in the render code before the redesign; now hit by every text cut).
  - Where: `src/render/plan.ts:144` (`-ss`), with `in` values rounded to 1e-6 above a frame boundary.
  - Measured: at t=3.333 the render shows frame 171, the preview 170.
  - Fix: seek half a frame early and then trim, or round `in` without overshooting. Add a `preview.test.ts` case on a clip cut by text.

## Decisions in the hand-offs

### Accepted

The accepted decisions are grouped by package. "Superseded" means a later 9.2/9.3 answer replaced the decision and it was fixed; no action is needed.

- **P0**:
  - Same speed compared with `speedOf`.
  - In the clamp case the caption moves alone.
  - `apply` logs and returns false.
  - `editFailed` is used as an error message.
  - Selection is cleared before `apply`.
  - The test measures the speech track end.
- **PF**: `shadowColor` and `autoZoom` have no zod default, so no key is added on parse. `autoZoom` has no upper bound (example 1.08). Old files stay unchanged (verified, item 19).
- **P1**:
  - The `TextCtx` superset.
  - `TextScreenId`/`JourneyState` in the pure core.
  - The optional error on the text-ai event.
  - The assistant collapses as a column, with the old keys migrated.
  - Timeline editing keys are blocked while not all tracks show.
  - `register(m)` for tests.
  - The compact timeline is built in a try.
  - The open-line change in `caption-custom.test.ts`.
  - The selection chips.
  - Superseded: the top-bar breakpoint (by W17/X23).
- **P2**:
  - Unchecking a file uses `cutSource` (W2).
  - Movable rule, ids, "at the end" rule.
  - Jump-zoom neighbours and video-only zoom (W3).
  - Summary replacement (W4).
  - Seconds estimate, `reviewSavings`, `recommendLevel`.
  - At most 3 step suggestions.
  - `assetDoc` keys.
  - Superseded: the speech clip definition (by W1).
- **P3**:
  - The server drops repeated titles and shortens long ones.
  - Suggestions are required in the schema.
  - The prompt is in the interface language.
  - `suggestions: []` is stored.
  - Cancel answers `{canceled}`.
  - A cancelled re-analysis keeps the old one (X9).
  - Partial ids are a preview.
  - Chunks get only the other files' suggestions.
- **P4**:
  - The browser job id (validated per W9).
  - Extra GET routes and optional revision (W10).
  - Status codes and its own job registry.
  - Short-circuits and highlight-length retries.
  - Keyword drop and BCP 47 language.
  - POST not aborted on disconnect.
  - `ask()` copy.
- **P5**:
  - Placement saved with styles (W5).
  - A preset without `shadowColor` removes the key.
  - Delete-default fallback; `captionFont` kept in step.
  - Matching tolerance; last-look debounce (W7).
  - Shadow switch disabled while the box is on.
  - Outline/box memory; highlight vs `boxColor`; colour names.
  - Style-card hover; `fontPicker` 4th argument; panel redraw.
  - Words per line hidden for Word by word, Automatic = 12.
  - The `electron/main.ts` line (needed by D2; `desktop.test` green).
  - Superseded: the built-in names language (by W6). The `saveSettings` cast was removed by P13a.
- **P6**:
  - Suggestion ticks for switched-off cuts (W13).
  - Row data sources; speech clips (W12).
  - Sentence blocks; clips row in draft order; duration.
  - 72 px label column.
  - Optional `playing()`.
  - All-tracks state from the body class; controls kept while all tracks show (moved to the shell by P13b).
  - 300 ms polling; kind colour variables.
- **P7**:
  - `setCurrent`/`asset()`.
  - ai-busy refinements, including `onSkip` (W14).
  - Paragraphs split at 40/120 words.
  - Busy pill in place of the button; slow mark in a tooltip.
  - A failed top job stays (W15).
  - No `content-visibility`.
  - Superseded: the played-word colour (by W16).
- **PW**:
  - W1 audio-only definition and library order.
  - W4 even-spread discount on the server (X21).
  - W9 "in use" = still running (X22).
  - W11 413 `too_long` and the counting rule.
  - W6 name matching.
  - W12 draft only while the clips row shows.
  - W16 local `--sv-now`.
  - W17 shrink below 1280 px (X23).
- **P8**:
  - 27 languages from `Intl.DisplayNames` (X3).
  - A checked row goes to the end (X2).
  - Draft reconciliation, but see the rejection on `startChecked`.
  - S1c cancel shown as × plus "Cancel", and the time-left estimate.
  - S0b Custom name and usual time.
  - Live `journey.review`; 1.5 s analysis grace; `whisper.none` failure.
  - S0 chips; passages padded with `DEFAULT_PAD` and merged.
  - Module job registry.
- **P9**:
  - Kind switches in 3.8 order; one S2b row per kind.
  - Unapplied cuts stay off (X8).
  - S2b cancel scope; X9 restore.
  - Level-only marks; pause field parsing and clamp.
  - Tab only on page/text.
  - Listen vs Listen without it.
  - Usual time; target sent as typed; footer prefix.
  - Superseded: the spark badge (by the X6 star) and Automatic "Cut nothing" (by X7).
- **P10**:
  - D2 look pending until the first change or Next (X13; verified depth 0).
  - E2 rows = `subtitles.items`; long-line rule (X12).
  - Key-word captions and "Back to full captions" memory.
  - Key words loading inside S3 (X11); revision flow.
  - Commit on leaving the row; split/join rules.
  - Translate label and 12-language menu.
  - Empty-state Create captions; `showStyle`/`destroy`.
  - Secondary inert while loading; tests reset journeys; chip prompts ask for the plan.
  - (The intermittent E2 failure is sent back separately as M8.)
- **P11**:
  - `TextScreen` wraps the shell's editor module.
  - Double click selects; Fix word via the button or F2.
  - Removed text-captions, text-accept, Redo and Follow (none is in E1.1/E1.2); text-retranscribe kept (X14).
  - `sel-float-*` data-acts.
  - Pause popover preview; `data-sug` attributes.
  - Pill at 15 or more words.
  - Local pause-only suggestions (X17).
  - Switches flip review cuts; highlights read against the request's doc.
  - jumpZoom passthrough; side-tab label patch.
  - Suggestions opens a collapsed column.
  - Find searches the text in the Captions tab.
  - Passages icon "split".
  - New project trims to the words.
  - Pauses over a review (X16); "· N passages" from the draft only (X15).
- **P12**:
  - i18n keys in the render and inspector areas.
  - Translated SRT on finished non-draft renders (X19); `export.ts` unchanged.
  - Globe plus language codes in the summary.
  - Open in Text in the caption inspector head.
  - `screenLines` layout; `textScreen` only while docked.
  - Ask before cutting, everywhere (X20).
  - Level list from `LEVEL_KINDS`.
  - Superseded: the SRT as a download (by X18; P13a).
- **P13a**:
  - The SRT route on the render job; draft detection by job ids.
  - A same-name .srt is overwritten; derived projects never are.
  - Fallback on 404; derive default name.
  - zod paths inside the localised error.
- **P13b**:
  - Geometry wins over the preview map.
  - A drag commits the pending look plus the change.
  - Frame on the preview-only caption.
  - S2c keys in the "?" list.
  - Desktop-menu Render, Export and Drive leave Text mode first.
  - Settings and About stay available (they are modal dialogs).
  - Dead i18n keys removed (proved unused).
- **P13c**:
  - Steps opened alone keep a reduced footer.
  - S2b alone keeps the job as a top chip.
  - S2c alone has no Cut nothing.
  - S3 alone hides What to caption when captions exist.
  - S1 alone uses a fresh draft; S1b alone applies with one undo.
  - The S0b retry rule (X5); the S0 count is unchanged.
  - Automatic Cut nothing keeps the review off (X8).
  - The Pauses drag saves on release.
- **P13d**:
  - Three undos instead of four (X13; verified by value).
  - The comparison leaves out `editor`.
  - Flow (c) continues flow (b).
  - One fake analysis for every file.
  - The `TEXT_SHOTS` convention.
  - Library i18n fix ("transcrito") and the timeline test race fix.
  - Earlier suggestions between concurrent files are not asserted end to end. Accepted for the e2e, since `transcribe.test.ts` covers it, but see "Not checked".
- **Core refactors (quality slice)**:
  - The `syncLinked` drag guard. It also fixes an old infinite recursion.
  - `moveBlock` → `moveStretch`, the same behaviour with guards.
  - `applyJumpZoom` follows 6.1/W3.
  - `applySources` with `startChecked` in the core.
  - `suggestedCuts {all}` only widens the review's list.
  - Each decision is one `store.apply`, and `apply` returns false instead of throwing.

### Rejected

| Decision | Reason |
|---|---|
| P1 (kept by P13b/P13d): `#captionBar` moved and shown in the preview column on every screen | 3.4 and every prototype picture show only Preview, the preview, and play + time. It is clutter on screens without captions and contradicts the S3 panel. → M1 |
| P13d: sound events left in the captions, undecided | S3 "Everything" means every spoken word, and Clean hides sounds. → M6 (owner may confirm) |
| P7/P13b: the Timeline `.jobs` list floats over the assistant column (`text-shell.css:63`) | Rule 4 and 3.5 (chips always visible) and pattern 5 (top chip). → M2 |
| Quality: S3 builds the full caption draft on mount and on every preview change without a memo, with quadratic id generation | Item 24: 9–10 s freeze at 60 min. → M9 |
| P8: the S1b count line "N passages marked · a of b" | Conflicts with the binding 9.3 X4 ("count only, no total length"). → m7 |
| P8: trn-cancel removes the row | The file is silently left untranscribed, with no restart. → m8 |
| P8 (quality): `ensureDraft` re-derives `startChecked` on every reconcile | Breaks W1 when a file gets transcribed while a draft is kept. → m10 |
| Quality: the `autoZoom` marker survives manual scale edits | `removeJumpZoom` can then shrink a clip below the person's scale (6.1/6.3). → m18 |

## Not checked

- **The packaged app on Windows and Mac.** No packaged build exists in this environment. The `packaged.test.ts` "packaged app" test is `skipIf(!EXE)` and was skipped. Item 23 is checked only statically, plus the "packaging" test.
- **Real Windows/Mac machines and their ffmpeg 9.x.** Everything ran on Linux (ffmpeg 6.x, xvfb). Render parity (item 18) and the performance figures (item 24, deviceScaleFactor 1) come from that environment only.
- **Real AI, transcription and voice services.** Excluded by project rule. Every flow used the fake agent, fake whisper and fake servers, so prompt quality and real latencies are untested.
- **Earlier suggestions for files transcribed at the same time.** Whether two concurrently transcribed files should wait so the second one gets the first one's suggestions (6.2 "from the second file on") is an owner question. It is covered only for sequential files (`transcribe.test.ts:451` and the walked flows).
- **The root cause of the E2 flake (M8).** It is not established whether it is a real desync in the commit or a leak from earlier S3 tests; the reviewers only reproduced it.
- **Screen readers and high-contrast mode.** Item 25 checked roles, aria attributes, focus order and keyboard activation only, not assistive technology.
