# PW hand-off: designer answers after Wave 1

## What I built

The "Change" answers of spec 9.2 on the Wave 1 code (W1, W4, W6, W9, W11, W12, W16, W17). No exported signature changed; only optional additions.

- **W1, Sources and a music bed** (`src/core/text-journey.ts`):
  - `sourceRows` starts an audio-only file **without a transcript** unchecked, even when it is on the timeline. It is listed with the other unchecked files, in library order, with `onTimeline: true`. A transcribed audio file (narration) still starts checked.
  - `SourceRow` gains the optional `startChecked?: boolean`, which `sourceRows` sets on every row.
  - `applySources` never removes a file whose row started unchecked and is still unchecked. Such a file is set aside like b-roll: it does not count for the order, for "nothing changed", for "at the end" or for `movable`. A row without `startChecked` is worked out from `kind === "audio" && !transcribed`.
  - Unchecking a row that started checked still removes it (`cutSource`, W2 as built). Checking the music bed makes it a source; nothing is removed.
  - Automatic uses the same rows, so it never transcribes an untranscribed audio-only file (as long as P8 transcribes the checked rows of `sourceRows`).
- **W4, the summary target** (`src/server/text-ai.ts`): the summary job now asks the model for a longer length. The other cuts the review turns on by default (pauses from `pauseMin`, fillers, sounds, repeats, mistakes; confident ones; not `fora`) also shorten what stays. They are taken as spread evenly, so `aim = target × length ÷ (length − other)`. The prompt says both numbers. When the other cuts alone already bring the edit to the target, the job answers `cuts: []` without asking the model. The body takes an optional `pauseMin`; by default it is `PAUSE_CUT_DEFAULT`. With no other cut, the target is sent as given (the earlier tests are unchanged).
- **W6, built-in style names** (`src/server/settings.ts`): `captionStyleName(id, name)` is new. A built-in style (`mine`, `reels`, `minimal`, `box`) whose stored name is still its shipped name, in any of the four languages, shows the name in the current language. A renamed one keeps the person's name. `captionStylesOf`, and so the settings view, use it. The browser reloads on a language change, so the view's names are always current.
- **W9, job ids** (`src/server/text-ai.ts`): validation was already in place (1–64 of `[A-Za-z0-9_-]`, not a kind name, not `revision`). An id still running is refused (409 `running`) for any kind. `DELETE /api/text-ai/:job` of an unknown or finished id now answers 200 `{canceled: 0}` (it was 404).
- **W11, long texts** (`src/server/text-ai.ts`, `src/i18n/messages/textAi.ts`): passages (transcript words), summary and highlights (script words, played or already cut; pauses not counted) refuse more than `MAX_WORDS = 40 000` words. They answer 413 `{code: "too_long", error: textAi.tooLong}` (four languages), with the job event in `error`, and never ask the model.
- **W12, the speech row** (`web/src/ui/text-timeline.ts`): it draws only videos with sound and audio files that are already transcribed. While the clips row shows with a Sources draft (S0, S1, S1b), it draws only the files checked in the draft, and redraws live when they change. Without a draft, the clips row lists the same files (a music bed is not a block). With a draft, the clips row can still give a checked music bed its length on the timeline.
- **W16, the played word** (`web/src/styles/script-view.css`): `ScriptView`'s played word is the editor's blue (`#3b6fe0`, white text, the same as `.script-text .w.now`), through a local `--sv-now`. Hovering a played word inside a mark keeps the blue.
- **W17, the top bar in Timeline mode** (`web/src/styles/text-shell.css`): the switch keeps its icon and word down to 1100 px. Other things give way first, in this order:
  1. The project name shrinks to a chip with an ellipsis (as before).
  2. Below 1280 px, the bar's gaps go from 12 to 8 px. The "Saved" mark becomes an icon (check, dot while saving, warning on error). Its word stays in the DOM for screen readers and its tooltip is unchanged. The "preparing" mark keeps only its spinner; its tooltip still lists the jobs.
  3. Below 1200 px, the brand keeps only its mark.

  Only below 1100 px does the switch show icons alone (names as `aria-label` and tooltip). Text mode is untouched. Measured with the "preparing" mark showing, in en, pt, es and zh at 1100 px: everything fits and no icon button shrinks.

## Files changed

- `src/core/text-journey.ts` (W1), `test/text-journey.test.ts` (a new `describe`, 7 tests)
- `src/server/text-ai.ts` (W4, W9, W11), `src/i18n/messages/textAi.ts` (`textAi.tooLong`), `test/text-ai.test.ts` (5 new tests; one existing assertion changed, see below)
- `src/server/settings.ts` (W6), `test/settings.test.ts` (1 new test)
- `web/src/ui/text-timeline.ts` (W12), `test/text-timeline-ui.test.ts` (a new `describe`, 2 tests)
- `web/src/styles/script-view.css` (W16), `test/script-view-ui.test.ts` (one existing assertion changed, see below)
- `web/src/styles/text-shell.css` (W17), `test/text-mode-ui.test.ts` (1 new test; one existing assertion changed, see below)
- `docs/text-journey/handoff/PW.md` (this note)

Three existing assertions described the Wave 1 behaviour that the designer changed in 9.2. Each was changed to the new behaviour, with a comment that names the answer:

- `test/text-ai.test.ts`: DELETE of an unknown id was 404. W9: it now answers 200 `{canceled: 0}`.
- `test/script-view-ui.test.ts`: the played word was `--accent`. W16: it is now `rgb(59, 111, 224)`, and the test also checks it equals the editor's `.script-text .w.now` and differs from `--accent`.
- `test/text-mode-ui.test.ts` (P1's 1100 px test): the switch's label was hidden at 1100 px. W17: it is now visible. Every other check in that test is kept.

No other assertion was weakened, skipped or removed.

Not changed (not needed): `web/src/caption-defaults.ts`, `src/i18n/messages/captionStyle.ts`, `web/src/ui/script-view.ts`, `web/src/styles/text-timeline.css`, `web/index.html`.

## Tests run and results

`npm run typecheck`:

```
> chriscut@0.5.0 typecheck
> tsc -p tsconfig.json --noEmit && tsc -p web/tsconfig.json
(no errors)
```

`TEST_WORKERS=2 xvfb-run -a npx vitest run test/text-journey.test.ts test/text-ai.test.ts test/text-timeline-ui.test.ts test/script-view-ui.test.ts test/settings.test.ts test/text-mode-ui.test.ts test/i18n.test.ts test/script-core.test.ts test/script-ui.test.ts test/transcription-ui.test.ts test/chat-text.test.ts test/caption-look.test.ts test/timeline-ui.test.ts test/editor.test.ts test/ai-busy-ui.test.ts` (PW's own files plus the Text mode set, web build included):

```
 Test Files  15 passed (15)
      Tests  266 passed (266)
```

`TEST_WORKERS=2 CHRISCUT_SKIP_WEB_BUILD=1 xvfb-run -a npx vitest run test/server.test.ts test/caption-custom.test.ts test/sync.test.ts test/edit.test.ts`:

```
 Test Files  4 passed (4)
      Tests  70 passed (70)
```

During the work, an earlier version of W12 put `data-clip` on the compact timeline's waveforms. That made `[data-clip="c2"]` in `test/script-ui.test.ts` and `test/transcription-ui.test.ts` match two elements. The waveforms now use `data-wave`, and both files pass (above).

## Decisions not in the spec

- W1: an untranscribed audio-only file on the timeline is listed among the unchecked files, in library order, not in timeline order. A music bed that starts inside a file's stretch no longer makes that file unmovable. A bed that runs across a stretch stays where it is, whole, when files are reordered (what `moveStretch` already does for clips partly inside a stretch).
- W1: "audio-only" means the asset's `type === "audio"`. "Without a transcript" means not in the `transcribed` set given to `sourceRows`.
- W4: the discount assumes the other cuts are spread evenly over the video (`aim = target ÷ (1 − other ÷ length)`, share capped at 90 %). Only the cuts the review turns on by default count; what the person toggles later in S2c is not known to the job ("the review shows the final length"). The discount is done on the server, so P9 sends the person's own target unchanged (as spec 6.4 and S2 say). It may also send `pauseMin` (the person's last pause choice, D1).
- W9: "an id already in use" = an id whose job is still running, whatever its kind (as built; the web client documents 409 `running` as "that job id is still running"). A finished id can be used again.
- W11: the limit counts transcript words for passages, and script entries that are not pauses for summary and highlights (cut words are sent too). Status 413, code `too_long`. The browser's `textAiFailure` reads it as `"other"` and shows the message as is.
- W6: names are matched against the four languages' built-in names after trimming. A person's own style with a built-in id is not possible (new ids are `s…`), so only the four built-in ids are ever renamed this way.
- W12: the draft decides only while the clips row shows (S0, S1, S1b). On other screens a leftover `journey.sources` is ignored. A video with sound is drawn whether it is transcribed or not ("goes into the text").
- W16: the raw `#3b6fe0` is kept in one local variable (`--sv-now` on `.sv`), because `style.css` has no variable for the editor's blue and PW may not edit it.
- W17: the shrinking starts below 1280 px, not 1200 px, so that Spanish ("Línea de tiempo", "Renderizar") fits at 1100 px with the "preparing" mark showing. The brand drops its word below 1200 px. The "Saved" icon is a CSS mask, because `main.ts` (not PW's) writes its text.

## Needs from another package

- P8 (Sources / Automatic): build the draft from `sourceRows` (the new `startChecked` comes with each row; keep it when copying rows). Transcribe only checked rows. Then W1 also holds for Automatic.
- P9 (S2 Summary): send the person's target as is (`targetSeconds`), and if possible `pauseMin: ctx.journey.pauseMin`. The server discounts the other cuts (W4). Do not discount in the browser too.
- P8, P9, P11, P12: a 413 `too_long` from passages, summary or highlights is a failed state of pattern 6. Show `error` as is.
- P13: the `#save` icon at narrow widths uses the state classes `main.ts` sets (`saved`, `pending`, `saving`, `error`). If those names change, `text-shell.css` follows.

## Known gaps

- W4 is an estimate: overlaps between the summary's ranges and the other cuts are not modelled, so the final length can be a little longer than asked.
- W6: if a person renames a built-in style to exactly another language's shipped name (for example "Caixa preta" while in English), it is taken as not renamed and follows the language.
- W17 was measured at 1100 px in the four languages with this app's top bar. A wider set of top-bar marks (for example many top jobs) is not covered. In Spanish at 1280 px with the "preparing" mark showing, the icon buttons narrow by about 3 px. That was already so before this change; shrinking starts below 1280 px.
- When the page changes width, the full timeline's ruler may stay wider than the window for a moment (it is refitted later). That is not the top bar, but it makes `documentElement.scrollWidth` briefly larger. The new W17 test checks the bar itself.
