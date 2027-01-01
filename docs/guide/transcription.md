# Transcription and editing by text

[← Guide](README.md) · [README](../../README.md)

ChrisCut has two modes, switched at the top bar, right after Undo: **Timeline** and **Text** (or **T**). Text mode is a full-screen workspace for spoken videos: it transcribes, lets you cut the video by deleting words, and makes the captions. The preview and the assistant stay in their own columns at the side, and a compact timeline runs along the bottom. Everything happens on the same project and the same undo history: switching modes never loses anything, and **Ctrl+Z** undoes a whole decision in one step (applying 52 cuts is one undo).

The rule of the whole mode: **nothing is cut by the AI without your review.** The AI only proposes; you see every proposal struck through and press one button to apply it.

## Getting there

- **Text** in the mode switch (or **T**, when you are not typing in a field).
- On the timeline, right-click a clip › **Edit transcript**: Text mode opens at that clip's words.
- In the library, **📝** on a file: it goes on the timeline if it is not there yet, and Text mode opens at it, transcribing it in place.
- A selected caption shows **Open in Text** in the inspector: Text mode opens on the captions, at that one.

Text mode always opens on the **editor**, on its **Text** tab. A file on the timeline with no transcript waits in its place with **Transcribe**. With an empty timeline the editor offers **Edit with AI**: the guided path from a request to a built edit starts from the green button on the timeline, not from Text mode.

![Back in Timeline mode: the note of what was added](../screenshots/text-e4-back-to-timeline.png)

To go back, press the green **Finish and go to the timeline** (always at the top right in Text mode), the **Timeline** switch or **T**. Everything you did stays; there is nothing to save. If something was added in this visit, a short green note over the preview says what (`52 cuts applied · 41 captions created · alternating zoom on the cuts`). **Esc** only closes a menu or a popover; it never leaves Text mode. **Render** is only in Timeline mode.

## The screen

![Text mode: toolbar, content, preview and assistant columns, footer and compact timeline](../screenshots/text-s1-sources.png)

- **Top bar:** Undo (with its name) and Redo, the mode switch, the jobs that are still running (a small chip per job with its progress and a ×; a click opens its screen), **Assistant** (shows or hides the assistant column; remembered) and the green **Finish**.
- **Toolbar row:** the editor's two tabs, **Text** and **Captions**, at the left, then the tools of the tab.
- **Content** in the middle, the **preview** (with one play button and the time) and the **assistant** on the right. The columns never wrap; in a narrow window the content scrolls sideways.
- **Footer:** in the editor, the green **Finish the edit**, which goes back to the timeline; while cuts are struck above the text it says how many it applies ("applies 52 cuts") and applies them first, in one undo step. In a tool (Sources, Suggest cuts, Caption style…), **Back to the text** on the left and, on the right, the button that ends the tool, with a small line saying what happens on the way. While a tool is still working and the next screen will open by itself, the button is grey with a spinner.
- **Compact timeline** at the bottom: the whole video always fits the width. Its rows show the pending cut suggestions (a tick per cut, in the colour of its kind), the files or the sentences, the speech waveform and the captions. Click or drag on it to move the playhead; the words selected in the text are highlighted there. Its two square buttons play from the playhead (**Space**) and swap the rows for the full timeline with every track, and back.

## Sources

**More actions › Sources and order.** **What goes into the edit?** One row per video or audio file of the project: first the files on the timeline (checked, in timeline order), then the others (unchecked). **The order of the list is the order of the edit.**

- Check or uncheck a file; drag the six dots (or **Alt+↑/↓**) to reorder. A file that sits in more than one place on the timeline cannot be reordered here (move it in the editor). An audio-only file that is not transcribed starts unchecked, even on the timeline (it is usually music): check it if it is narration.
- Each row shows the duration, its state (on the timeline, transcribed, new, audio, no audio), a play button and **Only passages**.
- **Add files** imports more, **Translate to…** picks a language for the captions (they are made in it, key words too; the transcription itself detects the spoken language), and **How to transcribe** picks the engine (below).
- **Nothing changes in the project until you press the next button.** Then the whole list is applied as **one** undo step: new files are inserted where the list puts them, unchecked files leave the timeline (the gap closes), moved files take along everything inside their stretch (b-roll, titles, captions). Files without a transcript are then transcribed.

![Passages of one file: a marked passage in green](../screenshots/text-s1b-passages.png)

**Only passages** opens one file's whole transcript: drag over the words to mark only the passages that go in (green), click a mark to remove it, click a word to listen. **Suggest the best passages** asks the AI to mark them for you; **Find** searches the text. **Use the whole file** forgets the marks. Back in Sources, the row shows `0:47 of 6:40 · 3 passages`.

### Transcribing

![Transcribing: one row per file with its progress](../screenshots/text-s1c-transcribing.png)

One row per file with its progress, time left and a × to cancel it; after the words come in, the row reads **tidying the text** while the AI fixes words and punctuation and prepares its suggestions for the next steps (one request per file; with several files, it only adds what is new). The text appears as each file is ready; click a word to listen from there. You can go back to the text while it transcribes. A file that fails shows the reason and **Try again**; the others continue.

**Engines.** Two cards: **☁ Online · ElevenLabs** (very accurate, keeps fillers and sounds such as laughter, uses your keys' credits) or **💻 Local · Whisper** (on your computer: offline and free, slower on older machines); the choice is remembered. An engine that is not set up yet takes you to **Settings › Transcription**.

## Suggest cuts

**Suggest cuts** (the wand on the Text tab's toolbar; **Fit a length** opens it on Summary). **How much to cut?** Five cards. It **always opens on Manual**: automatic cuts happen only when you ask.

| Level | What the AI proposes to cut |
|---|---|
| **Manual** | nothing: you cut by hand |
| **Light** | long pauses, fillers ("um", "uh") and sounds |
| **Standard** | + mistakes and repeated lines (the best take stays) |
| **Tight** | + digressions, off-topic and weak passages |
| **Summary** | the AI summarises to fit a length (**In 60 s**; on a shorter video it starts at about half its length, and a length as long as the video cannot be chosen) |

![Suggest cuts: it opens on Manual](../screenshots/text-s2-cuts-manual.png)

Each card shows how much it would remove (`−1:38`) once the AI pass is ready, and one of them carries **suggested**, with the reason in its tooltip. With a level chosen, two options: **Hide the jumps** (alternates a slight zoom at each cut, so a jump cut reads as a camera change; on by default, remembered) and **Instructions for the AI** ("keep the part about the sponsor"). The next button reads **Editor** with Manual and **Review cuts** with a level.

![Cuts with Standard chosen: the next button reads Review cuts](../screenshots/text-s2-cuts-level.png)

When the AI pass already ran after the transcription and there are no instructions, the cuts show above the text at once. Otherwise **Finding cuts** shows the AI reading: pauses are found at once, the other kinds grow as each part of the transcript is read, the marks appear in the text, and the editor opens by itself with them. **Cancel** goes back (what was found stays); **Back to the text** lets it finish in the background (a chip in the top bar) and its result shows later above the text.

![Finding cuts: the AI reads the transcript, the counts grow](../screenshots/text-s2b-finding-cuts.png)

### Review the cuts

![Review the cuts: the six switches, struck passages and the length after the cuts](../screenshots/text-s2c-review.png)

**Struck through leaves the video. Click a struck passage to listen or keep it.** At the top, the length now and after the cuts (`10:52 → 7:45`).

- Six switches, one per kind, each in its colour: **Pauses** (blue), **Fillers** (orange), **Sounds** (green), **Repeats** (purple), **Mistakes** (red), **Off topic** (yellow), with how many and how much time. Turn a kind off and none of its cuts is made. **Pauses** has its own field: the shortest pause that is cut. It starts at **10 s** and then keeps the last value you chose (here or in the editor).
- Click a passage: a small popover gives the AI's reason, **Listen without it** (plays from 2 s before, skips it, plays 2 s after) and **Keep in the video** (or **Cut this too** on one that is off). Cuts the AI was not sure about show dotted, not struck.
- ◀ ▶ (or **Tab** / **Shift+Tab**, **←** / **→**) walk through every cut.
- **Remove N** above the text, or the green **Finish the edit**, applies every struck cut in **one** undo step (and the alternating zoom, if on). **Dismiss all** leaves them in the video.

## Caption style

![Captions: styles, lines, animation and text](../screenshots/text-s3-captions.png)

**More actions › Style and animation.** **How to caption?** (asked while there are no captions) **Everything**, **Key words only (AI)** (only the words that carry the story, one at a time) or **No captions**. Below, the whole caption look:

- **My styles:** cards of your saved styles (the app comes with My style, Reels yellow, Minimal and Black box). A style holds everything: font, sizes, colours, outline, shadow, box, capitals, lines, words per line, animation (also one made by the AI) and the position. Click a card to apply it; **Save as style**, **Make default** (used by new projects) and **Rename or delete**. When the look in use matches no saved style it shows as **Custom**: the last look you used is kept, saved or not, and new projects and new captions start from it.
- **Lines:** 1 line, 2 lines or word by word, and **Words per line** (Automatic = as many as fit the width).
- **Animation:** hover a card to see it play, in the card and on the preview; click to choose it. **Ask the AI** describes a new one to the assistant.
- **Text:** one card: the font (the menu shows your caption's own text in each font; hover to preview), its size, weight and **Alignment** (left, centre, right); **Height** (a % of the frame from the bottom; the arrows raise or lower it 1% at a time), spacing, colour and highlight colour side by side; and four effect tiles: **Outline**, **Shadow** (with its colour), **Background box**, **Upper case** (click the name or the switch).
- On the preview a caption already shows with its frame and corner handles: drag it to move it and pull a corner to resize it.

The next button creates the captions for every clip (one undo step; translated when a language was chosen) and goes back to the editor. With **No captions** it makes none. When the captions already exist, it shows only their look.

## The editor

Text mode opens here. It has two tabs, switched at the left of its toolbar: **Text** (the text of the edit) and **Captions**.

### Cut

![The editor, Cut tab: toolbar, selection row and the text with cuts and suggestions](../screenshots/text-e1-editor-cut.png)

Every transcribed clip in timeline order, a paragraph at a time, with its time in the margin and the file's name where a new file starts. Cut words stay in the text, struck through (or as a small pill when long), so you can bring them back.

- **Select like any text:** click and drag (no key needed), **Shift+click** extends, double-click a word, triple-click a paragraph, **Ctrl+A**. A click places the cursor and moves the playhead there; the word being played is highlighted.
- The row under the toolbar is always there, so nothing jumps: **Listen**, **Remove from the video** (trash, **Del**), **Restore**, **Copy**, **Cut to move** (scissors, **Ctrl+X**), **Paste here** (**Ctrl+V**, before the cursor), **Fix word** and **Ask the AI**. Over a selection, a small bar offers the two most used: **Remove from the video** and **Listen**. Removing cuts the clip and pulls everything after it to the left, on every track; linked captions follow.
- Drag a paragraph by its six dots to move it with everything inside its stretch.
- **Who speaks:** a file transcribed online (ElevenLabs) knows who says each word, so the text starts a new line with a small label at every change of person: **Person 1**, **Person 2**… Click a label to **Rename…** the person (the name is valid for the whole file, and the assistant uses it), to **Select all they say** (then **Del** takes that person out of the video, or **Listen** plays it) or to **Join with** another person when one voice was heard as two. Files transcribed before this, or on your computer, have no labels: **Transcribe this file again** with the online engine brings them.
- **Clean / As spoken** only changes what the text shows: the tidied text, or every word as said with fillers, sounds and short pauses. It cuts nothing.
- **Find** (Ctrl+F) ignores case and accents; replace changes only the text of the captions. **Cut pauses > N s** cuts every pause longer than N seconds at once (one undo; N starts at 10 s and then keeps your last value).
- **Suggestions · N** (bulb) opens the pending cut suggestions in the right column: the same six switches as the review, ◀ ▶, **Remove N from the video** and **Dismiss all**. In the text they show with a wavy underline in their colour.
- **More actions** opens the editor's tools, each with **Back to the text**: Sources and order, Passages of a file, Suggest cuts, Fit a length, **Hide the jumps** (on or off for the cuts as they are now), Style and animation, Key words only, Other languages, **Highlights for shorts** (the AI finds up to three 15–60 s stretches at a time, best first, each with a score from 0 to 100 for how well it works alone, the reason in its tooltip; **＋** finds more; **New project** writes a project file next to this one with only that stretch, its cuts and its captions, named after the highlight; it then offers to open it) and Export captions (.srt).
- The timeline and the text are the same edit: a trim or a split on the timeline shows in the text right away. The text shows the transcribed clips of every track that is not muted (mute a track or a clip's audio to leave it out).

![More actions](../screenshots/text-e3-more-actions.png)

### Captions

![The editor, Captions tab: one row per caption as it will appear](../screenshots/text-e2-editor-captions.png)

The captions **as they will appear**, one row each, with its time. Click a row to select it (the playhead goes there) and type to fix its text: the video is never cut here. **Split the line here** (**Enter**) and **Join with the previous** (**Backspace** at the start of a line) change where a caption breaks; **Next long line** finds captions longer than the style allows. **Key words only (AI)** turns the captions into key words (and back to full captions). **Translate** puts every caption in another language (and **Original** brings the spoken text back). The caption look is **More actions › Style and animation**.

The corrections are saved in the project (`transcriptEdits` on the file), so they come back whenever the captions are made again.

## The assistant

The editor's assistant sits in the right column of Text mode (the same chat as next to the timeline, with its own conversation for the Text screen). Above the conversation, up to three suggestions for the screen you are on, some prepared by the AI right after the transcription; a click sends one. Ask it to summarise the video to 30 seconds, remove filler words, cut at a level or fix names: it knows which screen you are on and **always shows its plan before changing the video**. Its cuts follow the same rules (pauses from 10 s unless you say otherwise) and undo with Ctrl+Z.

The chat assistant can also transcribe and insert a video already cut ("transcribe the raw footage and suggest cuts"); it asks for your approval before inserting. Transcripts are kept in `.chris-cache/transcripts/` (named in the app's language) in the project folder; transcribing the same file again costs no credits unless you ask.

**ElevenLabs keys:** in **⚙ Settings → Transcription**, add one or more keys (create them at elevenlabs.io → API Keys). They are tried in order: if one runs out of credit, is refused or hits its limit, the app moves to the next and marks the error in the list. **Test** shows the remaining credits. Keys stay on your computer (encrypted in the app) and never come back to the screen.

**Local transcription (Whisper):** in **⚙ Settings → Transcription**, the **Local model** line downloads OpenAI's Whisper (large-v3-turbo, about 550 MB, once) with the ⬇ button; ⏸ pauses the download (it resumes where it stopped) and 🗑 removes the model. Once it is downloaded, transcription works with no internet and no credits, on your computer (Apple Silicon Macs use the graphics chip). The words come with their timings like ElevenLabs', so the animated subtitles work the same; sounds such as laughter are not always tagged. **Default engine** chooses which card starts selected. The engine itself (whisper.cpp) comes with the app.
