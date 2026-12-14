Superseded by [TEXT-JOURNEY.md](TEXT-JOURNEY.md).

# Text workspace: transcription, cutting by text and captions (journey redesign)

> **Superseded.** This plan is kept as history of the design rounds. The current, single source of truth is [`TEXT-JOURNEY.md`](TEXT-JOURNEY.md) (the journey, screen by screen) and [`TEXT-JOURNEY-AGENTS.md`](TEXT-JOURNEY-AGENTS.md) (work packages and review). Where this file disagrees with them, they win.

> **Status: design proposal, nothing implemented.** Written in December 2026 from the user's review of the current Text screen. Sections 9 and 10 list the work packages for the implementing agents and the decisions still open.
> Updated with the user's answers (section 10): full-window workspace; step 1 starts from what is on the timeline; cuts are never analysed silently, but the person is always asked; Whisper without fillers is accepted.
> Scope: the whole journey, from the first time a project is transcribed to a small fix in a caption that already exists.

## 1. Summary

1. **Text becomes a workspace, not a fourth tab.** A `Timeline | Text` switch in the top bar opens it over the whole window. The real timeline stays docked at the bottom, compact, with its playhead.
2. **Two faces of the same workspace.** A **guided setup** (three steps: Sources → Cuts → Captions, or one "Automatic" button) the first time a project is transcribed, and a **simple editor** every time after that. The guided setup can be reopened at any step.
3. **The person chooses what goes in.** Step 1 lists the project's files with speech; the ones checked are transcribed and put on the timeline in the order shown.
4. **The text caret is the playhead.** One position, shown in the text (a caret between words, the spoken word lit) and on the timeline strip (the playhead). Clicks never cut or restore anything by themselves.
5. **Two jobs, two tabs.** **Cut** (sentences and paragraphs; Delete removes video) and **Captions** (one line per caption; typing only changes text). This replaces today's hidden rules (double click corrects, Enter breaks a caption).
6. **"As spoken" view.** Fillers, stutters, sounds and pauses shown and marked, so the editor sees what was really said before choosing.
7. **Suggested cuts are asked for, reviewed by category, and previewed** before they are applied. They work without an assistant too (pauses, fillers by word list, sounds, exact repeats).
8. **Many features, few choices on screen.** Everything is grouped under three intents (Assemble, Tighten, Caption); each step asks one question with picture cards and a default; the rest is offered by small visual marks only when it applies (section 8).
9. **No project format change** is needed, except for translated captions (section 8.4).

## 2. How it is today, and what is wrong

| # | The user's complaint | What the code does today |
|---|---|---|
| 1 | The Text button sits with the tabs but opens a window | `Text` is the 4th button of `#leftTabs` (`web/index.html`); `showTab("script")` does not show a pane, it moves the document, the preview, the transport and the assistant into the floating `#textoWin` (`textWin` in `web/src/main.ts`). |
| 2 | No way to choose the clips that go in the edit | `buildScript` (`src/core/script.ts`) takes every audible clip on the timeline. A file not transcribed shows a "Transcribe" button in its place. Files in the library that are not on the timeline are not offered at all. |
| 3 | Selecting to cut and move is not natural | The selection is a custom set of word tokens (`web/src/ui/text-screen.ts`). A click on a pause chip cuts it at once; a click on struck words restores them; a click on a word seeks; a drag that starts on a selected word moves the selection; a paragraph moves by dragging its file tag. One paragraph per file, however long. The action bar floats at the bottom, far from the selection. |
| 4 | No timeline with a cursor; the spoken word should be lit | The spoken word does get the class `now`, but the timeline is hidden under the dimmed backdrop, so there is nothing to scrub and no cursor to see. The text caret (`caret`) and the playhead are two different things. |
| 5 | The first words of the video cannot be deleted | Not reproduced by reading the code: `deleteTokens` → `cutSource` handles a head cut (`cutStart` returns `clip.in`). See package P0. |
| 6 | The transcript should show fillers and other sounds | The words shown are the analysis' clean text (`baseWordText` → `analysis.display`): a filler the analysis blanked shows as a grey "·". Sounds (`type: "event"`) show in italics. Nothing says "this is a filler" or "this is a retake". Whisper (local) drops most fillers before we ever see them. |
| 7 | No automatic suggestion of cuts by the AI | The analysis runs silently after each transcription (`Transcripts.transcribe` in `src/server/transcribe.ts`), if an assistant is signed in. Its cuts show as a dashed underline and one button, "N suggestions", that accepts all of them. No question, no categories, no review, no preview, and no word about it when it failed. |

What is good and stays: cuts are live on the timeline with one undo step each; struck words can come back; the captions follow the cuts (`syncLinked`); corrections never cut (`transcriptEdits`); find and replace; the docked assistant with its script tools; the engine choice (`chooseEngine`).

## 3. What other editors do

| Editor | What is worth copying |
|---|---|
| **Descript** | The document is the edit. Cut words stay visible, struck, and can come back. Bulk cleanups (filler words, retakes, "edit for clarity") show each cut for review before applying. Editing media and correcting text are separate modes. The timeline with the words under the document is always there. Its own suggested order: retakes first, then fillers, then sound, then captions. Reviewers note the retake removal is aggressive (it cuts repetition meant for emphasis): review must be the default. |
| **Premiere Pro** | Two transcripts: the **source** transcript (pick passages of a file and insert them in the sequence, to build a rough cut) and the **sequence** transcript (edit what is assembled). A filter highlights pauses or fillers; delete one or all. Users keep asking for "search a phrase and delete every match". Captions are made at the end, from the final sequence. |
| **DaVinci Resolve** | Text-based editing from the media pool: select text in a source clip, append or insert it on the timeline. |
| **CapCut** | "Identify filler words" is a checkbox when the captions are generated; one click removes them. Captions are a list, one line per caption, edited like a list. |
| **Gling, AutoCut, TimeBolt** | Made for people talking to a camera: silences, fillers and bad takes found automatically, shown as a list by category with toggles; the editor only reviews. |

The patterns in common, which this design follows:

1. Choose the sources first, then edit the assembled text.
2. Cuts are never invisible: struck text, restorable.
3. Bulk and AI cuts are reviewed by category, with counts and the time saved, before they are applied.
4. Cutting video and fixing text are visibly different jobs.
5. The playhead, the lit word and a timeline are always in view.
6. Captions come last.

## 4. Where it lives: the Text workspace

- Remove the `Text` button from `#leftTabs`. Add a two-option switch in the top bar, after the project name: **Timeline | Text** (icons with tooltips, `T` keeps toggling). It reads as "another way to see the same edit", which is what it is.
- The workspace fills the window under the top bar. It is not a dialog: no dimmed backdrop, no "click outside closes". `Esc` no longer leaves it (it only clears the selection or closes a popover); `T` or the switch does.
- Other ways in, all landing in the same place:
  - library file › **Transcribe** (exists): opens the guided setup at step 1 with that file checked;
  - clip menu › **Edit by text** (exists): opens the editor at that clip's words;
  - a caption on the timeline or preview › **Open in Text**: opens the editor's Captions tab at that line;
  - an empty captions track on the timeline: a small "caption" icon button that opens the guided setup.
- Layout (both faces share it):

```
┌─ ChrisCut  project ▾  ↶ ↷   [ Timeline | Text ]                       render  ✦ ─┐
├───────────────────────────────────────────────┬─────────────────────────────────┤
│  ① Sources     ② Cuts     ③ Captions          │                                 │
│ ───────────────────────────────────────────── │            preview              │
│                                               │       (real captions)           │
│            document / step content            │                                 │
│                                               │  ◀◀  ▶  ▶▶   00:41 / 02:58      │
│                                               ├─────────────────────────────────┤
│                                               │  side panel: Suggestions │ ✦    │
├───────────────────────────────────────────────┴─────────────────────────────────┤
│ ▼ 00:41                                                                          │
│ words   Olá pessoal │ hoje vamos ░░░░ falar de edição │ é muito fácil            │
│ speech  ▁▃▆▇▅▂▁▁▃▇▆▅▃▁▁▁▁▂▅▇▆▃▁▂▅▆▇▅▃▂▁▁▃▅▇▆▃▁                                │
│ captions ▭▭▭▭ ▭▭▭▭▭   ▭▭▭▭▭▭ ▭▭▭▭                                                │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- The bottom strip is the **real timeline component** in a compact "text" mode (same zoom, same playhead, same scrub), plus a new **words lane** over the speech track: each word at its time, cut stretches hatched, clip boundaries as thin marks. Dragging its top edge up brings the full timeline with every track. It is the same object as in the Timeline workspace, so nothing has to be kept in sync.
- The right column's lower panel has two tabs: **Suggestions** (section 7) and the **assistant** (the same docked `ChatPanel`, context `"text"`).

## 5. The first time: guided setup

It opens by itself when the Text workspace is opened and no clip on the timeline has a transcript and the project has no captions. Otherwise the editor opens. A "guided setup" icon button in the editor's toolbar reopens it, at the step that makes sense (new files without a transcript: step 1; else step 2).

Rules for every step: it can be skipped; "Back" never loses work; everything a step applies is one undo step; closing the workspace mid-way and coming back returns to the same step (remembered per project file in `localStorage`, next to the scroll and caret already kept there). The step bar at the top is clickable. Text on screen follows the house rule: a short title per step, the rest in tooltips.

### Step 1 · Sources

```
 What goes in the edit?                                    ⚙ language: auto ▾
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ ⋮⋮ ☑ ▶ [thumb] take-01.mp4      2:14   on the timeline        ✓ transcribed │
 │ ⋮⋮ ☑ ▶ [thumb] take-02.mp4      1:58   on the timeline                      │
 │ ⋮⋮ ☑ ▶ [thumb] entrevista.mov   6:40   will be added at the end             │
 │    ☐ ▶ [thumb] b-roll-rua.mp4   0:32   no speech found                      │
 │    ☐ ♪ trilha.mp3               3:05   music                                │
 └──────────────────────────────────────────────────────────────────────────┘
   ☁ Online · ElevenLabs      💻 Local · Whisper            [ Transcribe 3 files · 10:52 ]
```

- Lists every video and audio file of the project (library), not only what is on the timeline. Each row: checkbox, a play button that previews the file in the preview area, thumbnail, name, duration, a state mark.
- It opens with what is already on the timeline, checked and in timeline order. The other files of the project come below, unchecked, to add. If the timeline is empty: every video checked. "No speech found" comes from the speech detection already cached per file (`src/core/speech.ts`); music from the asset type and the Music folder.
- The order of the checked rows is the order in the edit; drag `⋮⋮` to change it. Files already on the timeline keep their place unless the person drags them (then their clips move, with ripple, like a paragraph move today).
- A checked file that is not on the timeline is added at the end of the speech track when the step is confirmed (what `transcribeAsset` in `main.ts` already does for one file).
- An unchecked file that is on the timeline is not removed; it is simply not transcribed, and in the document it shows as one slim line ("b-roll-rua.mp4 · 0:32", with a transcribe icon), not as a big placeholder.
- The engine cards are today's `chooseEngine`, shown once for the whole batch. The Whisper card's tooltip says it leaves out most fillers and sounds (see section 6.4).
- A drop zone and an "add files" icon button import from here (same as the library).

### Step 1, continued · while it transcribes

Transcribing is not a step of its own: it happens inside step 1 after the button, and the step bar shows its progress (spinner with %).

- One row per file with its progress (the job's stage and %), cancel per file. Files are queued as today.
- As soon as the first file is done its text shows underneath, readable and playable (click a word: it plays from there). Nothing is editable yet except correcting a word.
- While it runs, the question of step 2 (which cleanups) is already shown, so the wait is used. When every file is done, "Next" lights up; if the person already answered, the suggestion job starts by itself.
- An error on one file does not block the others; the row shows the error and a retry icon.

### Step 2 · Cuts

```
 Clean up                                    4:12  →  2:58   (−1:14)
 ┌ What to look for ─────────────────────────────────────────────┐
 │ ( ) Light      pauses, fillers, sounds                        │
 │ (•) Standard   + mistakes and repeated takes                  │
 │ ( ) Tight      + digressions                                  │
 │ ( ) Summary    only the passages that carry the story         │
 │ ☐ at most [ 60 s ]                                            │
 │ extra instructions for the assistant: [                    ]  │
 │                                   [ ✦ Suggest cuts ]   skip → │
 └───────────────────────────────────────────────────────────────┘
```

The step always asks; nothing is analysed for cuts before the person presses "Suggest cuts". **Summary** is a different request to the model: instead of removing what is bad, it picks the passages to keep (hook, main points, closing) and proposes cutting the rest, shown as one more category. **At most** works with any level: the model ranks what is left and proposes extra cuts until the length fits.

After "Suggest cuts" the document shows in the **As spoken** view with every suggestion colored by category, and the Suggestions panel opens (section 7) with the categories, counts and time saved. The person reviews, then "Apply N cuts" (one undo step) and goes on. "Skip" goes to step 3 with nothing cut; the suggestions stay available in the editor.

Without an assistant signed in, Light still works in full (it needs no model). Standard and Tight show a small warning mark whose tooltip says what is missing, with a link to the assistants panel.

### Step 3 · Captions

- The Captions tab of the editor (section 6.3) with the caption look bar (`caption-bar.ts`) open on its style cards: lines, animation, font. The preview plays with the real captions.
- First a choice of what to caption, as cards with a small preview:
  - **Everything**: every word said (today's captions).
  - **Key words only**: the assistant picks the words and short phrases that carry the narrative (numbers, names, the point of each sentence) and only those appear, each with an entrance animation, at the time it is said. The picked words show highlighted in the document; a click on any word adds or removes it. They are ordinary caption items (one per word or phrase) with the caption animation, so no format change; a custom animation can be asked from the assistant as today ("+ ask the AI").
  - **None**.
- A short checklist as icons with tooltips, each jumping to the next case: words the clean-up pass changed, lines too long for the chosen style, names fixed by "replace all".
- "Create captions" makes them for every transcribed clip that has none (`captionsFromScript`), and the setup ends in the editor. "No captions" ends it too.

## 6. Every time after: the editor

```
 [ ✂ Cut | ▭ Captions ]   view: Clean ▾   ⌕   ⏸ >1.0 s   ✦ 12   ⟲ guided setup      2:58 (−1:14)
 ───────────────────────────────────────────────────────────────────────────────────────────────
  0:00  🎬 take-01.mp4
  ⋮⋮    Olá pessoal, hoje vamos falar de edição. ⏸1.8  E é muito mais fácil do que parece.
  0:14
  ⋮⋮    A primeira coisa é escolher o que fica. ~~A primeira coisa é, é escolher~~ ✂2.1
  0:31  🎬 entrevista.mov · #1
  ⋮⋮    …
```

### 6.1 One position: the caret is the playhead

- The playhead shows in the text as a caret **between** two words while paused, and as the lit word while playing (stronger than today's `now`: full accent background, and the words already said in the current sentence slightly dimmed, karaoke style).
- A click in the text puts the caret at the nearest word boundary and seeks there. Arrow keys move the caret and the playhead together (`←/→` a word, `Ctrl+←/→` a sentence, `↑/↓` a line). `Space` plays from the caret. Scrubbing the timeline strip moves the caret in the text and scrolls to it.
- "Follow" (auto-scroll while playing) stays, on by default; scrolling by hand pauses it until the next seek.
- Selecting text shows the same range on the words lane; dragging a range on the words lane selects those words in the text.

### 6.2 Cut tab: selection and edits like a word processor

**The document is made of sentences and paragraphs**, not one paragraph per file. A paragraph ends at a clip boundary, a speaker change or a silence over the pause threshold; a sentence ends at closing punctuation from the clean text. Pure, in `src/core/script.ts` (blocks get `sentences`). Each paragraph has, in a left gutter, its time and a `⋮⋮` handle; a file's name shows once, above its first paragraph.

**Selecting**

| Gesture | Result |
|---|---|
| click | caret there, seek (never an edit) |
| drag, from anywhere including blank space and line ends | selects whole words; auto-scrolls at the edges |
| double click | the word |
| triple click | the sentence |
| click on `⋮⋮` | the paragraph |
| `Shift` + click, `Shift` + arrows, `Ctrl+Shift` + arrows | extends by word / sentence |
| `Ctrl+A` | everything |
| small handles at both ends of a selection | adjust by a word |
| click on a pause chip, a sound, struck text | selects it (today it edits at once) |

**The action bar floats next to the selection** (above its first line), not at the bottom of the screen. Icon buttons with tooltips and keys: play selection (`Shift+Space`), cut (`Del`), restore (when struck), copy, cut to clipboard, paste, correct text (`F2`), caption break, ask the assistant (sends the selection as context to the docked chat). Hovering a pause chip or a struck stretch shows a single quick icon (cut / restore), so the one-click path still exists but is explicit.

**Cutting**: `Del` or `Backspace` on a selection cuts it from the video and closes the gap, as today. With no selection, `Backspace` selects the word before the caret and `Del` the word after (first press selects, second cuts), so a stray key never removes video. After a cut the playhead sits at the join and a 2-second "play the join" starts if "preview cuts" is on (toolbar toggle, on by default): the person hears whether the cut is clean.

**Struck text**: shown inline by default. The view menu has "hide cuts": each cut stretch becomes a small `✂ 2.1 s` marker that expands on click. Restoring is always the same action (select, restore).

**Moving**

- Drag a selection: a ghost with the first words follows the pointer and an insertion caret shows between words (exists; keep).
- `⋮⋮` drags the paragraph; a multi-paragraph selection drags as one.
- `Alt+↑ / Alt+↓` moves the selected sentences (or the paragraph at the caret) one paragraph up or down.
- `Ctrl+X` then `Ctrl+V` at the caret, as today.
- Every move is one undo step and uses today's `moveTokens` / `moveBlock`.

**Find**: as today, plus a **"cut all N"** button next to "replace all" (cuts every match from the video, one undo step). This is the "delete every 'you know'" people ask Premiere for.

**Correcting a word** still works here (`F2` or the pencil in the action bar), for a quick fix without changing tab.

### 6.3 Captions tab: one line per caption

For the second job (what the captions say and how they break), and for fixing a caption that already exists.

```
 0:00.4  Olá pessoal, hoje vamos
 0:02.1  falar de edição.
 0:05.8  E é muito mais fácil                 ⚠ 34 > 28
 0:07.9  do que parece.
```

- Each line is one caption item, as it will show, with its start time in the gutter. The caption look bar sits above the preview as today.
- It behaves like a plain text editor, and **nothing here ever cuts video**: typing fixes the text (`correctWords`); `Enter` splits the line at the caret; `Backspace` at the start of a line joins it with the one before (`setCaptionBreak`); `Tab` goes to the next line.
- A line longer than the style allows gets a warning mark (`captionMaxChars`). A word the person changed keeps today's dotted underline.
- Clips with a transcript and no captions show a single "create captions" line in their place.
- Find and replace works here as text only (no "cut all").
- **A small fix from the timeline does not need this workspace**: a double click on a caption in the preview or timeline edits its text in place (inspector for timing). "Open in Text" from the caption's menu comes here, at that line.

### 6.4 View: Clean or As spoken

A menu in the toolbar, remembered. It changes only what the Cut tab shows, never the captions.

- **Clean** (default in the editor): today's text. Fillers that the clean-up pass blanked are hidden altogether (no grey dots), sounds hidden, pauses over the threshold shown.
- **As spoken** (default in guided step 2): the verbatim words, with marks:

| Mark | Looks like | From |
|---|---|---|
| filler ("é…", "tipo", "né", "uh") | muted, wavy underline | the analysis, or the word list of the language |
| stutter, false start ("a-a-amanhã", "eu vou, eu vou") | muted, dotted underline | the analysis; exact repeats without it |
| sound ("(risos)", "(tosse)") | chip with an icon | `type: "event"` words |
| pause | chip with its length; every pause over 0.3 s in this view | word gaps |
| repeated take | a bracket in the gutter joining the takes: "take 1 · take 2 · take 3 ✓" | the analysis (`repeticao`) |
| unsure word | faint dashed underline | engine confidence, when the engine gives it |

  The view menu has a checkbox per kind of mark.

- **Data**: `Transcript.words` is already verbatim. What is missing is the classification. Add `marks` to `TranscriptAnalysis` (word id → kind, plus take groups). It lives in the transcript cache (`.chris-cache/<transcripts>`), **not in the `.chris`**, so no format version change. Without an analysis, a pure fallback in `src/core` marks fillers from a small per-language word list, exact repeats, sounds and pauses.
- **Engines**: ElevenLabs Scribe is verbatim and tags sounds (`tag_audio_events` is already on). Whisper normally leaves fillers out; worth one experiment with an initial prompt full of disfluencies, which usually makes it keep them. If it does not, the Whisper card says so in its tooltip and the As spoken view shows a small mark explaining the transcript came without fillers.

## 7. Suggested cuts: ask, review, preview, apply

**When they are offered**

- Guided step 2.
- The `✦` button in the editor toolbar, always there (with the number of pending suggestions when there are some).
- When a transcription started outside the guided setup ends: a chip at the top of that file's first paragraph, "suggest cuts", dismissable. Nothing runs without being asked.

**What runs** — today's single silent analysis is split in two:

1. **Clean text** (punctuation, capitals, obvious recognition fixes, the marks of 6.4): still automatic after a transcription when an assistant is signed in, because captions need it. Cheap, one pass.
2. **Cuts**: only on request, with the level (Light / Standard / Tight), an optional target length and free instructions. `POST /api/transcripts/:assetId/analyze` already takes `instructions`.

Offline detectors (pauses, word-list fillers, sounds, exact repeats) need no assistant and always run with the request, so "Light" works for everyone.

**The Suggestions panel**

```
 Suggestions                       4:12 → 2:58
 ☑ ⏸ Pauses over [1.0 s]      23    −0:41
 ☑ 〰 Fillers                  17    −0:09
 ☑ ⟲ Repeated takes            4    −0:52     ▸
 ☑ ✗ Mistakes                  6    −0:11
 ☐ ♪ Sounds                    3    −0:04
 ☐ ⤴ Off topic                 2    −0:27
 ─────────────────────────────────────────
 ▸ 0:14  "A primeira coisa é, é escolher"     repeated; kept the 2nd take    ✓ ✗
 ▸ 0:52  "tipo"                               filler                          ✓ ✗
   …
                          [ Apply 50 cuts ]
```

- Categories are today's `CutReason` values. A checkbox turns a whole category on or off; the totals and the "after" length update live. The pause threshold lives here (it replaces the separate pause popover).
- Under the list, one toggle: **disguise the jumps** (section 8.2), lit when the checked cuts leave jump cuts.
- Each suggestion in the text has its category's color; the list and the text select each other.
- **Preview before accepting**: `▸` plays from 2 s before to 2 s after, skipping the cut, without changing the project (the engine jumps the playhead). `J / K` go to the next / previous suggestion, `Y` accepts, `N` rejects, `P` previews.
- A suggestion the model was not sure of (`enabled: false` today) starts unchecked and shows after the sure ones.
- **Repeated takes** open as a small group: every take listed with a play button, the kept one marked; choosing another take moves the cut. This is the case where automatic tools get it wrong most, so the choice is one click.
- "Apply" cuts what is checked in one undo step. Rejected and unchecked suggestions are remembered as dismissed (in `localStorage` per project, by analysis date and cut id) so they do not come back until a new analysis.
- **The docked assistant uses the same list**: when asked for cuts in the chat, its `cut_script_ranges` calls arrive as pending suggestions (category "assistant") to review, unless the person asked it to cut directly. One place to review everything a machine proposed.

## 8. Offering all of this without tiring the person

There are many features. The rule: **the person never sees a list of features.** They see one question at a time, a default already chosen, and small marks that appear only where something applies.

### 8.1 Three groups, the same everywhere

Every feature belongs to one intent. The guided steps, the editor's `✦` menu and the assistant's quick prompts all use the same three groups, with the same icons and colors.

| Group | The question | Main choice (cards) | Offered by a mark, only when it applies |
|---|---|---|---|
| **Assemble** | What goes in, in what order? | the sources list | pick passages of a long file; outline |
| **Tighten** | How much to cut? | Light · Standard · Tight · Summary | maximum length; pick the take; disguise the jumps |
| **Caption** | What shows on screen? | Everything · Key words · None | other languages |
| after it is done | | | highlights for short videos |

### 8.2 The patterns

- **Automatic or step by step.** The guided setup opens on one screen with two big cards. **Automatic** runs the three steps with the defaults (what is on the timeline, Standard cuts, disguise the jumps, captions of everything in the project's style) and lands in the editor with the suggestions waiting for review: one click, then only reviewing. **Step by step** walks the three steps. The last choice is remembered.
- **One question per step, answered with picture cards.** Three or four cards, each a small looping preview (like the caption animation cards that exist), the usual one pre-selected, one primary button. No paragraphs of explanation: the name, the picture, a tooltip.
- **Options are chips under the cards**, off by default, each an icon and two words ("≤ 60 s", "disguise jumps", "+ English"). A chip glows when the app sees it would help (below).
- **Marks instead of sentences.**
  - Step bar: check, spinner with %, a dot when a step has something waiting.
  - `✦` in the toolbar: the number of suggestions waiting.
  - Length meter in the toolbar: a bar, current length against the maximum if one was set; red past it.
  - Words lane on the timeline: a thin colored tick per pending suggestion, by category, so the person sees where the video has problems before reading anything.
  - Gutter of the text: take brackets, outline titles, caption length warnings.
- **Offers appear where and when they apply, once.** A small chip in place, dismissable, never a dialog:

| The app notices | The offer | Where |
|---|---|---|
| a file longer than 3 minutes in the sources | "pick passages" mark on its row | step 1 |
| repeated takes found | "3 repeated takes" chip that opens the take groups | Suggestions panel, gutter |
| the cuts leave 3 or more jump cuts on the same file | the "disguise the jumps" chip glows | step 2, Suggestions panel |
| a maximum length is set and the edit is over it | the meter turns red; a click proposes what else to cut | toolbar |
| an edit longer than 2 minutes, captions done | "highlights" chip | end of the guided setup, `✦` menu |
| an outline exists | outline rail icon gets a dot | text gutter |

- **The editor's toolbar stays short**: `Cut | Captions`, the view menu, find, `✦`, the length meter. The `✦` menu holds every assisted action, in the three groups; nothing else gets a button.
- **Everything proposed by a machine lands in the same review** (the Suggestions panel), whatever feature asked for it.

### 8.3 The accepted features, and where each one lives

| Feature | Group | How it shows |
|---|---|---|
| **Maximum length** | Tighten | Chip "≤ N s" in step 2 and in the Suggestions panel; the meter in the toolbar. The model ranks what is left and proposes more cuts until it fits (category "to fit"). |
| **Pick the take** | Tighten | Take groups: bracket in the gutter, each take with a play button, the kept one marked; one click changes it (section 7). |
| **Disguise the jumps** | Tighten | One toggle. On "Apply", each side of a jump cut on the same file alternates a slight zoom (100% / 108%, centered on the frame; the value is one scrub field in the toggle's popover). Plain clip scale, no format change. Turning it off removes only the zooms it made. |
| **Outline** | Assemble | The clean-text pass also titles the sections (kept in the transcript cache). A collapsible rail left of the text: click jumps, drag moves the whole section (today's `moveBlock` over several paragraphs). |
| **Pick passages of a file** | Assemble | In the sources list, a row's "open" icon shows that file's own transcript (transcribing it first if needed) in place of the document. Select the good passages, "add to the edit" appends only those; passages already in the edit show marked. A file used this way is listed as "3 passages" instead of whole. |
| **Highlights** | after | `✦` › Highlights: the assistant proposes 3 passages (20 to 60 s) as cards with a title and a play button. A card's action saves that passage as a new project next to this one (same media, cuts and captions kept), to finish and export on its own. |
| **Key-word captions** | Caption | The "Key words" card of step 3 (section 5). |
| **Other languages** | Caption | Chip "+ language" in the Captions tab. See 8.4. |

Not doing: glossary, "cover this with…", speakers.

### 8.4 Translated captions need a format decision

A caption item holds one text today. Two ways:

1. **Export only** (no format change): translate at export time into an extra `.srt` per language, and optionally render one video per language. Nothing to edit in the app.
2. **In the project** (format change: bump `DOC_VERSION`, add-only): each caption item gains optional texts per language and the project a list of languages; the Captions tab gets a language switch, the preview and the render show the chosen one, the person can fix a translation by hand.

**Decided by the user: 1, export only.**

## 9. Work packages

Each is meant for one agent, in this order. All of them: texts through `t()` in the four languages, the no-text-clutter rule, shortcuts in both `web/src/main.ts` and `web/src/ui/shortcuts.ts`, the user guide in `docs/guide`, and the `chriscut-subtitles` skill kept current.

| # | Package | Main files | Tests |
|---|---|---|---|
| P0 | **Bug: the first words cannot be deleted.** As reported: the first sentence of an already transcribed text selected with the mouse, then the scissors icon of the action bar; nothing happened; the same on later sentences worked. Reproduce first in the UI test (through the bar's buttons, `script-delete` and `script-cutsel`), then fix. Also: the bar has two scissors-like icons (`razor` deletes, `split` cuts to the clipboard); P2 gives them distinct icons. Cases to try: the first word alone; the first N words; a leading pause chip plus the first words; `Ctrl+A` then `Shift+→` back; a clip whose `in` > 0; a clip at another speed; captions linked to the clip; a clip on another track starting at 0 (music); two clips of the same file. Suspects, in order: `store.apply` refusing the result (a validation failure would be silent here); the head-cut branch of `cutSource` (the tail takes the clip's id); the drag starting on the first word being taken by the paragraph tag or losing focus so `handleKey` returns early. | `src/core/script.ts`, `web/src/ui/text-screen.ts` | `test/script-core.test.ts`, `test/script-ui.test.ts` |
| P1 | **Workspace shell.** Top bar switch, full-window layout, compact timeline docked with the playhead, entries from the library / clip / caption. Removes `#textoWin` and the tab button. | `web/index.html`, `web/src/main.ts`, `web/src/style.css`, `web/src/ui/timeline.ts` | `test/script-ui.test.ts`, the Electron app test |
| P2 | **Selection and caret.** Caret = playhead, sentences and paragraphs, the gesture table of 6.2, floating action bar, no edit on click, play the join, "cut all" in find. | `src/core/script.ts` (sentences, pure), `web/src/ui/text-screen.ts` | `test/script-core.test.ts`, `test/script-ui.test.ts` |
| P3 | **Words lane** on the compact timeline, two-way selection with the text, stronger lit word. | `web/src/ui/timeline.ts`, `web/src/ui/text-screen.ts` | `test/script-ui.test.ts` |
| P4 | **As spoken view and marks.** `marks` in the analysis (cache only), the pure fallback detectors, the view menu; the Whisper prompt experiment. | `src/core/transcript.ts`, `src/core/script.ts`, `src/server/transcript-analysis.ts`, `src/server/whisper.ts` | `test/script-core.test.ts`, `test/transcription-ui.test.ts` (fake agent, fake whisper) |
| P5 | **Suggestions panel.** Analysis split (clean text automatic, cuts on request with level / target / instructions), offline detectors, categories, preview-skip, keys, take groups, dismissed memory, assistant proposals as suggestions. | `src/server/transcribe.ts`, `src/server/transcript-analysis.ts`, `src/server/chat.ts`, new `web/src/ui/suggestions.ts` | `test/chat-text.test.ts`, `test/transcription-ui.test.ts` |
| P6 | **Captions tab.** Line-per-caption editor over `correctWords` / `setCaptionBreak`, length warnings, in-place edit from the preview and timeline. | `web/src/ui/text-screen.ts` (or a new `caption-lines.ts`), `src/core/script.ts` | `test/script-ui.test.ts` |
| P7 | **Guided setup.** The Automatic / Step by step screen and the three steps, with the cards, chips and marks of section 8.2, built from P4 to P6; first-run detection; resume; the sources list with batch transcription and ordering. | new `web/src/ui/text-setup.ts`, `web/src/main.ts`, `src/server/transcribe.ts` (batch) | new `test/text-setup.test.ts` |
| P8 | **Tighten extras**: maximum length with the meter, disguise the jumps. | `src/server/transcript-analysis.ts`, `src/core/script.ts` (zoom at joins, pure), `web/src/ui/suggestions.ts` | `test/script-core.test.ts`, `test/preview.test.ts` (zoom holds in render and preview) |
| P9 | **Assemble extras**: outline rail, passage picker. | `src/server/transcript-analysis.ts`, `web/src/ui/text-setup.ts`, `web/src/ui/text-screen.ts` | `test/script-ui.test.ts`, `test/text-setup.test.ts` |
| P10 | **Key-word captions** (the picker and the assistant's choice of words). | `src/core/script.ts`, `src/server/chat.ts`, `assets/agent-skills/chriscut-subtitles` | `test/chat-text.test.ts`, `test/script-core.test.ts` |
| P11 | **Highlights**, then **translated captions** (export only first). | `src/server/transcript-analysis.ts`, `src/core/srt.ts`, `web/src/ui/export.ts` | their own tests, fake agent |

P0 can start now. P1 and P2 do not depend on each other. P7 comes last because it only arranges what the others build; until then the editor already answers complaints 1 and 3 to 7.

## 10. Decisions

Answered by the user:

1. **Full-window workspace** with the timeline docked (section 4).
2. **Step 1** loads what is on the timeline, lets the person add other files and change the order of the clips.
3. **Cuts are analysed only when asked, and the person is always asked** (step 2, and the chip after a transcription outside the guided setup). The offer includes Summary, a maximum length and, for captions, key words only.
4. **Whisper without fillers** is accepted if the prompt experiment fails.
5. **Bug P0**: details in the package.

6. **Extras accepted**: pick the take, disguise the jumps, outline, pick passages of a file, highlights, translated captions (plus maximum length, summary and key-word captions from answer 3). Not doing: glossary, "cover this with…", speakers.
7. **The offer must not be long or tiring**: grouped, with visual marks (section 8).
8. **Translated captions**: export only (section 8.4).

## Sources

- Descript: [Edit for clarity](https://www.descript.com/ai/edit-for-clarity), [Remove retakes](https://descript.com/ai/remove-retakes), [Removing filler words](https://www.descript.com/use-cases/removing-ums-and-filler-words-from-a-recording), [Underlord primer](https://www.descript.com/blog/article/underlord-ai-video-editor-primer), [review by Chase Jarvis](https://chasejarvis.com/blog/descript-underlord-ai/)
- Premiere Pro: [Overview of Text-Based Editing](https://helpx.adobe.com/lt/premiere/desktop/edit-projects/edit-video-using-text-based-editing/overview-of-text-based-editing.html), [Filler words and pauses (beta announcement)](https://community.adobe.com/t5/premiere-pro-beta-discussions/now-in-beta-filler-words-and-other-text-based-editing-updates-in-premiere-pro/td-p/14081508), [request: search and delete any word](https://community.adobe.com/t5/premiere-pro-discussions/search-and-delete-any-word-not-just-filler-words/td-p/14606534), [RedShark: deleting pauses and filler words](https://www.redsharknews.com/how-to-delete-pauses-and-filler-words-with-text-based-editing)
- CapCut: [Filler word remover](https://www.capcut.com/tools/filler-words)
- Comparisons: [Soundstripe: text-based editing tools](https://soundstripe.com/blogs/the-6-best-ai-text-based-editing-tools-for-video-editing), [Opus: tools to remove filler words](https://www.opus.pro/blog/best-tools-to-remove-filler-words-from-video), [Riverside: AI video editors](https://riverside.com/blog/best-ai-video-editor)

## 11. After the prototype review (overrides the sections above where they differ)

The clickable prototype (in Portuguese) is the reference for layout and labels. The user's review changed these points:

1. **Step footer.** Every guided step ends in the same footer, separated by a line: "Back" on the left, one large "Next step" button on the right naming what it does ("Transcribe 2 files · 8:38"), an optional secondary action beside it. The step's own content never holds the button that advances.
2. **Finish.** The Text workspace's top bar has a green "Finish and go to the timeline" button on every screen, in place of Render (Render shows only in the Timeline workspace). The last guided step also offers "Create captions and go to the timeline".
3. **Assistant visible by default.** The right column is the preview on top and the assistant under it, on every screen, with a "collapse" button (remembered). In each guided step and for the current selection in the editor, the assistant shows three ready-made suggestions for that step. In the editor the lower panel has two tabs, Assistant (default) and Suggestions.
4. **Compact timeline.** It has its own "Play from here" button and time; scrubbing plays sound and shows the captions in the preview. Before transcription it shows the clips lane and the waveform only; after, words, speech and captions lanes, the captions lane at the same height as the words with the text inside each block. "See every track" expands it.
5. **"Only passages"** is a button on every checked source row, not only on long files; long files (over 3 minutes) get it highlighted.
6. **Desired final length** is a visible control in the Cuts step (None, 30 s, 60 s, 90 s, 3 min, or typed), not a chip. The model cuts or summarizes until the edit fits. The `chriscut-subtitles` skill must describe it, so the assistant does the same when asked in the chat.
7. **No take picker.** Repeated passages are a plain category; the model decides which take is best and says so in the suggestion's note. A person who disagrees rejects that suggestion. (Drops "Pick the take" from 8.3 and the take groups from 6.4 and 7.)
8. **The pause cut stays one click.** In the Suggestions panel each category row has its own "cut" button; the pauses row carries the threshold field and works without a model. The editor toolbar keeps a "Pauses > 1.0 s" button that does the same.
9. **Captions step is a full style screen.** Segmented choice (Everything / Key words / None), then: **My styles** (named presets holding lines, animation, font, colors, outline, position and size; "save current style"; one is the default used by Automatic and by new projects; stored in user settings, extending today's single "my default"), **Lines** cards, **Animation** cards that play for real (plus the assistant-made ones and "ask the AI"), and every **Text** field (font, size, color, highlight color, outline, shadow, letter spacing, box, uppercase). The editor's Captions tab opens the same screen from "Style and animation".
10. **Edit tools always visible.** A "selection" row under the editor toolbar holds every action with icon and label, greyed when it does not apply: Listen, Remove from the video, Restore, Copy, Cut to move, Paste here, Correct word, Ask the AI. Next to the selection only the two most used float (Remove from the video, Listen). "Remove from the video" (trash icon) and "Cut to move" (scissors) must never look alike: this confusion is part of bug P0's report.
11. **Selecting is click and drag, nothing else required.** The pointer over the text is the I-beam. Shift and Ctrl variants remain as extras, never as the only way.
12. **Buttons carry labels** in this workspace's toolbars (icon and short text), an accepted exception to the icons-only habit, because the actions are many and new. Tooltips still explain.
13. **The spark icon means the assistant, and only the assistant.** Pending suggestions use a lamp icon and the label "Suggestions · N"; the grouped actions menu is "More actions".
14. **"Guided setup"** in the editor toolbar is labelled, not a bare wand.

### Second review round (overrides the list above where they differ)

15. **Sources list order is the edit order.** Checked rows are numbered; no "added at the end" wording. A file not yet on the timeline is just marked "new". Every checked row has the same "Only passages" button, right-aligned, with no special look for long files.
16. **The compact timeline has no hint text.** Applied cuts show on the words lane as a thin mark, not as a block: the stretch is no longer in the video, so playback passes straight through. Pending suggestions (review screen) show as colored blocks and still play, unless "listen to the cut" is used. The captions lane appears only once captions exist.
17. **Cuts step has five cards**: Manual (no suggestions, same as the former "skip"), Light, Standard, Tight, Summary. **The desired length exists only inside the Summary card** (replaces item 6 above and the "maximum length with any level" idea): the model summarizes to fit that time. No length meter outside Summary.
18. **The outline is not an option of the Cuts step.** It changes nothing in the video; it is made by the clean-text pass and only shows as the navigation rail of the text editor.
19. **View switch** is a two-option control, "Clean | As spoken", in the review screen and the editor toolbar; it changes what the text shows and never cuts.
20. **Captions step**: "Words per line" gains **Automatic** (as many words as fit the caption width at the current font size), the default, besides fixed numbers; check whether `subtitles.style` can already express it, else it is a format addition. **No position field**: position and size are set on the preview (drag the caption to move it, pull a corner to change the font size), in this step and in the editor. A saved style holds everything, animation included, and one style is marked **default** ("make this the default").
21. **Pause threshold default**: the user says the default is 10 s; the code has 1 s on the Text screen (`PAUSE_DEFAULT`) and 5 s in the assistant's tools. To be confirmed with the user before implementing.

### Third review round (overrides everything above where they differ)

22. **Three fixed columns, never stacked.** Every Text screen is content | preview | assistant, side by side: the preview has its own column (with its play button) and so does the assistant. Neither ever drops under the content; on a narrow window the content column shrinks and scrolls, the two side columns keep their place (the assistant can still be collapsed). Replaces "preview on top and the assistant under it" in item 3. In the editor the assistant column carries the Assistant | Suggestions tabs.
23. **Loading states for everything that waits on a model** (the user missed them; the prototype has a board with the six patterns). The rule: always say what is being done, for how long (a percentage when it can be known) and offer Cancel; show it where the result will appear, never as a modal that blocks the screen; reading, listening and editing stay available.
    1. *Quick actions* (suggest the best passages, ask the AI about a selection): the button itself becomes spinner + "Looking for passages… 0:06" + cancel, then shows the result with Undo.
    2. *Whole steps* (cut suggestions, Automatic): a card with the stages, each getting a check and its count; partial results already show in the text and on the timeline. Pauses are listed first and are instant, with no model.
    3. *Lists and cards* (highlights): skeleton cards in the place of the ones to come.
    4. *Key-word captions*: caption lines resolve one by one, with "12 of 41 lines".
    5. *Leaving the screen*: a chip in the top bar ("AI working · 2") lists what is still running, each with cancel, turning into a check when done.
    6. *Slow or failed*: past the usual time, offer "go on without waiting"; on failure, say why, with "Try again" and a path that needs no model ("go on and cut by hand").
24. **New screens in the guided setup.** *Automatic working*: right after choosing Automatic, three stage cards (Transcribe, Find cuts, Create captions) with done / running / queued, the detail of the running stage, Cancel, and "Switch to step by step" (keeps what is ready); the review opens by itself when it ends. *Finding cuts*: after "Find the cuts" in the Cuts step, the same stage card over the transcript; the paragraph being read pulses, the part of the compact timeline not read yet is dimmed, marks appear as they are found; Cancel, or "Go on to the captions without waiting" (the analysis continues and the editor's Suggestions button announces it). The footer's next button is grey with a spinner and "opens by itself when done". The transcription screen uses the same per-file states (done, running with % and time left, queued).
25. **The review of the cuts is one rule: struck through leaves the video.** It replaces the checkbox + per-row "cut" button + one-by-one boxes of items 8, 16 and 19 (the user found the step unclear).
    - Every suggested cut arrives already struck through in the text (in its category color) and hatched on the timeline. Nothing is cut for real until "Apply N cuts".
    - Six **switches** at the top, one per category (Pauses with its threshold field, Fillers, Repetitions, Errors, Sounds, Off topic), each with count and time saved. On: every passage of that category is struck. Off: they return to normal text with a dotted underline of the category color. Pauses still need no model and re-mark instantly when the threshold changes.
    - A single cut is decided **in the text**: clicking a struck passage opens a small label with the reason ("Repetition · the AI kept the 2nd take") and two buttons, "Listen without it" and "Keep in the video". A kept passage shows the dotted underline.
    - Previous / next arrows with "cut 7 of 52" walk through them. The final duration updates with every switch or passage.
    - No Clean / As spoken switch on this screen (it always shows what was spoken); the switch stays in the editor toolbar.
    - Footer: "Don't cut anything" (suggestions stay available from the editor's Suggestions button) and "Apply N cuts" (one undo step).
26. **Captions step details.**
    - Animation cards **play on hover**, in the card and in the preview, with no click and no on-screen note; a click selects.
    - **Font** opens the Photoshop-style font menu the app already has (each family drawn in its own face, with search), using the caption's own words as the sample; hovering a family previews it in the preview.
    - **Outline, Shadow, Background box and Uppercase are switches.** When on, the item's options appear beside it: Outline color and width; Shadow color and strength; Background box color and opacity. When off, only the switch shows. Check what `subtitles.style` already holds for shadow color and box opacity; anything missing is a format addition (one `DOC_VERSION` bump for the release).
    - The style buttons sit in the "My styles" title row: Save as style, Make default, Rename or delete.
27. **The outline is dropped.** The user sees no use for topic titles once back on the timeline. Remove the outline rail, the outline row of 8.3, its part of P9 and item 18; dragging a paragraph by its gutter handle stays.
28. **No "Guided setup" button in the editor** (removes item 14) and no "Redo the journey" in More actions: going back to one step (sources and order, passages, suggest cuts, fit to a length, style and animation…) is done through More actions. The guided setup still opens by itself the first time a project enters the Text workspace.
29. **Compact timeline controls**: an icon-only play button (tooltip "Play from here (Space)") and, right beside it on the same line, the icon-only "See every track" button, then the time. No labels.
30. **Pause threshold default** is still open (item 21): the prototype shows 1 s.
