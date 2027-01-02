# The AI journey: every screen, every button

**Status:** specification, ready to implement. Nothing of it is in the code yet.
**Companion:** `docs/PLAN-AI-JOURNEY-MEMORY.md` (called **the AI plan** below) says how the assistant fills each step, learns and forgets. This document says what the person sees and presses, where every value on screen comes from, and what each press does. The two are one design: this one names the AI plan's fields, sources and routes at every control.
**Pictures:** `docs/ai-journey/` (index in its `README.md`). The labels in the pictures are in Portuguese with made-up data.
**Replaces:** the Auto edit card (`web/src/ui/auto-edit.ts`, the setup face) and **Text mode's own journey** (its guided path Sources → Cuts → Text → Captions → Review; section 24). The Auto edit *run* (checkpoint, progress, undo) stays and is what the journey builds with. Text mode keeps its editor.
**Name:** the journey and its button are **Edit with AI** ("Editar com IA"). The owner chose it; do not use "Auto edit", "guided edit" or "Edição guiada" in anything the person reads.

Line numbers quoted here are of commit `e274a97`. Find things by name, not by number.

---

## 0. How to read this, and the rules for whoever implements it

You implement one **work package** of section 20. Read sections 1 to 7 whatever your package is, then the sections of your screens.

1. **When the pictures and this text disagree, this text wins.** The pictures show the layout and the tone; the text is the contract. Every known difference is listed under "Differs from the picture" in its screen's section.
2. **When this text and the AI plan disagree** about a field, a source, a route or a shape, the AI plan wins, except for the points of section 7 here, which the AI plan already carries as its section 9.12.
3. **Nothing is done to the timeline before the person presses the build button.** Steps change a *draft* held in memory (section 4). The two exceptions are written where they happen: importing a file registers it in the library (5.1), and the format of an empty new project is set at once (S1, control 12).
4. **Every control that arrives filled shows where its value came from** (6.6). Never a fixed sentence: the sentence lives in the mark's tooltip. This is the owner's standing rule "no text clutter" (`CLAUDE.md`).
5. **The journey never blocks on the assistant.** No assistant signed in, a failed request, a refused answer: the person still gets a plan (the AI plan's deterministic plan) and every control still works by hand. Only the "ask for a change" inputs are disabled, with the reason in their tooltip (and, in one narrow case, the grip that reorders script lines: 12.4).
6. **Every text on screen comes from `t()` / `tn()`** with the four languages, in a new `src/i18n/messages/journey.ts` registered in `src/i18n/messages/index.ts`. Key names are given as `journey.<screen>.<thing>`; this document gives the English and the Portuguese text, you write Spanish and Chinese in the style of the neighbouring files.
7. **Every control has a `data-act`** (given in the tables). Tests find controls by it, never by text.
8. **One `store.apply` per decision that reaches the project**, so one undo. The build is one checkpoint (5.4).
9. **Pure code stays pure.** `src/core/journey.ts` and `src/core/journey-draft.ts` import no Node module (the web uses them). Add both to the list in `CLAUDE.md`.
10. **Tests never call a real assistant, ElevenLabs, a model download or a real CLI** (`CLAUDE.md`). The plan request is scripted with the server option `journeyPlan: { query }` (AI plan 13), the build with the fake agent (`test/fake-agent.ts`).
11. **Do not rename** what the AI plan's Appendix A lists, nor the `data-act` values here: skills, tests and other packages name them.
12. Reuse before writing. Section 3.3 lists the existing pieces each screen is built from. A new helper is justified only when nothing there fits.
13. When something you need is not specified, do the simplest thing consistent with rules 3 to 5, and write it under "Decisions not in the spec" of your hand-off note (20.3).

---

## 1. Decisions already taken (do not reopen)

| # | Decision | Where it shows |
|---|---|---|
| D1 | The journey is **Request → the steps this edit needs → Review**. The steps are chosen for each edit (AI plan 9); the person adds one with "+" and takes one out with the footer's "Without …". | 6.2, 6.3, 6.4 |
| D2 | The journey is a **full-screen workspace** like Text mode, opened by the green **Edit with AI** button of the timeline's toolbar and by a new project. It is not a card in the chat. | 3.1, S0 |
| D3 | **Text comes before Script** when there is speech: first what is said, then how it is shown. | S3, S4 |
| D4 | The Script is a **director's script** (beats with what is seen, heard and written on screen), not a transcript. Its shape adapts to the kind of edit: a sequence of shots, a background with pieces on top, one animation, scenes. | S4 |
| D5 | The Captions step **copies Text mode's caption panel** (the same component), the Text step uses the **existing cut mechanisms** (levels, kinds, pauses, summary). | S3, S8 |
| D6 | One journey makes **one stretch**. The person can enter many times in one project; each build is a stretch on the timeline's "Stretches" lane. | S0, 5.5 |
| D7 | In an existing project the journey **never takes the whole library by itself**: only what is on the timeline is marked; the rest is offered. In a new project only the files the person gave. | S1 |
| D8 | The **format** is asked only for a new video. | S1 |
| D9 | The person **approves before anything is built**. The build is the Auto edit run: one checkpoint, one "Undo all". | S9, S10 |
| D10 | A **feature** and **deciding it yourself** are two things. Cuts by the text, framing and music can be left to ChrisCut (no step; one line in the Script's "The whole video"). Narration and captions exist only with their step. | 6.2, 7.1 |
| D11 | After every final render the app writes the edit's digest; the render's done state shows it, and what it learned (AI plan 6). | S11 |
| D12 | Before the build there is **no free chat**. Each step has one "ask for a change" input that revises the plan (AI plan 9.7). The assistant's panel opens from the build on, on the build's conversation. | 6.5, S9, S10 |
| D13 | **Text mode's own journey no longer exists** (owner, 2026-12-19). This journey is the only guided path. Text mode keeps only its **editor** (the Cut and Captions tabs, More actions and the tools they open), as the place to fine-tune by the text after a build. | 24, J13 |
| D14 | The draft survives a reload (kept in `localStorage`, 4.3). | 4.3 |
| D15 | The name is **Edit with AI** / **Editar com IA** (one key, `journey.title`: en-US "Edit with AI", pt-BR "Editar com IA", es "Editar con IA", zh-CN "用 AI 剪辑"). A new project's journey is headed "New video" / "Novo vídeo" (`journey.title.new`). | S0, 6 |
| D16 | **Script lines are reordered by dragging** (and with the keyboard). The order the person sets is kept by every later change and by the build. | 12.4 |
| D17 | **Translated caption lines are read and corrected after the build**, in the editor's Captions tab. The Captions step shows the spoken lines only. | S8, S10 control 5 |
| D18 | **"The usual" builds at once** and lands on the Review; it never stops at the Script. | S1 control 17 |

---

## 2. The journey at a glance

```
 timeline ──[Edit with AI]──┐                                ┌── "+" adds a step that was left out
 new project (desktop) ─────┤                                │   "Without …" takes the current one out
 "Stretches" lane ──────────┤                                ▼
                            ▼
                       S1 Request ──► S2 Waiting ──► [S3 Text] ► S4 Script ► [S5 Framing] ► [S6 Narration] ► [S7 Music] ► [S8 Captions]
                            ▲         (the plan)                                                                             │
                            │                                                                                                ▼
                            └──────────── "Redo in the script" (undoes the build) ◄── S10 Result ◄── S9 Building ◄── [Build] ◄── Summary
                                                                                           │
                                                                                           ▼
                                                                                 timeline (toast, Stretches lane) ──► Render ──► S11 Render done
```

Steps in brackets are optional. `request`, `script`, `summary` and `review` always exist. The order never changes: `request · text · script · framing · narration · music · captions · summary · review` (AI plan 9.1). The summary (section 17.0) is where the edit is built; `review` is what came out, called **Result** on screen.

| Id | Screen | Picture (`docs/ai-journey/`) | Section |
|---|---|---|---|
| S0 | Entry points on the timeline, the "Stretches" lane, the toast | `00-timeline-entry.png` | 8 |
| S1 | Request | `01-request.png`, `01b-request-suggested-files.png`, `01c-request-new-video.png`, `01d-request-states.png` | 9 |
| S2 | Waiting for the plan | `02-waiting.png`, `01d-request-states.png` (2, 4) | 10 |
| S3 | Text (cuts by the text) | `03-text.png`, `01d-request-states.png` (5) | 11 |
| S4 | Script | `04-script-talk.png`, `04b-script-layers.png`, `04c-script-piece.png`, `04d-script-animated.png`, `09-step-left-out.png` | 12 |
| S5 | Framing | `05-framing.png` | 13 |
| S6 | Narration | `06-narration-paid.png`, `06b-narration-free.png` | 14 |
| S7 | Music | `07-music.png` | 15 |
| S8 | Captions | `08-captions-look.png`, `08b-captions-lines.png` | 16 |
| — | Summary, before the build | — | 17.0 |
| S9 | Building | `02-waiting.png` (same layout), `01d-request-states.png` (6) | 17 |
| S10 | Review ("Result") | `11-review.png` | 18 |
| S11 | Render done, and Settings › Memories | `12-render-done.png`, `13-settings-memories.png` | 19 |
| — | The shell: header, trail, "+", footer, source marks | `09b-add-step-menu.png`, `10-source-marks.png` | 6 |

`90-prototype-start.png` and `91-today-auto-edit-card.png` are context only (the prototype's first board, and the card this journey replaces).

**Words used below.** *Kind*: `talk` · `footage` · `animated` (AI plan 3). *Scope*: `video` · `stretch` · `piece`. *Field*: one entry of the AI plan's registry `JOURNEY_FIELDS` (9.2), for example `captions.lines`. *Plan*: the `JourneyPlan` the server answers (9.4). *Draft*: the page's working state of one journey (section 4). *Beat*: one line of the script (`ScriptBeat`).

---

## 3. Where it lives in the app

### 3.1 The workspace

The journey is a second full-screen workspace built exactly like Text mode (`web/src/ui/text-mode.ts`, class `TextMode`): a root `<section>` in `web/index.html`, a body class while it is open, the preview's `#stage` and the transport **moved** into it and moved back on close.

- Root: `<section class="jm" id="journeyMode" hidden>` next to `#textMode` in `web/index.html`. Body class while open: `journey`.
- Class `JourneyMode` in `web/src/ui/journey/journey-mode.ts`, created once in `web/src/main.ts` next to `textMode`, with an env of the same shape as `TextModeEnv` (`store`, `playback`, `message`, `fit`, `previewProject`, `assistant: AssistantDock`, plus `openSettings(section)`, `selection()`, `time()`, `openRender()`).
- Opening it closes Text mode first (`textMode.close()`), as `openAutoEdit()` does today (`web/src/main.ts`). Opening Text mode closes the journey (`journeyMode.leave("keep")`, 6.1).
- It moves the same nodes `TextMode.enter()` moves (`#stage`, `#captionBar`, `.center > .transport`), with the same `move()`/`homes` technique. Copy that code into a small shared helper `web/src/ui/move-nodes.ts` and make `TextMode` use it too; do not import `TextMode` into the journey.
- The draft is shown in the preview without touching the store: `env.previewProject((p) => draftProject(p, draft, scripts))` (`setPreviewProject` in `web/src/main.ts`, already used by Text mode). `null` puts the real project back.
- Layout: `.jm` is a flex column (head, bars, body, footer), never a grid with fixed rows: a bar that is empty or hidden must not move the footer, which always stays at the bottom of the window with its next button. Each screen mounts into a centred column `div.jm-page.jm-page-<screen>` (at most 920 px; the Text step 1080 px) inside the scrolling `.jm-main`; only that column scrolls. `[hidden]` always wins over a block's own `display` (`.jm [hidden]`).
- Keyboard: while `body.journey`, the timeline's shortcuts are off except Space (play/pause), `Esc` (closes an open menu or popover; never leaves the journey), `Ctrl/Cmd+Z` (6.7). Add the journey's keys to `web/src/ui/shortcuts.ts` and their dispatch to `web/src/main.ts` (they must stay the same, `CLAUDE.md`).

### 3.2 Files to create

| File | What it holds |
|---|---|
| `src/core/journey.ts` | AI plan 9: the registry, `resolvePlan`, `validateProposal`, `journeyPlanBlock`, the types. Pure. (AI plan W6) |
| `src/core/journey-draft.ts` | This document's section 4 and 7: `JourneyDraft`, `newDraft`, `trail`, `setField`, `draftProject`, `prebuild`, `syncScriptToText`, `moveBeat`, `removeBeat`, `restoreBeat`, `canReorder`, `beatStarts`, `draftFinals`. Pure. |
| `src/server/journey.ts` | The routes of 5.2: start, plan, revise, left, stretches; the build hook of 5.4. (AI plan W7) |
| `web/src/ui/journey/journey-mode.ts` | The shell: header, trail, "+", footer, screen registry, draft persistence, the preview column. |
| `web/src/ui/journey/source-mark.ts` | The source mark and its popover (6.6). |
| `web/src/ui/journey/ask.ts` | The "ask for a change" input (6.5). |
| `web/src/ui/journey/reorder.ts` | Dragging rows of a list to another place, with pointer events (12.4). Used by the Script step. |
| `web/src/ui/journey/screens/request.ts`, `waiting.ts`, `text.ts`, `script.ts`, `framing.ts`, `narration.ts`, `music.ts`, `captions.ts`, `building.ts`, `review.ts` | One screen each (sections 9 to 18). Each exports a `JourneyScreenModule` (6.1). |
| `web/src/ui/stretches.ts` | The "Stretches" lane of the timeline (S0). |
| `web/src/styles/journey.css` | All the journey's styles, linked in `web/index.html` (the list at lines 9 to 18). Use the variables of `web/src/style.css` (`--bg`, `--panel`, `--line`, `--muted`…); the journey's green is the Auto edit's (`web/src/styles/auto-edit.css`), not `--accent`. |
| `src/i18n/messages/journey.ts` | Every text of the journey. |
| `test/journey-draft.test.ts`, `test/journey-ui.test.ts`, `test/journey-steps-ui.test.ts`, `test/journey-build.test.ts` | Section 21. |

### 3.3 Existing pieces each screen reuses

| Need | Use | Where |
|---|---|---|
| DOM building, icons, tooltips | `h()`, `iconButton`, `inlineIcon`, `icon`, `data-tip` | `web/src/ui/dom.ts`, `web/src/ui/icons.ts`, `web/src/ui/tooltip.ts` |
| Menus | `openMenu(x, y, items)` | `web/src/ui/menu.ts` |
| Segmented control, switch | the `.seg` and `.sw` markup conventions (`role="radiogroup"`/`"radio"`, class `on`); there is no helper: write `seg()` and `switchEl()` once in `web/src/ui/journey/controls.ts` | `web/src/style.css` |
| Progress, cancel, failure of a wait | `busyCard`, `BusyStage`, `spinner`, `topJobs` | `web/src/ui/ai-busy.ts` |
| The text with marks | `ScriptView`, `ScriptMark`, `MarkLook` | `web/src/ui/script-view.ts` |
| The script doc and the cuts | `buildScript`, `deleteTokens`, `correctWords`, `setCaptionBreak`; `reviewCuts`, `applyReview`, `recommendLevel`, `applySources`, `LEVEL_KINDS`, `PAUSE_CUT_DEFAULT` | `src/core/script.ts`, `src/core/text-journey.ts` |
| Pause chooser | `pauseCombo` | `web/src/ui/pause-combo.ts` |
| Transcribing | `api.transcribe`, `api.cancelTranscribe`, `api.transcribeEngines`, `chooseEngine`, `preferredEngine`; `withEnvelope` | `web/src/api.ts`, `web/src/ui/transcribe-engine.ts` |
| Cut suggestions | `api.analyzeTranscript`, `api.textAiCancel` | `web/src/api.ts`, `src/server/text-ai.ts` |
| Caption look | `captionStylePanel(st, change, o)` (takes a style and a change callback: no store needed), `captionDraft`, `styledProject`, `captionStartLook`, `lastOrDefaultCaptionPreset`, `openTranslateMenu`, `spokenLanguage` | `web/src/ui/caption-style.ts`, `web/src/ui/caption-lines.ts`, `web/src/caption-defaults.ts` |
| People in a frame | `GET /api/reframe/:clipId/frame`, `POST /api/reframe/:clipId/detect`; `FRAMINGS`, `DEFAULT_SMOOTHNESS`; the box markup `button.rf-box` | `web/src/ui/reframe-dialog.ts`, `src/server/reframe.ts` |
| Music lists and listening | `api.recursos()`, `api.recursoUrl`, `GET /api/catalog/search`, `api.catalogPreviewUrl`, the `player` singleton | `web/src/ui/music.ts`, `web/src/ui/recursos.ts`, `web/src/ui/player.ts` |
| Stills of a file | `GET /api/footage/thumb/:assetId?t=` | `src/server/footage.ts` |
| Importing | `pickFiles()`, `api.importPaths`, `api.upload`, `readDrop`/`planDrop` | `web/src/ui/filebrowser.ts`, `web/src/ui/import-drop.ts`, `web/src/ui/library.ts` |
| Format | `changeFormat(p, aspect)` | `src/core/edit.ts` |
| The build's progress, undo | `AutoEditRun`, `AutoEditStep`, the `auto-edit` server event, `api.autoEditUndo()`, `api.chatStop()` | `src/core/auto-edit.ts`, `src/server/auto-edit.ts`, `web/src/api.ts` |
| The assistant panel | `ChatPanel.dock(host, …)`, `chat.sendMessage`, `chat.newConversation` | `web/src/ui/chat.ts` |
| Memory items | `GET /api/memory`, `DELETE /api/memory/items/:id`, `memoryTags` | `src/server/memory-tools.ts`, `web/src/ui/memory-tags.ts` |

### 3.4 What changes in existing code

| File | Change | Package |
|---|---|---|
| `web/src/ui/timeline.ts` | The green button (`autoEditButton()`, `data-act="auto-edit"`) keeps its place and `data-act`; its label becomes `journey.title` ("Edit with AI" / "Editar com IA", D15), its tooltip `journey.openTip`; `TimelineEnv.autoEdit` now opens the journey. New lane host for the stretches under the ruler (S0). | J10 |
| `web/src/main.ts` | Create `JourneyMode`; `openAutoEdit()` becomes `openJourney()`; route the `auto-edit`, `job`, `transcript`, `text-ai`, `learning`, `memory` and `project` events to `journeyMode.onEvent(ev)`; read `?journey=new` (8.3); shortcuts. | J0, J10 |
| `web/src/ui/auto-edit.ts` | The **setup face is removed** (the chips, creativity, style, request box). The **run face stays** as the compact line of a finished run in its conversation, with Undo. `AutoEditCard.open()` is no longer called. | J12 |
| `web/src/ui/chat.ts` | `ChatScreen` gains `"journey"` (also `src/server/types.ts` and `chat.useScreen` in `src/server/server.ts`, which today maps anything but `"text"` to `"timeline"`); the user bubble of a build shows the request and a "journey" tag (`journeyMark`, as `autoEditMark` today). | J9 |
| `src/server/chat.ts` | `ChatHost.journey`: the `<journey-plan>` block in the place of `<auto-edit>` (AI plan 9.9); `screenLines` for the `journey` screen: "the person is reviewing the result of an edit made with Edit with AI; a change they ask is applied to the project directly". | J9 |
| `src/server/server.ts` | `POST /api/chat` reads `journey` (5.4); registers the journey routes; new small routes of 5.3. | J9, J6, J7 |
| `src/server/auto-edit.ts` | `AutoEdit.checkpoint()` usable by the journey build; the run records `journey: <plan id>`; `stretches.json` (5.5). | J9 |
| `src/server/tts.ts`, `src/server/beats.ts` | New read-only routes (5.3). | J6, J7 |
| `src/electron/main.ts` | After `createNamedProject`, load the editor with `?journey=new` (8.3). | J10 |
| `web/src/ui/render.ts`, `web/src/ui/settings.ts` | S11 (these are also the AI plan's W3 and W8: one implementation). | J11 |
| `assets/agent-skills/chriscut-auto-edit/SKILL.md`, `assets/agent-skills/chriscut/SKILL.md` | The build now arrives as `<journey-plan>`; keep `<auto-edit>` documented while old conversations exist. | J12 |
| `src/core/capabilities.ts` | The journey's new server routes add no `editor` tool; add the catalog entry "Edit with AI" only if a tool is added. Run `test/capabilities.test.ts`. | J12 |
| `docs/ARCHITECTURE.md`, `CLAUDE.md`, `docs/PLAN-AI-EXPERIENCE.md` (Appendix B) | A paragraph for the journey, the pure files, the names. | J12 |
| `web/src/ui/text-mode.ts`, `web/src/ui/text-screen.ts`, `web/src/ui/text-steps/*.ts`, `src/core/text-journey.ts`, `src/server/chat.ts` (`TEXT_SCREENS`), `assets/agent-skills/chriscut-subtitles/SKILL.md`, `docs/TEXT-JOURNEY.md`, the Text tests | **Text mode's journey is retired** (D13): the step bar, the path from step to step and its resume go; Text mode always opens its editor; the former steps stay only as tools the editor opens alone. All of it is section 24. | J13 |

**Not changed:** Text mode's editor and its pure code (what changes in Text mode is only what section 24 lists, and only in package J13: until then no package touches it beyond J0's `move-nodes.ts`), the "Create animation" guide, the chat's own composer, `PUT /api/project`, the schema (the only schema change of the whole design is the AI plan's `digest`).

---

## 4. The draft: the page's state of one journey

### 4.1 Shape (`src/core/journey-draft.ts`)

```ts
export type JourneyScreenId = "request" | "waiting" | StepId | "script" | "summary" | "building" | "review";

export interface FieldState { final: string; how: "kept" | "chose" | "asked" }

export interface JourneyDraft {
  v: 1;
  /** snapshot.file of the project this draft belongs to. */
  file: string;
  at: number;                                 // last change (ms)
  screen: JourneyScreenId;
  /** contentKey(project) when the plan was made (src/core/content-key.ts). */
  baseKey: string | null;
  newVideo: boolean;

  request: {
    text: string;                             // ≤ 2,000
    scope: "video" | "stretch";               // what the person picked under "Where"; "piece" only ever comes back in plan.scope
    range?: { start: number; end: number };   // "The selection", or the marked range
    rangeFrom?: "marks";                      // the range is the timeline's marked range (I / O)
    at: number;                               // the playhead when the journey opened (where a piece lands)
    material: string[];                       // asset ids, in the order marked
    example?: string;                         // LearnedEdit id
    chosen: Record<string, string>;           // field id → value, for controls of the Request screen (format.aspect)
    chips?: ChipChoice;                       // the chips set by hand (9.3b); chipsRequest makes the plan's body from them
    answered?: string;                        // the answer to plan.ask, appended once
  };

  plan: JourneyPlan | null;                   // as the server answered; never edited by the page
  /** One entry per field the plan gave a value to, or the person set. */
  fields: Record<string, FieldState>;
  /** Steps the person opened at least once. */
  visited: Partial<Record<StepId, true>>;
  /** The working copy of plan.script. */
  script: DirectorScript | null;
  removedBeats: ScriptBeat[];                 // "N removed ↶ put back"
  /** For each removed line: the id of the line that was above it when it was removed (null = it was the first). */
  removedAfter: Record<string, string | null>;
  /** The person set the order of the lines by hand (12.4). Once true it stays true for this draft. */
  ordered?: true;

  text: {
    /** Suggested cuts (ReviewCut ids) the person turned back on (kept in the video). */
    keep: string[];
    /** Token keys the person cut by hand, outside any suggestion. */
    cut: string[];
    /** Word corrections: [token key, new text]. */
    fixes: [string, string][];
    kinds: Partial<Record<CutKind, boolean>>; // a kind switched off keeps all its cuts in the video
    /** The captions' translation made in this step (11.4): per phrase key, the text it came from and the translation; `fixed`: the person's own. */
    translation?: { language: string; phrases: Record<string, { from: string; text: string; fixed?: true }> };
    view?: "original" | "both" | "translation";
  };
  framing: { shots: Record<string, { target?: { t: number; box: [number, number, number, number] }; checked?: true }> };  // by beat id
  narration: { lines: Record<string, { text: string; tone?: string }> };                                                  // by beat id; overrides beat.says
  music: { track?: { from: "own" | "catalog"; id: string; title: string; seconds: number; bpm?: number; credit?: string } };
  captions: { style: Partial<SubtitleStyle>; breaks: [string, boolean][]; what: "all" | "keywords" };

  build?: { run: string; state: "running" | "done" | "stopped" | "failed"; builtKey?: string; conversation?: string };
}
```

### 4.2 The pure functions (each with unit tests in `test/journey-draft.test.ts`)

| Function | Does |
|---|---|
| `newDraft(file, o: { newVideo, at, scope, material }): JourneyDraft` | An empty draft on `request`. |
| `withPlan(d, plan): JourneyDraft` | Stores the plan; `fields[id] = { final: plan.fields[id].value, how: "kept" }` for every field with a value **that the draft does not already hold as `chose` or `asked`** (a second plan never overwrites the person); `script = plan.script`; `screen` = the first screen of `trail(d)` after `request`. |
| `value(d, id): string \| undefined` | `d.fields[id]?.final`. Every screen reads values through it. |
| `setField(d, id, final, how: "chose" \| "asked"): JourneyDraft` | Sets the value. When `final` equals the plan's proposed value, `how` becomes `"kept"` again (the person came back to the suggestion: the mark returns). Also applies the registry's `covers` (AI plan 9.2): choosing a caption look sets the covered fields that are not `chose`/`asked`. |
| `trail(d): { id: JourneyScreenId; state: "done" \| "current" \| "todo"; why?: PlanField }[]` | The stations in order: `request`, then each step of `STEP_ORDER` that is **shown** (7.1) with `script` inserted after `text`, then `summary` and `review`. A station already seen (`draft.visited`) is `done` even when it comes after the current one. `why` is the plan field that put the step there (`<step>.on`, or `<step>.review`). Before a plan exists: `request`, `review`. |
| `leftOut(d): { id: StepId; applicable: boolean; why: string; mode: "feature-off" \| "auto" }[]` | The steps not shown, for the "+" menu (6.3). |
| `addStep(d, id)`, `removeStep(d, id)` | 6.3, 6.4. |
| `draftProject(p, d, scripts): Project` | The project as the preview shows it while the person decides: `p` → material placed (`placeMaterial`) → the Text step's cuts (`applyReview` with the cuts that are on, plus `deleteTokens` for `text.cut`, `correctWords` for `text.fixes`) → `setCaptionBreak` for `captions.breaks` → the caption look (`subtitles.style` merged with `captions.style`) and, only while the Captions step is the current screen, captions made on the fly with `captionDraft`. Pure; never stored. |
| `prebuild(p, d, scripts): Project` | What is applied in code at the build (5.4): the same pipeline **without** the on-the-fly captions. |
| `placeMaterial(p, d, sources): Project` | Scope `video` on an empty project: the selected video and audio files with speech, in the order of `request.material` (the order marked; after a drag of script lines, the order of the lines: `moveBeat`), from 0, through `applySources`. Scope `stretch` without a range: the same, starting at the end of the timeline. Scope `stretch` with a range, scope `video` on a project that has clips, and plan scope `piece`: places nothing (the material is already there; extra marked files are only offered to the assistant). Images and files without speech are never placed in code: the assistant places them. |
| `syncScriptToText(script, doc, cuts): { script; removed: ScriptBeat[] }` | 7.3. Never changes the order of the lines that exist. Speech no line covers becomes new camera lines: after the line of the same file that ends before it, else before the first line of that file; with no line of that file, it takes the place of a camera line of that file that names no words ("the summary of the speech", whose `how` the new lines keep), else it goes after the last camera line (with none, before the last line): a closing animation stays last. |
| `moveBeat(d, id, to: number): JourneyDraft` | 12.4: puts the line `id` at position `to` (0-based, in the list as drawn), by the rule of the script's layout; sets `ordered`; for a `sequence`, re-sorts `request.material` to follow the lines. An unknown id or the same position returns `d` itself (no history entry). |
| `removeBeat(d, id): JourneyDraft`, `restoreBeat(d, id): JourneyDraft` | S4 controls 11 and 4. `removeBeat` moves the line to `removedBeats` and records `removedAfter[id]`; for a `camera` line with `words` it adds the line's token keys to `text.cut`. `restoreBeat` puts it back after the line `removedAfter[id]` when that line is still in the script, else at the end (for `layers` and `single`: at its own `start`, the list stays sorted), and takes its token keys out of `text.cut`. |
| `canReorder(d, project, assistant: boolean): boolean` | 12.4: can the lines be dragged? `true` with an assistant signed in. Without one: only when `script.layout === "sequence"`, `placeMaterial` places the material itself (it is not already on the timeline) and no two `camera` lines keep speech of the same file; then the order of the lines is the order of the files, which code applies. |
| `beatStarts(script): number[]` | The start time of each beat: the running sum of `seconds` for a `sequence`; `beat.start` for `layers` and `single`. An `overlay` line of a sequence is an insert: it plays over the other lines at its own `start`, adds no length and is no shot (`playsOver`, `sequenceSeconds`, `shotsOf`, `lineStarts`, `isAnimated` in `src/core/journey.ts`: every sum and count of the script goes through them). |
| `draftFinals(d): { fields: { id; final; how }[]; steps: { id: StepId; on: boolean; visited: boolean }[] }` | What the build sends (AI plan 9.9). |
| `stale(d, project): boolean` | `d.baseKey !== null && d.request.scope === "video" && contentKey(project) !== d.baseKey` and the draft has no build (running or ended: what a build changes is the plan applied, never "stale"): the timeline changed under the plan (6.8). |

### 4.3 Where the draft is kept

- In memory in `JourneyMode`, one per project file (`snapshot.file`), as Text mode keeps its `journey`.
- Written to `localStorage` key `chrisCut.journeyDraft` as `{ [file]: JourneyDraft }` after every change, debounced 400 ms. Before writing, drop `plan.fields[*].alternatives` and any draft older than 24 hours; if the JSON is over 300,000 characters, keep only the current project's draft. A `QuotaExceededError` is ignored (the draft then lives in memory only).
- Read once when `JourneyMode` is created. A draft with `v !== 1`, or whose `screen` is `waiting` or `building`, is repaired: `waiting` → `request`; `building` → asks `GET /api/auto-edit` and becomes `review` when that run is done, else `building`.
- Deleted when: the person leaves with "Discard" (6.1); "Open on the timeline" (S10); the build was undone and the person left; 24 hours passed (then `POST /api/journey/:id/left` is sent for its plan, AI plan 10.2).

---

## 5. The server: routes the screens call

### 5.1 Existing routes used as they are

`POST /api/assets` and `POST /api/upload` (import; reason `asset-added`: it changes the library, never the timeline), `GET /api/transcripts`, `POST /api/transcripts/:id`, `DELETE /api/transcripts/:id/job`, `GET /api/transcribe/engines`, `POST /api/transcripts/:id/analyze`, `GET /api/envelope/:id`, `GET /api/jobs`, `GET /api/footage/search`, `GET /api/footage/thumb/:assetId`, `GET /api/reframe/:clipId/frame`, `POST /api/reframe/:clipId/detect`, `GET /api/recursos`, `GET /api/catalog/search`, `GET /api/catalog/preview`, `GET /api/tts/sample/:voiceId`, `GET /api/memory`, `DELETE /api/memory/items/:id`, `GET /api/settings`, `POST /api/chat`, `POST /api/chat/stop`, `GET /api/auto-edit`, `POST /api/auto-edit/undo`, `POST /api/render`. Server events used: `project`, `job`, `transcript`, `text-ai`, `auto-edit`, `chat`, `learning`, `memory`.

### 5.2 The journey's routes (`src/server/journey.ts`)

| Route | Body → answer | Notes |
|---|---|---|
| `GET /api/journey/start` | → `JourneyStart` (below) | Everything the Request screen shows, in one request. |
| `GET /api/journey/edits/:id/thumb` | → `image/jpeg` | A frame of a finished edit, read from its project and kept in memory only; `404` when it is gone. |
| `POST /api/journey/plan` | AI plan 9.5, plus `at?: number`, `asks?`, `not?`, `only?` (9.3b) → `JourneyPlan` | A cancellable job in the style of `src/server/text-ai.ts`; progress as `text-ai` events with kind `"journey-plan"`. |
| `POST /api/journey/revise` | AI plan 9.7, plus `script?: DirectorScript` (the page's working copy: lines removed, added or moved by hand) and `ordered?: boolean` → `JourneyPlan` | The server validates `script` with `DirectorScriptSchema` and gives **it** to the model in the place of the plan's own script, so a change asked with words never brings back a line the person removed nor loses their order. With `ordered`, the prompt gains: "The lines are in the order the person set by hand. Keep that order unless the instruction asks for another." Each line goes with its `words` (file and range) and the prompt carries the `<speech>` block of the plan (`speechLines`): a summary, or any change to what is kept, is lines whose `words` are copied from it, never a line that only describes it. `plan` is the page's whole plan and `request` what it was asked with (`request`, `material`, `range`, `chosen`, `newVideo`): the server keeps its plans in memory only, so a journey resumed after the app was closed is revised from the page's copy (checked for shape; `404 unknown` when only an id comes). |
| `POST /api/journey/stretches/:run/recheck` | → `{ stretch }` | The build's check (`journeyCheck`, `orderCheck`) made again on the project as it is now; only `review.mismatch` changes. The Review calls it when it opens and after an adjustment's turn ends, so what a "Fix" put right is no longer marked. |
| `POST /api/journey/:id/resolve` | → `JourneyPlan` | Resolves the same plan again, **without the model**: `resolvePlan(ctx, proposal)` with the context rebuilt (so a memory or a habit forgotten a moment ago no longer fills anything) and the proposal the server kept for this plan id (in memory, the last 5 plans). Used by 6.6 after "don't suggest this again". `404` when the server no longer holds it (after a restart): the page then keeps its plan. |
| `POST /api/journey/apply` | `{ plan, base, prebuilt, fields, steps, script, textEdited? }` → `{ run }` | The build without an assistant (17.1 step 4): the steps 1 to 4 and 6 of 5.4, no assistant turn. The run is an Auto edit run with one step, done at once. |
| `POST /api/journey/:id/left` | → `{ ok: true }` | AI plan 10.2. |
| `POST /api/journey/:id/hold` | → `{ ok: true }` | Before the Text editor (11.5): the project as it is now becomes this plan's build checkpoint (`AutoEdit.hold`, `held-<plan>.json` next to the checkpoint); the first hold of a plan stays, one for another plan replaces it. An id that is not a plan id's shape: `400`. The build (`POST /api/chat` with `journey`, or `/api/journey/apply`) takes the held project as its checkpoint. |
| `GET /api/journey/stretches` | → `{ stretches: Stretch[] }` | 5.5. |
| `GET /api/edits`, `GET /api/edits/:id`, `DELETE /api/edits/:id`, `POST /api/digest/off`, `GET /api/digest`, `POST /api/learning/style/forget`, `POST /api/learning/reset` | AI plan 6.8, 7.3, 11.1 | Implemented by the AI plan's packages; listed here because S1 and S11 call them. |

```ts
export interface JourneyStart {
  /** Is an assistant signed in (the plan will have the model's part)? */
  assistant: boolean;
  /** The 3 newest edits of other projects, then at most 3 more (AI plan 5.3 LearnedEdit; only id, title, at, kind, seconds, line, summary). */
  edits: { id: string; title: string; at: number; kind: EditKind; seconds: number; aspect: string; summary: string; thumb: string; chips: Record<string, string> }[];
  /** The chips of each kind of video (9.3b). */
  chips: Record<EditKind, StartChip[]>;
  /** Memory items of both files, in the order of the files. */
  memories: { id: string; text: string; scope: "project" | "global" }[];
  /** Lines of the style profile (AI plan 7.2 profileLines), each forgettable. */
  habits: { kind: EditKind; field: string; value: string; text: string; support: number; of: number }[];
  /** Every asset of the library, with what the server knows (AI plan 9.3 MaterialFile) and whether a clip uses it. */
  material: (MaterialFile & { onTimeline: boolean; thumb: string })[];
  /** routineReady per kind (AI plan 9.11), with the steps "the usual" would run. */
  routine: Partial<Record<EditKind, { steps: StepId[] }>>;
  stretches: Stretch[];
  ready: JourneyContext["ready"];              // AI plan 9.3
}
```

### 5.3 Small new read-only routes (they wrap code that exists)

| Route | Wraps | Answer |
|---|---|---|
| `GET /api/tts/voices?fresh=0\|1` | `Tts.voices(lang, fresh)` (`src/server/tts.ts`) | `TtsVoiceList` (`hasKey`, `account`, `voices`, `recommended`, `paidOnly`, `note`) |
| `POST /api/tts/estimate` `{ text, model, speed }` | `speechSeconds`, `ttsCredits` | `{ seconds, credits }`. Spends nothing. |
| `GET /api/beats/:assetId` | `beatsOf` (`src/server/beats.ts`) | `{ bpm, confidence, beats: number[] } \| { none: true }`; never beats under `BEAT_MIN_CONFIDENCE`. |
| `GET /api/catalog/beats?id=` | downloads the preview to a temporary file, `analyzeBeats`, deletes it | the same shape. Only for a catalog track the person is looking at. |

No route **generates** narration: speech is generated only by the build (it spends the person's credits), after the person saw the text and heard the sample (S6).

### 5.4 The build (`POST /api/chat` with `journey`)

Body: the usual chat body (`text`, `context`) plus

```ts
journey: {
  plan: string;                                   // the plan's id
  base: string;                                   // contentKey of the project the page computed prebuilt from
  prebuilt: Project;                              // prebuild(project, draft, scripts)
  fields: { id: string; final: string; how: "kept" | "chose" | "asked" }[];
  steps: { id: StepId; on: boolean; visited: boolean }[];
  script: DirectorScript;                         // the working copy
  ordered?: boolean;                              // draft.ordered: the person set the order of the lines (12.4)
  decisions: {
    framing: { beat: string; target?: { t: number; box: [number, number, number, number] } }[];
    narration: { beat: string; text: string; tone?: string }[];
    music?: { from: "own" | "catalog"; id: string };
    captions: { what: "all" | "keywords" };
  };
}
```

The server, in this order (any failure before step 4 answers an error and changes nothing):

1. `409 { code: "busy" }` when the assistant is working; `409 { code: "stale" }` when `contentKey(lp.project) !== base` (the page then shows 6.8).
2. Validates `fields` and `steps` against the registry (AI plan 9.9 step 1), `script` with `DirectorScriptSchema`, `prebuilt` with the project schema, `decisions` (beat ids exist in `script`; a catalog id is of the catalog; an own track is a file of the resources folder).
3. Saves the Auto edit checkpoint of `lp.project` (**before** anything changes) and starts the run with `journey: plan` (`AutoEdit.begin`'s code path).
4. `setProject(prebuilt, "journey-build")`: the same path as `PUT /api/project`. The page receives a `project` event; it is one undo step.
5. Starts the assistant's turn in the conversation the plan was asked in (it already holds the request and the changes asked, 17.3; a new one when the request was empty) with the `<journey-plan>` block (AI plan 9.9, extended by 7.4 here) and the `chriscut-auto-edit` skill; answers `202 { ok: true, run }`.
6. When the run reports done or stops: updates the journey run (AI plan 10.2), writes the stretch (5.5), makes the provisional digest (AI plan 6.5).

**Who applies what.** Code applies exactly what the person decided and code can place without judgment; the assistant does what needs judgment, with every decided value written in the block.

| Decision | Applied by | How |
|---|---|---|
| Which files, in which order, on the timeline | code (`placeMaterial`) | `applySources` |
| Every cut of the Text step, word fixes | code | `applyReview`, `deleteTokens`, `correctWords`: edges placed with `placeEdge` through `scripts` (the envelope), as every speech cut must be (`CLAUDE.md`, "Cuts and the sound") |
| Caption line breaks | code | `setCaptionBreak` (`assets[].transcriptEdits`) |
| The caption look | code | `subtitles.style` |
| Format of a new video | code, at once, on S1 | `changeFormat` |
| The order of the files on the timeline | code (`placeMaterial`) | `request.material`, which follows the script's lines after a drag (`moveBeat`) |
| The order of the shots inside and across files (a sentence brought forward, a hook taken from the end), their length, animations, pieces on top, b-roll, zooms, lower thirds, sounds | the assistant | the script in the block; with `ordered`, the block says the order is the person's and must be kept exactly (7.4). The Review checks it (`orderCheck`, 18). |
| Framing | the assistant | `auto_reframe` per clip with the block's `follow`, `framing`, `smoothness` and each decided `target` |
| Narration | the assistant | `generate_narration` with the block's text, voice id, model, speed |
| Music | the assistant | the block's track (own: the path; catalog: the id to download), level, ducking, beat cuts |
| Captions (the items), translation | the assistant | as the `chriscut-subtitles` skill says, with `what`, `lines`, `language` from the block; the look is already in the project and must not be changed |

### 5.5 Stretches (`src/server/auto-edit.ts`)

A stretch is what one build made, so that the person can find it and reopen its review.

```ts
export interface Stretch {
  run: string;                 // the Auto edit run's id
  plan: string;                // the journey plan's id
  n: number;                   // 1, 2, 3… in the order built, never reused
  title: string;               // script.title, cleanLine(…, 60)
  request: string;             // the person's words for this stretch (≤ 2,000), for "Redo this stretch"
  at: number;
  clips: string[];             // ids of the clips the build created or changed
  undone?: true;
  review: { stats: { from?: number; to: number; aspect: string; beats: number; animations: number }; script: DirectorScript; fields: { id: string; final: string; how: string }[]; steps: { id: StepId; on: boolean }[]; mismatch: { field: string; wanted: string; got: string }[]; report?: string };
}
```

- Written when a journey's run ends, in `stretches.json` next to the run's `run.json` (the Auto edit's folder for this project file: no new cache folder, so nothing to add to `CACHE_KINDS`). At most 20; the oldest go first.
- `clips` = the clips of the result that are new or different compared with the checkpoint (compare by id with `stableJson` of each clip; `src/core/project-diff.ts` has the comparison to reuse).
- Its place on the timeline is **computed when drawn**: from the earliest `start` to the latest end of its clips that still exist. A stretch with no clip left is not drawn (it stays in the file). Nothing about stretches is stored in the `.chris`.
- An undo of that run sets `undone`; an undone stretch is not drawn.
- Cleaning the Auto edit cache removes the stretches (the lane empties; nothing else is lost).

---

## 6. The shell: what every screen shares

Picture: any screen for the header and footer; `09b-add-step-menu.png` for "+"; `10-source-marks.png` for the marks.

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [✕]  Edit with AI  · project name      ① Request ─✦─ ② Text ── ③ Script ── … (+) ── ⑥ Review   [✦ Assistant] │  .jm-head (56 px)
├───────────────────────────────────────────────────────────────┬──────────────────────────────┤
│                                                               │                              │
│   the screen's own content  (.jm-main)                        │   the screen's side column   │  .jm-body
│                                                               │   (.jm-side, 300–330 px)     │
├───────────────────────────────────────────────────────────────┴──────────────────────────────┤
│ [← previous]  Without …                                    8 shots · 1:00   [ Next step → ]  │  .jm-foot (72 px)
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 6.1 Screens, navigation, leaving

```ts
export interface JourneyScreenModule {
  id: JourneyScreenId;
  /** Builds the screen inside host; returns the function that removes it (listeners, timers, players). */
  mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void;
}

export interface JourneyCtx {
  store: EditorStore;
  draft(): JourneyDraft;
  /** Replaces the draft (one history entry, 6.7), saves it (4.3), repaints the trail and the footer. Screens repaint themselves. */
  update(fn: (d: JourneyDraft) => JourneyDraft): void;
  go(screen: JourneyScreenId): void;
  next(): void;                         // the station after the current one in trail(draft)
  back(): void;
  setFooter(f: JourneyFooter | null): void;
  /** The scripts (transcripts + envelopes) of the selected material; loaded once, refreshed on transcript events. */
  scripts(): ScriptSources;
  /** draftProject(store.project, draft, scripts): what the preview is showing. */
  project(): Project;
  playback: TextPlayback;               // the type of web/src/ui/text-mode.ts
  message(text: string, kind?: "error" | "warn" | "info"): void;
  onEvent(fn: (ev: ServerEvent) => void): () => void;
  start(): JourneyStart | null;         // GET /api/journey/start, fetched when the journey opens
  openSettings(section: "assistentes" | "transcricao" | "memorias" | "desempenho"): void;
  /** The assistant is signed in and no build is running: the ask inputs work. */
  canAsk(): boolean;
}
```

- `JourneyMode.register(m)` keeps the modules in a map by id, as `registerTextScreen` does. `go(id)` unmounts the current screen, sets `draft.screen`, marks `draft.visited[id]` when `id` is a step, mounts the new one, repaints the trail.
- `go` to a station after the current one is allowed only through `next()` or a click on a station that is `done` (6.2): the person never jumps over a step they have not seen.
- **Opening** (`JourneyMode.open(o?: { newVideo?: boolean; stretch?: string })`): fetch `GET /api/journey/start`; a kept draft for this file → open on `request` with the "continue" bar (S1, control 16), else `newDraft`. With `stretch`: open that stretch's Review (S10, "an older stretch").
- **Leaving** (`[✕]`, `data-act="journey-leave"`, tooltip `journey.leave` "Leave"):

| Where the person is | What the ✕ does |
|---|---|
| Request, nothing typed, no plan | Leaves. The draft is deleted. |
| Any screen before the build, with a plan | Opens a menu at the button (`openMenu`): **Keep for later** (`journey.leave.keep`, "Guardar para depois"): leaves, the draft stays, the green button of the timeline gets a dot (S0). **Discard** (`journey.leave.discard`, "Descartar", `danger`): deletes the draft, `POST /api/journey/:id/left`. |
| Building | Leaves at once; the build goes on. The green button shows a spinner and reopens Building. Never stops the build (that is the screen's own "Stop"). |
| Review | The same as "Open on the timeline" (S10, control 9). |

Leaving always calls `env.previewProject(null)`, moves the nodes back, removes `body.journey`, and stops any sound the journey was playing (`player.stop()`).

### 6.2 The trail (`nav.jm-trail`, in the header)

Data: `trail(draft)` (4.2). One station per entry: `button.jm-st.{done|current|todo}` with `data-act="trail-step"` and `data-step="<id>"`, holding a round mark (a check when `done`, else its number), the name (`journey.step.<id>`: Request/Pedido, Text/Texto, Script/Roteiro, Framing/Enquadramento, Narration/Narração, Music/Música, Captions/Legenda, Summary/Resumo, Review shown as Result/Resultado) and, when `why` has a source, the source mark of 6.6 (small, 12 px) whose tooltip is `why.because`: **why this step is here** (`10-source-marks.png`, H). Stations are joined by `span.jm-st-line`.

| State | When | Click |
|---|---|---|
| `done` | the station is before the current one, or was already seen | `go(id)`. Going back or forward never loses anything. |
| `current` | `draft.screen` | nothing (disabled) |
| `todo` | after the current one and never seen | disabled; tooltip `journey.trail.todo` ("Chega aqui pelo botão do rodapé") |

- Before a plan exists the trail is `① Request ─ (the steps come from the request) ─ ② Review`: the middle is one dashed, non-clickable pill `span.jm-st-pending` with the text `journey.trail.pending` ("os passos vêm do pedido").
- `review` shows the number that follows the last step. While `building`, every station is disabled.
- **Which steps are shown** is 7.1. A step that enters or leaves animates only its own width (150 ms); the other stations never jump lines: the trail is one line, and when it does not fit the names of the `todo` stations hide first (the numbers stay, the name is the tooltip).

### 6.3 "+": adding a step that was left out

`button.jm-st-add` (`data-act="trail-add"`, dashed circle with a plus, `aria-label` = tooltip `journey.add.tip` "Acrescentar um passo que o ChrisCut não previu"), placed in the trail just before `review`. Shown only when a plan exists and `leftOut(draft)` is not empty. Disabled while building.

A click opens a menu under it (`openMenu`) with one line per entry of `leftOut(draft)`, in `STEP_ORDER`:

| Entry | Line | Right-hand text (muted) | Click |
|---|---|---|---|
| `applicable`, `mode: "feature-off"` (the feature is not in this edit) | plus icon, the step's name | `why`: the `because` of the plan field `<step>.on` (why it was left out), e.g. "a fala já conduz" | `addStep(d, id)`: `setField(<step>.on, "yes", "chose")`, and `<step>.review` to `"yes"` when the step has one; then `go(id)` |
| `applicable`, `mode: "auto"` (the feature is on, ChrisCut decides it) | plus icon, the step's name | `journey.add.auto` ("o ChrisCut escolhe · decidir você") | `setField(<step>.review, "yes", "chose")`; `go(id)` |
| not `applicable` | lock icon, the name, the whole line `disabled` | `journey.cannot.<code>` (AI plan 9.1), e.g. "o vídeo já tem o formato do quadro" | nothing |

A step added this way opens **already filled** (the plan resolved its fields even while it was off, AI plan 9.4 rule 4). Adding `narration` or `captions` changes what the script can use: the page calls `POST /api/journey/revise` with `{ where: { step: id }, text: "" }` only when an assistant is available, so that the script gains the narration text or the caption notes; without one, the script stays and the step works by hand.

The same step is offered in two more quiet places, which do exactly the same thing: the dashed chips under "The whole video" (S4, control 14) and under the Review's blocks (S10, control 6).

### 6.4 The footer (`footer.jm-foot`)

```ts
export interface JourneyFooter {
  back?: { label: string; onClick(): void };                       // default: the previous station's name, ctx.back()
  remove?: { label: string; tip: string; onClick(): void };        // "Without …"
  count?: string;                                                  // "8 planos · 1:00"
  next: { label: string; onClick(): void; busy?: boolean; disabled?: boolean; tip?: string; build?: boolean };
  extra?: HTMLElement;                                             // S1 only: the note and "the usual"
}
```

| Control | `data-act` | Shows | Click |
|---|---|---|---|
| Back | `journey-back` | arrow + the previous station's name | `ctx.back()` |
| Without … | `journey-remove` | a text link (underlined, muted). Only on the five optional steps. Texts `journey.remove.<step>`: "Sem rever o texto", "Sem conferir o enquadramento", "Sem narração", "Sem escolher a música", "Sem legenda". Tooltip `journey.remove.tip`: "Tira este passo desta edição. Ele volta pelo “+” da trilha." | `removeStep(d, id)` then `next()`. For `text`, `framing`, `music`: `setField(<step>.review, "no", "chose")` (the feature stays, ChrisCut decides it with the values the step had). For `narration`, `captions`: `setField(<step>.on, "no", "chose")` (the feature leaves the edit). |
| Count | — | `tn("journey.count.beats", n)` + " · " + the script's length (`fmtClock`). Hidden before a plan. | — |
| Next | `journey-next` | the next station's name + arrow. On the summary: `journey.build` ("Montar") for a video or stretch, `journey.build.piece` ("Fazer a animação") for a piece or an `animated` plan; green, larger (`build: true`). | `next()`; with `build`: the build (S9). `busy` shows the spinner of `web/src/ui/ai-busy.ts` and blocks clicks. |

| Back to the summary | `to-summary` | Once the summary was seen, on every step before it: the green button of the footer (`journey.toSummary`), and Next turns quiet beside it. A person who came back to change one thing does not walk every step again. | `go("summary")` |

`Ctrl/Cmd+Enter` presses the green button of the footer (Next, or "Back to the summary" when it shows). The footer's buttons are created once and repainted in place, as `TextMode.setFooter` does.

### 6.5 The "ask for a change" input (`web/src/ui/journey/ask.ts`)

One component used by every step and inside an open script line.

```ts
export function askInput(o: { placeholder: string; where: { step?: StepId; beat?: string }; ctx: JourneyCtx; onDone?(plan: JourneyPlan): void }): HTMLElement
```

- **The step's own box is the assistant itself.** In the side column (and on a step with no side, in the overlay) `askInput` calls `ctx.talk({ where, placeholder })` and returns a hidden mark: the shell docks the real `ChatPanel` (`web/src/ui/chat.ts`) in the side's `div.jm-talk[data-act="journey-talk"]`, compact (`chat.dock(host, { context: "journey", compact: true, expand, intercept, placeholder })`): the same panel as on the timeline and in Text mode, with the whole conversation and its scroll, history, new conversation, attachments and model. The side is a column: the step's own content scrolls in `.jm-side-scroll`, the chat keeps the rest of the height and is never hidden. Its expand button (`chat-expand`, tooltip "Open bigger, over the screen") moves the same panel to `aside.jm-assist`, an overlay on the right of the page (the columns keep their places under it); shrink brings it back.
- **Before the build** the panel's send is taken by the step (`DockOptions.intercept`): a text without files becomes `POST /api/journey/revise` with `{ plan: draft.plan, where, text, script: draft.script, ordered: !!draft.ordered }` (the working copy travels, 5.2), shown as a pending bubble while it runs; the server writes the request and the answer in the conversation (`Chat.noteOutside`), so they show as ordinary messages. On the answer: `ctx.update((d) => withRevision(d, plan))`, where `withRevision` sets every changed field with `setField(…, "asked")`, replaces `script` when the answer brought one (keeping `removedBeats`, `removedAfter` and `ordered`; the lines are taken in the order the answer gives them: the model was told to keep the person's order unless the instruction asked for another, and `Ctrl/Cmd+Z` brings the previous script back), and stores the new plan. A failure keeps the text in the box and shows a toast (`journey.ask.failed`). After the build the panel sends as everywhere: a turn of the assistant.
- **A box on one line of the script** (`where.beat`) stays the small form of before: `form.jm-ask` with `textarea[data-act="ask-input"]` (max 500 characters) and `button[data-act="ask-send"]`; Enter sends, Shift+Enter breaks the line; a failure shows under it (`.jm-ask-error`, the `textAiFailure` classes of `web/src/api.ts`) with "Tentar de novo" (`ask-retry`).
- What changed is shown where it changed, never in a list: each changed control and each changed script line gets the class `jm-changed` for 2.5 s (a soft green outline that fades).
- Disabled when `!ctx.canAsk()`: placeholder unchanged, tooltip `journey.ask.off` ("Conecte um assistente para pedir com palavras. Os controles funcionam à mão."), and a click on it opens Settings › AI assistants.
- A change asked this way is `how: "asked"`: for learning it counts as the person's own words (AI plan 9.7, 10.2).

### 6.6 Source marks: where a pre-filled value came from (`web/src/ui/journey/source-mark.ts`)

Picture: `10-source-marks.png`. This is the screens' side of the AI plan's contract 9.8.

```ts
export function sourceMark(o: { field: string; ctx: JourneyCtx; size?: 12 | 14 }): HTMLElement | null
export function markedControl(label: string, control: HTMLElement, field: string, ctx: JourneyCtx): HTMLElement   // label + control + mark + restore, one row
```

`sourceMark` reads `plan.fields[field]` and `draft.fields[field]` and returns:

| Situation | What is drawn |
|---|---|
| `how === "kept"` and the plan field has a `source` other than `default` | `button.jm-src.src-<group>` with the group's icon, `data-act="source"`, `data-field`. With `confidence === "guess"`: also the round "?" (`span.jm-src-guess`) and the chosen value of the control gets a dashed orange outline (class `jm-guess` on the control). |
| `how === "kept"`, source `default` | nothing (the product's default is not a claim about the person) |
| `how === "chose"` or `"asked"`, and the plan had proposed another value | `button.jm-restore` (`data-act="source-restore"`, icon `undo`), tooltip `journey.source.restore` "Voltar para {value} ({source})". Click: `setField(field, proposed, …)` which turns it back to `kept`. |
| the field has no value in the plan and none in the draft | nothing |

Groups (icon names of `web/src/ui/icons.ts`; colours in `journey.css`):

| Group | Sources (`PrefillSource`) | Icon | Colour | Name (`journey.source.<group>`) |
|---|---|---|---|---|
| `request` | `request`, `example` | `ask` | green | Você pediu |
| `project` | `project` | `film` | text | Este projeto |
| `memory` | `project-memory`, `global-memory` | `bookmark` | purple `#b08cf5` | Memória |
| `habit` | `profile`, `last-edit` | `history` | purple | Seu costume |
| `suggested` | `suggested` | `sparkle` | orange `#f0a37a` | Sugestão do ChrisCut |
| `material` | `material` | `eye` | blue `#6ea8ff` | Visto no material |

**The popover.** Hover or focus shows the ordinary tooltip (`data-tip` = `because`). A click opens a small popover anchored to the mark (`div.jm-src-pop`, closed by `Esc`, a click outside, or leaving the screen) with:

1. `because` (the plan's text, shown as text content, never as HTML).
2. For groups `memory` and `habit`: the action **Don't suggest this again** (`data-act="source-forget"`, `journey.source.forget` "Não sugerir de novo"). Memory: `DELETE /api/memory/items/<ref>` (the same route as the chat's memory undo; the tombstone is written by the server, AI plan 11.1 F4). Habit: `POST /api/learning/style/forget` with `{ kind: plan.kind, field, value }`. After either, the plan is resolved again without the model: `POST /api/journey/:id/resolve` (5.2), then `withPlan` (which never touches what the person chose). The control now shows what the next source gives (another habit, the product's default, or nothing), with that source's mark. A toast `journey.source.forgotten` ("Esquecido") offers **Undo** for 8 s: the undo the forgetting routes already return (AI plan 11.1), followed by another resolve.
3. For group `memory`: **Open memories** (`data-act="source-memories"`): `ctx.openSettings("memorias")`.
4. When the plan field has `alternatives` (AI plan 9.4 rule 5): one line per alternative, `data-act="source-alt"`: the alternative's source icon and `journey.source.usual` "Usar o de sempre: {value}". Click: `setField(field, alt.value, "chose")`.
5. With `note === "custom-animation"`: next to the mark a warning icon (`inlineIcon("warning")`) with the tooltip `journey.source.customAnimation` ("A animação feita sob medida ficou no outro projeto. Aqui a legenda entra sem animação.").

Rules for whoever builds a step:

- Wrap every control bound to a registry field with `markedControl`. A control not bound to a field (a script line, a cut) has no mark.
- A change by the person calls `ctx.update((d) => setField(d, id, value, "chose"))`. Never write `draft.fields` directly.
- Values shown to the person are **labels**, never the registry's raw values: `journey.value.<field>.<value>` (for example `journey.value.framing.framing.medium` = "Médio").

### 6.7 Undo inside the journey

`JourneyMode` keeps `past: JourneyDraft[]` and `future: JourneyDraft[]` (at most 50 each, in memory only). `ctx.update` pushes the previous draft unless the last push was under 800 ms ago for the same control (typing, dragging). `Ctrl/Cmd+Z` → the previous draft; `Ctrl/Cmd+Shift+Z` → forward. Changing screens is not an entry. While the journey is open these keys never reach the editor's own undo. A caption dragged or resized on the preview (6.9) is an entry like any other. After the build, undo is the Result's "Undo all" only.

### 6.8 The timeline changed under the plan

`stale` compares `timelineKey(project)` (the timeline, never the library: a file imported by the journey itself does not count). When `stale(draft, store.project)` (4.2) becomes true (the page listens to `project` events), a bar appears under the header on every screen but Request: `journey.stale` ("A timeline mudou desde este roteiro.") with **Propose again** (`data-act="stale-replan"`: `go("request")` and presses Propose with the same request) and a close ✕ (keeps going; the build will be refused with `stale` only if the content differs at that moment, and then this bar returns). It is an error the person must read, so it is text.

### 6.9 The preview in the side column

Screens that show the preview (`text`, `captions`, `summary`, `review`) put the moved `#stage` in their side column inside `div.jm-stage` and the transport under it. What it shows is `ctx.project()` (the draft) before the build and the real project from the build on. Screens that show a **sketch** instead (`script`, `narration`, `music`) do not move the stage: the sketch is plain DOM (12.2, control 12).

Before the build **nothing on the preview reaches the project**: clips cannot be selected, scaled or cropped there (`DraftHandles`, the `draft` option of `web/src/ui/handles.ts`). On the Captions step the caption can be dragged and resized, and that goes into the draft (`onCaption`), so `Ctrl/Cmd+Z` takes it back.

**The side column's shape is the person's.** Two dividers: `side-resize` between the screen and the side column, `talk-resize` between the preview and the assistant (drag, arrow keys, double click for the usual size); the docked chat's `chat-min` folds it into its header. The three are kept in `localStorage` `chrisCut.journeyLayout`.

### 6.10 Server events the shell routes

`JourneyMode.onEvent(ev)` passes every event to the current screen's `ctx.onEvent` listeners and itself handles: `project` (stale check; when `reason === "journey-build"` nothing else), `auto-edit` (S9), `learning` and `memory` (refetch `GET /api/journey/start`, repaint), `transcript` without `partial` (reload `ctx.scripts()`).

---

## 7. Additions to the AI plan that the screens need

These five points extend `docs/PLAN-AI-JOURNEY-MEMORY.md`; that document carries them as its section 9.12. Implement them with the AI plan's packages W6 and W7.

### 7.1 A feature, and deciding it yourself

The AI plan says "a step is a field: `<step>.on`". The screens need one more bit for three steps, because the person can leave cuts, framing and music **to ChrisCut** without giving them up (decision D10; pictures `04-script-talk.png`: "Música: calma, baixa sob a voz" is in "The whole video" while Music is not in the trail).

| Field (new) | Step | Values | Cross kind | From the facts | Product default |
|---|---|---|---|---|---|
| `text.review` | text | yes/no | no | (none: learned from journeys only) | `yes` for `talk` |
| `framing.review` | framing | yes/no | no | (none) | `yes` for `talk` |
| `music.review` | music | yes/no | no | (none) | `yes` for `footage` |

- `<step>.on` keeps the AI plan's meaning and its learning from the facts: **the feature is part of this edit**.
- A step is **shown** in the trail when it applies and `on = yes` and (`review = yes` or the step has no `review` field). `narration` and `captions` have no `review` field: on means shown.
- `on = yes`, `review = no`: the feature is done by ChrisCut with the step's resolved fields; it appears as one line of "The whole video" (12.3) and under "+" as `mode: "auto"`.
- `JourneyPlan.steps[]` gains `shown: boolean`. The build's `steps` (AI plan 9.9) stay `{ id, on, visited }`; `review` travels in `fields`.
- Asking for a step in the request ("quero escolher a música") is `music.review = yes` (and `music.on = yes`); "pode escolher a música você" is `music.review = no`. Add both sentences as examples to the plan's system prompt.
- `routineReady` (AI plan 9.11) counts a changed `review` as a changed step.

### 7.2 Fields of "The whole video"

| Field (new) | Step | Values | Cross kind | From the facts | Product default |
|---|---|---|---|---|---|
| `animations.style` | script | tag: a short label, ≤ 40 characters, written by the model or the person (`cleanLine`) | yes | (none) | none |
| `sounds.on` | script | yes/no (sound effects on animations and cuts) | no | `sounds > 0` when `EditFacts` counts them, else (none) | none |
| `captions.what` | captions | `all` `keywords` | yes | `captions.keywords ? "keywords" : "all"` when the facts know it, else (none) | `all` |
| `framing.transition` | framing | `cut` `smooth` (how the camera changes person with `follow = speaker`) | yes | (none) | `cut` |
| `framing.position` | framing | `center` `left` `right` (where the window sits when no person is found) | yes | (none) | `center` |
| `music.track` | music | ref: `own:<path inside the resources folder>` or `catalog:<id>`; `valid`: the file exists, or the catalog is reachable | yes | `EditReuse.music` | none |
| `music.fadeOut` | music | yes/no | yes | (none) | `yes` |

`PlanField` gains `data?: unknown` for `ref` fields, so that a screen can show the thing and not its key (16.1).

### 7.3 The script the screens draw

`ScriptBeat` and `DirectorScript` (AI plan 9.5) gain the properties the Script and Text screens show. All optional except `type`:

```ts
export interface ScriptBeat {
  id: string; title: string; seconds: number; shows: string; how: string; says?: string; uses: BeatUse[]; source?: string;   // as in the AI plan
  /** What the line is. camera: footage of the material. animation: made by an animation engine. broll: a covering image or video. overlay: a piece on top of a background. moment: one moment inside a single animation. scene: one scene of an animated video. */
  type: "camera" | "animation" | "broll" | "overlay" | "moment" | "scene";
  /** Text written on screen (a caption note, a lower third, a title). ≤ 80. */
  screen?: string;
  /** Sound of this line (an effect, "music rises"). ≤ 60. */
  sound?: string;
  /** For overlay and moment: seconds from the start of the background or of the animation. */
  start?: number;
  /** For overlay: where on the frame. */
  place?: "top" | "center" | "bottom" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "full";
  /** The speech this line keeps, in the file's own time (seconds). Only for camera lines with speech. */
  words?: { asset: string; from: number; to: number };
  /** One sentence: why this line is like this. ≤ 140. Shown when the line is open. */
  why?: string;
  /** What `why` rests on: the dot's colour on the line. */
  basis?: "memory" | "material" | "request";
  /** At most 2 other ideas for this line, as short labels (≤ 40). A click asks for that change (6.5). */
  alt?: string[];
}

export interface DirectorScript {
  title: string; seconds: number; beats: ScriptBeat[];
  /** One sentence that sums up the idea of the video. ≤ 160. */
  idea?: string;
  /** sequence: lines play one after the other. layers: `background` plays whole and the lines are pieces on top. single: one animation; the lines are its moments. */
  layout: "sequence" | "layers" | "single";
  background?: { source?: string; seconds: number; shows: string };
}
```

- **The model needs the words.** `POST /api/journey/plan` adds a block `<speech>` to the user prompt for every selected file that has a transcript: one line per sentence, `[asset id] mm:ss–mm:ss  text`, sentences as `buildScript` splits them, and the block says how much of the recording it holds (`speechRead`, `speechBlock`). **A sample is enough for most requests**: at most 14,000 characters (`SPEECH_MAX`; when longer, every file keeps its first and last 2,000 characters and the middle is sampled evenly, with `…` lines), `<speech coverage="sample">`, with a first line that says so and that the model may answer `wholeSpeech: true` when the request cannot be done well without all of it (the best moments, where something is said): everything is then read and the request made again, once. **A summary reads everything** (`wantsWholeSpeech`: the request's words in the four languages, or `text.level = summary` chosen; the same for a revise, which is how the Text step asks its summary): up to 30,000 characters (`SPEECH_WHOLE_DIRECT`) the whole speech goes in the one request, `coverage="complete"`; longer, it is read **in parts** of 12,000 characters (`SPEECH_PART`), four at the same time (`SPEECH_PARTS_AT_ONCE`), each a small request with the REQUEST and its numbered lines that answers a one-sentence gist and the lines worth keeping with a weight from 1 to 3 (`partSystem`, `partPrompt`); the request that follows gets, under each part's gist, the lines it kept, word for word, within 30,000 characters (`joinParts`: the lightest go first; a part that gave no answer is sampled and says so), `coverage="complete, condensed"`. The Waiting screen's "look" stage moves as the parts come in. Covered in `test/journey-speech.test.ts`. The prompt's script instruction gains: "For a line that keeps speech, give `words` with the file and the range of the sentences you keep, copied from SPEECH. Never invent a time."
- **Validation** (added to AI plan 9.6): `words.asset` is a material file with a transcript, `0 ≤ from < to ≤` its length, else `words` is removed. Each range is then moved to pauses with `snapRangeToPauses` (`src/server/text-ai.ts` uses it for the Summary job) so that no line starts or ends inside a word. `layout` missing → `sequence`. `start` missing on an overlay → the running sum. `type` missing → `camera` when the beat has a `source` of type video, `animation` otherwise. `alt` over 2 → the first 2. `layers` without `background` → `sequence`.
- **`fallbackScript`** (AI plan 9.6) sets `layout: "sequence"`, `type: "camera"`, and for a file with a transcript `words` = its whole length.
- **`syncScriptToText(script, doc, cuts)`** (pure, `src/core/journey-draft.ts`) keeps the script true to the Text step, in code, with no request to the model:
  1. For each `camera` beat with `words`: `kept` = the seconds of its range that are not cut. `kept < 0.4` → the beat goes to `removed`. Else `seconds = round(kept, 1)`; and `says` becomes the kept words' text (≤ 600).
  2. Kept speech of at least 1.5 s that no beat's `words` covers becomes a new `camera` beat (`id` = the next free `bN`, `title` = the first 6 words, `shows` = the file's name, `how` = "", `basis: "material"`, `uses: ["footage"]`), inserted right after the line of the same file whose `words.to` is the nearest before it; when there is none, before the first line of that file; when the file has no line, at the end. The lines that exist are **never** moved here: their order may be the person's (12.4).
  3. Beats without `words` (animations, b-roll, overlays) never change here.
  4. `script.seconds` = the new sum (for `sequence`; its inserts add nothing: `sequenceSeconds`).
  The Text step calls it after every change; the Script step calls it once when it mounts.

### 7.4 What the build's block carries

`journeyPlanBlock` (AI plan 9.9) writes, after `fields:` and before `script`:

```
done in code before your turn (do not redo, do not undo): files placed on the timeline · 19 cuts by the text · caption line breaks · the caption look (subtitles.style)
left to you: text (cuts already applied) · framing: decided by the person · music: yours to choose within the fields · captions: create the items
decisions:
- framing [b1]: follow the person at t=12.4 box=[0.21,0.10,0.48,0.92]
- narration [b2] (tone: calm): "…the exact text…"
- music: own track "Recursos/Música/calm-piano.mp3"   |   catalog track id "incompetech:1234" (download it first)
- captions: all the speech · lines: two · language: en (translate after creating)
order: set by the person by hand. Keep the lines in exactly this order, also where it is not the order of the recording.
```

The `order:` line is written only when the build's body has `ordered: true`. Each script line carries its `type`, `start` (when set), `place`, `screen`, `sound` and `words` (`[asset] from–to`). Texts the page sent are passed through `cleanLine`; `why`, `alt` and `because` are never written (they are for the person, not for the build).

### 7.5 One piece instead of an edit

The Request screen offers no "piece" choice (fewer choices; the owner's first complaint was too many options). The model says it: `Proposal` gains `piece: boolean` ("true when the request is for one animation or overlay to put on what already exists, not for an edit"). It is honoured only when the project has clips; then `plan.scope = "piece"`, the piece lands at `range.start` when a range was sent, else at the body's `at` (the playhead when the journey opened). Without the model, the scope is the one the page sent.

### 7.6 Memories at the render's end

The digest request may return up to 2 memories (AI plan 6.3, 6.4). They are **saved by themselves** when "Learn by itself" is on, as every other memory of the app is, and the render's done state shows each with a three-way choice already set to where it was saved (S11). This replaces the prototype's undecided "Sempre / Neste projeto / Não" buttons; nothing is ever saved while "Learn by itself" is off.

---

## 8. S0. Entry points: the timeline's button, the lane, the toast, a new project

Picture: `00-timeline-entry.png`.

### 8.1 The green button (`web/src/ui/timeline.ts`, `autoEditButton()`)

| State | Looks | Click |
|---|---|---|
| Normal | icon `wand` + label `journey.title` ("Edit with AI" / "Editar com IA"), tooltip `journey.openTip` ("Peça uma edição: o ChrisCut propõe o roteiro e você aprova antes de montar") | `openJourney()` in `web/src/main.ts`: `await store.flush()`, `textMode.close()`, `journeyMode.open()` |
| A draft is kept for this project | the same + a small dot (`.ae-btn.has-draft::after`), tooltip `journey.openTip.draft` ("Continuar a edição que você deixou") | the same |
| A build is running | the icon is the spinner, tooltip `journey.openTip.building` | opens the journey on Building |

The label is final (D15): `journey.title` = "Edit with AI" (en-US), "Editar com IA" (pt-BR), "Editar con IA" (es), "用 AI 剪辑" (zh-CN). The same key heads the journey (6) and names the build's conversation. It keeps `data-act="auto-edit"` (tests and the shortcut list use it). It is enabled even with an empty timeline (the old button was not: the journey accepts "no material at all").

### 8.2 The "Stretches" lane (`web/src/ui/stretches.ts`)

A thin lane (24 px) between the ruler and the first track, drawn only when `GET /api/journey/stretches` has at least one stretch that can be drawn (5.5). The timeline is DOM: position each stretch with the timeline's own `place(el, start, end, this.pps)` helper, in a `div.tl-stretches` that scrolls with the tracks; its head cell (the left column) holds the icon `wand` and `journey.stretches` ("Trechos").

| Control | `data-act` | Shows | Click |
|---|---|---|---|
| A stretch | `stretch` (`data-run`) | `"{n} · {title}"`, ellipsis; tooltip: the title, its length and the date | `journeyMode.open({ stretch: run })` → that stretch's Review |

Recompute places on every `project` event and timeline zoom. A stretch is never draggable and takes no part in selection.

### 8.3 A new project opens in the journey (when asked)

- Desktop: the start page's dialog (`electron/start.html`, `dialog#np`) asks name, folder, format and **Start with**: Edit with AI (the default) or an empty timeline (`data-start`, the last choice kept in `localStorage` `chriscut.lastStart`). `createNamedProject` (`src/electron/main.ts`) loads the editor with `?journey=new` appended to the server URL unless `start` is `"timeline"`.
- `web/src/main.ts`, after the first snapshot arrives: when the query has `journey=new` and the project has no clips, remove the parameter with `history.replaceState` and call `journeyMode.open({ newVideo: true })`.
- In a plain browser there is no project-creation route; an empty project simply shows the timeline with the green button. That is fine: everything that uses `window.chrisDesktop` must also work without it (`CLAUDE.md`).
- With `newVideo`, the journey's name in the header is `journey.title.new` ("New video" / "Novo vídeo").

### 8.4 Back on the timeline after a build

"Open on the timeline" (S10) leaves the journey and shows, on the preview, the toast of `00-timeline-entry.png`: `journey.toast` ("Trecho {n} na timeline · {beats} · {length}"), for 6 s, with the same `.tm-toast` mechanism Text mode uses when it closes. The playhead goes to the stretch's start; its clips are selected.

### 8.5 The Text switch of the top bar

The Timeline | Text switch (`data-act="mode-timeline"`, `data-act="mode-text"`, key `T`) stays. After package J13 "Text" always opens Text mode's **editor** (24.1): it is no longer a second guided path. Opening it while the journey is open leaves the journey with "keep" (6.1); the journey's green button, pressed in Text mode, closes Text mode first (8.1).

---

## 9. S1. Request

**Purpose.** The person says what they want in their own words, or marks it. One column (no side column): the request, what goes in the edit, their past edits, the material. (The pictures `01-*.png` show the first version, with a side column of memories; the screen below replaced it.)

**Layout.** Title `h1` `journey.request.title`, the text box, **What goes in the edit** (9.3b), **Like one of your edits**, **Material** with "Where" (existing project) or "Format" (new video) at the right of its title. Footer: note, "the usual", Propose.

**Nothing moves.** While `ctx.start()` loads, every block shows placeholders of its final size (`.jm-wait`); the chips keep three rows (`min-height`), so a chip that a word adds has its place already; a click or a word changes marks, never the order. The past edits' place is kept only for who had some the last time (`localStorage` `chrisCut.journeyHadEdits`).

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Request box | `request-text` | `textarea` growing to 8 rows, max 2,000; placeholder `journey.request.placeholder`. Focused when the screen opens. | `update`: `request.text`; the chips read it again 300 ms after the typing stops. `Ctrl/Cmd+Enter` = Propose. |
| 2 | My usual | `usual-switch` | A card with a star: in one line, everything the person usually puts in a video of this kind, with **their** values (`usualLine`). On when every usual chip is on. With no habit yet: `journey.chips.usualEmpty`, no switch. | `setUsual`: on turns the usual ones on; off leaves what the text and the other clicks say. |
| 3 | A chip | `chip` (`data-chip`) | Icon (a green check when on), name, value. Off and usual: a small star. From the text: a ring (`.fresh`). Tooltip: in how many of their videos and the last one. | Toggles `request.chips.marks[id].on`. |
| 4 | A chip's value | `chip-value`, `chip-option`, `chip-length` | The ▾, only on a chip that is on and has something to choose: the setting's values, a length typed by hand (`parseLength`), or the file of a logo, picture or video. The star marks the usual one. | `request.chips.marks[id].value`. |
| 5 | Take off the list | `chip-remove` | ✕ on hover, for what was learned and what the text added. | A request: `DELETE /api/learning/asks/:id`; a setting: `POST /api/learning/style/forget`; a toast with Undo. |
| 6 | Other… | `chip-other`, `chip-new` | The dashed chip at the end; a click makes it a field. | `request.chips.added`. |
| 7 | Turn all off / memories | `chips-off`, `memories` | At the right of the title. | `allOff`: a word typed later turns its chip on again. The bookmark opens Settings › Memories. |
| 8 | An edit card | `example` (`data-edit`) | Hidden with no edit. At most 3, the ones of this kind of video first: a frame of the edit (`GET /api/journey/edits/:id/thumb`, an icon when its project is gone), title, date in the app's language · length · format, one icon per thing it had; the summary is the tooltip. | Toggle `request.example`: the chips become what that edit had, with its values. |
| 8a | "Where" | `where` (`data-scope`) | A segmented control: `video` (what is on the timeline), `stretch` (a new one, at the end), `selection` (disabled without one), `marks` ("The marked range", its two times in the tooltip; drawn only when a range is marked with I / O and a clip crosses it, or when this request already works on one). Opened from the timeline with a range marked, `marks` is chosen. Hidden with no clip, so a new project never has it. | `video`: marks the files on the timeline. `stretch`: clears the marks. `selection`: `range` and the files of the selected clips. `marks`: `range`, `rangeFrom: "marks"` and the files of the clips it crosses (`markedStretch`); a kept request follows the marks as they are when it is opened again, until it has a plan; the assistant's messages carry the range as their marks. |
| 8b | A file | `material-toggle` (`data-asset`) | A tile with its picture and name; a check when marked; dashed with a spark when suggested (tooltip). | Toggle the asset id in `request.material`. A suggested file is never marked by itself (D7). |
| 9 | Add files | `material-add` | a dashed tile with a plus; tooltip `journey.request.add` | `pickFiles()` → `api.importPaths(paths)` (desktop path import) or `api.upload(file)` when there is no path (`planDrop` decides, as the library's drop does); the new assets are marked. While a file imports its tile shows the spinner. This changes the library only (rule 3). |
| 10 | Drop zone | `material-drop` | With no file at all (new video): the block is one large dashed zone, `journey.request.drop` ("Solte os arquivos aqui. Para animação ou narração, não precisa de nenhum.") and a button `journey.request.choose` ("Escolher no computador", `data-act="material-add"`). With files: the whole Material block accepts a drop. | As 9, through `readDrop`/`planDrop`. |
| 11 | (rule) Default marks | — | New video: every file given. Existing project, scope `video`: exactly the files a clip uses. Scope `stretch`: none. | — |
| 12 | Format | `format` (`data-aspect`) | Only with `newVideo`. `.seg` with 9:16, 16:9, 1:1, 4:5 (the `FormatMenu` presets); the current one is the project's. | `store.apply(changeFormat(store.project, aspect))` at once (the project is empty: rule 3's exception) and `request.chosen["format.aspect"] = aspect`. |
| 15 | Footer note | — | One muted line, chosen by state: no text, no example and no chip on → `journey.request.note.empty` ("escreva ou marque o que quer"); new video with no file and a request → `journey.request.note.noFiles` ("sem arquivos: o vídeo será feito de animação"); else `journey.request.note.approve` ("você aprova o roteiro antes de qualquer coisa ser feita"). | — |
| 16 | Continue bar | `draft-continue`, `draft-restart` | Only when a kept draft has a plan: above the title, `journey.draft.left` ("Parou no {step} há {time}") with **Continue** (green) and **Start over** (`01d`, panel 6). | Continue: `go(draft.screen)`. Start over: `POST /api/journey/:id/left`, `newDraft` (the request text is kept). |
| 17 | The usual | `usual` | Only when `start.routine[kind]` exists for the kind the material points to (`talk` when a marked file has speech, `animated` with no file, else `footage`): a button left of Propose, icon `history`, `journey.request.usual` ("Do jeito de sempre"), tooltip: the steps it runs, by name (`01d`, panel 1). | The same as Propose (S2), with `usual: true`: here the habits count as asked for (AI plan 9.4). When the plan comes back with `routine: true`, no `ask` and no `cannot`, the page starts the **build** at once (17.1) with every field `kept` and no step visited; the person lands on the Review, where everything can still be changed or undone (D18: it never stops at the Script). A plan that is not `routine` continues as a normal Propose. |
| 18 | Propose | `propose` | Green, `journey.request.propose` ("Propor edição"), icon `sparkle`. Disabled when the text is empty **and** no example is picked **and** no chip is on **and** no file is marked. | `go("waiting")` (S2). |
| 19 | What cannot be done | — | After a plan with `cannot` entries, when the person is back here: one red line per entry under the text box, icon `warning`: `journey.cannot.line` ("{step} não entra: {because}") (`01d`, panel 3). | — |

### 9.3b The chips (`src/core/journey-chips.ts`, pure; `web/src/ui/journey/chips.ts`)

The chips are made from this person's own videos, never a fixed catalog.

- **Two sorts.** A *setting* (`set:…`: summary, length, framing, captions, music, name on screen, narration, voice…) changes the plan's fields. A *request* (`ask:…`: "logo in the corner", "QR code at the end") goes to the assistant as an instruction, with the file it used the last time.
- **Born.** When an edit is exported, its digest (`src/server/edit-digest.ts`) turns what the person asked for, in any conversation of the project (the chat, Edit with AI), into requests: `learning.asks` (`recordAsks`; the same thing asked in other words joins, `sameAsk`; one use per edit; at most 60). A video never exported makes none; with no assistant only the chips that were on when it was built count.
- **Shown** (`startChips`): per kind of video, the usual first, then the most used and the most recent, at most 12. Used in 3 of the last 6 edits of the kind: usual. No history: only the basics.
- **Leave.** Not used in the last 10 edits of the kind: out by itself. Taken off by the person: a tombstone (`forgotten`, `what: "ask"`); it comes back only when asked for in two more videos, or from Settings › Memories.
- **On** (`chipStates`), the first that applies: a click; the words of the request (`readRequest` for settings, `readAsks` for the rest); the picked edit; the usual, which gives way when the request names settings by itself.
- **To the plan** (`chipsRequest`): `chosen` (fields), `asks`, `not` (turned off by hand) and `only` (nothing is added by the editor's own standards). A request's words are resolved by id on the server, never taken from the page. The plan carries `asks` to the summary ("Also") and to `<journey-plan>` ("asked too", "not wanted").

**Suggested files (control 8).** 800 ms after the person stops typing, when the text has at least 12 characters and the project's library has files that are not marked: call the footage search the timeline's search field uses (`web/src/ui/footage-search.ts`; reuse its `api` function) with the request text. The first 3 hits whose file is not marked and whose result is not `weak` get the suggestion look. No model, no index, or an error: no suggestions, silently. Never more than one search in flight (abort the previous).

**States.**

- No assistant signed in (`start.assistant === false`): a line above the footer, icon `warning` (amber): `journey.request.noAssistant` ("Roteiro básico, sem sugestões") with the button `journey.connect` ("Conectar", `data-act="connect"`) → Settings › AI assistants (`01d`, panel 4). Propose still works.
- `GET /api/journey/start` failed: the screen still works with empty lists; `ctx.message(error)`.

**Leaves to.** S2.

---

## 10. S2. Waiting for the plan

Pictures: `02-waiting.png` (the layout), `01d-request-states.png` (panels 2 and 4).

**Purpose.** Show that work is happening and what is being read, for the few seconds the plan takes. It is also where the plan's single question appears.

**What happens, in order** (`web/src/ui/journey/screens/waiting.ts`):

1. `await store.flush()` (the server must hold what the page shows).
2. `POST /api/journey/plan` with `{ request: text (+ "\n" + answered when set), scope, range, at, material, chosen, example, job }` where `job` is a random id made by the page (so that it can cancel: `DELETE /api/text-ai/<job>`, the convention of `src/server/text-ai.ts`).
3. Progress arrives as `text-ai` server events with `kind: "journey-plan"`, this `job`, and a new optional property `stage` (add `stage?: string` to that member of `ServerEvent` in `src/server/types.ts`).
4. The answer is a `JourneyPlan`: `ctx.update((d) => withPlan({ ...d, baseKey: contentKey(store.project) }, plan))`.
5. `plan.ask` set and `draft.request.answered` not set → show the question (below). Else `go` to the first station after `request` (which `withPlan` chose).

**The server's stages** (each becomes one line of a `busyCard`; a stage that does not apply to this request is not listed):

| `stage` | Line (`journey.waiting.<stage>`) | What the server does | Listed when |
|---|---|---|---|
| `listen` | "Ouvir a fala" | For each marked file with speech (the VAD of `src/core/speech.ts`; local, free) and no transcript: transcribe it, with the rule of the assistant's `ensure_transcripts` (`src/server/auto-edit.ts`): the engine of Settings; **never ElevenLabs by itself when Settings say local**; no engine ready → skipped (the Text step will offer the choice, S3). Progress = the transcription jobs'. | some marked file is video or audio |
| `look` | "Ver o material" | Reads what is already known: visual logs (`VisualLogs.logOf`), people from earlier reframe analyses, sizes. Starts nothing. | some file is marked |
| `recall` | "Lembrar das últimas edições" | Builds the context: memories, habits, recent edits, the example (AI plan 9.3). | always |
| `write` | "Escrever o roteiro" | The model's request (AI plan 9.5). Skipped without an assistant. | `start.assistant` |
| `steps` | "Escolher os passos" | `validateProposal`, `resolvePlan`, records the run. Then, without waiting for it: starts the cut analysis (`POST /api/transcripts/:id/analyze`'s code) for each transcribed file when the plan has `text.on = yes` and an assistant is signed in. | always |

| # | Control | `data-act` | Shows | Action |
|---|---|---|---|---|
| 1 | Title | — | `journey.waiting.title` ("Escrevendo o roteiro…"), under it `journey.waiting.sub` ("Em seguida você lê, muda o que quiser e aprova.") | — |
| 2 | Stage lines | — | `busyCard({ stages })`: done = check, running = spinner (+ % for `listen`), waiting = muted | — |
| 3 | Stop | `waiting-stop` | `journey.stop` ("Parar") | `DELETE /api/text-ai/<job>`; `go("request")`. Transcriptions already started go on (they are useful anyway and show as the usual `topJobs` chip). |
| 4 | The question | `ask-option` (`data-i`), `ask-other`, `ask-skip` | In the place of the card (`01d`, panel 2): the `sparkle` icon and `plan.ask.question`; one button per `plan.ask.options` (2 to 4); a text input `journey.ask.other` ("Outra resposta…") with Enter to send; a link `journey.ask.skip` ("Pular"). | An option or the typed text: `request.answered = that text`, then step 2 again, **once** (the server never asks twice, AI plan 9.10). Skip: `request.answered = ""` and go on with the plan already answered (no second request). |

**States.**

- The request fails or times out: nothing is shown as an error. The server already answered the deterministic plan with `model: false` (AI plan 9.5 step 2); the Script step shows the mark "written without the assistant" (S4, control 2).
- The route itself fails (network, 5xx): `go("request")` and `ctx.message(error)`.
- `409 stale` cannot happen here (the plan changes nothing).

**Leaves to.** The first station after Request: Text when shown, else Script.

---

## 11. S3. Text: cuts by the text

Pictures: `03-text.png`; `01d-request-states.png` (panel 5).

**Purpose.** With speech, the first decision is what is said. The person sees the whole speech, with what ChrisCut proposes to cut already struck, and changes it by clicking. This is Text mode's cut mechanism (levels, kinds, pauses, summary) on the draft; nothing is cut in the project yet.

**Shown when** `text.on = yes` and `text.review = yes` (7.1). It applies when a marked file has speech (AI plan 9.1).

**Data in.**

| What | From |
|---|---|
| The text | `doc = buildScript(base, sources, scripts)` where `base = placeMaterial(store.project, draft, sources)`: the material as it will be on the timeline, **before** this step's cuts. For a `stretch` with a range: only the blocks of the clips inside the range. `scripts` = `ctx.scripts()` (transcripts, with the envelope fetched by `withEnvelope` for each file). |
| The proposed cuts | Level `summary`: `summaryCuts(doc, draft.script)` (new, pure, `src/core/journey-draft.ts`): everything outside every beat's `words` is one `ReviewCut` of kind `fora` per run of sentences; plus `reviewCuts(doc, analyses, { level: "tight", pauseMin })` kept only inside the beats' ranges. Other levels: `reviewCuts(doc, analyses, { level, pauseMin })`. `analyses` = the cut analysis of each file (`api.transcript(id)` → `analysis`), an empty `Map` while it is not ready. |
| Level, pause, jump zoom | `value("text.level")`, `value("text.pause")`, `value("text.jumpZoom")` |
| What each sentence becomes | `draft.script.beats[].words` |

A cut is **on** when its kind's switch is on and its id is not in `draft.text.keep`. Hand cuts are `draft.text.cut`.

**Layout.** Main: the idea line; a toolbar that stays on top while the text scrolls (`.jm-tbar`: the counters row, then the kinds row); the text. Side: "Becomes in the script"; the assistant at the bottom (6.5). No preview on this screen.

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Idea line | — | `sparkle` icon + `script.idea`. Hidden when empty. | — |
| 2 | Cut count | — | `tn("journey.text.cuts", n)` ("19 cortes"): the cuts that are on | — |
| 3 | Length | `length-after` | "4:12 → 1:00": the doc's length, and the length minus `reviewSavings(doc, cutsOn)` and the hand cuts. Over the target (5b) by more than half a second: amber (`over`), tooltip `journey.text.overTarget`. The cut count (2) counts each run of hand-cut words as one cut too. | — |
| 4 | Fix a word | `fix-word` | button, icon `pencil`, `journey.text.fix` ("Corrigir palavra"); pressed = fix mode | In fix mode a click on a word opens an inline input on it; Enter stores `[token key, text]` in `draft.text.fixes` (replacing an earlier fix of the same key; an empty text removes the fix); Esc cancels. Fixes change the text and the captions, never the cut (`correctWords`). |
| 5 | Level | `level` | A segmented control (`seg`), À mão · Leve · Padrão · Enxuto · Resumo. Source mark for `text.level`. | Picking one: `setField("text.level", v, "chose")`, `text.keep` resets (the kinds' switches, 6, stay). **To `summary` from another level** needs the model (the script must say which sentences stay): `POST /api/journey/revise` with `{ where: { step: "text" }, text: summaryInstruction(draft) }` (`journey.text.summaryAsk`, in the app's language, because it is written in the conversation as what the person asked: "Make this a summary: … at most n seconds"; `readRequest` reads its level and target in the four languages; never empty: the route refuses an empty text) and the field already set; while it runs the text shows the busy line `journey.text.summarising`; a failure shows `journey.text.summaryFailed`. Without an assistant Resumo is disabled (tooltip `journey.ask.off`). Entering the step with `summary` already set (asked in the request) and a script that keeps no speech asks for the summary once, with the target (AI plan 9.6b); this is read from the plan's script **before** the step's first `syncScriptToText`, which turns all the speech no line covers into lines (and would hide that the summary was never written). When the step opens before the material is transcribed (a new project), the summary is asked once the last transcript arrives (`untranscribed()` empty), not at mount. |
| 5b | Target length | `target` (`data-field="text.target"`) | "Alvo 1:00": `targetSeconds(draft)` = `text.target` (seconds; `0` = free, no target), else the `duration` field's bucket (`≤30` → 30, `31-60` → 60, `61-90` → 90, `91-180` → 180). The summary's n is this target, else the script's length rounded up to 15 (`summaryTarget`). | A popover: presets 0:30, 1:00, 1:30, 3:00 and Livre (`target-preset`, `data-value`), and a field (`target-input`, "1:30", "90" or "1m30"; `target-ok` or Enter). `setField("text.target", String(s), "chose")`. In Resumo, a new target asks the summary again. |
| 5c | Translate | `jm-translate` (`data-field="captions.language"`) | "Traduzir", or "Traduzido: Português" when the captions' language is not the spoken one. Disabled without an assistant unless already translated. | The caption language menu (`openTranslateMenu` of `web/src/ui/caption-lines.ts`): sets `captions.language` (`chose`); the spoken language puts it back to `spoken`. The view becomes side by side (11.4). |
| 6 | A kind | `kind` (`data-kind`) | One chip per kind that has at least one cut at this level, in this order: Pausas (`pausa`), Vícios (`hesitacao`), Sons (`som`), Repetições (`repeticao`), Erros (`erro`), Fora do assunto (`fora`): colour dot (`kindColor` of `web/src/ui/text-steps/cuts.ts`), name, count, a switch. While the analysis of a file is still running, the kinds other than Pausas show a spinner in place of the count. | Switch: the kind's field, `setField("text.cut.<kind>", "yes" \| "no", "chose")` (`CUT_KIND_FIELD`: pauses, fillers, sounds, repeats, mistakes, offtopic; default `yes`, so "não corte as repetições" in the request arrives switched off, with its source mark). Off = every cut of that kind stays in the video (`kindOn`; the old `draft.text.kinds` of a kept draft still wins; a summary's own cuts are never switched off by "offtopic"). A level change keeps these switches. |
| 7 | Shortest pause | `pause` | Inside the Pausas chip: `pauseCombo(value, set)` (`web/src/ui/pause-combo.ts`). Source mark for `text.pause`. | `setField("text.pause", String(v), "chose")`; the cuts are recomputed. |
| 8 | Zoom at the cuts | `jump-zoom` | A switch chip, `journey.text.jumpZoom` ("Zoom nos cortes"), tooltip: "Um leve zoom alterna a cada corte, para o corte não pular." Source mark for `text.jumpZoom`. | `setField("text.jumpZoom", "yes" \| "no", "chose")` (applied at the build by `applyReview`'s `jumpZoom`). |
| 8b | Edit the text | `edit-text` | Button, icon `textTool`, `journey.text.edit` ("Editar o texto"), tooltip `journey.text.editTip`. Disabled without a plan, after a build, or on a stretch. After the editor: a mark `text-edited` ("editado", pencil) beside the length, and a pencil on the trail's Text step (`.jm-st-edited`). | Opens Text mode's editor with this step's cuts as its proposals (11.5). |
| 9 | The text | `sentence`, `cut` | A `ScriptView` (`web/src/ui/script-view.ts`) of `doc`, paragraphs with their start time on the left. Marks: a cut that is on → `struck` in its kind's colour; a pause cut → a small pill with its length ("3 s"); a non-speech sound → dotted, in brackets. Before the first kept word of each beat's `words`: a number chip (the beat's number, coloured by `type`). | Click on a struck run (`cut`): turns that cut off (adds its id to `text.keep`) or on again. Click on a kept sentence (`sentence`): cuts it (adds its token keys to `text.cut`) or, if it was cut by hand, restores it. Then `syncScriptToText` (7.3) updates the script, the side list and the footer's count. |
| 10 | Becomes in the script | `to-beat` (`data-beat`) | Side list `journey.text.becomes` ("VIRA NO ROTEIRO"): one row per beat: number chip, title (ellipsis), seconds. | Click: scroll the text to that beat's first word (`ScriptView.reveal`) and flash it. |
| 11 | Ask | `ask-input` | `askInput({ where: { step: "text" }, placeholder: journey.text.ask })` ("Peça um corte: “tire a parte do gel”") | 6.5. The answer may change fields and the script's `words`; the cuts are recomputed. |

**Footer.** Back: Pedido. Remove: "Sem rever o texto" (`text.review = no`; the cuts stay as proposed). Count. Next: Roteiro.

**States.**

- **A marked file has speech and no transcript** (no engine was ready during S2): the text area shows the existing engine chooser, `chooseEngine(host, engines, { openSettings })` (`01d`, panel 5), with a link `journey.text.skip` ("Seguir sem o texto" = the footer's remove, plus `text.on = no`). Confirming starts `api.transcribe(id, { engine })` for each such file; rows of progress as in Text mode's transcribing screen (`web/src/ui/text-steps/transcribing.ts`: reuse its row markup and `fileState`). When all are done: the page asks the plan again (S2's step 2, inline: the text area shows `journey.text.rewriting` "Escrevendo o roteiro com a fala…"); `withPlan` keeps what the person already chose.
- **No assistant, or the analysis failed:** only pause cuts exist (local, from the transcript's times). The other kinds are not listed. Nothing is shown as an error.
- **The step was opened, changed, and the person goes back to Request and proposes again:** `text.keep`/`text.cut` are kept only for token keys that still exist in the new doc.

**What this step sends to the build.** Nothing by itself: `prebuild` applies the cuts that are on (`applyReview(p, sources, doc, cutsOn, { jumpZoom }, scripts)`), the hand cuts (`deleteTokens`) and the fixes (`correctWords`), with the envelope, so every edge lands in silence.

**Differs from the picture.** The jump-zoom chip (8) is not drawn.

### 11.4 Translation side by side

The captions' language is chosen here, where the person reads the speech, so the translation is checked against what is said before anything is built. The Captions step (S8 · 3) shows and changes the same field.

- **Phrases.** `textPhrases(doc, fixes)` (pure, `src/core/journey-draft.ts`) splits the speech that is not cut into phrases: at a sentence's end (`.?!…;:`), at a pause of `PHRASE_PAUSE` (0.7 s) or more, at a new file, at a comma from 14 words, never past 22 words. A phrase's key is its first word's key.
- **Translating.** The phrases not yet translated (`untranslated`: never translated, or their words changed since, a fix included) go to `POST /api/text-ai/translate` (`{ language, items: [{ text }] }`) in batches of 200; the answers are kept in `draft.text.translation` (`withTranslation`: `{ language, phrases: { [key]: { from, text, fixed? } } }`). A failure shows `journey.text.translateFailed` with a retry (`translate-retry`).
- **The view** (`draft.text.view`, the `text-view` segmented control in the kinds row, only while translated): Original (the ScriptView of 9), Lado a lado (one row per phrase: time, what is said, the translation; the default), Tradução (time and translation only). A click on a word of a phrase cuts the whole phrase (or brings it back); a struck phrase is struck in both columns. A click on a translation (`translation`) opens a text box on it: Enter keeps the person's own translation (`fixTranslation`, `fixed`: never replaced by the machine; dashed underline, tooltip `journey.text.fixedTranslation`), Esc cancels, an empty text gives it back to the machine.
- **At the build** (`building.ts`): `buildTranslation(draft, phrases, cutKeys)` sends `decisions.captions.translation = { language, lines: [{ said, text }] }` (the phrases with at least one word kept, in the order spoken, at most `MAX_TRANSLATED_LINES`), only when it is the captions' language. The `<journey-plan>` block then says `language: pt-BR (use the translation below)` and lists `- "said" → "text"`; the assistant writes the captions from those texts, timed like any caption. Without it, the block says `translate after creating`, as before.

### 11.5 Edit the text: the full Text editor, and back

For what the step's clicks cannot do (strike part of a sentence, move a sentence, correct words and caption breaks in the editor's own way), "Edit the text" (8b) opens Text mode's editor on the journey's material. The prototype frames A (the step's button), B (the editor with the strip) and C (back, edited) were approved by the owner.

- **Going there** (`JourneyMode.editText`, `web/src/ui/journey/journey-mode.ts`). Refused with a toast without a plan, after a build or on a stretch. The page saves the draft, then `POST /api/journey/:id/hold`: the project as it is now becomes the build's checkpoint (`AutoEdit.hold`; a second hold for the same plan keeps the first, one for another plan replaces it), so "Undo all" goes back past what the editor changes. Then one `store.apply` puts the material on the timeline as the step sees it, **without** cuts (`editorBase`: `placeMaterial` + the fixes + the caption breaks); the draft's fixes and breaks are emptied (they are in the project now), the shortest pause goes to Text mode's preference, and the journey closes keeping the draft.
- **The editor** (`textMode.open({ screen: "editor", ai: link })`, an `AiTextLink`). A strip on top (`.tm-ai-strip`, `data-act="ai-strip"`): sparkle, "Edit with AI · <project>", "editing the text of this edit", the length now against the target ("0:18 of 1:00", amber when over), and `ai-back`. The proposals panel holds the journey's cuts (`editorProposals`: the level's cuts with the step's switches, `draftCuts`, plus the words the person had struck by hand, `handRanges`, as `hand:<asset>:<ms>` cuts of kind `fora`); they are made again on the doc after every edit, their on/off kept by id (a summary's ids are by source time, so they survive a split; a pause's is the editor's own). The footer's next button is "Back to Edit with AI" ("applies the n cuts"), the timeline tab and `T` go back the same way.
- **Back** (`finishStep`/`backToJourney` in `web/src/ui/text-mode.ts`): what is struck is applied (one undo, the editor's `applySugs`, with the step's jump zoom), Text mode closes, and the journey opens on its Text step with `afterTextEditor(draft, doc, contentKey(project))` (`src/core/journey-draft.ts`): the level is "By hand" (`chose`), no cut, keep, kind switch or fix of its own, `text.edited = true`, the base is the project now, the camera lines follow the text's new order (`ordered` when that moved them), and `syncScriptToText` drops the lines whose speech is gone. The step shows the speech as it is now (what was cut is not drawn struck: it is gone), the `text-edited` mark and the trail's pencil.
- **The build** sends `textEdited: true`; the `<journey-plan>` block then says the speech was edited by hand in the Text editor and must not be cut or moved again.

---

## 12. S4. Script

Pictures: `04-script-talk.png` (a sequence led by speech), `04b-script-layers.png` (a background clip with pieces on top), `04c-script-piece.png` (one animation), `04d-script-animated.png` (scenes with narration), `09-step-left-out.png` (the quiet ways to add a step).

**Purpose.** The concrete idea of the video, line by line, before anything is made: what is seen, what is heard, what is written on screen, for how long. The person changes any line by asking, takes lines out, and sets the options that hold for the whole video. Always shown.

**Data in.** `draft.script` (the working copy of `plan.script`, 7.3), `draft.removedBeats`, the plan's fields, `start.material` for thumbnails. On mount: `syncScriptToText` once (the Text step may not have been opened).

### 12.1 The columns follow the layout

| `script.layout` | Kind it serves | Column titles (`journey.script.col.*`) | The add button |
|---|---|---|---|
| `sequence`, lines of type `camera`/`animation`/`broll` | talk | Plano · O que se vê · O que se ouve · Na tela | "+ Plano" |
| `layers` | footage with pieces on top | Quando · Por cima do vídeo · Onde na tela · Som; first a fixed row "Ao fundo" (`script.background`: thumbnail, `shows`, its length) | "+ Inserção" |
| `single` | one animation (scope `piece`) | Tempo · O que acontece · Texto na tela · Som | "+ Momento" |
| `sequence`, lines of type `scene` | animated | Cena · O que se vê · O que se ouve · Na tela | "+ Cena" |

| Cell | Content |
|---|---|
| First (Plano / Quando / Tempo / Cena) | the grip that drags the line (12.4), at the row's left edge; thumbnail (the source file's `/api/footage/thumb/:id?t=<words.from or 10 % in>`; with no source, an icon tile by type); the line's number; the `basis` dot (purple = memory, blue = material, green = request; none without `basis`); its start (`beatStarts`); its length ("4 s") |
| Second | the type tag (`journey.script.type.<type>`: Câmera, Animação, Imagem de apoio, Inserção, Momento, Cena; icon `video`/`motion`/`image`/`layers`), `title` in bold, `how` under it (muted) |
| Third | `sequence`: `says` in quotes and, under it, where the speech comes from: `journey.script.fromSpeech` ("fala da entrevista") or, when the line's `words` come earlier in the file than the previous line's, `journey.script.moved` ("fala trazida de {time}"); a narration line: `journey.script.narration` ("narração"). `layers`: `place` as a label (`journey.place.<place>`). `single`: `screen`. |
| Fourth | `sequence`: `screen` (amber). `layers`/`single`: `sound`. |
| Last | ✕ `beat-remove` |

### 12.2 Controls

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Title | — | `script.title` · the length (`fmtClock(script.seconds)`) · the frame's aspect ("Reels · 1:00 · 9:16") and under it `script.idea` | — |
| 2 | Written without the assistant | `script-retry` | Only when `plan.model === false`: a dashed pill `journey.script.noModel` ("escrito sem o assistente") and, when an assistant is signed in, a link with the icon `refresh`, `journey.retry` ("Tentar de novo") (`01d`, panel 4) | Retry: S2 again with the same request. |
| 3 | What cannot be done | — | One line per `plan.cannot`, as S1 control 19 | — |
| 4 | Put back | `beats-restore` | Only when `removedBeats` is not empty: `tn("journey.script.removed", n)` ("2 tirados") and `journey.script.restore` ("↶ devolver") | Opens a menu with each removed line's title; a click calls `restoreBeat(d, id)` (4.2): the line goes back under the line it was under when removed, else to the end. |
| 5 | Add a line | `beat-add` | The button of 12.1 | Appends a line of the layout's default type with `title` = `journey.script.newLine`, `seconds: 3`, opens it (7) and focuses its ask input with the placeholder `journey.script.describe` ("Descreva este plano…"). Sending asks for the change with `where: { beat }`. Without an assistant the line's title, `how` and `screen` are edited in place (plain inputs) and its length with a small stepper. |
| 6 | The band | `band` (`data-beat`) | One segment per line, width ∝ `seconds`, coloured by type (blue camera, purple animation and scene, teal b-roll, orange overlay); the open line's segment is outlined. For `layers`: one full-width background bar and the pieces as short bars at their `start`. Always in the order of the list: it repaints after a drag (12.4). | Click: opens that line (7) and scrolls to it. |
| 7 | A line | `beat` (`data-beat`) | The row of 12.1. | Click: opens it (one open at a time); the side sketch shows it. |
| 8 | Why | — | In the open line: the `basis` dot and `why`. Hidden without `why`. | — |
| 9 | Another idea | `beat-alt` (`data-i`) | One button per `alt` label, icon `refresh` (two arrows) | `POST /api/journey/revise` `{ where: { beat }, text: <the label> }` (6.5). |
| 10 | Ask here | `ask-input` | `askInput({ where: { beat }, placeholder: journey.script.askHere })` ("Peça uma mudança aqui…") | 6.5. |
| 11 | Remove | `beat-remove` | ✕, tooltip `journey.script.remove` ("Tirar do roteiro") | `removeBeat(d, id)` (4.2): moves the line to `removedBeats` and remembers the line above it. A `camera` line with `words`: its speech becomes a cut (`text.cut` gains its token keys), so Text and Script stay true to each other; putting it back removes those keys. |
| 12b | Empty columns | — | "What is heard" and "On screen" are drawn only when at least one line has something there; a camera line with no words, next to lines that have, says "the recording's own sound". Each line's picture is taken at its own moment (`beatMoment`): lines with no `words` share their file evenly. | — |
| 12 | The sketch | — | Side column, top: `journey.script.sketch` ("PLANO {n} · {start}") and a box in the frame's aspect: the line's thumbnail (covering), or a flat colour by type, with `screen` drawn in the middle. A sketch, labelled as one (`journey.script.sketchTag` "esboço" as the tooltip of a corner mark). Plain DOM, not the preview. | — |
| 13 | The whole video | `whole` (`data-field`) | Side card `journey.script.whole` ("O vídeo todo") with a legend of the dots in its header (memória · material). One row per entry of 12.3: icon, the label in small caps, the value, the source mark (6.6), a chevron. | Click: a menu of that row's values (12.3). Picking one: `setField(…, "chose")`. |
| 14 | Add to the whole video | `whole-add` (`data-field` or `data-step`) | Under the rows, dashed chips with a plus: one per step of `leftOut(draft)` that is applicable, and one per row of 12.3 that has no value | A step: exactly "+" (6.3). A field: sets it to `yes`. |
| 15 | Ask about the script | `ask-input` | `askInput({ where: {}, placeholder: journey.script.ask })` ("Peça uma mudança no roteiro…"), pinned to the bottom of the side column | 6.5. |
| 16 | Drag a line | `beat-drag` (`data-beat`) | The grip of each row (12.4): icon `grip` (the six dots of `web/src/ui/icons.ts`), tooltip `journey.script.drag` ("Arraste para mudar a ordem · Alt+↑ Alt+↓") | 12.4: `moveBeat(d, id, to)`. |

### 12.3 The rows of "The whole video"

Each row is one field. A row is listed when its "listed when" holds.

| Row label (`journey.whole.<id>`) | Field | Listed when | Menu |
|---|---|---|---|
| Cortes | `text.level` | `text.on = yes` and `text.review = no` | Resumo · Enxuto · Padrão · Leve · *Sem cortar pelo texto* (`text.on = no`) · *Rever eu mesmo* (`text.review = yes`, then `go("text")`) |
| Enquadramento | `framing.follow` | `framing.on = yes` and `framing.review = no` | Quem fala · Uma pessoa · *Sem enquadrar* (`framing.on = no`) · *Conferir eu mesmo* (`framing.review = yes`) |
| Música | `music.mood` | `music.on = yes` and `music.review = no`; value shown as "{mood}, {level}" + ", baixa sob a voz" when `music.duck = yes` | Calma · Animada · *Sem música* (`music.on = no`) · *Escolher eu mesmo* (`music.review = yes`) |
| Animações | `animations.on` (value shown: `animations.style` when set) | the field has a value | Com animações · Sem animações. The style changes through the ask input ("ilustração plana, cores da clínica"). |
| Tarjas com nomes | `animations.lowerThird` | has a value | Sim · Não |
| Imagens de apoio | `broll.on` | has a value | Sim · Não |
| Voz | `voice.improve` (value shown: "tirar o ruído" / "como está") | has a value | Tirar o ruído · Como está |
| Sons | `sounds.on` | has a value | Com efeitos · Sem efeitos |
| Ritmo | `cuts.pace` | has a value and kind is not `talk` | Calmo · Médio · Rápido |
| Tamanho | `duration` | has a value | the buckets as "até 30 s", "até 60 s", "até 90 s", "até 3 min", "mais de 3 min" |

A change of `duration`, `cuts.pace`, `animations.on`, `broll.on` or `animations.lowerThird` makes the script out of date: after `setField`, the page calls `POST /api/journey/revise` with `{ where: {}, text: "" }` (the fields already carry the change) when an assistant is available; the changed lines flash (6.5). Without one, the script stays and the build follows the fields.

**Footer.** Back: the station before (Texto, or Pedido). No remove (the script always exists). Count. Next: the next station, or the build button.

**States.**

- A revise is running: the list is dimmed to 60 %, not blocked for reading; clicks on lines wait and the grips are disabled.
- `script.beats` is empty after the person removed everything: the list shows one line, `journey.script.empty` ("O roteiro ficou vazio."), with the "put back" control; Next is disabled.

**Not in this delivery.** Editing `seconds` by hand when an assistant is available (ask for it: "deixe o plano 2 mais curto").

**Differs from the picture.** The grip (16) is not drawn in the pictures.

### 12.4 Changing the order of the lines by dragging (D16)

The person takes a line by its grip and drops it in another place. The same change can also be asked with words ("troque o plano 2 com o 3": 6.5); both end in the same draft.

**The grip.** `button.jm-grip[data-act="beat-drag"][data-beat="<id>"]`, first thing in the row, 20 px wide, the icon `grip`. Muted until the row is hovered or focused; always visible on a touch screen (`@media (hover: none)`). `aria-label` = its tooltip. The fixed "Ao fundo" row of a `layers` script has no grip.

**The gesture** (`web/src/ui/journey/reorder.ts`). Use pointer events, as the app's other draggable things do (`setPointerCapture`, see `web/src/ui/text-timeline.ts`); do **not** use HTML5 drag and drop (`draggable`, `dragstart`): it cannot be driven reliably in the tests and shows the browser's ghost image.

```ts
/** Makes the rows of `list` draggable by their grips. Returns the function that removes the listeners. */
export function reorderRows(list: HTMLElement, o: {
  row: string;                               // selector of a row, e.g. "[data-act=beat]"
  grip: string;                              // selector of the grip inside a row
  scroller: HTMLElement;                     // the element that scrolls (.jm-main)
  enabled(): boolean;
  drop(id: string, to: number): void;        // id = the row's data-beat; to = its new 0-based position
}): () => void
```

1. `pointerdown` on a grip (primary button only), when `enabled()`: capture the pointer, remember the row and the pointer's `clientY`. Nothing moves yet (a plain click on the grip does nothing).
2. After 4 px of vertical movement the drag starts: the row gets the class `jm-dragging` (lifted: a shadow, 90 % opacity, `pointer-events: none`) and follows the pointer with `transform: translateY(…)`; the other rows slide by the dragged row's height with a 120 ms transform to open the gap; an insertion line `div.jm-drop` (2 px, the journey's green) marks where it will land. The position is the count of rows whose vertical middle is above the pointer. An open line is closed while it is dragged and opened again where it lands.
3. While the pointer is within 40 px of the top or bottom edge of `scroller`, scroll it by 12 px per animation frame.
4. `pointerup`: remove the classes and transforms, then `drop(id, to)` **once**. `Esc` (a `keydown` listener only while dragging) or `pointercancel`: put everything back, no `drop`.
5. The Script screen passes `drop: (id, to) => ctx.update((d) => moveBeat(d, id, to))`: one history entry, so `Ctrl/Cmd+Z` undoes the move (6.7). After the repaint the moved row gets `jm-changed` for 2.5 s (6.5) and keeps the focus.

**The keyboard.** With a row focused (rows are focusable: `tabindex="0"`) or open: `Alt+ArrowUp` / `Alt+ArrowDown` call `moveBeat` one place up or down. Add both to the "?" panel's list (`web/src/ui/shortcuts.ts`) and to the journey's key dispatch (`web/src/main.ts`): the two stay the same (`CLAUDE.md`). The tests move lines with these keys and with one real pointer drag.

**What a move means** (`moveBeat(d, id, to)`, pure, 4.2), by the script's layout:

| `script.layout` | What changes |
|---|---|
| `sequence` (shots, or scenes) | The line moves in `script.beats`. Every start is the running sum again (`beatStarts`); `script.seconds` does not change. Then `request.material` is put in the order of the lines: each file at the place of its first `camera` line (`words.asset`, else `source`), the files no line uses after them in the order they had. |
| `layers` (pieces on top of a background) | The pieces **trade times**: the sorted list of their `start` values stays as it is and the lines take those values in the new order (a piece dropped above another now enters first, at the time the other had). `script.beats` stays sorted by `start`. |
| `single` (the moments of one animation) | The line moves and every `start` is the running sum again, from the first moment's old `start` (moments follow each other with no gap). |

In every layout: `d.ordered = true`; ids never change; the numbers on screen are positions (1 to n), so they renumber, here, on the band (6), in the Text step's chips (S3, control 9), in "Becomes in the script" (S3, control 10) and in the Review (S10, control 2). A `camera` line whose speech now comes from earlier in the file than the line above it shows "fala trazida de {time}" by itself (12.1, third cell): nothing else is needed.

**Who makes it true on the timeline.** 5.4's table: the order of the **files** is applied by code (`placeMaterial` follows `request.material`); the order of **shots** inside and across files is the assistant's work at the build, told by the block's `order:` line (7.4), and checked afterwards (`orderCheck`, S10). The preview of the steps before the build (`draftProject`) shows the cuts and the files' order, not the reordered shots; the Script's own start times and band are the truth of the order until the build.

**When the grips are disabled** (`disabled`, the row cannot be taken, `Alt+arrows` do nothing):

| When | Tooltip |
|---|---|
| A revise is running, or a build | none (the list is dimmed) |
| The script has one line | none |
| `canReorder(draft, store.project, start.assistant)` is false: no assistant is signed in and code alone cannot apply the order (4.2) | `journey.script.dragOff` ("Conecte um assistente para mudar a ordem aqui."); a click opens Settings › AI assistants |

**After a revise.** The request carries the working copy and `ordered` (5.2, 6.5); the answer's lines are taken in the order they come. `syncScriptToText` never moves a line (7.3).

---

## 13. S5. Framing

Picture: `05-framing.png`.

**Purpose.** When the footage and the frame have different shapes, show each shot as recorded, who is in it, and what part of it will be seen; the person fixes the shots where ChrisCut is not sure. It is the app's Auto reframe ("Who speaks", tight/medium/wide, smoothness), decided before the build.

**Shown when** `framing.on = yes` and `framing.review = yes`. It applies when a marked video's shape differs from the frame's by more than 2 %, the kind is not `animated` and the scope is not `piece` (AI plan 9.1).

**Data in.**

| What | From |
|---|---|
| The shots | The `camera` lines of `draft.script` whose `source` is a video that needs framing, in order. At most 12 cards; more: the rest behind `journey.framing.all` ("ver todos os {n}"). |
| A shot's picture | `GET /api/reframe/asset/:assetId/frame?t=` (new, 5.3 addition below) at `beatMoment(script, beat, duration)`: `words.from + 1`, or, without `words`, the line's own share of the file (four lines of one file show four different moments) |
| The people in it | `POST /api/reframe/asset/:assetId/detect` `{ t }` → `{ width, height, people: [{ box, score }] }`. One request per shot, at most 3 at a time; results kept in memory for the journey's life. |
| Follow, framing, smoothness, transition, position | `value("framing.follow")`, `value("framing.framing")`, `value("framing.smoothness")`, `value("framing.transition")`, `value("framing.position")` |
| What the person fixed | `draft.framing.shots[beatId]` |

Two routes by asset are needed because before the build the material of a new stretch has no clip: `GET /api/reframe/asset/:assetId/frame?t=` and `POST /api/reframe/asset/:assetId/detect`. The clip routes of `src/server/reframe.ts` already turn a clip into its file and a source time; move that part into shared functions and add the two routes with the same answers and the same `409 { code: "model-missing" }`.

Two of this screen's fields are additions to the registry (7.2): `framing.transition` and `framing.position`.

**A shot needs checking** when it shows 2 or more people and the person has not confirmed it: with `follow = speaker` ChrisCut will pick the speaker by analysis during the build, which can be wrong; with `follow = person` the default is the largest box. One person, or none: nothing to check.

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Title and badge | — | `journey.framing.title` ("Quem a câmera segue?"), or `journey.framing.titleOne` when every shot shows one person (then there is nobody to choose: Follow and the numbered boxes are not drawn) and a badge: `tn("journey.framing.toCheck", n)` ("2 para conferir", amber) or `journey.framing.allChecked` ("tudo conferido", green check) | — |
| 2 | Follow | `follow` | `.seg`: Quem fala (`speaker`) · Uma pessoa (`person`). Source mark for `framing.follow`. | `setField("framing.follow", v, "chose")`. |
| 3 | A shot card | `shot` (`data-beat`) | The line's number and title; the frame as recorded; on it, one numbered `button.rf-box` per person (the markup of `web/src/ui/reframe-dialog.ts`), and the crop window: a bright rectangle of the frame's shape with the outside dimmed. The window comes from the chosen box and `framing.framing` through the same geometry the reframe uses for one frame (`src/core/reframe-math.ts`; if it exports no function for one box, add `cropFor(box, framing, source, frame)` there and use it in `reframe.ts` too, so the picture cannot disagree with the result). A shot that needs checking has the "?" mark (`span.jm-src-guess`) on its corner. | — |
| 4 | A person | `shot-person` (`data-beat`, `data-i`) | the box | Click: `framing.shots[beat] = { target: { t, box }, checked: true }`; the window moves; the "?" goes. With `follow = speaker`, a pick fixes this shot to that person (the block says so, 7.4). |
| 5 | Shot is right | `shot-ok` (`data-beat`) | On a card that needs checking: a small check button, tooltip `journey.framing.ok` ("Está certo") | `framing.shots[beat].checked = true` with no `target` (ChrisCut's choice stands). |
| 6 | How it looks | — | Side column: the selected shot cropped to the window, in the frame's aspect, large (the same picture with CSS, `src/core/crop-css.ts`). Title `journey.framing.result` ("Como fica"). | Clicking a card selects it and opens the adjuster (12). |
| 7 | Framing | `framing` | `.seg`: Fechado (`tight`) · Médio (`medium`) · Aberto (`wide`). Source mark. | `setField("framing.framing", …)`; under the title `journey.framing.everyShot` ("Todos os planos"), these controls (7, 8, 10) count for every shot: a shot's own value of the same control gives way, and every window is recomputed. |
| 8 | Smoothness | `smoothness` | `.seg`: Gruda (`low`) · Suave (`mid`) · Parada (`high`). Source mark. Tooltips say what each does. | `setField("framing.smoothness", …)`. |
| 9 | Change of person | `transition` | Only with `follow = speaker`: `.seg` Corte (`cut`) · Suave (`smooth`). Source mark. | `setField("framing.transition", …)`. |
| 10 | Position | `position` | Only when **no** shot has a person: `.seg` Centro · Esquerda · Direita, in the place of 2 | `setField("framing.position", …)`; the windows move. |
| 12 | Adjust a shot | `shot-adjust` (`data-beat`), or the card | The dialog `web/src/ui/journey/framing-dialog.ts` (`dialog.jm-frame-dlg`), as Auto reframe's: the frame as recorded with the window on it, dragged by its grip (`frame-grip`, arrow keys too), the result beside it, `frame-person` when there are several, Center, Framing, Camera, back to the usual (`frame-reset`). | **Apply** (`frame-apply`) changes only this shot: `framing.shots[beat]` with `offset` / `center` and its own `framing`, `smoothness`, `position` where they differ from the step's. **Apply to every shot** (`frame-apply-all`) writes the step's fields, takes every shot's own away and copies the offset and centring. One undo. |
| 11 | Ask | `ask-input` | `askInput({ where: { step: "framing" }, placeholder: journey.framing.ask })` ("Peça: “no plano 3, siga a paciente”") | 6.5. |

**Footer.** Remove: "Sem conferir o enquadramento" (`framing.review = no`). Next is never blocked by unchecked shots: the badge is information.

**States.**

- **The person-detection model is not installed** (`409 model-missing`): the cards show the frames without boxes; above them one line with `reframeModelPanel` (`web/src/ui/reframe-model-panel.ts`: the download line of Settings, as it is); once installed the detection runs. The controls 7 to 10 work meanwhile.
- A frame fails to load: the card shows the icon `warning` with the error as its tooltip; the other cards go on.

**What this step sends to the build.** The fields, and `decisions.framing` = one entry per shot with a `target`, an `offset`, `center` or its own `framing` / `smoothness` / `position` (the block prints them; the assistant passes them to `auto_reframe`). The assistant runs `auto_reframe` on each clip (5.4).

---

## 14. S6. Narration

Pictures: `06-narration-paid.png`, `06b-narration-free.png`.

**Purpose.** The narration's text is the script's; here the person reads it as it will be said, sees whether each line fits its time, and chooses the voice by listening. **Nothing is generated on this screen**: speech is generated once, in the build, because it spends the person's ElevenLabs credits.

**Shown when** `narration.on = yes`.

**Data in.**

| What | From |
|---|---|
| The lines | The script's lines that are narrated: `uses` has `narration` and `says` is set. Text = `draft.narration.lines[id]?.text ?? beat.says`. |
| Does a line fit | `speechSeconds(text, speed)` (`src/server/tts.ts`; move it to `src/core/tts-estimate.ts`, pure, so the page can call it too) against `beat.seconds` |
| Voices, plan, credits | `GET /api/tts/voices` → `TtsVoiceList` (5.3) |
| What it will cost | `POST /api/tts/estimate` with the whole text, the model and the speed (debounced 500 ms) |
| Voice, reading, speed | `value("narration.voice")`, `value("narration.model")`, `value("narration.speed")` |

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Title | — | `journey.narration.title` ("O texto da narração") and the total: `tn` lines · the spoken length | — |
| 2 | A line | `line` (`data-beat`) | number, start, the tone chip (3), the text, the fit (4), a pencil | Click on the text or the pencil: the text becomes a `textarea` (max 600); blur or `Ctrl/Cmd+Enter` stores `narration.lines[id].text`; Esc cancels. |
| 3 | Tone | `tone` (`data-beat`) | a small chip: `journey.tone.<tone>` (neutral, calm, lively, serious, warm) or `journey.tone.none` ("tom") dimmed | Menu of the tones + none → `narration.lines[id].tone`. Only the expressive reading uses it (tooltip says so when `narration.model = fast`). |
| 4 | Fit | `fit` (`data-beat`) | "≈ 5 s de 6 s". Amber when the speech is longer than the line; the tooltip `journey.narration.tooLong` ("Não cabe: encurte o texto ou aumente o plano") | When amber, a click sets the line's `seconds` in the script to the speech's length rounded up to 0.5 (the script's total changes). |
| 2b | Narrate a shot | `narrate-add` (`data-beat`), `narrate-text`, `narrate-save`; `line-remove` on a line | Under the lines, `journey.narration.add`: the shots with no narration, so a step added by "+" on an edit that did not foresee it is never empty. | Opens a text box in the row; saving gives the line `uses: narration` and `says`. Removing a line takes both away. |
| 2c | Write it for me | `narration-write` | a button, with an assistant only | A revise (6.5) that asks for the text of every shot. |
| 5 | Ask | `ask-input` | `askInput({ where: { step: "narration" }, placeholder: journey.narration.ask })` ("Peça: “mais curto e direto”") | 6.5 (the answer changes `says` of the lines; texts the person edited by hand are replaced only for lines the answer touched). |
| 6 | Plan and credits | — | Side column `journey.narration.voice` ("Voz"): a badge `journey.narration.plan.paid` / `.free` (from `account.plan`; `unknown` shows none); a meter of `account.used` / `account.limit` with a second, lighter segment for this narration's `credits`; the tooltip gives the numbers. Hidden when the account's numbers are `null`. | — |
| 7 | Voice filter | `voice-filter` | Chips: Todas + one per distinct `use` of the voices (add `use?: string` to `TtsVoice`, read from the voice's `labels.use_case`); at most 4, the most frequent. Without any `use`: Todas · Femininas · Masculinas (`gender`). | Filters the list. Page state only. |
| 8 | A voice | `voice` (`data-voice`) | Groups in this order, each with its title: Recomendadas (`recommended`), Suas vozes (`category: "own"`), Prontas (`premade`), Biblioteca (`library`). Row: a play button, the name, "{gender} · {accent}", and a button **Choose** (`voice-choose`) that reads **Chosen** on the chosen one, whose name is also at the top of the column (`voice-now`): listening and choosing are two buttons. `usable: false` (a Library voice on the free plan): a lock and the tooltip `journey.narration.paidOnly` ("Só no plano pago da ElevenLabs"); the row cannot be chosen. The chosen row carries the source mark for `narration.voice`. | Choose: `setField("narration.voice", id, "chose")`. |
| 9 | Listen | `voice-play` (`data-voice`) | play / pause | `player.toggle("tts:" + id, "/api/tts/sample/" + id, name)`. The sample is ElevenLabs' own preview: free, also for locked voices. `hasSample: false`: the button is disabled. |
| 10 | Reading | `model` | `.seg`: Expressiva (`expressive`) · Rápida (`fast`); tooltips: "Lê as marcas de tom" / "Gasta metade dos créditos". Source mark. | `setField("narration.model", …)`. |
| 11 | Speed | `speed` | `.seg`: 0,9× · 1× · 1,1×. Source mark. Another value coming from the plan (say 0.95) shows as a fourth, selected option. | `setField("narration.speed", "0.90" \| "1.00" \| "1.10", "chose")`. |

**Footer.** Remove: "Sem narração" (`narration.on = no`; the script's narrated lines lose `narration` from `uses`, their `says` stays). Next is **disabled** when there is no key or no usable voice is chosen, with the reason as its tooltip.

**States.**

- **No ElevenLabs key** (`hasKey: false`): the side column is one block: `journey.narration.noKey` ("Sem chave da ElevenLabs") and the button `journey.narration.addKey` ("Colocar a chave", `data-act="add-key"`) → `ctx.openSettings("transcricao")`; when Settings close, the voices are fetched again. The text side works meanwhile.
- The voice list fails: the block shows the error and `journey.retry`.
- The chosen voice is gone or not usable any more: the server's `valid` already skipped it when resolving (AI plan 9.2); the next source's voice is shown.
- Credits are not enough for this narration (`credits > limit - used`): the meter's new segment is red and the tooltip says so; Next stays enabled (the build will report it; the person may have another key in rotation).

**What this step sends to the build.** The fields, and `decisions.narration` = every narrated line with its final text and tone.

---

## 15. S7. Music

Picture: `07-music.png`.

**Purpose.** Choose the track by listening, and how it sits under the voice. First the person's own music, then the free catalog in the chosen mood.

**Shown when** `music.on = yes` and `music.review = yes`.

Two of this screen's fields are additions to the registry (7.2): `music.track` and `music.fadeOut`. The `PlanField.data` of `music.track` carries `{ from, id, title, seconds, bpm?, credit? }` (16.1 says what `data` is).

**Data in.**

| What | From |
|---|---|
| The person's music | `api.recursos()` → the category `musicas` (`RecursoItem`: `path`, `name`, `duration`, `credit`, `license`) |
| The catalog | `GET /api/catalog/search?provider=incompetech&mood=<mood>&q=<search>&commercial=1` → `CatalogTrack[]` (first page; a "more" row loads the next) |
| Listening | `api.recursoUrl(path)`, `api.catalogPreviewUrl(id)` |
| Beats of the chosen track | `GET /api/beats/:assetId` (an own track already in the project) or `GET /api/catalog/beats?id=`; an own track not yet in the project: imported to the library first with `api.recursosImport(path)` (library only) |
| The edit under it | `draft.script` (the lines and which have speech or narration) |
| The fields | `music.mood`, `music.source`, `music.track`, `music.level`, `music.duck`, `music.beatCuts`, `music.fadeOut` |

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Title | — | `journey.music.title` ("Qual música?") | — |
| 2 | Search | `music-search` | input with the icon `search` | Filters the own list by name and asks the catalog again (debounced 400 ms). |
| 3 | Where from | `mood` | `.seg`, four tabs: Seus recursos (`own`) · Calma (`calm`) · Animada (`upbeat`) · Sem música (`none`). Source mark for `music.mood`. One list is on screen, the marked tab's. | Seus recursos: the own list (page state only). A mood: `setField("music.mood", …)` and the catalog is asked again. Sem música: `setField("music.on", "no", "chose")`: the lists dim and Next goes on; the step leaves the trail when the person moves on (it comes back by "+"). |
| 4 | A track | `track` (`data-from`, `data-id`) | Two blocks with a line between them: on top "Music of the video" (`journey.music.current`), the strip with the track in use whatever the tab (`.jm-picked`: `picked-play`, `track-unpick`), which says "No music selected" (dashed) while there is none; under it "Options" (`journey.music.options`), the tabs, the search and the list. Row (no button of its own: the whole row picks it): play, the title, "{length} · {bpm} bpm · {genre}", and marks: the source mark when it is the plan's `music.track`; the icon `refresh` with tooltip `journey.music.repeats` when it is shorter than the script; `journey.music.noBeat` ("sem batida") once its beats were measured and none is firm; the licence as a small tag ("CC BY") with the credit as its tooltip; a red tag when `commercial` is false. The chosen row is outlined. | Click on the row: `setField("music.track", …, "chose")`, `draft.music.track` = its details, `music.source` follows. Then its beats are fetched. |
| 5 | Listen | `track-play` | play / pause | `player.toggle(key, url, title)`. |
| 6 | In the edit | — | A strip under the lists, `journey.music.inEdit` ("Na edição"), three bands over the script's length: the voice (blocks where a line has `says`), the music (a band whose height is the level; it dips over the voice when `music.duck = yes`, with the curve of `src/core/ducking.ts`; it fades at the end when `music.fadeOut = yes`), and the cuts (a tick at each line's start; with beats known, the beats as lighter ticks). Drawn in SVG from the draft; no audio analysis. | — |
| 7 | Level | `level` | Side card `journey.music.mix` ("Mixagem"): `.seg` Baixa · Média · Alta. Source mark. | `setField("music.level", "low" \| "medium" \| "high", …)`. |
| 8 | Lower under the voice | `duck` | a switch. Source mark. Hidden when the script has no speech and no narration. | `setField("music.duck", …)`. |
| 9 | Cuts on the beat | `beat-cuts` | a switch. Disabled, with the reason as its tooltip, when the script has speech or narration (`journey.music.beatCuts.voice`: "Com fala, os cortes seguem as frases") or the chosen track has no firm beat (`journey.music.beatCuts.none`). | `setField("music.beatCuts", …)`. |
| 10 | Fade at the end | `fade-out` | a switch | `setField("music.fadeOut", …)`. |
| 11 | Hear it in the edit | `audition` | a button, `journey.music.audition` ("Ouvir na edição"); disabled before the build exists for a new stretch with nothing to play | Plays the draft preview from the start (`ctx.playback`) with the chosen track playing through `player` at the level's volume, both stopped together. An approximation (no ducking): the tooltip says so. |
| 12 | Ask | `ask-input` | `askInput({ where: { step: "music" }, placeholder: journey.music.ask })` | 6.5. |

**Footer.** Remove: "Sem escolher a música" (`music.review = no`: ChrisCut picks within the mood and the mix as they are).

**States.** The catalog cannot be reached: its group shows one line with the error and `journey.retry`; the own list works. No own music: its tab is not drawn. No track chosen when the person presses Next: allowed; the build chooses within the mood (the same as `review = no` for the track only).

**What this step sends to the build.** The fields and `decisions.music` (the chosen track). The assistant imports or downloads it, places it, sets the level, `audio.duck` and the fade (5.4).

---

## 16. S8. Captions

Pictures: `08-captions-look.png`, `08b-captions-lines.png`.

**Purpose.** How the captions look and what they say. It is Text mode's caption panel (the same component), on the draft.

**Shown when** `captions.on = yes`. It applies when there will be words: speech that is kept, or narration (AI plan 9.1).

**The fields are the look.** `captions.lines`, `captions.animation`, `captions.uppercase`, `captions.position` (top, middle, bottom: the baseline at 22 %, 55 %, 80 % of the frame), `captions.color`, `captions.highlight` and `captions.font` reach the build through `fieldStyle(draft, project)`, applied over `captions.style` by `prebuild` and by this screen's preview, so an option asked in words ("legenda amarela em cima, fonte Montserrat") holds when this screen is never opened. A caption the person placed by hand stays where it is while it is in the band its position names. The panel's changes set the same fields; a look picked sets the fields it covers (lines, animation, capitals, colours, font).

### 16.1 `PlanField.data`

A field of type `ref` cannot be shown from its key alone. `PlanField` gains `data?: unknown`, filled by `resolvePlan` for: `captions.look` → the look's `Partial<SubtitleStyle>` (from `EditReuse.captions` of the edit, the project, or the profile's most recent edit with that key); `narration.voice` → `{ name }`; `music.track` → 15's object. The page never sends `data` back.

**Data in.**

| What | From |
|---|---|
| The starting look | `plan.fields["captions.look"].data` when the field has a value; else `store.project.subtitles.style` when the project already has captions; else `captionStartLook(store)` (the editor's own default or last-used look, as Text mode does) |
| The look being edited | the starting look merged with `draft.captions.style` |
| Lines, animation, capitals | covered by the look (AI plan 9.2) unless the request, the example, the project or a memory set them: then that value is applied on top, and its control carries that source's mark |
| The lines | `captionDraft(real, look, sources, doc)` (`web/src/ui/caption-lines.ts`) on `ctx.project()`: the captions as they would be made from the kept speech and the narration text |
| Language | `value("captions.language")`; the spoken language from `spokenLanguage(scripts)` |

| # | Control | `data-act` | Shows · source | Action · what it writes |
|---|---|---|---|---|
| 1 | Title | — | `journey.captions.title` ("Como legendar?") | — |
| 2 | Tabs | `tab` (`data-tab`) | Aparência · Linhas ({n}) | Page state. |
| 3 | Translate | `translate` | a button with the icon `globe`: `translateLabel(language)` ("sem tradução", "inglês"…). Source mark for `captions.language`. | `openTranslateMenu(anchor, { spoken, current, pick })`; `pick(code)` → `setField("captions.language", code === spoken ? "spoken" : code, "chose")`. The translation itself is made in the build. |
| 4 | What to caption | `what` | `.seg`: Tudo (`all`) · Só palavras-chave (`keywords`) · Sem legenda. Source mark for `captions.what`. | `setField("captions.what", …)`. Sem legenda: `setField("captions.on", "no", "chose")` (the step leaves the trail when the person moves on). Só palavras-chave needs an assistant at the build; without one the option is disabled with the tooltip. |
| 5 | The look panel | (the panel's own: `cap-preset`, `cap-words`, `cap-font`, `cap-weight`, `cap-align`…) | Tab Aparência: `captionStylePanel(look, change, { frame, message, sample, style, live, previewAnimation, previewFont })` (`web/src/ui/caption-style.ts`), unchanged: Meus estilos (save as style, make default, rename or delete: these write the person's settings, as today), Linhas, Animação (with "Pedir à IA"), Texto. | `change(patch)`: `ctx.update` merges `patch` into `draft.captions.style`, then `setField("captions.look", lookKey(newLook), "chose")` and, for the covered fields the patch touches (`lines`, `animation`, `uppercase`), `setField` too. `live(patch)` and the hover previews update only the preview (a temporary `previewProject`), never the draft. |
| 6 | Source marks on the panel | — | The panel is one component: do not thread marks through it. Draw one row above it, `div.jm-look-src`, with a `markedControl` for each of `captions.look` (the look's name, or `journey.captions.custom` "Personalizado"), `captions.lines`, `captions.animation`, `captions.uppercase` that has a mark to show; clicking a value there scrolls the panel to its section. | The restore button of a mark calls `setField` with the proposed value and re-merges the look. |
| 7 | "Pedir à IA" (a custom animation) | the panel's | As today (`askNewCaptionAnimation`): it talks to the assistant about a custom caption animation. Before the build there is no conversation (D12): pass no handler, so the panel hides it; the person asks for it after the build. | — |
| 8 | The preview | — | Side column: the moved stage (6.9) showing the draft with `captionDraft`; the transport under it. Under that, the panel's suggestion chips (`captionLookChips`) and the ask input. | — |
| 9 | A line | `cap-line` (`data-i`) | Tab Linhas: every caption as it will appear: its time, its text. | Click puts the caret in the text. **Enter** at the caret: `captions.breaks` gains `[token key at the caret, true]` (`setCaptionBreak`): the line splits there. **Backspace** at the start of a line: `[its first token key, false]`: it joins the previous one. Editing a word and leaving it: a word fix (`draft.text.fixes`, the same list the Text step uses). The list is rebuilt from `captionDraft` after each change. |
| 10 | Split / join hints | — | The tab's two icon buttons with tooltips `journey.captions.split` ("Dividir a linha aqui · Enter") and `journey.captions.join` ("Juntar com a anterior · ⌫") act on the line that has the caret. | As 9. |
| 11 | Ask | `ask-input` | `askInput({ where: { step: "captions" }, placeholder: journey.captions.ask })` ("Peça: “maior e em amarelo”") | 6.5: the answer sets fields (`captions.lines`, `captions.animation`, `captions.uppercase`, `captions.what`, `captions.language`); look details it cannot express as fields are refused by the server and the input's warning says to use the panel. |

**Footer.** Remove: "Sem legenda" (`captions.on = no`). Next: the build button when this is the last step.

**States.**

- A look from another project whose animation was custom: the mark's warning of 6.6 (`note: "custom-animation"`); the look is applied with `animation: "none"`.
- No words yet (narration is on but its text is empty): the Lines tab shows the empty line `journey.captions.noLines`; the look tab works on the panel's sample text.

**What this step sends to the build.** `prebuild` writes the look to `subtitles.style` and the breaks to the files' `transcriptEdits`. The fields and `decisions.captions.what` go in the block; the assistant creates the caption items and, with a language other than the spoken one, the translation (5.4).

**Differs from the picture.** The caption can be dragged and resized on the preview (6.9). The Lines tab shows the spoken lines only; the translated lines are read and corrected after the build, in the editor's Captions tab (S10, control 5). The owner confirmed this (D17): the translation is made by the build, so it cannot be read before the person approves the edit.

---

## 17. S9. Building

Pictures: `02-waiting.png` (the same layout), `01d-request-states.png` (panel 6, lower card).

**Purpose.** The only moment something is made: the cuts are applied, the animations are created, the narration is generated. One checkpoint; one "Undo all".

### 17.0 The summary (`web/src/ui/journey/screens/summary.ts`)

The last station before the build, and the only one with **Build**: everything that was decided, on one page, while it can still be changed (the owner: a summary after the build makes no sense).

- Tiles (length, format, shots), one block per step and per "whole video" row with its values (`editBlocks`, `web/src/ui/journey/edit-parts.ts`, shared with the Result), the steps left out as dashed chips, the script's lines. The side column has the preview of the draft and the assistant.
- A block or a line (`done-block`, `line-edit`) opens its step; the footer there has **Back to the summary** (6.4).
- "The usual" (D18) still builds at once.
- "Undo all" after a build comes back here.

### 17.1 What the build button does (`web/src/ui/journey/screens/building.ts`, `startBuild(ctx)`)

1. `await store.flush()`.
2. `base = contentKey(store.project)`; `prebuilt = prebuild(store.project, draft, ctx.scripts())` (for every file with cuts, its envelope must be loaded first: `withEnvelope`).
3. With an assistant signed in: `await chat.newConversation()` (each build is its own conversation, as an auto edit is today), then `chat.sendMessage(text, { journey })` where `text` = the request (or `t("journey.title")` when it is empty) and `journey` is the body of 5.4 built from `draftFinals(draft)`. Extend `ChatPanel.sendMessage` and `api.chatSend` with the `journey` option; the user's bubble shows the text and the tag `journeyMark` (the plan's kind and the steps, as `autoEditMark` shows the options today).
4. Without an assistant: `POST /api/journey/apply` with `{ plan, base, prebuilt, fields, steps, script }` (5.2 addition): the server saves the checkpoint, applies `prebuilt`, records the run as done with one step, writes the stretch. Only what code does is done; the Review says what was left (S10, control 14).
5. On `202`: `draft.build = { run, state: "running" }`; `go("building")`.
6. On `409 busy`: `ctx.message(t("journey.build.busy"))` ("O assistente está trabalhando. Espere ele terminar."). On `409 stale`: the bar of 6.8. On `400`: `ctx.message(error)`; the draft is untouched.

### 17.2 The screen

| # | Control | `data-act` | Shows · source | Action |
|---|---|---|---|---|
| 1 | Title | — | `journey.building.title` ("Montando o vídeo…") or `journey.building.title.piece` ("Fazendo a animação…"); under it `journey.building.sub` ("Em seguida você revê tudo.") | — |
| 2 | The lines | — | A `busyCard` whose stages are the run's steps: `AutoEditRun.steps` (`label`, `state`, `progress`, `note`), from the `auto-edit` server event (`ev.run.id === draft.build.run`). Until the assistant reports its first steps, the page shows the lines it expects from the draft, `expectedLines(draft)`: `journey.building.cut` ("Cortar e ordenar") already done (code did it), then the steps of `buildProgress` (`src/core/journey.ts`) in the order the chriscut-auto-edit skill builds: b-roll, framing, narration, captions (and the translation when the captions' language is not the spoken one), each animation line by title (at most 4, then "+n"), music, check. The `<journey-plan>` block's `progress:` line gives the assistant the same steps in the same order and asks it to mark each one `running` when it starts and `done` when it ends, before the next; what code did (the Text step's cuts, a summary included) is never a step, so the list never sits on a step that is not being done. | — |
| 3 | Stop | `build-stop` | `journey.stop` ("Parar") | `api.chatStop()`. The run ends as `stopped`; the screen becomes 4. |
| 4 | Stopped or failed | `build-undo`, `build-see`, `build-retry` | When the run is `stopped`, a step is in `error`, or the chat reports an error: the lines stay with their states (a failed one in red with its `note`), and three buttons (`01d`, panel 6): `journey.undoAll` ("Desfazer tudo"), `journey.building.see` ("Ver o que ficou"), `journey.retry` ("Tentar de novo", green). | Undo all: 18, control 7. See: `go("review")`. Retry: `chat.sendMessage(t("journey.building.continue"), { refine: "continue" })` ("Continue de onde parou.") in the same conversation; the screen returns to 2. |
| 5 | The assistant needs the person | — | The build is a conversation: the assistant may ask a question or a permission (chat items of kind `question` or `permission`). When one arrives for this conversation (a `chat` server event), the assistant opens over the screen (17.3) by itself and its header button gets a dot. | The person answers in the chat, as always. |

- When the run reports `done`: wait for the next `project` event (or 500 ms), then `draft.build = { …, state: "done", builtKey: contentKey(store.project) }`; `go("review")`.
- Leaving with ✕ never stops the build (6.1). A reload: the draft says `building`; the page asks `GET /api/auto-edit` and shows the run as it is.

### 17.3 The assistant: in the side column, or over the screen

There is one chat, the real `ChatPanel`, and the shell decides where it is (`placeChat` in `journey-mode.ts`). On a step with a side column it is docked there, compact (6.5). The header's `button[data-act="assistant"]` (icon `sparkle`, `journey.assistant` "Assistente", shown whenever an assistant is signed in, `start.assistant`, and always after a build) and the panel's own expand button put it in `aside.jm-assist`: an overlay on the right (`min(520px, 92vw)`, over the page, which keeps its columns), not one more column; shrinking puts it back in the side (or closes it on a step with no side). `chat.dock(host, { context: "journey", ...DockOptions })` moves the same DOM; leaving the journey docks it back (`chat.dock(null)`), as `AssistantDock.enter/leave` do for Text mode. The chat shows the journey's conversation, the same one on every screen (timeline, Text mode): the request with the editor's plan in one line (`journeySrv.notePlan`/`noteAsked`: the steps on and what the request fixed), each change asked with the ask box (6.5) and what it changed, then the build: the steps as tool items, the memories used, questions. The model did not see the lines said in the journey's screens: they are chat items with `outside: "new"`, sent once in its next turn as an `<outside-the-chat>` block and then marked `told`. A new journey starts a new conversation; the same journey planned again (its last plan still only planned) goes on in it.

---

## 18. S10. Review (on screen: "Result")

Picture: `11-review.png`.

**Purpose.** A short account of everything that was done, on the real result, with a way back to any decision. From here the person watches, asks for an adjustment, redoes a decision, undoes everything, or goes to the timeline.

**Data in.**

| What | From |
|---|---|
| The result | `store.project` (the real project now) and the stretch of this run (`GET /api/journey/stretches`, by `run`) |
| The numbers | `stretch.review.stats`, computed by the server when the run ended from the result's facts (`editFacts`, AI plan 5.1): the real numbers, not the plan's |
| The lines | `draft.script` |
| What was decided | `draftFinals(draft)` with the labels of each field |
| What does not match | `stretch.review.mismatch` = `journeyCheck(finals, facts)` (new, pure, `src/core/journey.ts`): for every final field whose registry entry has `fromFacts` and that the person wanted (chosen, asked, or kept from a plan value whose source is the request, an example, the project or a memory: `FinalField.source`; never the plan's own suggestion, default or habit), the value read from the result's facts when it differs from the final value: `{ field, wanted, got }`. Plus the order of the shots, `orderCheck(script, project)` (new, pure, `src/core/journey.ts`; only for a `sequence`): for each `camera` line with `words`, in the script's order, the timeline start of the clip of `words.asset` that plays the source time `(from + to) / 2` (a line whose clip is not found is skipped); when those starts are not in rising order it answers one entry `{ field: "script.order", wanted: "1 · 2 · 3 · 4", got: "1 · 3 · 2 · 4" }` (the lines' numbers, as wanted and as they play). Both computed on the server at the run's end. |
| Memories used, the report, follow-ups | the run: `memories`, `report`, `refinements` (`GET /api/auto-edit`) |

| # | Control | `data-act` | Shows · source | Action |
|---|---|---|---|---|
| 1 | Numbers | — | Tiles: length ("4:12 → 1:00": the material's length when the kind is `talk`, then the stretch's), format, lines ("8 planos"), animations. A tile with nothing to say is not drawn. | — |
| 2 | A line | `line-edit` (`data-beat`) | number, start, type tag, title, `screen`, a check. The pencil's tooltip: `journey.review.change` ("Mudar no roteiro"). | `reopen("script", beat)` (18.1). A `script.order` mismatch is drawn above the list: the icon `warning` (amber) with the tooltip `journey.review.orderMismatch` ("A ordem ficou diferente do roteiro: {got}") and the Fix button of control 4. |
| 3 | What was done | `done-block` (`data-step` or `data-field`) | One block per step that was on, and per "whole video" row with a value: icon, the name in small caps, the decided values as labels ("19 cortes · Resumo · até 60 s"; "segue quem fala · médio"; "“Meu estilo”"; "calma, baixa sob a voz"). A block with a mismatch shows the icon `warning` (amber) and, as its tooltip, `journey.review.mismatch` ("Pedido: {wanted} · ficou: {got}"). | `reopen(step)`; a "whole video" block: `reopen("script")`. |
| 4 | Fix a mismatch | `mismatch-fix` (`data-field`) | On a block with a mismatch: a small button `journey.review.fix` ("Corrigir") | Sends, in the build's conversation, `chat.sendMessage(t("journey.review.fixMessage", { field, wanted }), { refine: "fix" })` ("Ajuste: {field} deve ser {wanted}."). For `script.order` the message is `journey.review.fixOrder` ("Ponha os planos na ordem do roteiro: {wanted}."). |
| 5 | Read the caption lines | `captions-lines` | On the Captions block: a second, small button, icon `textLines`, tooltip `journey.review.lines` ("Ler e corrigir as linhas") | Leaves the journey (as control 9) and opens the editor's Captions tab: `textMode.open({ screen: "editor", params: { tab: "captions" } })`: where translated lines are read and fixed. |
| 6 | Left out | `left-out` (`data-step`) | Dashed chips, one per applicable step of `leftOut(draft)` ("+ Música") | `reopen(step)` after `addStep`. |
| 7 | Undo all | `undo-all` | Footer, left: icon `undo`, `journey.undoAll` | When `contentKey(store.project) !== draft.build.builtKey` (the person or the assistant changed things since the build), first `confirm(t("journey.undoAll.confirm"))` ("Você mexeu depois da montagem. Desfazer tudo apaga também essas mudanças."). Then `api.autoEditUndo()`: the server restores the checkpoint through `setProject` (reason `auto-edit-undo`), the run and the journey run become `undone` (teaches nothing, AI plan A6), the stretch is marked. The page: `draft.build = undefined`, `go("summary")`, toast `journey.undone` ("Tudo desfeito. O roteiro continua aqui."). |
| 8 | Redo in the script | `redo-script` | Footer: icon `textLines`, `journey.review.redo` ("Rever no roteiro") | `reopen("script")`. |
| 9 | Open on the timeline | `open-timeline` | Footer, right, green: `journey.review.open` ("Abrir na timeline") | Leaves the journey; deletes the draft; 8.4 (toast, playhead, selection). |
| 10 | Watch | `watch` | Side column: the moved stage on the real project; under it a button: play icon, `journey.review.watch` ("Assistir") · the stretch's length | Seeks to the stretch's start and plays; pauses at its end (`engine.on("time")`: there is no play-range API). Pressed again while playing: pause. |
| 11 | Ask for an adjustment | `adjust-input` | Side column, bottom: an input like 6.5's, `journey.review.ask` ("Peça um ajuste…"). Above it, while the run has `refinements`: up to 4 chips (`data-act="refine"`), the assistant's own follow-ups for this edit. | Not a revise: the edit exists now. `chat.sendMessage(text, { refine: text.slice(0, 40) })` in the build's conversation; a chip sends its `message` with `refine: label`. While the assistant works: the input shows the spinner, the blocks dim, and control 7's key is refreshed when it ends (`builtKey` is **not** updated: undo still warns). |
| 12 | Memories used | — | Under the blocks, only when the run has `memories`: the row drawn by `memoryTags(run.memories, …)` (`web/src/ui/memory-tags.ts`), as the Auto edit card draws it today | Its own controls (undo, move). |
| 13 | What was done, in words | `report` | An icon button (`info`) at the top right of the numbers; a popover with `run.report` rendered by the chat's markdown renderer | — |
| 14 | Not done (no assistant) | `connect` | Only after a build without an assistant: one amber line over the blocks, `journey.review.basic` ("Feito só o que não precisa do assistente: cortes, ordem e estilo da legenda.") and the button `journey.connect` | Settings › AI assistants. |

### 18.1 Going back after the build (`reopen`)

`reopen(screen, beat?)` = `go(screen)` with the draft as it was at the build (it was never deleted). While `draft.build.state === "done"` and the person is on a step:

- The trail shows `review` as `todo`; a thin bar under the header says `journey.reopen` ("Mudanças aqui valem ao montar de novo.").
- Every control works as before the build (it changes the draft only).
- The build button reads `journey.rebuild` ("Montar de novo"). Pressing it: the confirmation of control 7 when it applies; `api.autoEditUndo()`; then 17.1 from step 1 (a new run; the old one is `undone`).
- Back to `review` without rebuilding is possible from the trail only if nothing changed (compare the draft with a copy taken at `reopen`); else the trail's `review` stays `todo` and the footer offers the rebuild or `journey.reopen.cancel` ("Deixar como estava", which restores that copy and goes to `review`).

### 18.2 An older stretch (opened from the "Stretches" lane)

The same screen, read-only, drawn from `stretch.review` (numbers, lines, blocks, report): no pencil, the blocks are not buttons, no ask input. The stage shows the real project and control 10 plays the stretch's present range. Footer: `journey.stretch.redo` ("Refazer este trecho", `data-act="stretch-redo"`): a new journey whose Request has the stretch's request text (`stretch.request`), "Where" on "The selection" with the stretch's range and files; and "Open on the timeline". "Undo all" is offered only when this stretch is the newest run and `GET /api/auto-edit` still holds its checkpoint.

**Differs from the picture.** Mismatch marks (3, 4), the caption-lines button (5), memories used (12) and the report (13) are not drawn.

---

## 19. S11. After the render, and Settings › Memories

Pictures: `12-render-done.png`, `13-settings-memories.png`. These are the screens of the AI plan's sections 6.8 and 11.4: one implementation, specified here control by control.

### 19.1 The render dialog's done state (`web/src/ui/render.ts`, the `.rd-result.ok` block)

Unchanged above: the check, "W×H · length", the path, open / show in folder. Added under it, only for a final render of the whole timeline (a draft or a range makes no digest, AI plan 6.1):

| # | Control | `data-act` | Shows · source | Action |
|---|---|---|---|---|
| 1 | What stayed of this video | — | The title `journey.digest.title` ("O que ficou deste vídeo") with ⓘ (`journey.digest.tip`: "Um resumo curto do que foi feito. Vira exemplo nos próximos pedidos."), and the digest's `summary` as text (≤ 400 characters; AI plan 5.2). From `GET /api/digest`, fetched when the render job ends and again on a `project` event with reason `digest`. While the wording is being written: the facts-only summary (it exists at once) with a `stateBadge` spinner whose tooltip is "Anotando como ficou esta edição". | — |
| 2 | Learn from this edit | `digest-learn` | A small switch, on. Label `journey.digest.learn` ("Guardar como exemplo"). | Off: `POST /api/digest/off { off: true }` (AI plan F2); the summary dims. On again: `{ off: false }`. |
| 3 | Remember next time | `memory-move`, `memory-undo` | Only when this render saved memories (`GET /api/digest` → `saved: { id, text, scope }[]`, at most 2): the title `journey.digest.remember` ("Lembrar nas próximas edições?") and one row per memory: its text and a `.seg` with three values, set to where it was saved: Sempre (`global`) · Neste projeto (`project`) · Não. | Sempre ↔ Neste projeto: `POST /api/memory/items/:id/move`. Não: `DELETE /api/memory/items/:id` (the tombstone keeps it from being learned again, AI plan 11.3). Back from Não within the dialog: the chat's memory undo (`api.memoryUndo`). |
| 4 | Done | (existing close) | | |

With "Learn by itself" off (`memoryAuto`): the summary is the facts-only one, no memory is ever saved, and block 3 is not drawn. Nothing here is fixed explanation: one title with its ⓘ, the summary (content the person reads), controls.

**Differs from the picture.** The three buttons arrive already set (7.6); the picture shows them undecided.

### 19.2 Settings › Memories (`web/src/ui/settings.ts`, section `"memorias"`)

Under the existing memory lists and the "Learn by itself" switch, three collapsed sections (`section([title, tip], …)` with the ⓘ), exactly as the AI plan 11.4 lists them:

| # | Section | Rows · source | Controls |
|---|---|---|---|
| 1 | Recent edits (`journey.settings.edits`) | `GET /api/edits`: title, date · kind · length, the `line` muted; a warning mark with the tooltip "file missing" when `missing` | Trash on hover (`data-act="edit-forget"`, `data-id`): `DELETE /api/edits/:id` (F3); toast with Undo, 8 s |
| 2 | Your style (`journey.settings.style`) | `GET /api/learning` → the style lines per kind (AI plan 7.2): the label of the field and value, the count "3 de 4"; under them the prose summary as one muted paragraph | ✕ (`data-act="style-forget"`, `data-kind`, `data-field`, `data-value`): `POST /api/learning/style/forget` (F4) |
| 3 | Forgotten (`journey.settings.forgotten`) | `GET /api/learning` → `forgotten`: what was forgotten (struck), when | "Allow again" (`data-act="forgotten-allow"`): removes the tombstone. At the end: `journey.settings.reset` ("Esquecer tudo o que aprendi", `data-act="learning-reset"`, danger): `confirm`, then `POST /api/learning/reset` (F5) |

The picture draws the style as rows; rows or the AI plan's chips are both right, as long as each has its ✕ and its count.

---

## 20. Work packages

The AI plan's packages (W0 to W8) build the memory and the plan; these (J0 to J12) build the screens. A J package names the W packages it needs finished.

```
W6 ─► J0 shell and draft ─► J1 Request ─► J2 Waiting ─┬─► J3 Text ──────┐
W7 ───────────────────────────────────────────────────┼─► J4 Script ────┤
                                                      ├─► J5 Framing ───┤
                                                      ├─► J6 Narration ─┼─► J9 Build, Building, Review ─► J10 Entry points ─┬─► J12 Retire the card, skills, docs
                                                      ├─► J7 Music ─────┤
                                                      └─► J8 Captions ──┘                                                   └─► J13 Retire Text mode's journey
W3, W5 ─► J11 Render done and Settings (any time after them)
```

J3 to J8 do not touch each other's files and can be done in parallel once J2 is in. J12 and J13 do not touch each other's files either. **J13 starts only after J10 is merged**: Text mode's journey is removed only once the new one can be opened, so the person is never without a guided path.

| Package | Builds (sections) | Files it owns | Needs | Tests |
|---|---|---|---|---|
| **J0 Shell and draft** | 3.1, 4, 6 (all), 7.3 `syncScriptToText` | `src/core/journey-draft.ts`, `web/src/ui/journey/journey-mode.ts`, `source-mark.ts`, `ask.ts`, `controls.ts`, `web/src/ui/move-nodes.ts` (and its use in `text-mode.ts`: no behaviour change), `web/src/styles/journey.css`, `web/index.html` (the root and the stylesheet link), `web/src/main.ts` (create, events, keys), `web/src/ui/shortcuts.ts`, `src/i18n/messages/journey.ts` (shell keys) | W6 | `test/journey-draft.test.ts`; `test/journey-ui.test.ts` (shell, with two fake screens); `test/text-mode-ui.test.ts` (must still pass) |
| **J1 Request** | 9; `GET /api/journey/start` | `web/src/ui/journey/screens/request.ts`, `src/server/journey.ts` (the start route only), `web/src/api.ts` (journey functions) | J0, W2, W7 | `test/journey-ui.test.ts` (Request cases), `test/journey.test.ts` (the start route) |
| **J2 Waiting** | 10; the `stage` property of the plan job; the `<speech>` block and the script additions of 7.3, 7.5 on the server | `web/src/ui/journey/screens/waiting.ts`, `src/server/journey.ts` (stages, `<speech>`), `src/server/types.ts` (`stage`) | J1, W7 | `test/journey-ui.test.ts` (Waiting, question), `test/journey.test.ts` (stages, validation of `words`) |
| **J3 Text** | 11; `summaryCuts` | `web/src/ui/journey/screens/text.ts`, `src/core/journey-draft.ts` (`summaryCuts` only) | J2 | `test/journey-steps-ui.test.ts` (Text), `test/journey-draft.test.ts` (`summaryCuts`, `syncScriptToText`) |
| **J4 Script** | 12 (with 12.4, dragging lines); fields of 7.1, 7.2 in the registry; `moveBeat`, `removeBeat`, `restoreBeat`, `canReorder`; `script` and `ordered` in the revise request (5.2) | `web/src/ui/journey/screens/script.ts`, `web/src/ui/journey/reorder.ts`, `src/core/journey.ts` (the new fields), `src/core/journey-draft.ts` (those four functions only), `src/server/journey.ts` (the revise route's two properties) | J2 | `test/journey-steps-ui.test.ts` (Script), `test/journey-draft.test.ts` (the four functions), `test/journey-core.test.ts` (extended), `test/journey.test.ts` (revise with `script`) |
| **J5 Framing** | 13; the two routes by asset; `cropFor` | `web/src/ui/journey/screens/framing.ts`, `src/server/reframe.ts` (the two routes), `src/core/reframe-math.ts` (`cropFor`) | J2 | `test/journey-steps-ui.test.ts` (Framing, fake detector), `test/reframe.test.ts` (extended), `test/reframe-core.test.ts` (`cropFor`) |
| **J6 Narration** | 14; `GET /api/tts/voices`, `POST /api/tts/estimate`; `src/core/tts-estimate.ts` | `web/src/ui/journey/screens/narration.ts`, `src/server/tts.ts` (routes, `use`), `src/core/tts-estimate.ts` | J2 | `test/journey-steps-ui.test.ts` (Narration, fake ElevenLabs), `test/tts.test.ts` (extended) |
| **J7 Music** | 15; the beats routes | `web/src/ui/journey/screens/music.ts`, `src/server/beats.ts` (routes) | J2 | `test/journey-steps-ui.test.ts` (Music), `test/beats.test.ts` (extended) |
| **J8 Captions** | 16; `PlanField.data` | `web/src/ui/journey/screens/captions.ts`, `src/core/journey.ts` (`data`) | J2 | `test/journey-steps-ui.test.ts` (Captions) |
| **J9 Build, Building, Review** | 5.4, 5.5, 7.4, 17, 18; `prebuild`; `journeyCheck`; `orderCheck`; the block's `order:` line; `POST /api/journey/apply`; the `journey` chat screen | `web/src/ui/journey/screens/building.ts`, `review.ts`, `web/src/ui/chat.ts` (`journey` option, `journeyMark`, the screen), `src/server/chat.ts` (the screen's lines), `src/server/server.ts` (`POST /api/chat` reads `journey`), `src/server/auto-edit.ts` (checkpoint reuse, stretches), `src/server/journey.ts` (apply, stretches, check) | J3 to J8, W7 | `test/journey-build.test.ts`; `test/auto-edit.test.ts`, `test/chat.test.ts` (must still pass) |
| **J10 Entry points** | 8 | `web/src/ui/timeline.ts` (button texts, the lane host), `web/src/ui/stretches.ts`, `web/src/main.ts` (`openJourney`, `?journey=new`, the toast), `src/electron/main.ts` | J9 | `test/journey-ui.test.ts` (entry, lane), `test/desktop.test.ts` (new project opens the journey) |
| **J11 Render done and Settings** | 19 | `web/src/ui/render.ts`, `web/src/ui/settings.ts`, `web/src/styles/memory.css` | W3, W5 | `test/edit-digest-ui.test.ts`, `test/memory-ui.test.ts` (extended) |
| **J12 Retire the card, skills, docs** | 3.4 (the card's setup face, skills, `CLAUDE.md`, `docs/ARCHITECTURE.md`, Appendix B of `docs/PLAN-AI-EXPERIENCE.md`), the terms check (the journey sends nothing the Auto edit did not; confirm against `assets/terms/terms.txt`) | `web/src/ui/auto-edit.ts`, `web/src/styles/auto-edit.css`, `assets/agent-skills/chriscut-auto-edit/SKILL.md`, `assets/agent-skills/chriscut/SKILL.md`, the docs | J10 | `test/auto-edit-ui.test.ts` (rewritten for the run line only), `test/agent-skills.test.ts`, `test/capabilities.test.ts` |
| **J13 Retire Text mode's journey** | 24, 8.5 | `web/src/ui/text-mode.ts`, `web/src/ui/text-screen.ts`, `web/src/ui/text-steps/*.ts`, `web/src/ui/text-more.ts`, `src/core/text-journey.ts` (`JourneyState` only), `src/server/chat.ts` (`TEXT_SCREENS` only), the Text styles, `src/i18n/messages/textShell.ts`, `textStart.ts`, `textCuts.ts` (unused keys), `assets/agent-skills/chriscut-subtitles/SKILL.md`, `docs/TEXT-JOURNEY.md`, the `CLAUDE.md` paragraphs on Text mode | J10 | 24.5: `test/text-mode-ui.test.ts`, `test/text-journey-ui.test.ts` (renamed `test/text-editor-flow-ui.test.ts`), `test/text-sources-ui.test.ts`, `test/text-cuts-ui.test.ts`, `test/text-captions-ui.test.ts`, `test/text-more-ui.test.ts`, `test/script-ui.test.ts`, `test/transcription-ui.test.ts`, `test/chat-text.test.ts`, `test/agent-skills.test.ts` |

### 20.1 Done means

For every package: the controls of its sections exist with those `data-act` values; every value shown comes from the source its table names; every text has four languages; `npm run typecheck` passes; its tests pass; nothing outside its files changed; no test calls anything real.

### 20.2 Order to show the owner

1. J0 + J1 + J2 + J4: Request → plan → Script, read-only build disabled. The owner can already judge the plan and the script on real material.
2. J3, J8: Text and Captions (the two steps a talking video always has).
3. J9 + J10: the build, the Review, the entry points. From here it replaces the card.
4. J5, J6, J7: the other steps. J11, J12.
5. J13: Text mode without its journey. Show it last: it removes something the person uses today.

### 20.3 The hand-off note

The same headings as `docs/TEXT-JOURNEY-AGENTS.md`: What I built · Files changed · Tests run and results · Decisions not in the spec · Needs from another package · Known gaps.

---

## 21. Testing

Rules: the harness of `test/text-mode-ui.test.ts` (a project folder from `freshDir`, media made with ffmpeg's `lavfi`, a transcript written into the cache folder, `startServer` with `agentQuery: fakeAgent().query`, Playwright at 1360×900, `window.chrisCut` hooks). Expose `window.chrisCut.journey` (`open`, `draft()`, `go`) as Text mode exposes `textMode`. Wait with `expect.poll`, never with a fixed time. The plan is scripted with the server option `journeyPlan: { query }`; without it every test server uses the deterministic plan (`CHRISCUT_JOURNEY_AI=off` in `test/setup-env.ts`, AI plan W7).

### 21.1 `test/journey-draft.test.ts` (pure)

1. `withPlan` fills `fields` as `kept`; a second `withPlan` keeps a field the person `chose`.
2. `setField` back to the proposed value turns `how` into `kept`.
3. `setField("captions.look", …)` sets the covered fields that are not `chose`.
4. `trail`: before a plan → request, review. Talk plan → request, text, script, framing, captions, review. `text.review = no` → text is gone and `leftOut` lists it with `mode: "auto"`. `narration.on = no` → `mode: "feature-off"`. A step that does not apply → `applicable: false`.
5. `addStep` / `removeStep` for each of the five steps write the fields of 6.3 and 6.4.
6. `placeMaterial`: the four cases of 4.2 (empty project; stretch at the end; stretch with a range places nothing; images never placed).
7. `prebuild` = material + cuts on + hand cuts + fixes + breaks + look, and never creates caption items; `draftProject` on the Captions screen does.
8. `prebuild` with a scripted envelope (`fakeEnvelope` of `test/helpers.ts`): every cut edge lies in silence (the assertion style of `test/text-journey.test.ts`).
9. `summaryCuts`: everything outside the beats' `words` is cut; a beat's own range is kept.
10. `syncScriptToText`: a beat whose speech is all cut is removed; a kept run no beat covers becomes a new beat in file order; a beat without `words` never changes; the total is the new sum.
11. `moveBeat`: in a `sequence` the line moves, the starts are the running sum, `ordered` is set and `request.material` follows the lines' files; in `layers` the set of `start` values is the same and the moved piece has the earlier one; in `single` the starts are contiguous again; the same position or an unknown id returns the same object. `removeBeat` then `restoreBeat` puts a line back under the line it was under, also after other lines moved; with that line gone too, at the end. `syncScriptToText` after a move keeps the person's order and inserts a new line after the nearest earlier line of its file. `canReorder`: true with an assistant; without one, true only for a `sequence` whose files code places and that has one `camera` line per file.
12. `stale`: false when nothing changed; true after a content change for scope `video`; never for `stretch`.
13. `draftFinals`: `visited` only for opened steps; `how` per field.

### 21.2 `test/journey-ui.test.ts` (Playwright: shell, Request, Waiting, entry)

1. The green button opens the journey; the timeline's shortcuts are off; ✕ on an empty Request leaves and deletes the draft.
2. Request on an existing project: only the files on the timeline are marked; "A new stretch" clears the marks; "The selection" is disabled without a selection and takes the selected clips' range with one; "The marked range" is chosen when the journey opens with one marked (`test/journey-range-ui.test.ts`).
3. A new project (`open({ newVideo: true })`): the format control is shown and changing it changes `project.format`; "Where" is not shown.
4. An example card toggles; the plan request carries `example`.
5. ✕ on a memory calls `DELETE /api/memory/items/:id` and the item leaves; the next plan does not use it.
6. Propose → Waiting lists the stages for this material → the first step. With a scripted plan that has `ask`: the question shows; an option re-plans once; "Skip" goes on.
7. The trail shows the plan's steps with their source marks; a `todo` station is disabled; a `done` one goes back.
8. "+" lists the steps left out with their reasons; a non-applicable one is disabled; adding one opens it filled.
9. "Without …" on each step writes the right field and moves on.
10. A source mark: its tooltip is `because`; "Don't suggest this again" calls the forget route and the mark goes; the restore button brings the proposed value back.
11. The ask input: sends `where` and the text; the changed control flashes; without an assistant it is disabled with the tooltip.
12. Reload on the Script step: the journey reopens with the "continue" bar; Continue lands on Script with the same draft.
13. A content change behind the journey shows the stale bar.
14. The "Stretches" lane draws a stretch over its clips and opens its read-only Review.

### 21.3 The steps (Playwright)

`test/journey-steps-ui.test.ts` covers the owner's report of 2026-12-22 on one silent file in four shots: the script's pictures and columns, the framing dialog, the caption dragged on the preview with `Ctrl+Z`, the side column, a narration nobody foresaw, the music tabs, the summary and the way back to it. The list per step:

- **Text:** the proposed cuts are struck by kind; a click on a struck run restores it and the length changes; a click on a kept sentence cuts it and the side list loses or shortens the beat; a kind switch off restores all its cuts; the pause combo recomputes; a word fix shows in the text and in the Captions step's lines; without a transcript the engine chooser shows and "go on without the text" turns the step off.
- **Script:** the four layouts draw their columns; opening a line shows why, alternatives and the ask input; removing a `camera` line cuts its speech and "put back" restores both; **dragging:** `Alt+ArrowDown` on the first line makes it the second (numbers, band and starts follow; `draft().ordered` is true; `Ctrl+Z` puts it back); one real pointer drag of the third line's grip above the first (`page.mouse` down on the grip, move in steps, up) gives the order 3 · 1 · 2; `Esc` during a drag changes nothing; in a `layers` script the dragged piece takes the earlier time; an ask sent afterwards carries `script` in the dragged order and `ordered: true` (assert on the scripted revise's request); without an assistant, on a project whose clips are already on the timeline, the grips are disabled with the tooltip; a "whole video" row's menu sets its field and its mark goes; the dashed chips add a step; the "written without the assistant" pill shows with the deterministic plan.
- **Framing** (the `reframeDetector` fake): cards show boxes; a shot with two people has the "?" and counts in the badge; picking a box moves the window and clears it; the framing control moves every window; without the model the download line shows.
- **Narration** (fake ElevenLabs): paid plan → every voice can be chosen; free plan → Library voices are locked but their sample plays; no key → the "add the key" block and Next disabled; editing a line changes its fit; the amber fit lengthens the line; **no request that generates speech is made on this screen** (assert on the fake's log).
- **Music** (fake catalog through the existing test fetch): own tracks first; choosing a mood re-asks the catalog; choosing a track sets the field and fetches beats; "Cuts on the beat" is disabled with speech; "No music" turns the feature off.
- **Captions:** the panel opens on the plan's look; a change in the panel sets `captions.look` to custom and the covered field; Enter splits a line and Backspace joins; the language menu sets the field; "No captions" turns the step off.

### 21.4 `test/journey-build.test.ts` (server and page, fake agent)

1. The build body is validated: an unknown field, a value not allowed, a beat id not in the script → `400`, nothing changed.
2. `409 stale` when the project changed after `base`.
3. Order: the checkpoint holds the project **before** `prebuilt`; "Undo all" restores exactly that (content key equal).
4. The assistant's message contains the `<journey-plan>` block with the "done in code" line, the decisions and no `because`/`why` text. With `ordered: true` it has the `order:` line and the lines in the order sent; without it, no `order:` line.
5. The page: Building shows the expected lines, then the run's steps; Stop ends it as stopped with the three buttons; done → Review.
6. Review: the numbers come from the result; a scripted mismatch (the fake agent sets one caption line instead of two) shows the warning and "Fix" sends the message. `orderCheck`: the fake agent leaves two shots in the recording's order while the script has them swapped → the Review shows the order warning and "Fix" sends `journey.review.fixOrder`; with the shots in the script's order there is no warning.
7. `reopen` → "Build again" undoes the first run (its journey run is `undone`) and builds a second.
8. A build without an assistant (`POST /api/journey/apply`): cuts and look applied, one undo, the Review shows the "basic" line.
9. A stretch is written with the clips that changed; after an undo it is `undone`.
10. The journey run is `built` with `how` checked by the server (`fieldHow`), and the provisional digest is made (AI plan 6.5).

### 21.5 By hand, with a real assistant (never in `npm test`)

Walk the AI plan's scenarios (its section 1 and 14.6) through the screens, with real footage: a 4-minute interview to a 60 s Reels; a clip without speech with pieces on top; one animation over an existing edit; five narrated scenes with no footage. For each, check: the trail has the right steps; every pre-filled control has a mark whose sentence is true; nothing changed on the timeline before "Build"; "Undo all" restores the timeline exactly; the Review's numbers match what is on the timeline; a second edit of the same kind arrives pre-filled from the first.

---

## 22. Every field, and the control that shows it

| Field | Screen · control | Field | Screen · control |
|---|---|---|---|
| `format.aspect` | S1 · 12 | `music.on` | trail; S7 · 3 (Sem música); S4 · 13 |
| `duration` | S4 · 13 (Tamanho); S3 · 5 (the summary's target) | `music.review` | trail; "+"; S7 footer; S4 · 13 |
| `text.on` | trail; S4 · 13 (Cortes → Sem cortar) | `music.mood` | S7 · 3; S4 · 13 |
| `text.review` | trail; "+"; S3 footer; S4 · 13 | `music.source` | follows S7 · 4 |
| `text.level` | S3 · 5; S4 · 13 | `music.track` | S7 · 4 |
| `text.pause` | S3 · 7 | `music.level` | S7 · 7 |
| `text.target` | S3 · 5b | `captions.position` | follows S8's panel (y) |
| `text.cut.pauses` … `text.cut.offtopic` | S3 · 6 (each kind's switch) | `captions.color`, `captions.highlight`, `captions.font` | follow S8's panel |
| `text.jumpZoom` | S3 · 8 | `music.duck` | S7 · 8 |
| `framing.on` | trail; S4 · 13 (Sem enquadrar) | `music.beatCuts` | S7 · 9 |
| `framing.review` | trail; "+"; S5 footer; S4 · 13 | `music.fadeOut` | S7 · 10 |
| `framing.follow` | S5 · 2; S4 · 13 | `captions.on` | trail; "+"; S8 · 4 (Sem legenda), footer |
| `framing.framing` | S5 · 7 | `captions.what` | S8 · 4 |
| `framing.smoothness` | S5 · 8 | `captions.look` | S8 · 5, 6 |
| `framing.transition` | S5 · 9 | `captions.lines` | S8 · 5, 6 |
| `framing.position` | S5 · 10 | `captions.animation` | S8 · 5, 6 |
| `narration.on` | trail; "+"; S6 footer | `captions.uppercase` | S8 · 5, 6 |
| `narration.voice` | S6 · 8 | `captions.language` | S8 · 3; S3 · 5c |
| `narration.model` | S6 · 10 | `cuts.pace` | S4 · 13 (Ritmo) |
| `narration.speed` | S6 · 11 | `animations.on`, `animations.style` | S4 · 13 (Animações) |
| `voice.improve` | S4 · 13 (Voz) | `animations.lowerThird` | S4 · 13 (Tarjas) |
| `sounds.on` | S4 · 13 (Sons) | `broll.on` | S4 · 13 (Imagens de apoio) |

`test/journey-core.test.ts` gains one assertion: every field of the registry appears in this table's source of truth, a constant `FIELD_SCREEN: Record<string, JourneyScreenId>` in `src/core/journey-draft.ts`, so a field added later cannot be forgotten by the screens.

---

## 23. The owner's answers (2026-12-19)

The five questions this document ended with were answered. Each is a decision of section 1 now; nothing here is open.

| # | Question | Answer | Where it is written |
|---|---|---|---|
| 1 | The name on the button | **"Editar com IA"** ("Edit with AI"). | D15; 8.1 |
| 2 | Does Text mode keep its own journey? | **No: it no longer exists.** This journey is the only guided path; Text mode keeps its editor. | D13; section 24; package J13 |
| 3 | Can script lines be dragged to change their order? | **Yes.** | D16; 12.4 |
| 4 | Translated caption lines are read after the build, in the editor's Captions tab | **Agreed.** | D17; S8; S10 control 5 |
| 5 | "The usual" goes straight to the build and lands on the Review | **Agreed.** | D18; S1 control 17 |

One reading of answer 2 was taken here and can be changed with one sentence from the owner: the tools the Text editor opens **alone** (Suggest cuts, Fit a length, Sources, Passages, the caption look) are kept, because they are how a built edit is fine-tuned by the text without building again (24.1). The stricter reading, removing those screens too and leaving only the Cut and Captions tabs, would mean deleting `web/src/ui/text-steps/` except the helpers other files import.

---

## 24. Text mode after this: the editor only (package J13)

Text mode was built as a workspace with **two** things in it: a journey of five steps (1 Sources → 2 Cuts → 3 Text → 4 Captions → 5 Review, `docs/TEXT-JOURNEY.md`) and an editor (the Cut and Captions tabs, which were also steps 3 and 5). Edit with AI now does everything that journey did, with a plan, a script and one approval. Two guided paths for the same job is what the owner asked to end (D13).

**After J13:** Text mode is the editor. The person opens it to read, cut, fix and caption by the text, at any time, most often after a build. Nothing in it leads from step to step.

### 24.1 What the person sees

| Thing | Before | After J13 |
|---|---|---|
| The Timeline \| Text switch of the top bar (`data-act="mode-text"`, key `T`) | Opens the journey where it was left, else the editor when a file is transcribed, else step 1 Sources | Always opens the **editor**, on the Cut tab (`TextMode.open()` with no screen = `go("editor")`). `open({ screen, params })` still opens what it names (the timeline's "open this caption in the text" and the tests use it). |
| The step bar (① Sources … ⑤ Review) under the top bar | Shown on every screen | **Gone.** |
| Switching between Cut and Captions | The step bar's 3 and 5 | A two-option `.seg` at the left of the editor's toolbar row: `button[data-act="text-tab"][data-tab="cut"]` (`textShell.step3` "Text") and `[data-tab="captions"]` (`textShell.step4` "Captions"), `role="radiogroup"`; a click calls the editor's existing tab change (the same code `params.tab` uses today). |
| The footer of the Cut tab | Back (to step 2) · Next "Captions" (applies the struck cuts, goes to step 4) | No Back. One green button, `finish: true`: `textShell.finishEdit` ("Concluir a edição") · `textShell.toTimeline`. While `n` proposed cuts are struck, its second line is `tn("textCuts.applies", n)` and the click runs `applySugs()` (one undo) and then `ctx.finish()`: the same contract the old Next had, so no struck cut is ever dropped silently. "Remove N" above the text stays. |
| The footer of the Captions tab | Back (to step 4) · Finish | No Back. The same green Finish. |
| "Finish" with captions whose look was never shown | Detoured through the caption look first (`finishStep()`, `styleSeen`) | Leaves at once (`close()`). The look is one click away in the Captions tab and in More actions. |
| A file on the timeline with no transcript | Step 1 offered to transcribe it | The editor already shows it in its place with "Transcribe" and its progress (`script-transcribe`, `offer-transcribe`): unchanged. |
| An empty timeline | Step 1 Sources | The editor's empty line (`script.empty`) and, under it, one green button `button[data-act="text-open-journey"]` with the icon `wand` and `journey.title` ("Editar com IA"): `openJourney()` of `web/src/main.ts` (it closes Text mode first, 8.1). |
| Suggest cuts, Fit a length (the toolbar's `cut-suggest`, `cut-fit`); More actions: Sources, Passages, Suggest cuts, Fit a length, Hide the jumps, Caption style, Key words, Highlights | Open a former step **alone**: no step bar, "Back to the text", ends in the editor | **Unchanged.** These are the editor's tools now. Their screens (`sources`, `passages`, `transcribing`, `cuts`, `finding`, `captions`) stay registered and are only ever opened alone. |
| The assistant column, one conversation across the screens | — | `POST /api/chat/screen` says where the person is, the conversation stays; `textScreen` in each message. |
| The toast when leaving ("3 cortes · 12 legendas") | — | Unchanged. |
| Preferences (`localStorage` `chrisCut.textPrefs`) | — | Unchanged. |

### 24.2 Where each thing the old journey did lives now

| Text journey | Edit with AI | Still in the Text editor |
|---|---|---|
| Start, "Automatic" | S1 Request | — |
| 1 Sources: which files, in which order | S1 Material (control 8); the order follows the script (12.4) | More actions › Sources (alone) |
| 1 Passages of a file | S3 Text (cut the sentences that do not stay), or ask ("só a parte do tratamento") | More actions › Passages (alone) |
| 1 Transcribing | S2 Waiting transcribes what is marked; S3's state for a file with no transcript | "Transcribe" in place |
| "Translate to" | S8 control 3 | The Captions tab's Translate |
| 2 Cuts: Manual, Light, Standard, Tight, Summary; finding the cuts | S3 control 5 (the level), 6 (kinds), 7 (pause); the plan's analysis | Suggest cuts, Fit a length (alone) |
| 3 Text: cut by the text, fix words | S3 before the build | The Cut tab, after it |
| 4 Captions: what to caption and the look | S8 | More actions › Caption style (alone); the Captions tab |
| 5 Review: the caption lines | S8's Lines tab before the build; S10 for the whole edit | The Captions tab (where translated lines are read: D17) |

### 24.3 What changes in the code

Remove only what this table says. Everything the AI journey reuses (3.3) and everything the editor uses stays, with its name.

| File | Remove or change | Keep |
|---|---|---|
| `web/src/ui/text-mode.ts` | `JourneyStep`, `JOURNEY_STEPS`; `TextCtx.setStep`, `stepState`, `setStep()` and the `nav.tm-steps` it builds (the `journey-step` buttons); in `open()`: `j.screen` and the choice of `"sources"` (it becomes `o.screen ?? "editor"`, with `o.params`); in `go()`: the block that stores `j.screen` / `j.params`; `finishStep()` becomes a plain `close()` (keep the method: the `[data-act="text-finish"]` buttons are bound to it). | The shell (columns, moved nodes, assistant dock, full timeline, toast), `registerTextScreen`, `textScreen`, `TextCtx` (without `setStep`), `setFooter` and `FooterSpec`, `setChips`, `setToolbar`, `setSidePanel`, `previewProject`, `textPrefs`, the `journey-back` / `journey-secondary` / `journey-next` footer buttons and their `data-act` values (the alone tools and the tests use them). |
| `web/src/ui/text-screen.ts` | `paintStep()`: no `ctx.setStep`; the footers of 24.1. Add the tab `.seg` to the toolbar row. Add the empty timeline's button. | Everything else: the cut panel and the pending suggestions (`ctx.journey.review`), "Remove N", transcribing in place, captions, find. |
| `web/src/ui/text-steps/sources.ts`, `passages.ts`, `transcribing.ts`, `cuts.ts`, `finding.ts`, `captions-step.ts` | In each `mount`: `const alone = aloneOf(params) ?? {}` (a screen opened without `alone` behaves as alone), then delete every branch for "not alone": the journey's Back and Next between steps (`ctx.go("sources")`, `ctx.go("cuts")`, `ctx.go("captions")`, `ctx.go("transcribing")` as a journey move), the `ctx.setStep(…)` calls, the "next: step 3 / step 4" footers. `transcribing` opened from Sources alone keeps going back to Sources alone. | The alone behaviour exactly as it is (`web/src/ui/text-steps/alone.ts`). **Every exported helper**: the editor, `text-more.ts`, `text-timeline.ts`, `caption-lines.ts` and the AI journey's Text step import them (`kindColor`, `kindName`, `levelName`, `buildReview`, `cutsSession`, `filePassages`, `fileState`, `startTranscriptions`…). |
| `src/core/text-journey.ts` | From `JourneyState`: `screen`, `params`, `styleSeen` (and their lines in `newJourney`). | Every function and constant (`reviewCuts`, `applyReview`, `recommendLevel`, `applySources`, `LEVEL_KINDS`, `PAUSE_CUT_DEFAULT`, `JUMP_ZOOM`…), the rest of `JourneyState` (it is the editor's session state now: `sources`, `level`, `instructions`, `targetSeconds`, `pauseMin`, `jumpZoom`, `review`, `added`), and `TextScreenId` with its seven ids (the server and saved `chat.json` files hold them). Do not rename the file, the type or the ids. |
| `src/server/chat.ts` | `TEXT_SCREENS`: reword the seven descriptions without step numbers and without "the next button" of a journey: each is "a tool of the Text editor" (`sources`: "choosing which files are in the text and their order; nothing changes before its button"; `cuts`: "choosing how much may be cut; the cuts found are proposed in the editor, above the text"; `captions`: "what to caption and the caption style"; `editor`: "the text of the edit … its Captions tab: the captions' lines before the edit goes back to the timeline"). | `screenLines` and its rule that nothing is applied without asking. |
| `web/src/styles/text-shell.css` | The `.tm-steps`, `.tm-step*` rules. | The rest. |
| `src/i18n/messages/textShell.ts`, `textStart.ts`, `textCuts.ts` | Keys no code uses any more (find each with a search of `src/`, `web/` and `test/` before deleting; the four languages go together). `textShell.step3` and `textShell.step4` stay: the tab switch uses them. | — |
| `assets/agent-skills/chriscut-subtitles/SKILL.md` | The paragraph that describes "a journey of five steps, each reachable from the step bar": rewrite it as the editor with two tabs and its tools; where a guided path is meant, say that the person starts it with "Edit with AI" on the timeline. Name no screen that no longer exists. | The rest; `test/agent-skills.test.ts` must pass. |
| `docs/TEXT-JOURNEY.md` | A third revision note at the top (it already carries a note that this is coming): "built: the journey of steps is removed; sections S0 to S3 describe tools opened alone from the editor; E1 to E4 describe Text mode". Do not rewrite the document. | — |
| `CLAUDE.md` | The "Text mode" and "Assistant in Text mode" paragraphs: say that Text mode is the editor, name `docs/AI-JOURNEY.md` for the guided path, keep the list of files and tests true. | — |
| `web/src/main.ts` | Nothing but what J10 did. The imports of `./ui/text-steps/*.js` stay (they register the tools). | — |

Not touched by J13: `src/core/script.ts`, `web/src/ui/script-view.ts`, `web/src/ui/caption-lines.ts`, `web/src/ui/caption-style.ts`, `web/src/ui/pause-combo.ts`, `web/src/ui/text-timeline.ts`, `src/server/text-ai.ts`, the schema, the `.chris` file (the journey's state was never saved in it, so no project needs converting and `DOC_VERSION` does not change).

### 24.4 The two ways between Text mode and Edit with AI

- **From the journey to the editor:** the Review's "Read the caption lines" (S10, control 5) → `textMode.open({ screen: "editor", params: { tab: "captions" } })`; "Open on the timeline" then the top bar's Text switch.
- **From the editor to the journey:** the timeline's green button is not visible in Text mode, so: the empty timeline's button (24.1), and the person can always go back to the timeline (`T`) and press **Edit with AI**. Do not add the green button to Text mode's toolbar (no clutter; the editor is for fine-tuning).
- Opening one closes the other (3.1, 8.5). A draft of the journey kept for later is not touched by anything done in Text mode, but a cut made there changes the timeline: the stale bar (6.8) then says so when the journey is opened again.

### 24.5 Tests of J13

Rules as in section 21. Nothing real is called.

1. `test/text-mode-ui.test.ts`: `open()` on a project with an untranscribed clip lands on the editor (not Sources); no `nav.tm-steps` exists on any screen; the tab `.seg` switches Cut ↔ Captions and marks the current one; with struck suggestions the Cut tab's Finish shows the count, applies them in one undo and leaves; Finish on the Captions tab leaves without showing the caption look; an empty timeline shows the "Edit with AI" button and it opens the journey (`body.journey`, Text mode closed).
2. `test/text-journey-ui.test.ts`: cases (a) and (b), which walk the five steps, are **rewritten as the editor's flow**: transcribe in place → Suggest cuts (alone) at Standard → the cuts above the text → Sounds off, dismiss one → Finish applies the rest → reopen → Captions tab. Their undo assertions stay ("each decision is one undo; undoing all gives back the starting project"). Rename the file `test/text-editor-flow-ui.test.ts` and update its `freshDir` name.
3. `test/text-sources-ui.test.ts`, `test/text-cuts-ui.test.ts`, `test/text-captions-ui.test.ts`, `test/text-more-ui.test.ts`, `test/script-ui.test.ts`, `test/transcription-ui.test.ts`, `test/helpers.ts`: every opening of a former step passes `params: { alone: true }` (or goes through the button that opens it); assertions on the step bar, on journey Back and on "Next: step N" are removed; assertions on what each tool **does** stay.
4. `test/chat-text.test.ts`: the `<editor>` block's `text screen:` line for each of the seven ids has the new wording and no "step".
5. `test/text-journey.test.ts` (pure): only the removed `JourneyState` properties change.
6. `test/journey-ui.test.ts` gains: with the journey open, pressing `T` opens the Text editor and the journey's draft is kept; from the Review, "Read the caption lines" opens the Captions tab.
7. `npm run typecheck` proves nothing still reads `JourneyStep`, `JOURNEY_STEPS`, `setStep`, `styleSeen`, `j.screen`.

**Done means** (besides 20.1): a search of `web/` and `src/` for `setStep(`, `JOURNEY_STEPS`, `tm-steps` and `styleSeen` finds nothing; every former step still opens from its button in the editor and ends back in the editor; no text on screen says "step" or shows a step number in Text mode.
