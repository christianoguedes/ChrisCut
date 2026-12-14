# Text workspace: work packages, parallel work and review

Companion of `docs/TEXT-JOURNEY.md` (the spec). That file says **what** to build. This file says **who** builds each part, **what can run at the same time**, **which files each agent may change**, and **what the reviewer does at the end**.

Section numbers like "S2c" or "6.2" refer to `docs/TEXT-JOURNEY.md`.

---

## 1. Rules for every agent

Read these before your package. They are not optional.

1. **Read first:** `CLAUDE.md` (project rules), then sections 1 to 4 of the spec, then the screens and sections your package lists. For every screen you build, look at its picture and open its prototype file (`docs/text-journey/README.md` has the index): the prototype is the visual reference, the spec is the behaviour. Match the prototype's layout, sizes and spacing; take labels and behaviour from the spec.
2. **Change only the files your package owns.** If you believe you must change another file, stop and write it under "Needs from another package" in your hand-off note. Do not edit it.
3. **Do not invent.** Labels, icons, buttons, order, states and behaviour are in the spec. When the spec is silent on a detail, copy how the existing code does the closest thing, and list it under "Decisions not in the spec" in your hand-off note.
4. **Do not build what was rejected:** glossary, "cover this with…", speaker names, take picker, topic outline, "Guided journey" button, "Redo the journey".
5. **Texts:** every text on screen comes from `t()` / `tn()` with the four languages (en, pt, es, zh) in your package's file under `src/i18n/messages/`. English and Portuguese are given in the spec; write natural Spanish and Simplified Chinese. No text is typed directly in TypeScript, HTML or CSS.
6. **No text clutter:** the only fixed texts are the ones the spec writes. Explanations go in `data-tip` tooltips.
7. **Every control has the `data-act` the spec gives it.** Tests and the reviewer find controls by it.
8. **Icons:** `icon()`, `iconButton()`, `inlineIcon()` from `web/src/ui/icons.ts`. The spark icon is only for the assistant. Remove = `trash`. Cut to move = `razor` (scissors). New icons are added only by package P1.
9. **Colours:** the CSS variables of `web/src/style.css` and the six kind colours of 3.8. Your CSS goes in your package's file in `web/src/styles/`. Do not edit `web/src/style.css` (except P1 and P13).
10. **Pure code stays pure:** `src/core/text-journey.ts`, `src/core/script.ts`, `src/core/transcript.ts`, `src/core/edit.ts`, `src/schema/*`, `src/server/types.ts` must not import Node modules.
11. **Paths:** Node's `path`, never joined by hand with `/` (Windows users).
12. **Tests never call anything real:** no real Claude, ElevenLabs, whisper or network. Use `test/fake-agent.ts` (pass your own `agentQuery` per test; do not edit the shared file), `elevenLabsFetch`, `test/fake-whisper.mjs`. Each test file uses `freshDir("<file name>")`.
13. **Never make a failing test pass by weakening it**, skipping it, or deleting an assertion. If an existing test fails because the interface moved (for example how Text mode is opened), change only the lines that open or locate things, and say so in your hand-off note.
14. **One undo per decision** (spec rule 3): one `store.apply` per user action.
15. **Before you say you are done**, run and paste the result in your hand-off note:
    - `npm run typecheck`
    - `npx vitest run <the test files of your package>`
    - the test files your package lists under "Must still pass"
    - (Linux, for interface tests: `xvfb-run -a npx vitest run <files>`)
16. **Commits:** clear English titles (they become release notes). Never run `npm version`, never create tags, never open a pull request unless the owner asks.
17. **Hand-off note** (in the pull request description or the message that ends your work), with exactly these headings: *What I built* · *Files changed* · *Tests run and results* · *Decisions not in the spec* · *Needs from another package* · *Known gaps*.

---

## 2. Waves: what runs in parallel

```
Wave 0   P0 bug fix        P1 shell and scaffold        PF project format
         (alone)           (alone)                      (alone)
            └───────────────────┬──────────────────────────┘
Wave 1   P2 journey logic   P3 analysis v2   P4 text AI jobs   P5 caption style   P6 compact timeline   P7 script view + loading
            └───────────────────┬──────────────────────────────────────────────────────────────────────────┘
Wave 2   P8 start, sources,     P9 cuts,          P10 captions step     P11 editor,          P12 assistant,
            transcribing           review            + captions tab        more actions         skill, export, docs
            └───────────────────┬──────────────────────────────────────────────────────────────────────────┘
Wave 3   P13 integration and the end-to-end test
            │
Final    R  reviewer
```

- Packages of the **same wave touch different files** and run in parallel.
- A wave starts when the wave before it is merged and `npm run typecheck` plus the full test run pass on the merged result.
- Inside a wave, a package depends only on **contracts** (types and function signatures) that P1 puts in place in Wave 0, never on another package of its own wave being finished. Until the real code lands, the stubs throw `new Error("not implemented: <name>")`.
- P0 does not block anything and nothing blocks it: start it at once and merge it as soon as it is green.

| Package | Depends on | Can run in parallel with |
|---|---|---|
| P0 Bug fix | — | P1, PF |
| P1 Shell and scaffold | — | P0, PF |
| PF Project format | — | P0, P1 |
| P2 Journey logic | P0, P1, PF | P3, P4, P5, P6, P7 |
| P3 Analysis v2 | P1 | P2, P4, P5, P6, P7 |
| P4 Text AI jobs | P1 | P2, P3, P5, P6, P7 |
| P5 Caption style | P1, PF | P2, P3, P4, P6, P7 |
| P6 Compact timeline | P1 | P2, P3, P4, P5, P7 |
| P7 Script view and loading | P1 | P2, P3, P4, P5, P6 |
| P8 Start, sources, transcribing | P2, P3, P4, P6, P7 | P9, P10, P11, P12 |
| P9 Cuts and review | P2, P3, P4, P6, P7 | P8, P10, P11, P12 |
| P10 Captions | P2, P4, P5, P7 | P8, P9, P11, P12 |
| P11 Editor | P0, P2, P4, P6, P7 | P8, P9, P10, P12 |
| P12 Assistant, skill, export, docs | P2, P3, P4 | P8, P9, P10, P11 |
| PW Designer answers | P2–P7 | P8, P9, P10, P11, P12 |
| P13 Integration | all | — |
| R Reviewer | P13 | — |

---

## 3. The packages

Each package lists: goal, spec sections, files it owns, steps, what must be true at the end ("Done when"), and tests.

### P0. Bug fix: deleting the first words (Wave 0)

- **Goal:** the head cut of a clip with linked captions works. Spec section 7, complete with cause and fix.
- **Owns:** `src/core/edit.ts` (function `syncLinked` only), `web/src/state/store.ts` (function `apply` only), `web/src/ui/text-screen.ts` (method `edit` only), `src/i18n/messages/script.ts` (add `script.editFailed`), `test/edit.test.ts`, `test/script-core.test.ts`, `test/script-ui.test.ts` (additions only).
- **Steps:**
  1. Write the three tests of section 7 first. Run them: they must **fail** (stack overflow at clip start 0; clip moved at clip start 5).
  2. Apply the two changes to `syncLinked`. Do not change anything else in that function.
  3. Make `EditorStore.apply` catch, log and return `false`; make `TextScreen.edit` show `script.editFailed` when `apply` returns `false`.
  4. Run all of `test/edit.test.ts`, `test/script-core.test.ts`, `test/script-ui.test.ts`, `test/sync.test.ts`, `test/timeline-ui.test.ts`.
- **Done when:** the new tests pass; no existing test changed; dragging a linked caption on the timeline still moves its clip (existing behaviour, covered by `test/sync.test.ts` / `test/edit.test.ts`).

### P1. Shell and scaffold (Wave 0)

- **Goal:** Text mode as a full-screen workspace with the mode switch, the three columns, the step bar, the footer and the screen registry; and every file, type and stub the other packages will fill, so they never touch a shared file.
- **Spec:** 3.1 to 3.7, 6.6, E4 (leaving the mode).
- **Owns:** `web/index.html`, `web/src/main.ts`, `web/src/style.css`, `web/src/ui/text-mode.ts` (new), `web/src/styles/text-shell.css` (new), `web/src/ui/icons.ts`, `web/src/ui/shortcuts.ts`, `src/i18n/messages/index.ts`, `src/i18n/messages/textShell.ts` (new), `src/i18n/messages/top.ts`, `src/server/types.ts`, `src/server/server.ts` (route mounting only), `test/helpers.ts`, `test/text-mode-ui.test.ts` (new); and it **creates as stubs** every new file listed in the other packages.
- **Steps:**
  1. **Scaffold (commit this first, alone):**
     - CSS files in `web/src/styles/`: `text-shell.css`, `text-timeline.css`, `script-view.css`, `ai-busy.css`, `text-steps-a.css` (P8), `text-steps-b.css` (P9), `text-captions.css` (P10), `text-editor.css` (P11); each linked from `web/index.html` after `style.css`.
     - i18n area files (empty default export, registered in `index.ts`): `textShell.ts`, `textTimeline.ts`, `scriptView.ts`, `aiBusy.ts`, `textStart.ts` (P8), `textCuts.ts` (P9), `textCaptions.ts` (P10), `textMore.ts` (P11), `textAi.ts` (P4).
     - Module stubs with the exact exported signatures of the spec: `src/core/text-journey.ts` (6.1: types, constants, functions that throw), `web/src/ui/script-view.ts` (6.5), `web/src/ui/ai-busy.ts`, `web/src/ui/text-timeline.ts`, `web/src/ui/caption-lines.ts`, `web/src/ui/text-more.ts`, `web/src/ui/text-steps/{start,auto,sources,passages,transcribing,cuts,finding,review,captions-step}.ts` (each exports a `TextScreenModule` whose `mount` shows nothing and is **not registered yet**), `src/server/text-ai.ts` (a function that mounts no routes yet, already called from `server.ts`).
     - Types: `StepSuggestion` and `TranscriptAnalysis.suggestions` in `src/core/transcript.ts`; in `src/server/types.ts`: the `partial` field of the `transcript` event (6.2), the `text-ai` event (6.4), `ChatContext.textScreen?: TextScreenId`, settings fields `captionStyles` and `captionStyleDefault` (6.3).
     - Icons missing from `ICON_NAMES` (check before adding; names in camelCase): layers, textLines, check, arrowLeft, arrowRight, chevronRight, chevronDown, grip, globe, plus, bulb, wand, zoomIn, star, restore, copy, paste, pencil, tracks, cloud, chip, warn, send, join, film, speaker. Reuse existing ones when the drawing already exists under another name.
  2. Remove the `data-tab="script"` button; add the mode switch (3.1) and the Text-mode top bar (3.2).
  3. Replace the floating `#textoWin` by the full-screen layout (3.3): keep the "move the nodes in, move them back" approach of `textWin`. Put this in `text-mode.ts` (class `TextMode`); `main.ts` only creates it and forwards keys.
  4. Step bar (3.6) and footer (3.7) as shell components driven by `ctx.setStep` / `ctx.setFooter`.
  5. Assistant column (3.5): header, collapse, the chips area (`ctx.setChips`; AI chips from `stepSuggestions()` are added in front once P2 lands: call it inside a `try`, so the stub's throw means "no AI chips").
  6. Screen registry (6.6). **A screen id that is not registered falls back to `editor`.** In this wave only `editor` is registered (it hosts the existing `TextScreen` unchanged), so entering Text mode always shows the current editor, now full screen.
  7. Keys: `T` toggles the mode; `Esc` closes popovers only. Update `web/src/ui/shortcuts.ts` to match.
  8. The compact timeline area: reserve the bottom row and mount `TextTimeline` from the stub inside a `try` (empty until P6).
  9. Add `openTextMode(page)` and `closeTextMode(page)` to `test/helpers.ts` and use them in `test/script-ui.test.ts`, `test/transcription-ui.test.ts`, `test/chat-text.test.ts` wherever those tests clicked the old tab or closed the window. Change nothing else in them.
- **Done when:**
  - Text mode fills the window; the preview and the assistant are side columns at 1360 px and at 1100 px wide; nothing wraps below.
  - The switch, `T`, and the green Finish button enter and leave; undo history is shared; leaving restores the Timeline layout exactly (compare a screenshot before entering and after leaving).
  - Render is not visible in Text mode and is back in Timeline mode.
  - `test/text-mode-ui.test.ts` covers the points above plus: assistant collapse is remembered; `Esc` does not leave; an unregistered screen falls back to the editor.
  - Must still pass: `test/script-ui.test.ts`, `test/transcription-ui.test.ts`, `test/chat-text.test.ts`, `test/timeline-ui.test.ts`, `test/i18n.test.ts`, `test/editor.test.ts`.

### PF. Project format (Wave 0)

- **Goal:** the two new optional fields of 6.3 exist in the schema, in one format version, documented. No behaviour yet.
- **Owns:** `src/schema/project.ts`, `src/schema/doc-version.ts`, `schema/doc-versions.json`, `schema/project.schema.json`, `docs/PROJECT-FORMAT.md`, `test/doc-version.test.ts`, `test/schema.test.ts`.
- **Steps:**
  1. `git fetch --tags`, find the latest `v*` tag, run `npm run check:doc-version -- --base <tag>`. If the current `DOC_VERSION` is **not** in that release yet, put the two fields in the current version (update its fingerprint and its table line). Otherwise bump the last number once.
  2. Add `subtitles.style.shadowColor` (optional colour) and `clips[].autoZoom` (optional number > 1) with `describe()` texts.
  3. `npm run dev -- schema --out schema/project.schema.json`; update the fingerprint; add or update the line in the "Format version" table and the field descriptions in `docs/PROJECT-FORMAT.md`.
- **Done when:** `test/doc-version.test.ts` and `test/schema.test.ts` pass; an old project without the fields opens unchanged; a project with them round-trips.

### P2. Journey logic, pure (Wave 1)

- **Goal:** every function of 6.1, tested without a browser.
- **Owns:** `src/core/text-journey.ts`, `src/core/script.ts`, `test/text-journey.test.ts` (new), `test/script-core.test.ts`.
- **Steps:** implement in this order, each with its tests: `moveStretch` (extract from `moveBlock`; existing tests unchanged) → `ScriptToken.said` → `sourceRows` → `assetDoc` → `applySources` → `reviewCuts`, `levelSavings`, `recommendLevel` → `applyJumpZoom` / `removeJumpZoom` → `applyReview` → `stepSuggestions`.
- **Done when**, each proved by a test in `test/text-journey.test.ts`:
  - `applySources` with an unchanged draft returns the same project object.
  - Insert a new file between two files: it lands before the first clip of the next file; everything after moves right; linked captions of the moved clips follow.
  - Uncheck a file: its speech clips are gone and the gap is closed.
  - Reorder two files that carry b-roll and captions inside their stretch: both move with them.
  - Passages on a file already on the timeline: only the picked words stay played.
  - `reviewCuts`: the kinds per level are exactly 3.8; a not-confident cut is present with `enabled: false`; pauses respect `pauseMin`.
  - `applyReview` on a clip starting at 0 with linked captions, cutting its first sentence, gives a project that passes `parseProject` and that `syncLinked(before, result)` leaves unchanged (the P0 regression).
  - Jump zoom: three jumps → clips 2 and 4 of the run are zoomed (alternating); running it twice changes nothing; `removeJumpZoom` restores the original scales exactly; a clip with scale keyframes is untouched.
  - Every result passes `parseProject`. No Node import in the two core files.

### P3. Analysis v2 (Wave 1)

- **Goal:** the post-transcription AI pass also returns the per-step suggestions, receives the other files' suggestions, emits partial results and can be cancelled. Spec 6.2.
- **Owns:** `src/server/transcript-analysis.ts`, `src/server/transcribe.ts`, `src/i18n/messages/analysis.ts`, `src/i18n/messages/transcribeSrv.ts`, `test/transcribe.test.ts`, `test/transcript.test.ts`.
- **Done when** (tests with a per-test `agentQuery`):
  - An answer with `suggestions` is stored in the bundle; more than 8 are trimmed; repeated titles across chunks are dropped.
  - Transcribing a second file sends a prompt that contains the first file's `step · title` lines and the instruction not to repeat.
  - A two-chunk transcript emits one `partial` event after the first chunk with the cuts so far.
  - `DELETE /api/transcripts/:assetId/job` during the analysis stops it; the transcript stays in the cache; the bundle has `analysis: null` and no `analysisError`.
  - A bundle cached before this change (no `suggestions`) still loads.
  - The prompt text is in English; `note` and `title` are asked in the interface language.

### P4. Text AI jobs (Wave 1)

- **Goal:** the five routes of 6.4 as cancellable jobs with progress events.
- **Owns:** `src/server/text-ai.ts`, `src/i18n/messages/textAi.ts`, `test/text-ai.test.ts` (new).
- **Done when:** each route has a test with a fake answer, a test where the model's answer is invalid (a clear localised error, nothing crashes), and a test of cancel; `summary` and `keywords` refuse an old `revision`; `translate` returns valid SRT with the same number of cues and the same timings; no test touches the network.

### P5. Caption style (Wave 1)

- **Goal:** shadow colour in render and preview, several saved styles with a default, and the style panel of S3.1 to S3.4 as reusable pieces.
- **Spec:** S3 (all), 6.3.
- **Owns:** `src/render/ass.ts`, `src/core/captions.ts`, `web/src/engine/subtitles.ts`, `src/server/settings.ts`, `src/server/settings-routes.ts`, `web/src/caption-defaults.ts`, `web/src/ui/caption-style.ts`, `web/src/ui/caption-bar.ts`, `web/src/system-fonts.ts`, `src/i18n/messages/captionStyle.ts`, `test/caption-look.test.ts`, `test/caption-text.test.ts`, `test/preview.test.ts`, `test/settings.test.ts`.
- **Steps:**
  1. `shadowColor` in the three renderers (static ASS, animated CSS, preview). Add a coloured-shadow case to `test/preview.test.ts` (render and preview compared pixel by pixel).
  2. Settings: `captionStyles`, `captionStyleDefault`, the migration and the four built-in styles.
  3. In `caption-style.ts`, export `captionStylePanel(st, change, o)`: the four sections of S3 in order, built from the existing pieces (`captionLineCards`, `captionAnimationCards`, `captionTextPanel`, `fontPicker`), plus the new ones: style cards with Save / Make default / Rename or delete; "Words per line" with Automatic; the four switches with their options appearing when on; hover-plays-animation on the cards (and on the preview through `o.previewAnimation(id | null)`).
  4. Keep `captionStyleControls` (used by the inspector) working.
- **Done when:** the panel matches `docs/text-journey/s3-captions.png` section by section; a style saves and re-applies everything including a custom animation and the position; the default style is used by a new project; turning a switch off and on restores its previous values; hovering a card changes nothing in the project (no `store.apply`); the pixel comparison passes.

### P6. Compact timeline (Wave 1)

- **Goal:** the component of 3.9.
- **Owns:** `web/src/ui/text-timeline.ts`, `web/src/styles/text-timeline.css`, `src/i18n/messages/textTimeline.ts`, `test/text-timeline-ui.test.ts` (new).
- **API to implement** (stub from P1): `class TextTimeline { constructor(host, store, env: { time(): number; seek(t: number): void; toggle(): void; fullTimeline: { show(on: boolean): void } }); setRows(rows); setScan(fraction | null); setSelection(a, b); clearSelection(); setTime(t); render(); }` with `TextTimelineRow = "suggestions" | "clips" | "words" | "speech" | "captions"` and the data each row needs passed by the shell (`doc`, pending cuts, the Sources draft).
- **Done when:** the whole duration always fits the width; clicking and dragging seeks; the playhead follows playback; the selection of the text shows on it; the scan dimming works; the all-tracks button swaps in the full `TimelineView` and back without losing its state; the two buttons are icon only with tooltips; 60 minutes of speech (about 9 000 words) renders in under 100 ms (draw sentences, not words).

### P7. Script view and loading components (Wave 1)

- **Goal:** `ScriptView` (6.5) and the six loading patterns (section 4).
- **Owns:** `web/src/ui/script-view.ts`, `web/src/ui/ai-busy.ts`, `web/src/styles/script-view.css`, `web/src/styles/ai-busy.css`, `src/i18n/messages/scriptView.ts`, `src/i18n/messages/aiBusy.ts`, `test/script-view-ui.test.ts`, `test/ai-busy-ui.test.ts` (new).
- **`ai-busy.ts` exports:** `busyButton(button, o)`, `busyCard(o)` (title, stages, progress, elapsed, usual, actions; `update()`), `skeletonCards(n, o)`, `rowBusy(row)`, `topJobs` (the top-bar chip list: `add(job)`, `update(id, …)`, `done(id)`), and the slow / failed variants. Every one takes an `onCancel`.
- **Done when:** every look of `docs/text-journey/x-ai-loading-patterns.png` exists; elapsed time ticks every second; the "slow" variant appears after twice the usual time; `ScriptView` draws the five mark looks, reports word clicks, mark clicks and drag ranges (word boundaries, I-beam cursor), highlights the played word, and scrolls 10 000 words smoothly (lazy paragraphs).

### P8. Start, Automatic, Sources, Passages, Transcribing (Wave 2)

- **Spec:** S0, S0b, S1, S1b, S1c.
- **Owns:** `web/src/ui/text-steps/start.ts`, `auto.ts`, `sources.ts`, `passages.ts`, `transcribing.ts`, `web/src/styles/text-steps-a.css`, `src/i18n/messages/textStart.ts`, `test/text-sources-ui.test.ts` (new), `test/transcription-ui.test.ts`.
- **Notes:** register the five screens (from now on entering Text mode with nothing transcribed shows S0). Tests in `test/transcription-ui.test.ts` that expected the editor's empty state first now go through "skip the journey" or through the journey: change only that.
- **Done when:** each screen matches its picture and every row of its tables; nothing changes in the project before the next button of S1 (assert the project JSON is identical after checking, unchecking and dragging); pressing next is one undo; the next button's two lines follow table 3.7 in every state (0 files to transcribe, N files); Automatic with an empty timeline is disabled; Cancel in S0b stops the jobs (assert the DELETE calls); the transcribing rows show `tidying the text` during the AI pass; a failed file shows Try again while the others continue.

### P9. Cuts, Finding cuts, Review (Wave 2)

- **Spec:** S2, S2b, S2c.
- **Owns:** `web/src/ui/text-steps/cuts.ts`, `finding.ts`, `review.ts`, `web/src/styles/text-steps-b.css`, `src/i18n/messages/textCuts.ts`, `test/text-cuts-ui.test.ts` (new).
- **Done when:**
  - S2 **always opens on Manual** (also on a second visit); with Manual the two options are disabled and the next button reads "Captions" / "no automatic cuts"; choosing a level changes it to "Review cuts" / "the AI looks for the cuts".
  - The savings and the "suggested" badge appear only when the analysis is ready; the badge does not select the card.
  - With the analysis ready and no instructions, next goes straight to S2c with **no** loading screen; with instructions or Summary it shows S2b and calls the right route.
  - S2b counts grow with `partial` events; Cancel returns to S2; "go on without waiting" goes to S3 and shows the top chip.
  - S2c: turning a kind off un-strikes all its cuts and updates `10:52 → 7:45`; the Pauses field re-marks at once; the popover's Keep toggles one cut; ◀ ▶ walk every cut in order; "Listen without it" skips the passage; next applies everything in one undo and the project passes `parseProject`; "Cut nothing" changes nothing in the project.
  - Applying a review whose first cut is the first sentence of a clip at time 0 with captions works (the P0 case, through the interface).

### P10. Captions step and Captions tab (Wave 2)

- **Spec:** S3, E2.
- **Owns:** `web/src/ui/text-steps/captions-step.ts`, `web/src/ui/caption-lines.ts`, `web/src/styles/text-captions.css`, `src/i18n/messages/textCaptions.ts`, `test/text-captions-ui.test.ts` (new).
- **Notes:** S3 is the P5 panel plus the Everything / Key words / No captions control and the journey footer. `CaptionLines` is mounted by P11's editor through the class stubbed by P1: `class CaptionLines { constructor(host, store, env); toolbar(): HTMLElement; show(at?: { index?: number }): void; hide(): void }`.
- **Done when:** next creates linked captions for every speech clip in one undo; "No captions" creates none; key words shows the row-by-row loading and can be reverted to full captions; E2 lists captions as they will appear; typing fixes the text and never changes a clip (assert `clips` unchanged); Enter splits and Backspace at the start joins; "Next long line" finds exactly the captions over `captionMaxChars`; the translate menu only stores languages (assert `subtitles` unchanged).

### P11. Editor: Cut tab, More actions, Highlights (Wave 2)

- **Spec:** E1, E3, the editor parts of E4.
- **Owns:** `web/src/ui/text-screen.ts`, `web/src/ui/text-more.ts`, `web/src/styles/text-editor.css`, `src/i18n/messages/script.ts`, `src/i18n/messages/textMore.ts`, `test/script-ui.test.ts`, `test/text-more-ui.test.ts` (new).
- **Steps:** toolbar (E1.1) → selection row (E1.2) → selection behaviour and the two-button floating bar (E1.3) → Clean / As spoken → Suggestions tab (E1.5, reusing `reviewCuts` and P9's popover look) → contextual offers (E1.4) → More actions and Highlights (E3) → mount P10's `CaptionLines` under the Captions tab.
- **Done when:** every button of E1.1 and E1.2 exists with its `data-act`, icon and word; the selection row never changes height or order; delete uses the trash icon and "Cut to move" the scissors; plain click-and-drag selects across paragraphs with the I-beam cursor and no modifier key; `Del` removes; the cursor is the accent bar and moves the playhead; "As spoken" shows fillers, sounds and short pauses without changing the project (assert the project JSON is identical after toggling); More actions has exactly the ten items of E3 in four groups; each opens its step alone with "Back to the text"; Highlights shows skeleton cards while loading and "New project" creates a project file with only that stretch; all existing assertions of `test/script-ui.test.ts` still pass.

### P12. Assistant, skill, export, inspector, docs (Wave 2)

- **Owns:** `src/server/chat.ts`, `assets/agent-skills/chriscut-subtitles/SKILL.md`, `web/src/ui/chat.ts`, `web/src/ui/export.ts`, `web/src/ui/render.ts`, `web/src/ui/inspector.ts`, `docs/guide/transcription.md`, `docs/guide/animated-subtitles.md`, `docs/guide/ai-assistant.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `README.md`, `test/chat-text.test.ts`, `test/agent-skills.test.ts`.
- **Steps:**
  1. `chat.ts` (server): the pause default of `transcriptForModel` and the cut tools becomes `PAUSE_CUT_DEFAULT`; `screenLines` tells the model which Text screen the person is on (`ChatContext.textScreen`) and that nothing is applied without asking; the prompt mentions the five levels.
  2. Skill `chriscut-subtitles`: the five levels and what each cuts (3.8), "summarise to a target length", key-word captions, the saved styles, `shadowColor`, jump zoom. English.
  3. `web/src/ui/chat.ts`: send `textScreen` in the context; nothing else changes in the panel.
  4. Export: write `<name>.<lang>.srt` for the languages chosen in E2 (6.4), with the row-by-row loading in the export dialog.
  5. Inspector: "Open in Text" on a selected caption (E4).
  6. Docs: rewrite `docs/guide/transcription.md` around the journey (with new screenshots from P13), update the "Text screen" notes of `CLAUDE.md` and `docs/ARCHITECTURE.md` to the new file names.
- **Done when:** `test/chat-text.test.ts` passes with a new case per item 1; the skill test passes; the export test covers a translated `.srt` with the fake agent; no doc mentions the floating window.

### PW. Designer answers after Wave 1 (Wave 2, runs with P8–P12)

- **Goal:** apply the "Change" answers of spec section 9.2 to code that Wave 1 already delivered, so the Wave 2 screens build on the right behaviour.
- **Spec:** section 9.2 (W1, W4 if simple, W6, W9, W11, W12, W16, W17).
- **Owns:** `src/core/text-journey.ts`, `test/text-journey.test.ts`, `src/server/text-ai.ts`, `src/i18n/messages/textAi.ts`, `test/text-ai.test.ts`, `web/src/ui/text-timeline.ts`, `web/src/styles/text-timeline.css`, `test/text-timeline-ui.test.ts`, `web/src/styles/script-view.css`, `web/src/ui/script-view.ts`, `test/script-view-ui.test.ts`, `src/server/settings.ts`, `web/src/caption-defaults.ts`, `src/i18n/messages/captionStyle.ts`, `test/settings.test.ts`, `web/src/styles/text-shell.css`, `web/index.html` (top bar only), `test/text-mode-ui.test.ts`.
- **Done when:**
  - W1: `sourceRows` starts an untranscribed audio-only file unchecked (even on the timeline); `applySources` never removes clips of a row that started unchecked; test: video + music bed, unchanged draft → same project object; and a test that unchecking a row that started checked still removes it.
  - W4 (only if simple): the summary target is discounted by the other enabled cuts.
  - W6: built-in style names follow the interface language until renamed (test with two languages).
  - W9: the client job id is validated (format, length), a duplicate id in use is refused, `DELETE` of an unknown id answers 200/204 without error (tests).
  - W11: above about 40 000 words, passages / summary / highlights answer a clear localised error (test).
  - W12: the *speech* row draws only what goes into the text (videos with audio, transcribed audio; in S1 the checked rows of the draft) (test).
  - W16: the played word in `ScriptView` uses the editor's blue.
  - W17: the mode switch keeps its names down to 1100 px in Timeline mode, other things shrink first (test at 1100 and 1200 px).

### P13. Integration and the end-to-end test (Wave 3, one agent)

- **Owns:** everything, but only to connect: fixes that belong to one package go back to that package's agent when it is more than a few lines.
- **Steps:**
  1. Remove what is dead: `#textoWin` and its CSS, the old `textWin` code, unused i18n keys (`texto.closeWin`…), every `not implemented` stub.
  2. Wire the Automatic path end to end (S0 → S0b → S2c → E1).
  3. Write `test/text-journey-ui.test.ts`: with `test/fake-whisper.mjs` and a fake agent, **(a)** Step by step: start → check a new file and reorder → transcribe → Cuts opens on Manual → choose Standard → review → turn Sounds off, keep one cut → next → captions with the default style → editor; assert clips, captions, one undo per step (undo four times returns to the starting project). **(b)** Automatic: start → wait → review → next → editor with captions. **(c)** Later visit: Text mode opens on the editor; delete the first sentence; switch to Captions; fix a word; Finish.
  4. Take the screenshots of every screen (in English) into `docs/screenshots/` for the guide.
  5. Full run: `npm run typecheck`, `xvfb-run -a npm test`, `npm run build`.
- **Done when:** the three flows pass; the full test run is green; no `not implemented` remains (`grep -R "not implemented" src web/src` is empty).


### P13 split (Wave 3, as run by the orchestrator)

P13 is too big for one agent, so it runs as three packages in parallel (P13a, P13b, P13c), which own different files, then P13d alone. The rules of section 1 apply. The "Needs from another package" of every hand-off in `docs/text-journey/handoff/` addressed to P13 (or to a package whose files P13x now owns) are part of the package. Spec section 9.3 is binding.

#### P13a. Server routes, export, skill and docs

- **Owns:** `src/server/server.ts` and new `src/server/*.ts` files for its routes, `src/server/text-ai.ts`, `web/src/api.ts`, `web/src/ui/render.ts`, `web/src/ui/text-more.ts` (only the client call for "New project"), `web/src/caption-defaults.ts` (only to drop the `saveSettings` cast), the i18n files of the areas its routes and screens already use, `assets/agent-skills/**`, `docs/**` except `docs/TEXT-JOURNEY*.md` and `docs/text-journey/**`, `README.md`, `test/text-more-ui.test.ts`, `test/render-translate-ui.test.ts`, new server test files.
- **Steps:**
  1. `POST /api/project/derive { name, project } → { file }` (P11's hand-off). It validates with `parseProject`, writes a new project file next to the current one (`lp.dir`, `projectFileName`, unique name: " 2", " 3"…) and does not open it. Errors are `{ error }` in the interface language. A server test without a mock. Drop the `page.route("**/api/project/derive")` mock from `test/text-more-ui.test.ts` and check the file on disk with `parseProject`.
  2. Translated captions next to the video (9.3 X18): a route that writes `<dir>/<name>.<lang>.srt` next to a finished render's output. Validate the language tag; the file name never comes from the client as a path. `saveText` in `render.ts` uses it, and falls back to a download only when there is no output path. Tests: the file exists next to the output; Cancel and a failed language row.
  3. `saveSettings` takes `captionStyles`, `captionStyleDefault`, `captionStyleLast` in its type; remove the cast in `caption-defaults.ts`.
  4. `textAi.tooLong`: format the numbers in the interface's locale, not `en-US`.
  5. Docs:
     - The route list in the header comment of `server.ts` and in `docs/ARCHITECTURE.md` gains every new route (`DELETE /api/transcripts/:assetId/job`, `/api/text-ai/*`, derive, the SRT route).
     - `docs/guide/README.md`, `docs/guide/features.md` and `docs/guide/transcription.md` describe the new Text mode and the journey.
     - Nothing describes the floating window. `docs/PLAN-TEXT.md` gets one line at the top: "Superseded by TEXT-JOURNEY.md".
     - `assets/agent-skills/chriscut-subtitles/references/style.md` gains the `shadowColor` row.
- **Done when:** the two routes exist with tests that use no mock, the export writes files next to the video, the docs and skill are current, and typecheck plus the package's tests pass.

#### P13b. Shell, main, preview hook and dead code

- **Owns:** `web/src/ui/text-mode.ts`, `web/src/main.ts`, `web/src/ui/handles.ts`, `web/src/ui/shortcuts.ts`, `web/src/state/store.ts`, `web/src/style.css`, `web/index.html`, `web/src/styles/text-shell.css`, `web/src/styles/text-timeline.css`, `web/src/ui/text-timeline.ts`, `src/electron/**`, `test/text-mode-ui.test.ts`, `test/transcription-ui.test.ts`, `test/browser-globals.d.ts`, `test/text-timeline-ui.test.ts`, the i18n keys it removes or adds (shell, shortcuts, handles).
- **Steps:**
  1. Remove what is dead: `#textoWin` and its CSS (`.texto-win`, `.tw-*` in `style.css`), the old `textWin` code, unused i18n keys (`texto.closeWin`…; prove "unused" with a grep), and every `not implemented` stub.
  2. `TextCtx.previewProject(map | null)` (P10's hand-off, 9.3 X10). While a map is set, the preview (`engine.setSnapshot`) and the handles draw `map(store.project)`, redrawn on every store change. Saves, undo and `store.project` never see the map. A drag or corner on a caption that exists only in the preview moves `subtitles.style.x/y` / `fontSize` / `maxWidth` on the real project (one undo step).
  3. `EditorStore`: a save that is pending while a `transient` preview is shown must write the committed project, never the transient one (P10 round 2). Add a test.
  4. The preview handles' tooltip **Drag to move · pull a corner to resize** (S3.4), in four languages.
  5. `TextPrefs.language?: string` (P8's hand-off).
  6. `main.ts` passes `openInText` to the Inspector: `textMode.open({ screen: "editor", params: { tab: "captions", caption: index } })` (P13c makes the editor read these two params).
  7. The "?" list matches the dispatch:
     - the three rows of P11's hand-off (← / →, double click, triple click);
     - S2c's keys (Tab / Shift+Tab, ← / →, Space, Enter, Esc) if the list has a Text section;
     - check that A5 (`Esc` does not leave Text mode; `T` and the switch do) holds.
  8. Fix the tests the merged Wave 2 broke, changing only the lines that open or locate things:
     - `text-mode-ui.test.ts`: `.tm-bar.steps`, and a made-up id for "a screen that is not registered".
     - `transcription-ui.test.ts`: the lines P11's hand-off lists. Line 258 reaches the cuts through the review, as the spec now asks.
     - Plus anything else red in the full run that is in these files.
  9. `test/browser-globals.d.ts`: `makeCaptions(): void` on `chrisCut.text`.
  10. When "all tracks" shows, the compact timeline keeps its controls row (P6's hand-off). If that is cheap, remove the four `.tm-tl` rules.
  11. The Electron menu in Text mode: anything that opens a Timeline-only panel (for example render) switches to Timeline first, or is disabled. Follow the spec, section 3.1.
- **Done when:** `grep -R "not implemented" src web/src` is empty, no floating-window code or CSS remains, and the preview hook works with a test (S3 on a project with no captions shows the captions on the preview and a drag moves the style). The package's and the broken tests pass.

#### P13c. Steps and editor behaviour

- **Owns:** `web/src/ui/text-steps/**`, `web/src/ui/text-screen.ts`, `web/src/ui/caption-lines.ts`, `web/src/styles/text-steps-a.css`, `text-steps-b.css`, `text-editor.css`, `text-captions.css`, the i18n files of those screens, `test/text-sources-ui.test.ts`, `test/text-cuts-ui.test.ts`, `test/text-captions-ui.test.ts`, `test/script-ui.test.ts`.
- **Steps:**
  1. `params.alone` (opened from More actions): S1b, S1c, S2, S2b, S2c and S3 show no journey footer and show a "Back to the text" button (`backToText(ctx)` from `text-more.ts`).
     - `back: "captions"` goes back with `ctx.go("editor", { tab: "captions" })`.
     - S2 opened with `level: "summary"` starts on that level. S1b opened with `assetId` starts on that file.
     - Tests.
  2. The editor reads `params.tab === "captions"` and `params.caption` (an index). It shows the Captions tab with `lines.show({ index })`. Test.
  3. 9.3 X6: S2's "suggested" badge does not use the spark.
  4. Automatic end to end (S0 → S0b → S2c → E1):
     - S2c's next, and in Automatic its "Cut nothing" too (X7), applies the cuts and the captions (D2 look) in **one** `store.apply`, then opens the editor.
     - S0b's retry passes the remembered engine (X5).
     - S0 enables Automatic only when S0b would have a file to work on (the W1 filter).
     - Tests.
  5. Editor fixes from the P11 review:
     - E1.5 Pauses saves `pauseCut` on drag too.
     - In Clean view the caret skips hidden sound events.
     - Highlights send `revision` and check it.
     - `handleKey` ignores keys while the focus is in the Captions tab (`.capl`, `[contenteditable]`).
  6. `caption-lines.ts`: key words send `revision` and check it.
  7. The minor issues the Wave 2 verifiers listed for P8–P11 (see their hand-offs' Known gaps): fix those that are cheap and inside these files.
- **Done when:** each step above has a test that would fail without it, and the four test files plus `test/text-more-ui.test.ts` pass.

#### P13d. End-to-end test, screenshots, full run (alone, after P13a–c are merged)

- Steps 2–5 of P13 above:
  - `test/text-journey-ui.test.ts` with the three flows;
  - screenshots of every screen in English into `docs/screenshots/` (`text-*.png`), linked from `docs/guide/transcription.md`;
  - the full run: `npm run typecheck`, the full tests, `npm run build`.
- It fixes what the full run shows, in any file, with the smallest change. A change that belongs to one package and is more than a few lines is written down for the reviewer.

---

## 4. The reviewer (final agent)

The reviewer does **not** build features. The reviewer proves that what was built is what `docs/TEXT-JOURNEY.md` asks, and sends back what is not. The implementing agents are less capable than the designer: expect missing states, invented labels, forgotten languages and tests that assert too little.

### 4.1 When

- **Gate after each wave** (short): run the commands of 4.2 on the merged result and check the file-ownership rule (4.3 item 1). A wave does not start on a red gate.
- **Final review** after P13: everything below.

### 4.2 Commands (paste the outputs in the report)

```
npm run typecheck
xvfb-run -a npm test
npm run build
git fetch --tags && npm run check:doc-version -- --base <latest v* tag>
grep -R "not implemented" src web/src
```

### 4.3 Checklist

**Process**

1. Each package changed only the files it owns (compare each merge with section 3). Any other file changed needs a written reason.
2. No existing test was deleted, skipped (`.skip`, `.todo`, `xit`) or had assertions removed. Compare the test files with the base branch.
3. No test calls a real service: search the new tests for `fetch(`, real model ids, `ANTHROPIC`, `ELEVEN`; they must use the fakes.
4. Hand-off notes exist for every package; read every "Decisions not in the spec" and accept or reject each one.

**The journey, walked by hand in the real interface** (start the app, use a project with two short talking videos and one long one; take a screenshot of each screen and put it next to the picture of `docs/text-journey/`):

5. For **every screen** S0 to E4: every control in the screen's tables exists, with the right icon, word, `data-act`, tooltip and behaviour, in the right order. Nothing extra is on screen.
6. The preview and the assistant are side columns on every screen, at 1360 px and at 1100 px wide.
7. Every footer matches table 3.7: the big line names the **next step**; Cuts opens on **Manual** every time; the label changes when a level is picked.
8. Every AI-dependent action shows its loading pattern, elapsed time and a Cancel that really cancels (watch the network calls). Unplug the fake agent (make it fail): the failed pattern appears with a way forward.
9. Nothing is cut before the review's next button; "Cut nothing" changes nothing.
10. One undo per decision: after the whole journey, `Ctrl+Z` four times (captions, review, sources… as applicable) returns to the starting project with no leftovers.
11. The section 7 bug: delete the first sentence of a captioned clip at time 0, and of a captioned clip that is not first. Both work; captions stay in step.
12. Editor: click-and-drag selection with no modifier; trash vs scissors; the selection row never jumps; "As spoken" changes nothing in the project.
13. Captions: hover plays the animation with no click and no project change; switches show their options when on; the font menu shows each font in itself with the caption's text; the caption moves and resizes on the preview; a saved style restores everything.
14. Suggestions from the AI pass appear as chips on the right step; with two files, the second file's prompt contained the first file's suggestions (check the test, and the fake agent's log by hand).
15. Rejected features are absent: glossary, "cover this with…", speakers, take picker, outline, "Guided journey", "Redo the journey".

**Project rules (`CLAUDE.md`)**

16. Four languages for every new key (`test/i18n.test.ts` green; switch the app to each language and open every screen: no key names, no English left in the other three, no text cut off).
17. No fixed explanatory text beyond the spec's; explanations are tooltips.
18. Render and preview agree: `test/preview.test.ts` green, with the coloured-shadow case; render one journey result and look at the video: cuts, zoom alternation and captions are as in the preview.
19. Format: one new `DOC_VERSION` at most since the last release; fingerprint, table line and `schema/project.schema.json` updated; an old `.chris` opens unchanged; a project saved by the new build without using the new fields has no new keys in the file.
20. Pure modules import no Node module; no path is joined with `/`.
21. `web/src/main.ts` key dispatch and `web/src/ui/shortcuts.ts` list are the same.
22. The `chriscut-subtitles` skill and the docs describe what the app now does; nothing describes the floating window.
23. Windows and Mac: nothing in the change depends on Linux paths or on a binary that is not unpacked (`test/packaged.test.ts` when a packaged build is available).

**Quality**

24. A 60-minute transcript (generate one in a test fixture) opens the editor, the review and the compact timeline without a visible freeze (first paint under 1 s, typing a correction under 100 ms).
25. Keyboard only: every screen can be completed with Tab, arrows, Space and Enter; focus is visible; controls have `aria-label` / `aria-pressed` / `role` where the spec says.
26. Read the diff of `src/core/edit.ts` and `src/core/script.ts` line by line: these two files can silently corrupt projects.

### 4.4 What the reviewer may change

- May fix directly: a wrong or missing translation, a wrong icon or `data-act`, a tooltip, a CSS spacing problem, a missing `aria-` attribute, a test assertion that is too weak. Each as its own small commit.
- Must send back to the package's agent (with the checklist number, the screen, what was expected, what happened, a screenshot): any wrong behaviour, any missing control or state, anything in `src/core`, `src/server`, `src/schema`, `src/render`, anything that needs more than about 20 lines.
- Never: weaken a test, change the spec to match the code, merge with a red command of 4.2.

### 4.5 The reviewer's report

One document, `docs/text-journey/REVIEW.md` (deleted after the owner reads it, or kept if the owner wants): the outputs of 4.2; the checklist with pass / fail / fixed for each of the 26 items; the list of things sent back, with their state; the accepted "decisions not in the spec"; the side-by-side screenshots; and, last, the open questions for the owner (starting with the assumptions of spec section 9).

The work is finished when the 26 items pass and the owner has answered section 9.
