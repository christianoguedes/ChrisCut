# Transcription and automatic cuts

[← Guide](README.md) · [README](../../README.md)

One screen does it all: **Text** (the tab next to Media, Resources and Music, or **T**). It shows everything said on the timeline as a document, with the preview and its captions on the right and the timeline below, and editing the text edits the video **live**: every cut goes to the timeline at once, with ripple, and **Ctrl+Z** undoes it. There is no "approve" step and no separate window.

## Getting there

1. Import a video and put it on the timeline.
2. Open **Text** (or right-click the clip › **Edit transcript**, which opens it at that clip's words, or the library's **📝** on the file: it goes on the timeline if it is not there yet).
3. A clip with no transcript shows in its place with **Transcribe**. Choose the engine right there, in one of two cards: **☁ Online · ElevenLabs** (very accurate, tags laughter and noises, uses your keys' credits) or **💻 Local · Whisper** (on your computer: offline and free, slower on older machines); the choice is remembered. The card of an engine that is not set up yet takes you to **Settings › Transcription**, and when Settings close the choice shows again. The progress shows in the same place, in the document; the words take its place when it is done, and the captions are made from them (one undo step).

The Text screen is a large window floating over the editor (like the old transcription window): the document on the left, the preview with the caption look and the playback controls in the middle, the assistant on the right. Every cut lands on the timeline underneath at once. **Esc**, the **✕** or a click outside the window go back to the timeline. Coming back is easy: the **Text** tab opens it again, **T** toggles it, the clip's menu opens it at the clip, picking a caption on the timeline brings its words into view, and the screen remembers its scroll and cursor.

## The document

Every transcribed clip in timeline order, one paragraph per file (its name, start time and speaker), several files in a row. Struck words are parts of the file that are not on the timeline: cut here, trimmed on the timeline or never used.

- **Click a word** and the playhead goes there; it is also the cursor (for pasting and for caption breaks). The word being played is blue; **▶** keeps it in view while playing.
- **Select like in a word processor**: drag over words, Shift + click, **Shift + arrows**, **Ctrl + A**; Ctrl + click adds words or stretches apart from each other. A small bar with the actions floats over the text only while something is selected.
- **Delete** (or Backspace) cuts the selection from the video: the clip is split and everything after moves left (all tracks), linked captions follow. The words stay in the text, **struck in orange**: a click on them brings that stretch back (the clip grows again); selected struck words come back with Delete or the bar's ↺.
- **Pauses** show as chips ("⏸ 2.1 s"): a click cuts the silence (a little air stays on each side) and another click puts it back. The **⏸ > 1.0 s** button sets which pauses show and has **Cut all N pauses**.
- **Suggestions**: right after transcribing, the AI reads the speech and suggests cuts (repeated takes, hesitations, slips, odd sounds). They show **underlined**, with the reason in the tooltip; **✦ N suggestions · accept** cuts them all at once (Ctrl+Z undoes).
- **Move and copy**: drag a selection onto another word to move that sentence there; **Ctrl+C / Ctrl+X / Ctrl+V** copy, cut and paste pieces of the video (before the cursor). Drag a file's tag onto another paragraph to move the whole paragraph (its stretch of the timeline, with the b-roll, titles and captions inside it; clips crossing its edges, like a music bed, are neither cut nor moved).
- **Several tracks:** the text shows the transcribed clips of every track that is not muted, in timeline order (at the same instant, the upper track first). Mute a track (or a clip's audio) to leave it out.
- The timeline and the text are the same edit: a trim or split on the timeline shows in the text right away, and Ctrl+Z undoes either.

## Fixing the text (never the cut)

Fixing what a caption **says** is apart from cutting what the video **plays**: these never cut anything.

- **Double-click a word** (or F2) to correct it: a misheard word, a name. Enter saves, Esc cancels, Tab goes on to the next word. The word shows with a green dotted underline; its captions change, their timing does not. Clearing it leaves the word out of the captions (it is still said).
- **Find and replace** (Ctrl+F, Ctrl+H): find ignores case and accents ("edicao" finds "edição"); **Replace all** corrects every match at once, e.g. "chris cut" → "ChrisCut".
- **Enter** starts a new caption phrase at the cursor (a **↵** shows there); a click on the ↵ takes it away.
- The **CC** button makes the captions again from the text (replacing those linked to these clips), with your corrections and breaks.

The corrections are saved in the project (`transcriptEdits` on the file), so they come back whenever the captions are made again.

## Caption look and the preview

Above the preview, the caption look in one row: font (the computer's fonts too), size and letter spacing (**AV**) dragged sideways in px (click to type), **B**old, color, **one line / two lines / only the word being said**, the animation (its settings, like the highlight color, under the sliders icon) and **☆** to save the look as your default (**↺** applies it). It is the same look the inspector shows for captions on the timeline.

In the preview, drag a caption to move every caption; select it and drag a **corner** to change the text size, a **side** to change the width (the px show while dragging). Double-click it to edit its text there.

## The assistant

The editor's assistant docks on the right of the Text window (the same chat as next to the timeline): ask it to summarize the video to 30 seconds, remove filler words or fix names; its cuts are live too, and its Undo brings them back.

The chat assistant can also transcribe and insert a video already cut ("transcribe the raw footage and suggest cuts"); it asks for your approval before inserting. Transcripts are kept in `.chris-cache/transcripts/` (named in the app's language) in the project folder; transcribing the same file again costs no credits unless you ask.

**ElevenLabs keys:** in **⚙ Settings → Transcription**, add one or more keys (create them at elevenlabs.io → API Keys). They are tried in order: if one runs out of credit, is refused or hits its limit, the app moves to the next and marks the error in the list. **Test** shows the remaining credits. Keys stay on your computer (encrypted in the app) and never come back to the screen.

**Local transcription (Whisper):** in **⚙ Settings → Transcription**, the **Local model** line downloads OpenAI's Whisper (large-v3-turbo, about 550 MB, once) with the ⬇ button; ⏸ pauses the download (it resumes where it stopped) and 🗑 removes the model. Once it is downloaded, transcription works with no internet and no credits, on your computer (Apple Silicon Macs use the graphics chip). The words come with their timings like ElevenLabs', so the animated subtitles work the same; sounds such as laughter are not always tagged. **Default engine** chooses which card starts selected. The engine itself (whisper.cpp) comes with the app.
