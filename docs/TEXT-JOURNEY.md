# Text workspace: the journey, screen by screen

Status: **built** (with the December 2026 revision below). This document is the single source of truth for the new Text workspace (transcribe → cut by text → caption). It replaces `docs/PLAN-TEXT.md`, which is kept only as history.

- This file says **what to build**: every screen, every button, every state.
- `docs/TEXT-JOURNEY-AGENTS.md` says **who builds what**: the work packages, what can run in parallel, the files each agent owns, and the reviewer's job.
- `docs/text-journey/` holds the approved prototype as reference: a picture of every screen (`*.png`, shown inline below) and the prototype itself as standalone, clickable HTML (`prototype/*.html`: open `prototype/s0-start.html` in a browser and click through; read its inline styles for exact sizes, spacing and colours). Index: [`text-journey/README.md`](text-journey/README.md). The same prototype, as a canvas with all screens side by side: <https://claude.ai/artifact/L3MxCDuxEpN8X1aa37yvhB> (private to the owner's account).
- The prototype's labels are in Portuguese and its data is made up (file names, counts, times). **When the prototype and this text disagree, this text wins.** The prototype shows how things look; this text says what they do.

Read sections 1 to 3 before anything else. Then read the screens of your package.

> **Built (package J13 of `docs/AI-JOURNEY.md`, December 2026).** The journey of steps (1 Sources → 2 Cuts → 3 Text → 4 Captions → 5 Review, with its step bar) is removed: "Edit with AI" (`docs/AI-JOURNEY.md`) is the only guided path. Text mode always opens on the editor, whose two tabs (Text and Captions) are switched at the left of its toolbar, and whose green **Finish the edit** applies the struck cuts and goes back to the timeline. Read sections S0 to S3 as the tools the editor opens alone (Sources, Suggest cuts and its review, Caption style), each with **Back to the text**; E1 to E4 describe Text mode. Anything below about the step bar, "the next step" or opening the first time on Sources no longer holds.

> **Opened from Edit with AI (built, `docs/AI-JOURNEY.md` 11.5).** The journey's Text step can open this editor ("Edit the text"): a strip on top names the journey and the length against its target, the proposals panel holds the journey's cuts (and the words struck there by hand), and **Back to Edit with AI** (the strip's button, the footer's next button, the Timeline tab) applies what is struck and returns to the journey's Text step, which then shows the speech as edited here.

> **Second revision of December 2026 (built; wins over everything below, the first revision included).** The owner found the separate review of the cuts a dead end (only the AI's cuts could be undone there, nothing could be cut by hand, and Back from the text went to the level choice), so:
>
> - **The review of the cuts is part of step 3, Text.** S2c as a screen is gone (`web/src/ui/text-steps/review.ts`, the screen id `review`; section S2c is kept below only as history). S2 with a level (the pass ready) and S2b when it ends call `startReview` and open **the editor's Cut tab**, where the person selects, removes, cuts to move, restores and fixes words as always, with the proposals struck (will be cut) or dotted (stays) in the text.
> - **The cuts panel is always above the text** (`.te-sugs-top`, the old Suggestions tab E1.5, which is gone with the toolbar's "Suggestions · N" button): the six kinds, three per row, each with its switch and count (`data-act="sug-kind"`), the length before → after when something is struck, `cut i of N` with ◀ ▶ (`sug-prev`, `sug-next`), **Dismiss all** (`sug-dismiss-all`) and **Remove N** (`sug-apply`).
> - **The next button applies what is struck** (one undo; small line "applies the N cuts"; with the journey's "Hide the cuts" choice) and goes to Captions; the step bar shows "N cuts" on step 3. Back → Cuts.
> - **The shortest pause that is cut is a field with a list** (`web/src/ui/pause-combo.ts`, in the panel's Pauses row `data-act="sug-pause"` and in the "Cut pauses" popover `data-act="text-pause-min"`): pick `> 0.3 s` … `> 10 s` from the list or type seconds ("0,5", ".5"); 0.2 s to 600 s; saved on every change (D1). The text has pause tokens down to that threshold, so a value under 1 s marks the short pauses too. Without a journey review the pauses start switched off (the next button applies what is struck).
> - **Local transcripts have pauses.** whisper.cpp's words run back to back (the silences inside them), so no pause was ever found: their words are trimmed to the speech a voice detector hears (`trimWordsToSpeech` in `src/core/transcript.ts`, the WebRTC VAD of `src/core/speech.ts`; `Transcript.trimmed`), at transcription and once for the transcripts stored before (`withPauses` in `src/server/transcribe.ts`).
>
> **Revision of December 2026 (built; wins over the older text below where they differ).** Editors found the journey confusing, so:
>
> - **No Automatic path.** S0 Start and S0b Automatic working are gone (sections S0 and S0b are kept below only as history). Text mode opens on **S1 Sources** when nothing on the timeline is transcribed, else on the editor.
> - **Five steps, every one a step of the bar:** **1 Sources / Fontes** (S1, S1b, S1c) → **2 Cuts / Cortes** (S2, S2b, S2c) → **3 Text / Texto** (the editor, E1 Cut tab) → **4 Captions / Legendas** (S3) → **5 Review / Revisão** (the editor's E2 Captions tab). Each step is a button of the bar (the current one is not); with no transcribed text only step 1 can be opened (the others say why in a tooltip). The skip link is gone, and so are the editor's Cut | Captions switch and its "Style and animation" button: the bar switches the tabs, and the look is step 4.
> - **Every step has the footer** (3.7). The review of the cuts (S2c), "Cut nothing" and S2b's "go on without waiting" go to **3 Text**. The editor's text: Back → Cuts, next → **Captions**. S3: Back → Text; next → **Review** (creating the captions first, one undo, translated when a language was chosen); with "No captions" and no captions the next button is the green **Finish the edit / Concluir a edição** and leaves. With captions already, S3 shows the look alone (nothing to choose). The final review: Back → Captions; next is the green **Finish the edit / Concluir a edição** (small line "goes to the timeline") and leaves (E4).
> - **Translate to / Traduzir para…** replaces the transcription language in S1 (`data-act="src-translate"`; the engine detects the spoken language): it sets the captions' language (`subtitles.language`), so captions are made and kept in it (keywords too). The editor's text (step 3) has the same button (`data-act="text-translate"`); the Captions tab keeps its own.
> - **Summary** starts from a target shorter than the video (half its length, in steps of 5 s, when the remembered target would cut nothing); a target as long as the video disables the next button, with the reason as its tooltip.
> - **The caption look's Text section** is one card: font, size, weight and **Alignment / Alinhamento** on a row, then **Height / Altura** (the baseline `y` as a % of the frame from the bottom: type it, scrub it, or nudge it by 1% with the ↑ / ↓ buttons), spacing, colour and highlight in a four-column grid (alignment: left, centre, right icons; the box stays where it is: the anchor `x` moves to its left edge, centre or right edge); then the effects (outline, shadow, box, upper case) as a 2×2 grid of switch tiles.
> - **Step 4 frames a caption at once:** opening Captions moves the preview to a caption (the next one when none shows) and the caption has its dashed frame and corner handles with no click, so it is clear it can be moved and resized. Elsewhere (the timeline, the review) the person still clicks the caption first.

---

## 1. What this is, in one page

Today the "Text" tab opens a floating window with the transcript. Editors told us it is confusing: it looks like a tab but is a window, you cannot choose which files go in, selecting text is awkward, there is no timeline, deleting the first words does nothing, and AI cut suggestions appear without being asked.

The new design is a **full-screen Text mode** next to the normal Timeline mode, with a short **guided journey** the first time and a **day-to-day editor** afterwards.

```
                         ┌──────────────── first time ─────────────────┐
 Timeline mode ⇄ Text mode
                  │
                  ├─ 1 Sources ── S1  Sources (which files, in which order; Translate to…)
                  │                └─ S1b Passages of one file (optional)
                  │                └─ S1c Transcribing (loading)
                  ├─ 2 Cuts ───── S2  Cuts: how much to cut (starts on Manual)
                  │                └─ S2b Finding cuts (loading, only with a level)
                  │                └─ S2c Review of the cuts (only with a level)
                  ├─ 3 Text ───── E1 Editor · Cut tab        (every later visit opens here)
                  ├─ 4 Captions ─ S3  Captions: what and how
                  └─ 5 Review ─── E2 Editor · Captions tab → "Finish the edit" (E4) → Timeline mode
                     E3 More actions · Highlights (from the editor)
```

### The rules that never change

1. **Nothing is cut by the AI without a review.** The AI only proposes. The person sees every proposal struck through and presses one button to apply.
2. **AI cuts only when asked, and the question is always asked.** The Cuts step always appears and always starts on **Manual**.
3. **One undo per decision.** Applying 52 cuts is one `Ctrl+Z`. So is applying the Sources step.
4. **The preview and the assistant are always at the side**, each in its own column. They never move below the content, on any screen.
5. **Every step that depends on the AI shows a loading state** (section 4): what is being done, for how long, and a Cancel. Never a frozen screen, never a modal that blocks reading.
6. **The big button of the footer names the next step**, not the current action ("Captions", with a small line "applies the 52 cuts").
7. **No text clutter** (standing rule of the project, see `CLAUDE.md`): explanations go in tooltips (`data-tip`). The fixed texts allowed are exactly the ones written in this document.
8. **Buttons of the toolbars have an icon and a word.** Icon-only buttons are allowed only where this document says so (the timeline's play and all-tracks buttons, row play buttons, popover arrows).
9. **The spark icon (`spark`) is only for the assistant.** Nothing else uses it. Cut suggestions use the bulb icon.
10. **"Remove from the video" and "Cut to move" must never look alike.** Remove = trash icon. Cut to move = scissors icon.
11. The project file stays the source of truth. Journey choices that are not part of the video (which step you are on, the chosen level) are **not** saved in the project.

### Words used in this document

| Word | Meaning |
|---|---|
| Text mode | The full-screen workspace of this document. In code: `body.texto`; the tab id stays `script`. |
| Journey | The guided screens S0 to S3. |
| Editor | The day-to-day screens E1 and E2 (class `TextScreen`). |
| Script doc | `ScriptDoc` from `buildScript()` in `src/core/script.ts`: the words played on the timeline, in reading order, as tokens. |
| Token | One word, sound or pause of the script doc (`ScriptToken`). Its `key` identifies it. |
| Played / cut | A token is *played* when some clip plays it; *cut* when it was removed from the video (shown struck through). |
| Bundle | `TranscriptBundle`: the transcript of one file plus its AI analysis, cached in `.chris-cache/<transcripts>/<assetId>.json`. |
| Level | How much the AI may cut: `manual`, `light`, `standard`, `tight`, `summary`. |
| Speech clips | The clips `buildScript` reads: from a file that has audio, on a track that is not muted. |

Interface labels below are given as **English / Portuguese (pt-BR)**. Every label also needs Spanish and Simplified Chinese (`src/i18n/messages/<area>.ts`, keys through `t()` / `tn()`); the package that owns the screen writes them.

---

## 2. What exists today (read before changing anything)

| Thing | Where | Notes |
|---|---|---|
| Page skeleton | `web/index.html` | `header.bar` (top bar), `#left` with `#leftTabs` (4th button `data-tab="script"`), `.center` (`#captionBar`, `#stage`, `.transport`), `#inspector`, `#chat`, `#textoAssistant`, `#timeline`, and the floating `#textoWin` (`#textoWinDoc`, `#textoWinStage`, `#textoWinAssist`). |
| Wiring | `web/src/main.ts` | `text = new TextScreen($("script"), store, env)`; `captionBar`; `openText(at)`; `transcribeAsset(assetId)`; the `textWin` object moves `#script`, `#captionBar`, `#stage`, `.transport`, `#textoAssistant` into the window and back and toggles `body.texto`; `showTab(tab)`; `assistant: AssistantDock`; key `T` toggles, `Esc` closes. |
| The editor of the text | `web/src/ui/text-screen.ts` (class `TextScreen`) | Top bar (retranscribe, find, follow, captions, `sugBtn` `text-accept`, `pauseBtn` `text-pauses`), custom mouse selection (`onDown/onMove/onUp`), floating bar `.script-sel` built in `paintSelection()`, `edit(fn)` → `store.apply`. |
| Edits by text (pure) | `src/core/script.ts` | `buildScript`, `deleteTokens`, `cutSource`, `copyTokens`, `pasteSegments`, `moveTokens`, `moveBlock`, `restoreTokens`, `correctWords`, `setCaptionBreak`, `captionsFromScript`, `suggestedCuts`, `insertSegments`, `PAUSE_MIN = 1`. Must not import Node. |
| Linked captions | `src/core/edit.ts` → `syncLinked(before, after)` | Keeps captions with `clip` set in step with their clip. Called by `deleteTokens` **and again** by `EditorStore.apply`. See section 7 (the bug). |
| Store | `web/src/state/store.ts` | `apply(next)` runs `syncLinked` and `parseProject`; on failure it returns `false` and only sets `saveState = "error"`. |
| Transcript types (pure) | `src/core/transcript.ts` | `Transcript`, `TranscriptWord`, `CutReason`, `CutSuggestion`, `TranscriptAnalysis`, `TranscriptBundle`, `pauseCuts`, `keptRanges`. |
| Transcription jobs | `src/server/transcribe.ts` (class `Transcripts`) | `start()` transcribes and then runs the analysis **in the same job**; `analyze(assetId, { instructions })`; routes `GET /api/transcripts`, `GET/POST /api/transcripts/:assetId`, `POST /api/transcripts/:assetId/analyze`, `GET /api/transcribe/engines`; event `{ type: "transcript" }`. |
| The AI pass | `src/server/transcript-analysis.ts` | One-shot Agent SDK query, no tools, JSON answer (`ANSWER_SCHEMA`: `display[]`, `cuts[]`, `summary`), chunks of `CHUNK_WORDS = 1500` words. |
| Engine choice | `web/src/ui/transcribe-engine.ts` | `chooseEngine`, `engineChooser`, `preferredEngine`, `rememberEngine`. |
| Caption look | `web/src/ui/caption-style.ts`, `web/src/ui/caption-bar.ts`, `web/src/caption-defaults.ts`, `web/src/system-fonts.ts` (`fontPicker`) | Animation cards, line cards, text panel, box controls, "my default" (one saved preset: `settings.captionStyle`). |
| Caption style schema | `src/schema/project.ts` → `SubtitleStyleSchema` | `shadow` is a boolean; there is **no** shadow colour yet. |
| Assistant | `web/src/ui/chat.ts` (`ChatPanel.dock(host, { context: "text" })`, `askAssistant(text)`), `src/server/chat.ts` (tools `get_script`, `cut_script_ranges`, `restore_script_ranges`, `correct_script_words`; `scriptForModel`, `scriptRevision`) | One conversation across the screens (the timeline's, Text mode's, the journey's). |
| Timeline | `web/src/ui/timeline.ts` (class `TimelineView`) | The full timeline. `fit()`, `setTime()`, `showRange()`. |
| Shared UI helpers | `web/src/ui/dom.ts` (`h`), `web/src/ui/icons.ts` (`icon`, `iconButton`, `inlineIcon`, `info`), `web/src/ui/inspector.ts` (`stateBadge`, `section`, `scrubInput`), `web/src/ui/menu.ts` (`openMenu`), `web/src/ui/tooltip.ts` | Use them; do not write new ones for the same job. |
| Colours | `web/src/style.css` `:root` | `--bg`, `--panel`, `--panel-2`, `--panel-3`, `--line`, `--text`, `--muted`, `--accent`, `--accent-bg`, `--danger`, `--video`, `--audio`, `--sub`. Use these variables, never raw colours (except the six category colours of section 3.8). |
| Tests | `test/script-core.test.ts`, `test/script-ui.test.ts`, `test/transcription-ui.test.ts`, `test/chat-text.test.ts`, `test/transcribe.test.ts`, `test/caption-look.test.ts`, `test/preview.test.ts` | Tests never call a real CLI, API or model: fake agent (`test/fake-agent.ts`), fake ElevenLabs (`elevenLabsFetch`), `test/fake-whisper.mjs`. |

---

## 3. Shared pieces (the same on every screen)

Everything in place (the Sources step):

![Sources](text-journey/s1-sources.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s1-sources.html`](text-journey/prototype/s1-sources.html)

### 3.1 Two modes and the switch

- The 4th button of `#leftTabs` (`data-tab="script"`) is **removed**. Text is no longer a tab of the left panel.
- A segmented control with two buttons is added to the top bar, right after the undo/redo group:

| `data-act` | Icon + label | Action |
|---|---|---|
| `mode-timeline` | layers icon + **Timeline / Timeline** | Leaves Text mode. Same as E4 "Finish". |
| `mode-text` | text-lines icon + **Text / Texto** | Enters Text mode. Tooltip key `script.tabTip`. `data-key="T"`. |

- The active one is filled with `--accent` and has `aria-pressed="true"`.
- Key `T` toggles the mode (not while typing in a field). `Esc` closes an open popover or menu; it does **not** leave Text mode.
- Entering Text mode shows: **E1 Editor** when the script doc has at least one token (some file on the timeline is transcribed); otherwise **S1 Sources**. If a journey was left half way in this session, it reopens on the screen where it was left.
- Everything is done on the same project and the same undo history. Switching modes never loses anything.

### 3.2 Top bar in Text mode

Left to right (picture: any screen):

| Element | Look | Behaviour |
|---|---|---|
| Brand, project name | as today | as today |
| `#undo` | icon + label **Undo / Desfazer** (in Text mode the label is visible) | as today. `#redo` stays next to it, icon only. |
| Mode switch | section 3.1 | |
| (spacer) | | |
| `data-act="assistant-toggle"` | spark icon + **Assistant / Assistente**, filled `--accent` while the column is open, outline while collapsed | Shows or collapses the assistant column (3.5). Open by default. The choice is remembered (`localStorage`). This is the existing `#chatToggle` button: in Timeline mode it keeps its current look and behaviour. |
| `data-act="text-finish"` | **green** button (`--audio` colour), check icon + **Finish and go to the timeline / Concluir e ir para a timeline** | Leaves Text mode (E4). Always visible in Text mode, on every screen. |

Hidden in Text mode: the format picker, the "original when paused" toggle, Drive, export project, settings, about and **Render** (`#render` only exists in Timeline mode). The save indicator stays.

### 3.3 Layout: three fixed columns

Below the top bar, Text mode is a grid:

```
┌───────────────────────────────────────────────────────────────────────────┐
│ top bar                                                                   │
├───────────────────────────────────────────────────────────────────────────┤
│ step bar (journey) or editor toolbars (editor)                            │
├──────────────────────────────────────┬──────────────────┬─────────────────┤
│ content (scrolls on its own)         │ preview          │ assistant       │
│ minmax(520px, 1fr)                   │ 270px            │ 290px (or 0)    │
├──────────────────────────────────────┴──────────────────┴─────────────────┤
│ footer (journey only): Back ……………………………………………… [secondary] [NEXT STEP]      │
├───────────────────────────────────────────────────────────────────────────┤
│ compact timeline                                                          │
└───────────────────────────────────────────────────────────────────────────┘
```

- The three columns **never wrap**. When the window is narrower than the minimum, the content column scrolls sideways; the preview and the assistant stay where they are.
- When the assistant is collapsed its column has width 0 and the content takes the space.
- The left panel, the inspector and the full timeline of Timeline mode are hidden in Text mode.
- Implementation: the existing nodes are **moved**, not duplicated, exactly as `textWin` does today: `#script` → content column, `#stage` + `#captionBar` + `.transport` → preview column, `#textoAssistant` → assistant column. Leaving the mode moves them back and calls `fit()`.

### 3.4 Preview column

- Small title **Preview / Prévia**.
- The existing preview (`#stage`), fitted to the column width, vertical videos shown whole.
- Under it: one play button (icon only, tooltip **Play / pause (Space)**) and the current time `00:41`. The other transport buttons are hidden in Text mode.
- On S3 and in E2 the caption on the preview can be dragged and resized (existing handles of `web/src/ui/handles.ts` / `caption-bar.ts`).

### 3.5 Assistant column

- Header: spark icon + **Assistant / Assistente**, and on the right a button chevron-right + **collapse / recolher** (same action as the top bar toggle).
- Caption line (small, muted): **Suggestions for this step / Sugestões para este passo** (journey), **Suggestions for the selection / Sugestões para a seleção** (E1 with a selection), **Suggestions for the captions / Sugestões para as legendas** (E2), **Suggestions / Sugestões** otherwise. When at least one chip came from the AI pass (section 6.2) the line reads **AI suggestions for this step / Sugestões da IA para este passo**.
- Up to **3 chips**, full width, each: spark icon + one line of text. Click = the chip's prompt is sent to the assistant (`askAssistant(prompt)` in `web/src/ui/chat.ts`). The assistant always asks before changing the video.
  - Which chips: first the AI-prepared suggestions for this step (section 6.2), then the fixed chips listed in each screen below, until there are 3.
- The conversation (the existing `ChatPanel`, docked with `dock(host, { context: "text" })`) fills the rest; the message field is at the bottom, placeholder **Ask the assistant… / Peça algo ao assistente…**, send button icon only.
- In E1 and E2 the column has two tabs on top: **Assistant / Assistente** and **Suggestions · N / Sugestões · N** (section E1.5).

### 3.6 Step bar (journey screens only)

A thin row under the top bar: five steps joined by a line (the editor's toolbars, on its steps, sit under it).

| State | Look |
|---|---|
| done | green circle with a check + the name, normal weight |
| current | `--accent` circle with the number + the name in bold; while that step is working, a small `--accent` text after the name: `62%` or `52 cuts / 52 cortes` |
| to do | grey circle with the number + the name, muted |

Names: **1 Sources / Fontes**, **2 Cuts / Cortes**, **3 Text / Texto**, **4 Captions / Legendas**, **5 Review / Revisão**. Every step but the current one is a button (`data-act="journey-step"`, `data-step="1"`…`"5"`): clicking it opens that step (3 the editor's text, 5 its Captions tab). With no transcribed text only step 1 can be opened; the others are dimmed with the tooltip **Transcribe a file first (Sources) / Transcreva um arquivo primeiro (Fontes)**.

A screen opened alone (from More actions) has no step bar.

### 3.7 Footer (journey screens only)

A row separated from the content by a 2px line (`--line`), background `--panel`.

- **Left:** the Back button: outline, arrow-left icon + **Back / Voltar** (`data-act="journey-back"`).
- **Right:** optionally one secondary button (outline), then the **next button** (`data-act="journey-next"`): tall (52px), filled `--accent`, with two lines of text and an arrow-right icon:
  - small line on top: **Next step / Próximo passo** + ` · ` + what happens on the way (lowercase), e.g. `Next step · applies the 52 cuts`;
  - big bold line: **the name of the next step**, e.g. `Captions`.
- **A footer that would hold only the green Finish is not drawn** (the editor, both tabs): the top bar's green button is that Finish (`data-act="text-finish"`; its name, and beside it what it applies, e.g. `Finish the edit | applies 3 cuts`; with nothing struck, **Finish and go to the timeline**), and the row goes to the text. One Finish on screen, never two (`paintTopFinish` in `web/src/ui/text-mode.ts`).
- While the screen is loading and the next screen will open by itself, the next button is grey (`--panel-3`), not clickable, shows a spinner on the left, and its small line reads **Opens by itself when ready / Abre sozinho ao terminar**.

All footers (this table is normative):

| Screen | Back | Secondary | Next: small line | Next: big line | Goes to |
|---|---|---|---|---|---|
| S1 Sources | — (the first step) | — | transcribes N files · m:ss / transcreve N arquivos · m:ss (when nothing needs transcribing: nothing to transcribe / nada para transcrever) | Transcription / Transcrição (when nothing needs transcribing: Cuts / Cortes) | S1c (or S2) |
| S1b Passages | Back to sources / Voltar às fontes → S1 (keeps the marks) | Use the whole file / Usar o arquivo inteiro → S1 | uses only the N passages / usa só os N trechos | Sources / Fontes | S1 |
| S1c Transcribing | Back → S1 | — | you can go on while it transcribes / pode avançar enquanto transcreve (nothing when all done) | Cuts / Cortes | S2 |
| S2 Cuts, **Manual** selected | Back → S1c if still transcribing, else S1 | — | no automatic cuts / sem cortes automáticos | Text / Texto | E1 |
| S2 Cuts, a level selected | same | — | the AI looks for the cuts / a IA procura os cortes | Review cuts / Revisar cortes | S2b, or straight to S2c when the result is ready |
| S2b Finding cuts | Back → S2 (cancels) | — | (loading) | Review cuts / Revisar cortes | S2c |
| S2c Review | Back → S2 | Cut nothing / Não cortar nada → E1 | applies the N cuts / aplica os N cortes (N = 0: no cuts / sem cortes) | Text / Texto | E1 |
| E1 Editor (3 Text) | Back → S2 | — | — | Captions / Legendas | S3 |
| S3 Captions | Back → E1 | — | creates the captions / cria as legendas (nothing when captions exist; with "No captions": no captions / sem legendas, and the button is the green Finish the edit) | Review / Revisão | E2 (with "No captions": E4) |
| E2 Editor · Captions (5 Review) | Back → S3 | — | goes to the timeline / vai para a timeline | green, check icon: Finish the edit / Concluir a edição | E4 |

### 3.8 The six kinds of cut and their colours

Used by the review switches, the marks in the text and the marks on the compact timeline. `CutReason` values are the ones that exist in `src/core/transcript.ts` (kept as they are).

| Kind (label en / pt-BR) | `CutReason` | Colour | Lowest level that includes it |
|---|---|---|---|
| Pauses / Pausas | `pausa` | `#6ea8ff` | light |
| Fillers / Vícios | `hesitacao` | `#f0a23a` | light |
| Sounds / Sons | `som` | `#5fd0a0` | light |
| Repeats / Repetições | `repeticao` | `#c58af9` | standard |
| Mistakes / Erros | `erro` | `#f08a82` | standard |
| Off topic / Fora do assunto | `fora` and `outro` | `#e8c84a` | tight |

### 3.9 Compact timeline

At the bottom of every Text mode screen. Pictures: bottom of every screenshot.

**Controls row** (left aligned):

| `data-act` | Look | Action |
|---|---|---|
| `tt-play` | icon-only square button, play / pause icon | Plays from the playhead (same as Space). Tooltip **Play from here (Space) / Tocar daqui (Espaço)**. |
| `tt-tracks` | icon-only square button, up/down chevrons | Swaps the compact rows for the full timeline (`TimelineView`, all tracks, about 40% of the window height) and back. Tooltip **Show all tracks / Mostrar todas as faixas**. `aria-pressed`. |
| — | text `00:41 / 07:45` | current time / duration |

The two buttons sit together, icon only, no labels.

**Rows** (label column on the left, small muted text; a row is hidden when it has nothing):

| Row label (en / pt-BR) | Content | Shown |
|---|---|---|
| suggestions / sugestões | one small vertical tick per pending cut, in the colour of its kind (3.8) | when there are pending cuts (S0b, S2b, S2c, E1) |
| clips / clipes | one block per source file in order, text `1 · take-01.mp4`; a file that is checked but not on the timeline yet is a dashed outline block with `· new / · novo` | S0, S1, S1b |
| words / palavras | one grey block per sentence with its first words; a cut already made is an orange tick between two blocks; a pending cut is a hatched block with the text struck through and an outline in the colour of its kind | every screen except S0, S1, S1b |
| speech / fala | the waveform of the speech (green, `--audio`), reuse `web/src/ui/waveform.ts` | always |
| captions / legendas | one yellow (`--sub`) block per caption with its text | when the project has captions |

**Playhead:** a vertical `--accent` line across all rows with a round handle on top. Clicking or dragging anywhere on the rows moves the playhead (and the preview, and the highlighted word in the text).

**Selection:** when words are selected in the text, the same stretch is highlighted on the rows (translucent blue).

**While the AI or the transcription is working:** the part not read yet is dimmed (50% dark overlay) and a vertical grey line marks how far it got; ticks appear in the suggestions row as they are found.

The whole duration always fits the width (no zoom, no scroll) in the compact rows.

---

## 4. Loading states (everything that depends on the AI or takes time)

![Loading patterns](text-journey/x-ai-loading-patterns.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/x-ai-loading-patterns.html`](text-journey/prototype/x-ai-loading-patterns.html)

Component file: `web/src/ui/ai-busy.ts`.

Always show **what is being done**, **for how long** (elapsed `m:ss`; a percentage when it is known), and **a Cancel**. The loading state appears where the result will appear. The person can keep reading, listening and editing.

| # | Pattern | Use it for | Look and behaviour |
|---|---|---|---|
| 1 | **Busy button** | quick actions: "Suggest the best passages", "Ask the AI" | The button itself becomes: spinner + "Looking for passages… 0:07" + a small × that cancels. When done it shows for 6 s: check + the result ("3 passages marked") + **Undo / Desfazer**. |
| 2 | **Busy card with stages** | whole steps: transcription, finding cuts, Automatic | A card with a title, an overall progress bar, elapsed time and the usual time ("0:18 · usually under 1 min"), a list of stages (done: check + count; running: spinner + detail; waiting: empty circle), and the actions Cancel and (when it makes sense) "go on without waiting". Partial results appear below while it works. |
| 3 | **Skeleton cards** | lists the AI is building: highlights | Grey pulsing cards in the place of the ones that will come, with one line "Looking for highlights… 0:09" and a ×. |
| 4 | **Row by row** | key-word captions, translated captions | The list is visible; each row gets a spinner until it is ready, then its result. A header line shows `12 of 41` and a Cancel. |
| 5 | **Top chip** | work that continues after the person left the screen | A chip in the top bar, left of the Assistant button: spinner + "Cuts · 58%" + ×. Several jobs stack in a small list. When done it turns into a check for 6 s. Clicking it goes to the screen of that job. |
| 6 | **Slow or failed** | any of the above | After twice the usual time: the card adds "Taking longer than usual" + **Go on without waiting** + **Cancel**. On failure: a red card that says the reason in plain words (e.g. "Could not look for the cuts: no connection to the AI") + **Try again** + a way forward without the AI (e.g. **Go on and cut by hand**). |

Rules:

- Cancel really stops the job (server jobs are aborted; see section 6).
- Nothing found by a cancelled or failed job is lost: pauses (computed locally) and the chunks already analysed stay available.
- No loading state ever disables the top bar, the mode switch or the Finish button.
- "Usual time" is an estimate: `max(20 s, 0.06 × seconds of speech)` for the AI pass; for transcription use the estimate the engine already reports.

---

## 5. The screens

Each screen below has: when it shows, its picture, its controls (with `data-act`, used by tests), its rules and the code it touches. Shared pieces (top bar, columns, step bar, footer, compact timeline, assistant) are in section 3 and are not repeated.

### S0. Start (removed in the December 2026 revision; history only)

![Start: Automatic or Step by step](text-journey/s0-start.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s0-start.html`](text-journey/prototype/s0-start.html)

**Shows:** on entering Text mode when no file on the timeline is transcribed, and from More actions (never automatically again once there is text).

Content column, centred:

- Title **How do you want to start? / Como você quer começar?**
- Under it, muted: `2 files on the timeline · 4:12 of speech` / `2 arquivos na timeline · 4:12 de fala` (files with audio on unmuted tracks; when there is none: **Nothing on the timeline yet / Nada na timeline ainda**).
- Two large cards side by side, each with a picture area on top, a bold title and two lines of description:

| `data-act` | Picture | Title | Description | Click |
|---|---|---|---|---|
| `start-auto` | film icon → wand icon → captions icon | **Automatic / Automático** | Transcribes, suggests the cuts and captions with your saved style. You only review before applying. / Transcreve, sugere os cortes e legenda com o seu estilo salvo. Você só revisa antes de aplicar. | Starts the Automatic path → S0b. |
| `start-steps` | three numbered circles 1 2 3 | **Step by step / Passo a passo** | You choose the sources, how much to cut and how to caption, in 3 steps. / Você escolhe as fontes, quanto cortar e como legendar, em 3 passos. | → S1. |

  - The Automatic card has the `--accent` border and a check: it is the default (Enter starts it). When nothing with audio is on the timeline, the Automatic card is disabled (tooltip **Put a video on the timeline first, or use Step by step / Coloque um vídeo na timeline antes, ou use o Passo a passo**) and Step by step gets the accent border.
- Under the cards, a small centred line **Automatic uses: / O automático usa:** and four chips (icon + text). They only show the defaults; clicking one opens the step where that default is changed (and so switches to Step by step at that step):

| Chip | Opens |
|---|---|
| film icon · **what is on the timeline / o que está na timeline** | S1 |
| scissors icon · **cuts: Standard / cortes: Padrão** | S2 |
| zoom icon · **hide the cuts / disfarçar cortes** | S2 |
| captions icon · **captions: default style / legendas: estilo padrão** | S3 |

No step bar, no footer. Compact timeline: rows *clips* and *speech*.

Assistant chips (fixed): "What will Automatic do? / O que o automático vai fazer?", "Which option suits this video? / Qual opção combina com este vídeo?", "I only want captions, no cuts / Só quero legendar, sem cortar".

**Automatic means exactly:** sources = the speech clips already on the timeline (nothing added, nothing reordered); transcription engine = the remembered one (`preferredEngine`), language automatic; level = `standard`; "hide the cuts" on; captions = everything, with the default style (section S3.2). It still stops at the review (S2c): nothing is applied before the person presses the next button there.

**Files:** `web/src/ui/text-steps/start.ts`.

### S0b. Automatic working (removed in the December 2026 revision; history only)

![Automatic working](text-journey/s0b-automatic-working.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s0b-automatic-working.html`](text-journey/prototype/s0b-automatic-working.html)

**Shows:** right after clicking Automatic.

- Title **Automatic at work / Automático trabalhando**, muted line **Nothing is applied before you review / Nada é aplicado antes de você revisar**.
- Three stage cards in a row: **Transcribe / Transcrever** (`2 files · 4:12 of speech`), **Find cuts / Procurar cortes** (`level Standard · 58%` and a progress bar), **Create captions / Criar legendas** (`style "My style"`). Done = green check circle; running = spinner and `--accent` border; waiting = grey number.
- A busy card (pattern 2) titled **Now / Agora** with elapsed time and usual time, and the rows of the running stage (for "Find cuts": the rows of S2b).
- Below: the text already transcribed, readable and clickable (a click on a word plays from there), under a small line `take-01.mp4 · you can already read and listen / você já pode ler e ouvir`.
- Compact timeline: rows *suggestions*, *words*, *speech*, with the unread part dimmed.
- Footer: see 3.7. **Cancel** stops every job and goes back to S0 (what was already transcribed stays cached). **Switch to step by step** keeps what is ready and opens S1.
- When transcription and cut finding are done, **S2c opens by itself**. The third stage ("Create captions") runs when the person presses the next button of S2c; it is instant.
- If a job fails: pattern 6 inside the busy card.

Assistant chips: "What is being done now? / O que está sendo feito agora?", "How long is left? / Quanto tempo falta?", "I want to change the cut level / Quero mudar o nível de corte".

**Files:** `web/src/ui/text-steps/auto.ts`, `web/src/ui/ai-busy.ts`.

### S1. Sources

![Sources](text-journey/s1-sources.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s1-sources.html`](text-journey/prototype/s1-sources.html)

Header of the content: title **What goes into the edit? / O que entra na edição?**, muted line **The order of this list is the order of the edit. Drag to change it. / A ordem desta lista é a ordem da edição. Arraste para mudar.** On the right, two outline buttons:

| `data-act` | Look | Action |
|---|---|---|
| `src-translate` | globe icon + **Translate to… / Traduzir para…** (after a choice: **Translated: <language> / Traduzido: <idioma>**) | Menu with "Original" and the languages to translate the captions to (`subtitles.language`); captions that exist are translated at once (one undo). The transcription language is detected by the engine. (Replaces the earlier `src-language`.) |
| `src-add` | plus icon + **Add files / Adicionar arquivos** | Opens the same import the Library uses. New files appear in the list, checked, marked "new". |

**The list.** One row per video or audio file of the project:

1. first the files that have a speech clip on the timeline, in the order of their first clip, **checked**;
2. then the other files, in library order, **unchecked**.

Each row, left to right:

| Part | Look | Behaviour |
|---|---|---|
| Drag handle (`data-act="src-drag"`) | six dots; only on checked rows | Drag the row up or down among the checked rows. Keyboard: focus the handle, `Alt+↑` / `Alt+↓`. |
| Number | `1`, `2`, `3` in `--accent`; only on checked rows | Position in the edit. Renumbers live. |
| Checkbox (`data-act="src-check"`) | 18px | Checked = the file is in the edit. A file without audio has the checkbox disabled (tooltip **This file has no audio / Este arquivo não tem áudio**). |
| Thumbnail | film icon (video) or speaker icon (audio) on a grey tile | — |
| Name | bold | — |
| Duration | `2:14`, muted | With passages chosen: `0:47 of 6:40`. |
| State | small text: `on the timeline · transcribed` (green, with a check) / `on the timeline` (muted) / `new` (`--accent`) / `no audio` (muted) / `audio` (muted, audio-only files). With passages chosen, ` · 3 passages` is appended in `--accent` | — |
| Play (`data-act="src-play"`) | icon-only square button | A file on the timeline: moves the playhead to its first clip and plays. A file not on the timeline: plays its audio through `player` (`web/src/ui/player.ts`). Click again to stop. |
| **Only passages / Só trechos** (`data-act="src-passages"`) | scissors icon + label, outline button, right aligned, **identical on every checked row**; absent on unchecked rows | → S1b for that file. |

Under the list, a small heading **HOW TO TRANSCRIBE / COMO TRANSCREVER** and the engine cards the app already has (`engineChooser` in `web/src/ui/transcribe-engine.ts`): **Online · ElevenLabs** (line: keeps fillers and sounds / mantém vícios de linguagem e sons) and **Local · Whisper** (line: on this computer, no internet / neste computador, sem internet). The selected one has the `--accent` border. A missing key or model opens Settings › Transcription as today.

**Rules.**

- **Nothing changes in the project until the next button is pressed.** The list is a draft kept in the journey state. Pressing next applies everything in **one** `store.apply` (one undo), through the pure function `applySources()` (section 6.1):
  - a checked file that is not on the timeline is inserted (whole, or only its passages) at the place its position in the list says: right before the first clip of the next checked file that is on the timeline, or at the end;
  - an unchecked file that is on the timeline has its speech clips removed, closing the gap (ripple);
  - a file whose position changed is moved, with everything that lies inside its stretch (b-roll, titles, captions), exactly like `moveBlock` moves a paragraph;
  - passages chosen for a file already on the timeline cut everything else of that file out.
- Reordering is only possible when each checked file that is on the timeline sits in **one continuous stretch** there. When a file appears in two separate places, its handle is disabled with the tooltip **This file is in more than one place: move it in the editor / Este arquivo aparece em mais de um lugar: mova no editor**.
- If the draft is equal to the timeline (nothing checked or unchecked, same order, no passages), next applies nothing.
- After applying: files that are checked and have no transcript are sent to transcription (`POST /api/transcripts/:assetId` with the chosen engine and language) and the journey goes to S1c. When every checked file already has a transcript it goes straight to S2.
- With no checked file the next button is disabled (tooltip **Check at least one file / Marque pelo menos um arquivo**).

Compact timeline: rows *clips* (following the draft order live, new files dashed) and *speech*.

Assistant chips: "Which files have speech? / Quais arquivos têm fala?", "Suggest the best order / Sugira a melhor ordem", "Find the best passages of <longest file> / Ache os melhores trechos de <arquivo mais longo>".

**Files:** `web/src/ui/text-steps/sources.ts`, `src/core/text-journey.ts` (`sourceRows`, `applySources`), `src/core/script.ts` (`moveStretch`, `insertSegments`), `src/core/edit.ts` (`rippleDelete`, `addClip`, `addTrack`), `web/src/ui/transcribe-engine.ts`, `web/src/ui/library.ts` (the import), `web/src/main.ts` (`transcribeAsset` shows how a file is put at the end today).

### S1b. Passages of one file

![Passages of one file](text-journey/s1b-passages.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s1b-passages.html`](text-journey/prototype/s1b-passages.html)

**Shows:** from "Only passages" of a row.

- Title: the file name. Muted line: **Drag over the text to mark only the passages that go in / Arraste sobre o texto para marcar só os trechos que entram**.
- Three outline buttons on the right:

| `data-act` | Look | Action |
|---|---|---|
| `pas-find` | magnifier + **Find / Localizar** | A search field over the text; Enter goes to the next match. |
| `pas-suggest` | wand icon + **Suggest the best passages / Sugerir os melhores trechos** | Asks the AI (`POST /api/text-ai/passages`, section 6.4). Loading: pattern 1. Result: the passages are marked; the person adjusts. |
| `pas-clear` | × + **Clear marks / Limpar marcação** | Removes every mark. |

- The transcript of **that file only**, whole (not just what is on the timeline), in paragraphs with the time of each on the left. Component: `ScriptView` (section 6.5).
  - If the file has no transcript yet, it is transcribed right here: busy card (pattern 2) in place of the text, and the text appears as it becomes ready.
  - **Click and drag over words** marks a passage: green background (`--audio` at 35%). The cursor over the text is the I-beam. A passage always starts and ends on a word.
  - Clicking a marked passage unmarks it. Dragging over an existing mark extends it.
  - A plain click on an unmarked word plays the file from that word.
- Bottom left of the content, small muted: `3 passages marked · 0:47 of 6:40` / `3 trechos marcados · 0:47 de 6:40`.
- Footer: 3.7. With no mark, the next button's small line reads **uses the whole file / usa o arquivo inteiro**.
- The marks are stored in the journey draft as source-time ranges `{ from, to }` (first word start − `DEFAULT_PAD`, last word end + `DEFAULT_PAD`, clamped to the file). Nothing is applied here; S1 applies.

Assistant chips: "Mark the strongest passages / Marque os trechos mais fortes", "Remove what repeats <previous file> / Tire o que repete <arquivo anterior>", "Summarise this file / Resuma este arquivo".

**Files:** `web/src/ui/text-steps/passages.ts`, `web/src/ui/script-view.ts`, `src/core/text-journey.ts` (`assetDoc`).

### S1c. Transcribing (loading)

![Transcribing](text-journey/s1c-transcribing.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s1c-transcribing.html`](text-journey/prototype/s1c-transcribing.html)



- Title **Transcribing / Transcrevendo**, muted line **The text appears as it gets ready; click a word to listen from there / O texto aparece conforme fica pronto; clique numa palavra para ouvir dali**.
- One row per file being transcribed: state icon (green check / spinner / empty circle), name, a thin progress bar, a state text (`ready / pronto`, `62% · 0:20 left / falta 0:20`, `in the queue / na fila`, and after the transcription itself: `tidying the text / arrumando o texto`), and a × (`data-act="trn-cancel"`) that cancels that file.
- Below, the text of the files that are ready (`ScriptView`), with the word under the playhead highlighted.
- Step bar: step 1 shows the overall percentage.
- Compact timeline: *words* and *speech*, with the part not transcribed yet dimmed.
- The next button works **while it transcribes** (the person can go on to S2).
- A failed file shows a red row with the reason and **Try again / Tentar de novo**; the others continue.

**What happens right after each file is transcribed (new, section 6.2):** the same job runs the AI pass that tidies the text (word corrections and punctuation: `analysis.display`), finds the cut candidates of every kind, and **prepares the suggestions for every step of the journey**. The row shows `tidying the text` during it. Suggestions appear as chips in the assistant column of the step they belong to, as the person moves on. From the second file on, the pass receives the suggestions already made for the other files and only adds what is new.

Assistant chips (fixed): "Summarise what was said so far / Resuma o que foi dito até aqui", "Fix the proper names / Corrija os nomes próprios", "Is there a passage with bad audio? / Tem algum trecho com áudio ruim?".

**Files:** `web/src/ui/text-steps/transcribing.ts`, `web/src/ui/ai-busy.ts`, `web/src/ui/script-view.ts`, `src/server/transcribe.ts`.

### S2. Cuts: how much to cut

How it opens (Manual):

![Cuts, opening on Manual](text-journey/s2-cuts-manual.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s2-cuts-manual.html`](text-journey/prototype/s2-cuts-manual.html)

With a level chosen:

![Cuts with a level chosen](text-journey/s2-cuts-level.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s2-cuts-level.html`](text-journey/prototype/s2-cuts-level.html)

- Title **How much to cut? / Quanto cortar?**, muted line **Nothing is cut before you review / Nada é cortado antes de você revisar**. On the right, muted: `current length 10:52` / `duração atual 10:52`.
- Five cards in one row (`role="radiogroup"`, each `data-act="cut-level"` with `data-level`). Each: a small picture (blue blocks = kept, hatched = cut), a bold title, a two-line description. The selected card has the `--accent` border and a check.

| `data-level` | Title | Description | Picture |
|---|---|---|---|
| `manual` | **Manual / Manual** | No suggestions: you cut by hand / Sem sugestões: você corta à mão | a scissors icon |
| `light` | **Light / Leve** | Pauses, fillers and sounds · −0:52 / Pausas, vícios e sons · −0:52 | few thin cuts |
| `standard` | **Standard / Padrão** | + mistakes and repeated lines · −1:38 / + erros e falas repetidas · −1:38 | some cuts |
| `tight` | **Tight / Enxuto** | + digressions and weak passages · −3:05 / + divagações e trechos fracos · −3:05 | many cuts |
| `summary` | **Summary / Resumo** | The AI summarises to fit the time / A IA resume para caber no tempo | mostly cut; **inside this card only**, a small field **In / Em** `60 s` (`data-act="cut-target"`): the wanted length |

  - **The step always opens with Manual selected.** The level is not remembered between visits.
  - `−0:52` is how much that level would remove now (`levelSavings()`, section 6.1). It is shown only when the AI pass of every checked file is ready; before that the description is shown without the number.
  - One of light / standard / tight carries a small badge **suggested / sugerido** (spark icon, outline `--accent`): the level `recommendLevel()` returns (section 6.1). Tooltip: why, e.g. "9 long pauses and 4 repeated lines". The badge does **not** select the card.
  - When a line was said more than once, Standard and above keep the best take and cut the others. The AI decides which take is best; there is no take picker.
- Under the cards, two options that only apply with a level. With Manual selected they are dimmed (40% opacity) and disabled:
  - a checkbox (`data-act="cut-zoom"`) with a zoom icon: **Hide the cuts: alternate a slight zoom at each cut / Disfarçar os cortes: alternar um leve zoom a cada corte**. Default on; remembered.
  - a text field (`data-act="cut-instructions"`) labelled **Instructions for the AI (optional) / Instruções para a IA (opcional)**, e.g. "remove the part where I talk about the sponsor".
- Footer: 3.7. The next button changes with the selection: Manual → **Captions** ("no automatic cuts"); any level → **Review cuts** ("the AI looks for the cuts").

**What next does with a level:**

| Case | Result |
|---|---|
| light / standard / tight, no instructions, the AI pass of every file is ready | Goes **straight to S2c**. No loading screen. |
| light / standard / tight, the AI pass still running | S2b, waiting for it. |
| light / standard / tight, with instructions | S2b; runs `POST /api/transcripts/:assetId/analyze` with `{ instructions }` for each file. |
| summary | S2b; runs `POST /api/text-ai/summary` with `{ targetSeconds, instructions }` (section 6.4). |

Compact timeline: *words*, *speech*.

Assistant chips: AI-prepared ones first (e.g. "Standard removes 1:38 without losing content"), then fixed: "Which level do you recommend? / Qual nível você recomenda?", "How much can be cut without losing content? / Quanto dá para cortar sem perder conteúdo?", "Summarise in 60 s keeping the hook / Resuma em 60 s mantendo o gancho".

**Files:** `web/src/ui/text-steps/cuts.ts`, `src/core/text-journey.ts`.

### S2b. Finding cuts (loading)

![Finding cuts](text-journey/s2b-finding-cuts.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s2b-finding-cuts.html`](text-journey/prototype/s2b-finding-cuts.html)



- Title **Finding cuts / Procurando cortes**, muted line `Level Standard · you can read and listen meanwhile` / `Nível Padrão · você pode ler e ouvir enquanto isso`.
- Busy card (pattern 2): title **The AI is reading the transcript / A IA está lendo a transcrição**, overall bar (chunks done ÷ chunks total, over all files), `0:18 · usually under 1 min`, then one row per kind the level includes, in the order of 3.8:
  - **Pauses over N s / Pausas acima de N s**: done at once (computed locally), with the count and `at once, no AI / na hora, sem IA`;
  - the AI kinds: a spinner while the pass runs, with the **count found so far** on the right, updated as each chunk arrives; a check when the whole pass is done. The line of the running row can show `reading take-02.mp4 / lendo take-02.mp4`.
  - (The screenshot shows kinds finishing one after the other; in the real thing every AI kind is found in the same pass, so they finish together. Show the truth.)
  - Actions: **Cancel / Cancelar** (`data-act="find-cancel"`, stops the pass, goes back to S2; what was found stays) and **Go on to the captions without waiting / Seguir para as legendas sem esperar** (`data-act="find-skip"`, → S3; the pass continues and shows as a top chip, pattern 5; when done the editor's Suggestions count shows the result).
- Below the card, the text (`ScriptView`): marks appear as they are found (wavy underline in the colour of the kind); the paragraph being read pulses; pauses are small pills `⏸ 1.8 s`.
- Compact timeline: *suggestions*, *words*, *speech*; unread part dimmed.
- Footer: the next button is in its loading look. **S2c opens by itself** when the pass ends.
- Failure or slowness: pattern 6 with **Try again** and **Go on and cut by hand / Seguir e cortar à mão** (→ S3).

Assistant chips: "What are you looking for? / O que você está procurando?", "Tell me when it is done / Avise quando terminar", "Do not cut the sponsor part / Não corte a parte do patrocinador".

**Files:** `web/src/ui/text-steps/finding.ts`, `web/src/ui/ai-busy.ts`, `src/server/transcribe.ts`, `src/server/transcript-analysis.ts`.

### S2c. Review of the cuts (merged into step 3, Text, in the second December 2026 revision; history only)

![Review of the cuts](text-journey/s2c-review.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s2c-review.html`](text-journey/prototype/s2c-review.html)

One rule to understand the whole screen: **what is struck through leaves the video. What is not, stays. Nothing is really cut until the next button.**

- Title **Review the cuts / Revise os cortes**, muted line **Struck through leaves the video. Click a struck passage to listen or keep it. / Riscado sai do vídeo. Clique num trecho riscado para ouvir ou manter.** On the right: `10:52 → 7:45` (current length → length after the cuts, the second in green and larger). It updates on every change.
- **Six switches**, in a 3 × 2 grid, one per kind (3.8), each in a rounded box with the border in the kind's colour when on (`data-act="rev-kind"`, `data-kind`):
  - the switch, a dot in the kind's colour, the name, and on the right `23 · −0:41` (how many, how much time). When off: `3 · stays / 3 · fica`, grey border.
  - **Pauses** also has a small field (`data-act="rev-pause"`) `> N s`: the shortest pause that is cut. Changing it re-marks the pauses at once. This is the pause cut the app already has, no AI. It opens with the last value the person chose (D1, section 9.1); `PAUSE_CUT_DEFAULT` only the first time.
  - On = every confident cut of that kind is struck. Off = none is.
  - Which are on when the screen opens: the kinds the chosen level includes (3.8). A kind with no cut found is shown off and disabled.
- A row: on the left the file name of the paragraph in view; on the right `cut 7 of 52` / `corte 7 de 52` and two icon buttons ◀ ▶ (`data-act="rev-prev"`, `rev-next`): jump to the previous / next cut, scrolling it into view and moving the playhead. Keys: `Shift+Tab` / `Tab`, or `←` / `→` when no field is focused.
- **The text** (`ScriptView`, read only: here you decide cuts, you do not edit):
  - a cut that will be made: struck through, text in the kind's colour dimmed, light background of the kind's colour;
  - a cut that is off (its kind is off, the person kept it, or the AI was not confident): normal text with a dotted underline in the kind's colour;
  - pauses: a pill `⏸ 1.8 s` with the same two looks;
  - the current cut (from ◀ ▶ or a click) has a white outline.
- **Clicking a passage (struck or dotted)** opens a small popover right above it (`.rev-pop`):
  - a dot + the kind + the AI's reason in a few words (`CutSuggestion.note`), e.g. "Repeat · the AI kept the 2nd take";
  - **Listen without it / Ouvir sem o trecho** (`data-act="rev-listen"`, play icon): plays from 2 s before the passage, skips it, and plays 2 s after. For a dotted passage the button reads **Listen / Ouvir** and plays it.
  - **Keep in the video / Manter no vídeo** (`data-act="rev-keep"`, restore icon) on a struck passage; **Cut this too / Cortar também** (trash icon) on a dotted one. It toggles that one cut only. Key: `Space` toggles the current cut when the popover is open; `Enter` listens.
- Footer: 3.7. **Cut nothing** goes on without cutting; the proposals stay available in the editor (Suggestions tab). The **next** button applies every struck cut in **one** `store.apply` (one undo): `deleteTokens(p, sources, doc, keys)` with the token keys of all enabled cuts, then, if "Hide the cuts" is on, `applyJumpZoom()` (section 6.1). Then it goes to S3 (Step by step) or, in Automatic, creates the captions with the default style and goes to E1.
- Cuts that were not applied (off) stay as pending suggestions in the editor.

Compact timeline: *suggestions* (one tick per cut), *words* (struck cuts hatched), *speech*.

Assistant chips: "Explain this cut / Explique este corte", "Be more aggressive with the pauses / Seja mais agressivo nas pausas", "Do not cut the sponsor part / Não corte a parte do patrocinador".

**Files:** `web/src/ui/text-steps/review.ts`, `web/src/ui/script-view.ts`, `src/core/text-journey.ts` (`reviewCuts`, `applyReview`, `applyJumpZoom`), `src/core/script.ts` (`deleteTokens`, `suggestedCuts`).

### S3. Captions: what and how

![Captions: what and how](text-journey/s3-captions.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/s3-captions.html`](text-journey/prototype/s3-captions.html)

This is the full caption style screen. The same panel opens from the editor (E2 "Style and animation").

Header: title **How to caption? / Como legendar?** and, on the right, a segmented control of three (`data-act="cap-what"`):

| Value | Label | Meaning |
|---|---|---|
| `all` (default) | **Everything / Tudo** | Every spoken word is captioned. |
| `keywords` | **Key words only (AI) / Só palavras-chave (IA)** | Only the words that carry the story appear, one at a time, animated. Needs the AI (`POST /api/text-ai/keywords`, section 6.4); loading pattern 4 in E2. |
| `none` | **No captions / Sem legenda** | The rest of the screen is dimmed; next creates nothing. |

Then four sections, each with a small upper-case heading.

**S3.1 MY STYLES / MEUS ESTILOS.** A row of style cards (`data-act="cap-preset"`). Each card: a mini preview of a caption in that style on a dark tile, the name in bold, a muted line with what it holds (`2 lines · Highlight`). The applied one has the `--accent` border; the default one has a small badge **default / padrão** (star icon). When the look in use matches no saved style (the person changed something without saving), a **Custom / Personalizado** card comes first, shows that look, and is the applied one (D2, section 9.1).

- **A style holds everything**: text (font, size, spacing, colours, outline, shadow, box, upper case), lines, words per line, animation (also a custom one, with its code), position and width.
- Clicking a card applies it to the project's captions (`subtitles.style`), one undo.
- Three outline buttons on the right of the heading:

| `data-act` | Look | Action |
|---|---|---|
| `cap-save` | plus + **Save as style / Salvar como estilo** | Asks for a name (inline field in a new card) and saves the current look as a new style. |
| `cap-default` | star + **Make default / Tornar padrão** | The applied style becomes the default: used by Automatic and by new projects. |
| `cap-manage` | pencil + **Rename or delete / Renomear ou apagar** | Menu on the applied style: Rename, Delete (asks to confirm). The last style cannot be deleted. |

- Storage: user settings, section 6.3. The app ships with four styles the first time: "My style" (default), "Reels yellow", "Minimal", "Black box" (names localised; looks defined in 6.3).

**S3.2 LINES / LINHAS.** Three picture cards (`captionLineCards`): **1 line / 1 linha**, **2 lines / 2 linhas**, **Word by word / Palavra a palavra** (`subtitles.style.lines`: `one`, `two`, `word`). On the right of the heading: **Words per line / Palavras por linha** and a segmented control **Automatic / Automático**, `2`, `3`, `4`, `5` (`data-act="cap-words"`). A caption made from the text holds what the look fits (`captionItemLimits`: one line's words and characters, twice that with two lines), so a look that fits more or fewer words (two lines, a smaller or bigger font, the words per line, the width) **splits the captions again** from the text in the same undo step (`reflowCaptions`, run by the store's `reflow` hook that Text mode sets; when the script is not loaded yet it is loaded and the split joins that edit through `store.amend`). The person's corrections, breaks and a caption's own position stay; key-word captions, translated captions and captions changed outside the text are left as they are.

- **Automatic** (default) = as many words as fit the caption's width (`captionMaxChars` / `groupWords` in `src/core/captions.ts`). A number = at most that many (`wordsPerGroup`). See 6.3 for how "Automatic" is stored.

**S3.3 ANIMATION / ANIMAÇÃO.** One card per animation (`captionAnimationCards`): a mini caption and the name. The selected one has the `--accent` border. The last card is dashed: plus + **Ask the AI / Pedir à IA** (opens the assistant with `askNewCaptionAnimation()`).

- **Hovering a card plays its animation**, in the card and on the preview at the side, without clicking. Leaving the card goes back to the selected animation. Clicking selects it. **No on-screen sentence explains this.**

**S3.4 TEXT / TEXTO.** Left: **Font / Fonte**, a select-like field showing the current font written in itself. Clicking it opens **the font menu the app already has** (`fontPicker` in `web/src/system-fonts.ts`), Photoshop style: a search field, then the list, each row with the font name on the left and, on the right, **the caption's own text written in that font**. Hovering a row previews it on the preview at the side; clicking picks it.

Right, first row of fields: **Size / Tamanho** (`64 px`, scrub), **Spacing / Espaçamento** (`0`), **Color / Cor** (swatch + name), **Highlight / Destaque** (swatch: the colour of the highlighted word).

Then four **switches** (`data-act="cap-outline"`, `cap-shadow`, `cap-box`, `cap-upper`). When a switch is on, its options appear on the same row to its right; when off, only the switch and its name:

| Switch | Options shown when on | Schema |
|---|---|---|
| **Outline / Contorno** | colour swatch, thickness (`4 px`) | on = `outlineWidth > 0`; `outlineColor`, `outlineWidth`. Turning it off stores `outlineWidth: 0` and remembers the last width to restore it. |
| **Shadow / Sombra** | colour swatch | `shadow: true/false`; colour = **new field** `shadowColor` (section 6.3). No strength slider. |
| **Background box / Caixa de fundo** | colour swatch, opacity slider (`70%`) | on = `backgroundColor` set; `backgroundOpacity`. Off = `backgroundColor` removed. |
| **Upper case / Maiúsculas** | — | `uppercase` |

**Position and size:** besides Alignment and Height (revision of December 2026), there are no fields. On the preview at the side the caption has a dashed frame with four corner handles: drag the caption to move it, drag a corner to make it bigger or smaller (`subtitles.style.x`, `y`, `fontSize`, `maxWidth`). The handles carry the tooltip **Drag to move · pull a corner to resize / Arraste para mover · puxe um canto para mudar o tamanho**; no fixed text.

Every change shows at once on the preview and is one undo step.

**Next** creates the captions: `captionsFromScript(p, sources, doc)` for every speech clip (for `keywords`, see 6.4), in the same `store.apply` as any pending style change, and goes to E1. With `none` it creates nothing.

Compact timeline: *words*, *speech*, *captions*.

Assistant chips: "Suggest a style for Reels / Sugira um estilo para Reels", "Create a new animation / Crie uma animação nova", "Highlight only numbers and names / Destaque só números e nomes".

**Files:** `web/src/ui/text-steps/captions-step.ts`, `web/src/ui/caption-style.ts`, `web/src/ui/caption-bar.ts`, `web/src/caption-defaults.ts`, `web/src/system-fonts.ts`, `src/core/captions.ts`, `src/core/script.ts` (`captionsFromScript`), `src/schema/project.ts`, `src/render/ass.ts`, `web/src/engine/subtitles.ts`.

### E1. Editor · Cut tab

![Editor, Cut tab](text-journey/e1-editor-cut.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/e1-editor-cut.html`](text-journey/prototype/e1-editor-cut.html)

This is `TextScreen` (`web/src/ui/text-screen.ts`), reorganised. Every later visit to Text mode opens here.

**E1.1 Toolbar** (first row under the top bar; every button has an icon and a word):

| `data-act` | Look | Action |
|---|---|---|
| `tab-cut` / `tab-captions` | segmented: scissors + **Cut / Cortar**, captions icon + **Captions / Legendas** | The two jobs of the editor. Cut = this screen. Captions = E2. |
| `view-clean` / `view-spoken` | segmented: **Clean / Limpa**, **As spoken / Como foi falado** | Only changes what the text shows. Clean: the tidied text (`analysis.display`), no fillers, no sounds, pauses of 1 s or more as pills. As spoken: every word as said, fillers and sounds (`(cough)`) included, every pause of 0.3 s or more as a pill. **It cuts nothing.** Remembered. |
| `text-find` | magnifier + **Find / Localizar** | The existing find bar (`Ctrl+F`), with replace (text only) and "remove every match from the video". |
| `text-pauses` | pause icon + **Cut pauses > N s / Cortar pausas > N s** | The existing pause cut. Click: a small popover with the threshold field and the button **Cut N pauses / Cortar N pausas**. One undo. The field opens with the last value the person chose (D1). |
| `cut-suggest`, `cut-fit`, `cut-hide`, `cut-keywords` | icons only (wand, stopwatch, zoom, star), name and what each does in the tooltip | The Cut tab's tools, always in view (no menu): **Suggest cuts** (S2 alone), **Fit to a length** (S2 Summary alone), **Hide the cuts** (on/off, pressed while on; remembered and **on by default**: on while the project's cuts have the zoom, or while it has no cut yet and the person did not turn it off (`cutsHidden` in `text-mode.ts`); while on, every cut made in the editor gets the alternating zoom in the same undo step) and **Key words** (the Captions tab's Key words only). |
| `text-suggestions` | **bulb** icon + **Suggestions · N / Sugestões · N** | Opens the Suggestions tab of the right column (E1.5). Hidden when N = 0. Not the assistant: bulb, never spark. |
| `text-more` | chevron-down + **More actions / Mais ações** | Opens the More actions panel (E3). |
| — (right aligned) | `length 7:45` / `duração 7:45` | The edit's current length. |

**E1.2 Selection row** (second row, **always visible**). **Icons only**: the action's name, what it does and its key are in the tooltip (no text on the row; the assistant is already beside it, so there is no "Ask the AI" here). A button that does not apply right now is dimmed (40%) and disabled; it never disappears, so nothing jumps.

| `data-act` | Look | Enabled when | Action |
|---|---|---|---|
| `sel-listen` | play + **Listen / Ouvir** | something is selected | Plays the selection and stops at its end. |
| `script-delete` | **trash** + **Remove from the video / Remover do vídeo** + a small `Del` key hint | played words are selected | Cuts them out; what comes after closes up. (`deleteTokens`) |
| `script-restore` | restore icon + **Restore / Restaurar** | struck words are selected | Puts them back where they were. (`restoreTokens`) |
| `script-copy` | copy icon + **Copy / Copiar** | played words are selected | `Ctrl+C` |
| `script-cutsel` | **scissors** + **Cut to move / Recortar para mover** | played words are selected | `Ctrl+X`: takes them out and keeps them to paste elsewhere. |
| `script-paste` | paste icon + **Paste here / Colar aqui** | something was copied or cut, and the cursor is placed | `Ctrl+V`: inserts before the cursor. |
| `text-correct` | pencil + **Fix word / Corrigir palavra** | exactly one caption-able stretch is selected | Changes only the text of the captions (`correctWords`). The video is not cut. |

Today's floating bar uses the scissors-like `razor` icon for delete, which reads as "cut to clipboard" and was reported as confusing. **Delete becomes trash; scissors is only "Cut to move".**

**E1.3 The text.**

- Paragraphs, each with a drag handle (six dots) and its time in the left margin. A file header (film icon + file name, and `· 3 passages` when applicable) separates files.
- **Selecting is click and drag, like any text.** No Ctrl, no Shift needed. The cursor over the text is the I-beam. `Shift+click` extends, double click selects the word and opens it for correcting its text in place (as **Fix word**), triple click the paragraph, `Ctrl+A` everything (kept from today). A drag follows the **nearest word**, not only the word under the pointer (`keyNear`): between two words, past the end of a line, in the gap between paragraphs, in the margins or below the text the selection still reaches the word nearest the pointer; a drag can also **start** in that blank (from the nearest word), where a plain click only clears the selection; held against the top or bottom edge of the text, it scrolls and the selection follows.
- A plain click places the **cursor**: a thin `--accent` vertical bar between two words, and moves the playhead (and the preview) there. The word being played is highlighted while playing.
- When something is selected, a small floating bar appears right above the selection with **only the two most used**: **Remove from the video** (filled `--accent`, trash, `Del`) and **Listen** (play). Everything else is in the selection row.
- Cuts already made: the removed words are shown struck through in a muted `--accent`, or collapsed as a pill `✂ 2.1 s removed / 2,1 s removidos` when long. Selecting them enables Restore. On the compact timeline each is an orange tick.
- Pending suggestions: wavy underline in the kind's colour. Clicking one opens the same popover as S2c (reason, Listen without it, **Remove from the video** / **Dismiss / Dispensar**).
- A word whose text the person corrected has a dotted green underline.
- Dragging the handle of a paragraph moves it (`moveBlock`); a line shows where it will land.
- Keys (keep `web/src/main.ts` and `web/src/ui/shortcuts.ts` in step): `Del`/`Backspace` remove, `Ctrl+C/X/V`, `Ctrl+Z/Y`, `Ctrl+F`, `Space` play/pause, `←`/`→` move the cursor by a word, `Shift+←/→` extend the selection.

**E1.4 Contextual offers.** Bottom left of the content, at most two outline chips, only when they apply:

- star icon + **3 highlights for short videos / 3 destaques para vídeos curtos** (when highlights were found) → E3 highlights.
- captions icon + `b-roll.mp4 has no transcript · transcribe` / `b-roll.mp4 sem transcrição · transcrever` (for `doc.untranscribed`) → transcribes in place (the existing `transcribe([assetId])`).

**E1.5 Right column tabs.** **Assistant / Assistente** (3.5) and **Suggestions · N / Sugestões · N**: the pending cuts as a compact review: the six switches of S2c with counts (smaller, one per line), `cut 3 of 12` with ◀ ▶, and two buttons: **Remove N from the video / Remover N do vídeo** (applies the struck ones, one undo) and **Dismiss all / Dispensar todas**. The text shows the same marks as S2c while this tab is open.

Compact timeline: *suggestions*, *words*, *speech*, *captions*.

Assistant chips with a selection: "Make this passage more direct / Deixe este trecho mais direto", "Find where I talk about … / Ache onde falo de …", "Move the conclusion to the start / Mova a conclusão para o início".

**Not here:** the topic outline (removed: it did nothing on the timeline), a "Guided journey" button (removed), a take picker, a glossary, speaker names.

**Files:** `web/src/ui/text-screen.ts`, `src/core/script.ts`, `web/src/main.ts` + `web/src/ui/shortcuts.ts` (keys), `src/i18n/messages/script.ts`.

### E2. Editor · Captions tab

![Editor, Captions tab](text-journey/e2-editor-captions.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/e2-editor-captions.html`](text-journey/prototype/e2-editor-captions.html)

New file: `web/src/ui/caption-lines.ts`.

**Toolbar:** the Cut | Captions tabs (Captions active), then pencil + **Style and animation / Estilo e animação** (`data-act="cap-style"`, opens the S3 panel in the content column with a **Back to the captions / Voltar às legendas** button instead of the journey footer), **Find**, **Suggestions · N**, **More actions**, and the length.

**Line row** (always visible, starts with **line: / linha:**):

| `data-act` | Look | Action |
|---|---|---|
| `capl-split` | split icon + **Split the line here / Dividir a linha aqui** + `Enter` hint | Breaks the caption at the cursor (`setCaptionBreak(…, true)`). |
| `capl-join` | join icon + **Join with the previous / Juntar com a anterior** + `Backspace` hint | Removes the break before this line (`setCaptionBreak(…, false)`). Works with the cursor at the start of the line. |
| `capl-long` | warning icon + **Next long line · N / Próxima linha longa · N** | Jumps to the next caption longer than the style allows (`captionMaxChars`). Hidden when N = 0. |
| `capl-keywords` | star + **Key words only (AI) / Só palavras-chave (IA)** | Same as S3 `keywords`; loading pattern 4; one undo; pressing it again offers **Back to full captions / Voltar às legendas completas**. |
| `capl-translate` | globe + **Translate / Traduzir** (once translated: the language's name, pressed) | A menu with the captions' language: **Original (<language spoken>)** and the other languages. Choosing one translates **every caption of the project** into it (loading pattern 4, one undo; `subtitles.language`); the rows then show the translation, to read and fix line by line. Original makes the captions again from the text. (section 6.4) |

**The list:** one row per caption **as it will appear**: time on the left (`0:14,2`), the caption text large. Captions are the unit here, not words.

- Clicking a row selects it (`--accent` outline), moves the playhead to a moment the caption shows whole (`captionShowTime`: its first phrase with every word in; never its empty first frame), and places a text cursor: typing fixes the text (`correctWords`). **Nothing here cuts the video.**
- A caption longer than the style allows shows, on the right, warning icon + **long line / linha longa** in amber.
- A corrected word has the dotted green underline.
- `↑` / `↓` move between rows.

The preview shows the caption of the selected row with the style applied; it can be dragged and resized there.

Assistant chips: "Check the spelling / Revise a ortografia", "Break the long lines / Quebre as linhas longas", "Highlight the numbers / Destaque os números".

**Files:** `web/src/ui/caption-lines.ts`, `src/core/script.ts` (`captionOf`, `correctWords`, `setCaptionBreak`, `captionsFromScript`), `src/core/captions.ts`.

### E3. More actions and Highlights

![More actions and Highlights](text-journey/e3-more-actions-highlights.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/e3-more-actions-highlights.html`](text-journey/prototype/e3-more-actions-highlights.html)

File: `web/src/ui/text-more.ts`.

**More actions** opens a panel under the toolbar with four groups, each a small coloured heading and its items (icon + label). It is how the person goes back to one specific step later. Each item opens that step or panel **alone** (with a **Back to the text / Voltar ao texto** button in place of the journey footer), not the whole journey.

| Group | Item | Opens |
|---|---|---|
| **BUILD / MONTAR** | Sources and order / Fontes e ordem | S1 |
| | Passages of a file / Trechos de um arquivo | S1b (asks which file when there are several) |
| **TRIM / ENXUGAR** | Suggest cuts / Sugerir cortes | S2 |
| | Fit a length / Ajustar à duração | S2 with Summary selected |
| | Hide the cuts / Disfarçar os cortes | Toggles the alternating zoom on the cuts of the edit now (`applyJumpZoom` / `removeJumpZoom`); a check shows when it is on |
| **CAPTION / LEGENDAR** | Style and animation / Estilo e animação | S3 panel |
| | Key words only / Só palavras-chave | E2 action |
| | Translate captions / Traduzir legendas | E2 translate menu |
| **AFTER / DEPOIS** | Highlights for shorts / Destaques para curtos | Highlights (below) |
| | Export captions (.srt) / Exportar legendas (.srt) | The existing subtitle export |

There is **no** "Topic outline" and **no** "Redo the journey".

**Highlights.** Title **3 highlights for short videos / 3 destaques para vídeos curtos**, muted line **Each becomes its own project, with the cuts and the captions / Cada um vira um projeto próprio, com os cortes e as legendas**. Up to three cards at a time, best first: a title, a **score** (0 to 100, the AI's estimate of how well the stretch works alone; the number only, its reason in the tooltip; green from 80, yellow from 55), the duration, a quote of its first sentence, and two buttons: play + **Listen / Ouvir** (plays that stretch) and plus + **New project / Novo projeto** (creates a new project file next to this one containing only that stretch, with its cuts and captions, and offers to open it). A **＋** next to the title (`data-act="hl-more"`, tooltip **Find more highlights / Achar mais destaques**) asks for three others (`avoid`: the ranges already found), kept next to the ones on screen and sorted with them, up to twelve. While the AI looks: pattern 3 (`POST /api/text-ai/highlights`, 6.4); a search for more keeps the cards found and draws the grey ones under them. The stretch of the card under the mouse is highlighted on the compact timeline.

Bottom of the panel: **Back to the text / Voltar ao texto** (left) and the green **Finish and go to the timeline** (right; the same action as the top bar).

Assistant chips: "Suggest titles for the shorts / Sugira títulos para os curtos", "Find one more highlight / Ache mais um destaque", "Which highlight is the best hook? / Qual destaque é o melhor gancho?".

### E4. Finish: back to the timeline

![Back to the timeline](text-journey/e4-back-to-timeline.png)

Prototype of this screen (HTML, exact sizes and colours): [`text-journey/prototype/e4-back-to-timeline.html`](text-journey/prototype/e4-back-to-timeline.html)



- The green button (or the mode switch, or `T`) leaves Text mode. Everything already done stays; there is nothing to "save".
- **The caption look comes first.** From the editor, when the project has captions on show whose look was not shown in this session (`journey.styleSeen`: Automatic, or captions made in the editor), the green button opens S3 alone as the last step (`{ alone: true, finish: true }`: no step bar, "Back to the text", the next button reads **Finish and go to the timeline** and leaves). Seen once (S3 opened in any way), the button leaves at once; the mode switch and `T` always leave at once. The step never reopens by itself on the next visit.
- If the journey added something in this visit, a green toast appears for 6 s over the preview: check + `52 cuts applied · 41 captions created · alternating zoom on the cuts` / `52 cortes aplicados · 41 legendas criadas · zoom alternado nos cortes` (only the parts that happened).
- In Timeline mode: the mode switch shows Timeline active; **Render** is back.
- A selected caption shows, in the inspector, an outline button captions icon + **Open in Text / Abrir no Texto**: enters Text mode on E2 with that caption selected. (The existing `editTranscript` of the timeline does the same for a clip, opening E1 at that clip.)
- Jobs still running show as top chips (pattern 5) in Timeline mode too.

---

## 6. Data, logic and server

### 6.1 Pure journey logic: `src/core/text-journey.ts` (new, no Node imports, runs in the browser)

```ts
export type CutLevel = "manual" | "light" | "standard" | "tight" | "summary";
export type CutKind = "pausa" | "hesitacao" | "som" | "repeticao" | "erro" | "fora"; // "outro" counts as "fora"

/** Reasons each level cuts (3.8). */
export const LEVEL_KINDS: Record<Exclude<CutLevel, "manual">, CutKind[]>;
// light: pausa, hesitacao, som · standard: + repeticao, erro · tight and summary: + fora

/** Default shortest pause the automatic pause cut removes (s). One place to change it. */
export const PAUSE_CUT_DEFAULT = 10; // owner's instruction; see section 9, assumption A1
/** Zoom factor of "Hide the cuts". */
export const JUMP_ZOOM = 1.08;

export interface SourceRow { assetId: string; checked: boolean; onTimeline: boolean; transcribed: boolean; hasAudio: boolean; kind: "video" | "audio"; duration: number; movable: boolean; picks?: { from: number; to: number }[] }
export function sourceRows(p: Project, sources: Sources, transcribed: Set<string>): SourceRow[];
/** The Sources step as one edit (S1 rules). Returns `p` itself when the draft equals the timeline. */
export function applySources(p: Project, sources: Sources, rows: SourceRow[]): Project;

/** A script doc of one whole file, as if it were alone on the timeline (S1b). */
export function assetDoc(p: Project, sources: Sources, scripts: ScriptSources, assetId: string): ScriptDoc;

export interface ReviewCut { id: string; kind: CutKind; keys: string[]; seconds: number; note?: string; confident: boolean; enabled: boolean }
/** Every cut the level proposes on what is played now: pauses (local) + the analysis' cuts. */
export function reviewCuts(doc: ScriptDoc, scripts: ScriptSources, o: { level: Exclude<CutLevel, "manual">; pauseMin: number }): ReviewCut[];
export function levelSavings(doc: ScriptDoc, scripts: ScriptSources, level: Exclude<CutLevel, "manual">, pauseMin: number): number; // seconds
export function recommendLevel(doc: ScriptDoc, scripts: ScriptSources, pauseMin: number): { level: "light" | "standard" | "tight"; why: { kind: CutKind; count: number }[] };
/** Applies the enabled cuts (and the zoom) as one edit. */
export function applyReview(p: Project, sources: Sources, doc: ScriptDoc, cuts: ReviewCut[], o: { jumpZoom: boolean }): Project;

export function applyJumpZoom(p: Project, sources: Sources): Project;
export function removeJumpZoom(p: Project): Project;

export interface StepSuggestion { id: string; step: "sources" | "text" | "cuts" | "captions"; title: string; prompt: string }
/** The chips of one step: AI suggestions of every file (in file order, no repeats), at most `max`. */
export function stepSuggestions(scripts: ScriptSources, step: StepSuggestion["step"], max?: number): StepSuggestion[];
```

Rules for the implementer:

- `reviewCuts`: pauses come from the doc's played `pause` tokens whose length is ≥ `pauseMin`; the rest from `suggestedCuts(doc, scripts)` (already maps the analysis' cuts to played token keys and skips `pausa`). `enabled` starts as: the kind is in `LEVEL_KINDS[level]` **and** `confident`. For `summary`, the cuts come from the summary job (6.4) with kind `fora`, all enabled.
- `recommendLevel`: `tight` when the `fora` cuts add up to 8% or more of the played speech; else `standard` when there is at least one `repeticao` or `erro` cut; else `light`.
- `applyReview`: `deleteTokens(p, sources, doc, allEnabledKeys)` then, with `jumpZoom`, `applyJumpZoom`. It must return a project that passes `parseProject`.
- **Jump zoom.** A *jump* is the boundary between two neighbouring speech clips on the same track that come from the same file, where the second starts later in the file than the first ended (a cut made by text). Walking the speech clips in timeline order, toggle a flag at every jump; clips with the flag on get `transform.scale` multiplied by `JUMP_ZOOM` and the new clip field `autoZoom: JUMP_ZOOM` (section 6.3). `removeJumpZoom` divides `transform.scale` by `autoZoom` and deletes the field. `applyJumpZoom` first removes, then applies, so it can be run again after more cuts. Clips with `scale` keyframes are left alone.
- `applySources`: use `moveStretch` (below) for moves, `insertSegments` for inserts, `rippleDelete` for removals, `deleteTokens` on the file's non-picked words for passages of a file already on the timeline. Insert on the track of the neighbouring speech clip; with an empty timeline, on the first video track (create one with `addTrack` when none exists, as `transcribeAsset` does).

`src/core/script.ts` additions (same file, same owner):

- `export function moveStretch(p, sources, a, b, T, ownIds?)`: the part of `moveBlock` that moves everything inside the stretch `[a, b)` to time `T`, extracted without changing behaviour; `moveBlock` calls it. (`test/script-core.test.ts` keeps passing unchanged.)
- `ScriptToken` gains `said?: string`: the word exactly as transcribed (`transcript.words[id].text`), set when it differs from `text`. "As spoken" (E1.1) is only a way of drawing the same doc: it shows `said` for words the tidy-up blanked or rewrote (muted), shows `event` tokens in parentheses, and builds the doc with `pauseMin: 0.3`. "Clean" hides `event` tokens and blanked words and uses `pauseMin: PAUSE_MIN`. Neither changes the project.

### 6.2 The AI pass after transcription (analysis v2)

Owner's request: *right after the transcription, in the pass that fixes words and punctuation, already ask for suggestions for every step of the journey, separately, and show them as the person moves on; with several videos, send the previous file's suggestions with the next request and ask only for what is new.*

The pass already exists (`runAnalysis` in `src/server/transcribe.ts` → `analyzeTranscript` in `src/server/transcript-analysis.ts`) and already runs in the transcription job. Extend it; do not add a second call.

`TranscriptAnalysis` (`src/core/transcript.ts`) gains one optional field (older cached bundles simply do not have it):

```ts
suggestions?: StepSuggestion[]; // shape in 6.1; ids unique inside the file: "g1", "g2", …
```

`ANSWER_SCHEMA` gains `suggestions: [{ step, title, prompt }]` (max 8 per file, `title` ≤ 60 characters, written in the interface language like `note`). `SYSTEM_PROMPT` gains a section (English, like the rest of the prompt) that says:

- for each step (`sources`, `text`, `cuts`, `captions`) give zero to two short, concrete, checkable suggestions based on this transcript, e.g. `text`: a proper name misheard several times ("Fix 'Cris Cut' to 'ChrisCut' (4 times)"); `sources`: "take-02 repeats the opening of take-01"; `cuts`: "9 long pauses: Light already fixes it"; `captions`: "fast speech: 3 words per line reads better";
- `prompt` is the full request the assistant will receive when the person clicks the chip, self-contained;
- never suggest something already in the list of earlier suggestions; return an empty list when there is nothing new.

`userPrompt(...)` gains the block `Suggestions already made for the other files of this project (do not repeat, only add):` followed by the `step · title` lines of the other files' cached bundles, when there are any. `Transcripts.runAnalysis` collects them from the cache of the same project before calling.

With several chunks (`CHUNK_WORDS`), `mergeAnswers` concatenates the suggestions, drops repeated titles (case and accents ignored) and keeps the first 8.

**Partial results.** `runAnalysis` emits the cuts found so far after each chunk: the `transcript` event gains `partial?: { assetId, chunksDone, chunksTotal, cuts: CutSuggestion[] }`. S2b and S0b use it for the counts and the marks.

**Cancel.** `DELETE /api/transcripts/:assetId/job` aborts the running job of that file (transcription or analysis); the transcript already saved stays.

Nothing in this pass changes the project. Suggestions are only chips; cuts are only proposals.

### 6.3 Format and settings changes

**Project format** (`src/schema/project.ts`). Two additions, **both in the same new version** (read the "Project format version" rule in `CLAUDE.md` before touching it: one new version per release; `npm run check:doc-version -- --base <latest v* tag>`; fingerprint in `schema/doc-versions.json`; a line in the table of `docs/PROJECT-FORMAT.md`; `npm run dev -- schema --out schema/project.schema.json`):

| Field | Type | Meaning |
|---|---|---|
| `subtitles.style.shadowColor` | colour string, optional, default `#000000` | Colour of the caption shadow. Applies in the render (`src/render/ass.ts`: the ASS back colour; `src/core/captions.ts`: the `text-shadow` of animated captions, and add it to the preset key list near line 350) **and** in the preview (`web/src/engine/subtitles.ts`: the `drop-shadow`). `test/preview.test.ts` must stay green and gain a case with a coloured shadow. |
| `clips[].autoZoom` | number > 1, optional | Set by "Hide the cuts": the factor already multiplied into `transform.scale` (6.1). Purely a marker; render and preview ignore it. |

"Words per line: Automatic" needs **no** format change: `wordsPerGroup` stays 1 to 12; Automatic is stored as `wordsPerGroup: 12` together with the width limit already applied by `groupWords` (`captionMaxChars`). The control shows "Automatic" when the value is 12.

**User settings** (`src/server/settings.ts`, `src/server/types.ts`, `web/src/caption-defaults.ts`):

```ts
captionStyles?: { id: string; name: string; style: CaptionPreset }[]; // max 24
captionStyleDefault?: string; // id
captionStyleLast?: CaptionPreset; // the last look the person used, saved or not (D2)
```

- `CaptionPreset` (`src/core/captions.ts`) already holds the look and the custom animation with its code; add `shadowColor` to it.
- Migration on read: when `captionStyles` is missing, build it: the old single `captionStyle` (if any) becomes "My style" and the default; then the three built-in ones. The old `captionStyle` / `captionFont` keys keep being read and written for the style that is the default, so an older app still works.
- Built-in looks: **My style** = the app's current default look; **Reels yellow** = upper case, `lines: "word"`, yellow text, animation `subir`; **Minimal** = `lines: "one"`, animation `none`, thin outline; **Black box** = `lines: "two"`, animation `caixa`, background box black at 100%.

**Browser-only preferences** (`localStorage`, one key `chrisCut.textPrefs`, JSON): assistant column open, view (clean / spoken), jump zoom on, pause cut threshold (the last value chosen anywhere: review field, editor popover; D1), engine and language (already remembered by `rememberEngine`), summary target. The existing key `chrisCut.textPause` is read once and migrated.

**Journey state** (in memory, per project, lost on reload on purpose): current screen, mode (`auto` / `steps`), the Sources draft, the chosen level, instructions, the review's enabled cuts.

### 6.4 AI jobs of the Text workspace: `src/server/text-ai.ts` (new)

Same pattern as `transcript-analysis.ts`: a one-shot Agent SDK query with no tools and a JSON schema answer, the script given as `scriptForModel(...)` (exported by `src/server/chat.ts`), `revision` checked with `scriptRevision` so an answer about an old script is refused. Tests use the fake agent (`agentQuery` option). Each job reports progress through a server event `{ type: "text-ai", job, kind, progress, state }` and can be aborted.

| Route | Body | Answer | Used by |
|---|---|---|---|
| `POST /api/text-ai/passages` | `{ assetId, instructions? }` | `{ ranges: [{ from, to, why }] }` (word ids of that file's transcript) | S1b |
| `POST /api/text-ai/summary` | `{ targetSeconds, instructions?, revision }` | `{ cuts: [{ from, to, note }] }` (script word indices to **remove** so that what stays is about `targetSeconds`) | S2 Summary |
| `POST /api/text-ai/keywords` | `{ revision }` | `{ words: number[] }` (script indices of the key words, about one every 2 to 4 s of speech) | S3, E2 |
| `POST /api/text-ai/highlights` | `{ revision, count: 3, avoid?: [{ from, to }] }` | `{ items: [{ title, from, to, quote, score?, reason? }] }` (15 to 60 s each, best first) | E3 |
| `POST /api/text-ai/translate` | `{ language, items?: [{ text, context? }] }` | `{ texts: string[] }` (one per caption sent, else per project caption; a key word carries the sentence it was said in as `context`) | E2 Translate |
| `DELETE /api/text-ai/:job` | — | aborts | every pattern's Cancel |

- **Key-word captions** are created in the browser from the answer: one caption per key word (`text` = the word, `start`/`end` = the word's time extended to at least 0.6 s, `clip` = its clip, `words` = that one word), `subtitles.style.lines = "word"`. The full captions can come back at any time with `captionsFromScript`.
- **Translated captions replace the project's captions** (`subtitles.language`, `src/core/caption-translate.ts`): each caption keeps its times and clip; its words are the translated ones, timed over the time the original words were said, so the word animations (Highlight, karaoke…) keep working. Key-word captions are translated word by word with the sentence each was said in, and keep the original word's time. While the captions are translated, Key words only and Back to full captions translate their result too; correcting the transcript does not change them; Original makes them again from the text. Nothing is exported apart from the video.
- The summary level must be taught to the assistants too: `assets/agent-skills/chriscut-subtitles/SKILL.md` gains "Summarise to a target length" (wanted length → `get_script` → choose what to remove → `cut_script_ranges`, always after showing the plan), and the five levels with what each cuts.

### 6.5 `ScriptView`: read-only text of a script doc (`web/src/ui/script-view.ts`, new)

Used by S0b, S1b, S1c, S2b, S2c. (The editor keeps its own renderer in `text-screen.ts`; do not merge them in this project.)

```ts
export type MarkLook = "struck" | "dotted" | "wavy" | "pick" | "dim" | "reading";
export interface ScriptViewOptions {
  doc: ScriptDoc;
  marks?: Map<string, { look: MarkLook; color?: string; id?: string }>; // by token key
  times?: boolean;                 // time of each paragraph in the margin (default true)
  fileHeaders?: boolean;           // file name above its first paragraph (default true)
  onWord?(key: string, ev: MouseEvent): void;          // plain click
  onMark?(id: string, anchor: HTMLElement): void;      // click on a marked stretch (S2c popover)
  onRange?(keys: string[]): void;                      // click-and-drag selection (S1b)
}
export class ScriptView {
  constructor(host: HTMLElement, o: ScriptViewOptions);
  update(o: Partial<ScriptViewOptions>): void; // repaints only what changed
  setPlayhead(tokenKey: string | null): void;  // highlights the word being played
  reveal(tokenKey: string): void;              // scrolls it into view
  destroy(): void;
}
```

It must stay fast with long videos (10 000 words): render paragraphs lazily as they scroll into view, as `text-screen.ts` does.

### 6.6 The shell contract (`web/src/ui/text-mode.ts`, new)

Every screen is a module that registers itself; the shell owns the layout, the step bar, the footer, the assistant chips and the compact timeline. Screens never touch `web/src/main.ts`.

```ts
export type TextScreenId = "start" | "auto" | "sources" | "passages" | "transcribing" | "cuts" | "finding" | "review" | "captions" | "editor";

export interface FooterSpec {
  back?: { label: string; onClick(): void };
  secondary?: { label: string; icon?: string; onClick(): void };
  next: { step: string; what?: string; onClick(): void; busy?: boolean; disabled?: boolean; tip?: string };
}
export interface TextCtx {
  store: EditorStore;
  journey: JourneyState;                         // 6.3, mutable
  scripts(): ScriptSources;                      // cached bundles, kept fresh by the "transcript" events
  doc(): ScriptDoc;                              // buildScript of the current project
  go(screen: TextScreenId, params?: Record<string, unknown>): void;
  finish(): void;                                // leave Text mode (E4)
  message(text: string, kind?: "error" | "warn" | "info"): void;
  setStep(step: 1 | 2 | 3 | null, note?: string): void;   // step bar; null hides it
  setFooter(f: FooterSpec | null): void;
  setChips(fixed: { title: string; prompt: string }[], step?: StepSuggestion["step"]): void; // AI ones are added by the shell
  timeline: { setRows(rows: TextTimelineRow[]): void; setScan(fraction: number | null): void; setSelection(a: number, b: number): void; clearSelection(): void };
  onEvent(fn: (e: ServerEvent) => void): () => void;       // server events while mounted
}
export interface TextScreenModule { id: TextScreenId; mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void } // returns unmount
export function registerTextScreen(m: TextScreenModule): void;
```

---

## 7. The bug to fix first: "I cannot delete the first words"

**Report:** select the first sentence of a transcribed clip that has captions, press delete: nothing happens. Later sentences work.

**Cause (reproduced):** `deleteTokens` → `cutSource` cuts the head of the clip; the tail keeps the clip's id and start, and its linked captions correctly move earlier (the first `syncLinked`, inside `deleteTokens`). Then `EditorStore.apply` runs `syncLinked(before, after)` **again**. In that second pass, the first loop of `syncLinked` ("a linked caption dragged on its own") sees captions that moved by the same amount while their clip kept its start, takes it for a drag of the caption, and moves the **clip** by that amount:

- clip at time 0: `clip.start = max(0, 0 + d)` stays 0 (d is negative), the function calls itself with the same input, forever → `RangeError: Maximum call stack size exceeded` → nothing happens;
- clip later on the timeline: the clip is silently moved earlier by the cut's length, over the previous clip, and its captions no longer match.

Both are the same defect: **`syncLinked` is not idempotent after a head cut.**

**Fix (in `src/core/edit.ts`, function `syncLinked` only):**

1. In the "dragged on its own" loop, only treat the change as a drag when the clip's content did not change: require `ac.in === bc.in`, `ac.out === bc.out` and the same speed. A head cut changes `in`, so it is skipped and the second pass finds nothing to do.
2. Never recurse when the move changed nothing: if the clamped `clip.start` equals the old one, do not call `syncLinked` again.

**Also:** `EditorStore.apply` (`web/src/state/store.ts`) must not fail in silence: catch an exception from `syncLinked` / `parseProject`, log it to the console, return `false`, and let the caller tell the person: `TextScreen.edit()` shows it through its `message` callback (text key `script.editFailed`: "That edit could not be applied. Nothing was changed." / "Não foi possível aplicar essa edição. Nada foi alterado.").

**Tests to add (they must fail before the fix):**

- `test/edit.test.ts`: `syncLinked(p, syncLinked(p, x))` deep-equals `syncLinked(p, x)` for: a head cut at clip start 0; a head cut at clip start 5 with a clip before it; a middle cut; a tail cut.
- `test/script-core.test.ts`: a clip at 0 with captions from `captionsFromScript`; delete the first two words with `deleteTokens`, then run `syncLinked(before, result)` as the store does: no throw; the clip still starts at 0; the first remaining caption starts at 0 + its offset; every caption's `clip` exists.
- `test/script-ui.test.ts`: in the real interface, select the first sentence, press `Delete`: the sentence shows struck through and the duration is shorter.

---

## 8. Where each owner comment was answered

| The owner said | Where it is in this document |
|---|---|
| The button looks like a tab but opens a window | 3.1: the tab is gone; a Timeline \| Text switch and a full-screen mode |
| I cannot choose which clips go into the edit | S1, S1b |
| Selecting to cut or move is not natural | E1.3: click and drag, I-beam, no Ctrl/Shift; E1.2: tools always visible |
| There is no timeline with a cursor and the highlighted word | 3.9 |
| I cannot delete the first words | Section 7 |
| Show the transcript with fillers and other sounds | E1.1 "As spoken" |
| No automatic cut suggestion; it should ask | S2 (always asked, starts on Manual), S2c (always reviewed) |
| The scissors icon looked like "cut" but deleted | E1.2: trash = remove, scissors = cut to move |
| Summary, max time, key words only | S2 Summary; S3 / E2 key words |
| Too many features: group them, use visual cues | E3 four groups; picture cards; marks; contextual offers E1.4 |
| The last screen lacked a way to finish | 3.2 green button on every screen; E4 |
| Be more detailed about each button | Every table of section 5 |
| Footer: a line, Back on the left, big next on the right | 3.7 |
| Assistant visible by default, suggestions per step | 3.5 |
| Preview always at the side | 3.3, rule 4 |
| Loading for the steps that depend on the AI | Section 4, S0b, S1c, S2b |
| The review was not clear | S2c ("struck through leaves the video") |
| Animations play on hover, no note on screen | S3.3 |
| Font menu like Photoshop, the one the app has | S3.4 |
| Outline, shadow, box, upper case as switches | S3.4 |
| Words per line "Automatic"; no position field (later: Alignment and Height, revision of December 2026) | S3.2, S3.4 |
| Remove the topic outline, "Guided journey", "Redo the journey" | E1 "Not here", E3 |
| Play icon only, all-tracks button beside it | 3.9 |
| **Round 4:** ask for the suggestions of every step right after transcribing; with a second video send the previous suggestions and only complement | S1c, 6.2 |
| **Round 4:** the Cuts step starts on Manual and the button text changes | S2, 3.7 |
| **Round 4:** the button names the next step, not the current action | 3.7, rule 6 |
| Rejected by the owner: glossary, "cover this with…", speaker names, take picker | Not in this document. Do not build them. |

## 9. Assumptions to confirm with the owner

These were decided by the designer where the owner's answer was not explicit. They are isolated so that changing one is a small edit.

| # | Assumption | Where to change it |
|---|---|---|
| A1 | **Confirmed by the owner (2026-12-14): 10 s.** The owner wrote "the default is 10 s" about pauses. Today the Text screen uses 1 s and the assistant's tools 5 s. This spec uses **10 s as the default of the automatic pause cut** (`PAUSE_CUT_DEFAULT`, used by the review's Pauses field, the editor's "Cut pauses" button and the assistant's tools) and keeps **1 s as the shortest pause shown as a pill** in the text (`PAUSE_MIN`). The pictures show "> 1 s": follow the constant, not the pictures. | `PAUSE_CUT_DEFAULT` in `src/core/text-journey.ts` |
| A2 | "Ask for suggestions for every step right after transcribing" is done inside the existing post-transcription AI pass (one call per file, not a new one), and the cut candidates of every level come from that same pass, so choosing a level usually opens the review with no wait. | 6.2 |
| A3 | Automatic uses level Standard; Step by step always opens on Manual. | S0, S2 |
| A4 | Shadow gets a colour only (no strength slider). | S3.4, 6.3 |
| A5 | `Esc` no longer leaves Text mode (it is a full screen now); `T` and the switch do. | 3.1 |

### 9.1 Owner decisions after the design (binding; they win over anything above)

| # | Decision | What it means for the code |
|---|---|---|
| D1 | **Always keep the last value the person chose.** The pause cut starts at 10 s (`PAUSE_CUT_DEFAULT`) only until the person changes it; from then on every pause field (S2c `rev-pause`, E1 `text-pauses`, E1.5) opens with the last value chosen anywhere. | `textPrefs().pauseCut` is written on every change of any pause field and read as the initial value; `PAUSE_CUT_DEFAULT` is only the fallback. The assistant's tools keep `PAUSE_CUT_DEFAULT` unless told otherwise. |
| D2 | **Caption style and animation: keep the last look the person used, even without saving a style.** If the person changed anything (font, colours, lines, animation, position…), that look is kept as **Custom / Personalizado** and is the starting point next time. | User setting `captionStyleLast` (a `CaptionPreset`, custom animation code included) is written (debounced) whenever `subtitles.style` changes in the project. The starting look of a new project, of Automatic's captions and of S3 is `captionStyleLast` when it exists, else the default style. S3.1 shows the Custom card first when the look in use matches no saved style; clicking a saved card applies it (and it becomes the last look). "Save as style" turns the Custom look into a named style. |

### 9.2 Designer answers after Wave 1 (binding for Wave 2 on)

Questions the implementing agents raised, answered by the designer of the journey. "As built" means the Wave 1 behaviour stays.

| # | Question | Answer |
|---|---|---|
| W1 | S1: an audio-only file on the timeline counts as a speech clip (music bed). | **Change.** An audio-only file **without a transcript** starts **unchecked** in S1 (state `audio`), even when it is on the timeline; the person checks it if it is narration. `applySources` only **removes** clips of a row that started checked and the person unchecked; a row that started unchecked never removes anything from the timeline. Test: timeline with a video + a music bed, open S1 and press next without touching anything = identical project. Automatic uses the same filter (it never transcribes untranscribed audio-only files). |
| W2 | Unchecking a file removes it with `cutSource` (gap closed on every track) instead of `rippleDelete`. | Yes, as built. |
| W3 | Jump zoom alternation restarts (off) at every boundary that is not a jump. | Yes, as built: a new file or a stretch after a gap never starts zoomed. |
| W4 | Summary: the summary job's cuts replace only the `fora` cuts; pauses, fillers, sounds, repeats, mistakes stay proposed. | As built. When simple, send the job the target already discounted by the other enabled cuts so the result is not shorter than asked; otherwise leave it (the review shows the final length). |
| W5 | A saved style's position/width applies scaled only to a frame of the same orientation. | Yes, as built. |
| W6 | Names of the four built-in styles. | **Follow the interface language until the person renames them** (not stored in the language of the first run). |
| W7 | D2: the last look is written when the style changes (undo/redo count), not when a project is opened. | Yes, as built. |
| W8 | A cancelled analysis keeps its partial cuts only in the client. | Yes. In the same session what was found stays visible when going back to S2/S2b; losing it on reload is fine. |
| W9 | Text AI cancel: the browser sends its own job id. | As built, plus: validate the id (format and length), refuse an id already in use, and `DELETE` of an unknown id answers without error. |
| W10 | `revision` optional, a late answer about a changed script is refused anyway. | Yes, as built. |
| W11 | Passages / summary / highlights send the whole text in one request. | Yes, plus a guard: above a high limit (about 40 000 words) answer a clear localised error instead of truncating silently. |
| W12 | Before transcription the compact timeline's *speech* row draws every audible clip, music included. | **Change.** The *speech* row draws only what goes into the text: videos with audio and audio files already transcribed; in S1, what is checked in the draft. |
| W13 | S2c: cuts switched off still show a dimmed tick in the suggestions row. | Yes, as built. |
| W14 | Pattern 6: "Go on without waiting" only when slow and with `onSkip`; S2b's always-visible skip goes in `actions`. | Yes, as built. |
| W15 | A failed top chip stays red until clicked or closed. | Yes, as built. |
| W16 | Colour of the played word in `ScriptView`. | **Change:** the editor's blue (`#3b6fe0`, the same value the editor uses). `--accent` is reserved for the cursor and the playhead. |
| W17 | Below 1200 px in Timeline mode the mode switch shows icons only. | **Change.** The switch keeps its names (icon + word rule). Before dropping them, shrink other things first (project name with an ellipsis; the "Saved" mark becomes icon only). Icons only **below 1100 px** (the spec's minimum). |

### 9.3 Answers to the Wave 2 questions (binding for Wave 3)

The agents of Wave 2 raised these questions. The orchestrator applied the defaults below so Wave 3 could start. A designer answer that arrives later replaces the default.

| # | Question | Answer |
|---|---|---|
| X1 | S0b busy card: the Pauses count during "Find cuts". | Shown as done at once (no AI), as in S2b. |
| X2 | S1: where a file goes once it is checked. | At the end of the edit (as built). |
| X3 | S1 Language menu. | A fixed list of 27 common languages, named by the browser in the interface language (as built). |
| X4 | S1b count line. | The count only (table 5), with no total length. |
| X5 | S1c / S0b Try again. | Reuse the engine chosen in S1 (the remembered engine). S0b's retry passes that engine too. |
| X6 | S2 "suggested" badge icon. | **Not the spark** (rule 8 keeps it for the assistant). Use the star icon (or the bulb if no star exists). |
| X7 | Automatic + "Cut nothing". | In Automatic, "Cut nothing" goes **straight to the editor** (captions created as by the next button), like Automatic's next. Step by step still goes to S3. |
| X8 | After S2c, the cuts that were not applied. | Stay pending and switched off in `journey.review`; the editor's Suggestions shows them dimmed. |
| X9 | Cancelling a re-pass that has instructions. | Bring back the file's earlier full analysis. A file's first pass keeps its partial cuts (W8). |
| X10 | S3 preview on a project with no captions yet. | **Yes:** the preview shows the captions Next would create, through `TextCtx.previewProject(map)`. That preview is never in the project, never saved, and undo never sees it. A drag or resize moves the real `subtitles.style` (one undo step). |
| X11 | Key words chosen in S3. | As built: S3 shows the rows with pattern 4, then opens the editor. |
| X12 | "Long line" with two lines. | As built: two lines allow 2 × `captionMaxChars`; word by word flags only a word longer than one line. |
| X13 | D2 starting look in S3. | As built: pending until the first style change, which applies it in the same undo step. |
| X14 | E1 per-file "transcribe again" icon (`text-retranscribe`). | Keep it (an icon on hover in the file header, with a tooltip). |
| X15 | E1 "· N passages" in the file header. | Only from the S1 draft of this visit. No format change. |
| X16 | E1.5 Pauses over a review: a newly marked pause. | Starts "will be cut" unless every pause of the review was switched off. |
| X17 | E1 with no review: local suggestions. | Only the pauses ≥ `pauseCut` (no AI). The AI cuts appear only when asked (rule 2). |
| X18 | Translated captions on export. | Replaced: the captions themselves are translated in the project (E2 Translate); no separate `.srt` is written. |
| X19 | Translated captions for drafts / Export project. | Nothing special: the project's captions are the translated ones. |
| X20 | The skill's "show the plan before cuts it chooses itself". | Everywhere, not only in Text mode. |
| X21 | W4 discount. | Computed on the server from the review cuts that are on by default (as built). |
| X22 | W9 job ids. | Refuse only the ids of jobs still running (as built). |
| X23 | W17 narrow top bar. | As built: below 1200 px the brand keeps only its mark, and below 1280 px "Saved"/"preparing" become icons. |
