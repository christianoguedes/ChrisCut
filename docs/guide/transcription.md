# Transcription and automatic cuts

[← Guide](README.md) · [README](../../README.md)

In the library, the **📝** button of a video (or audio) transcribes it and has the AI read the speech. First choose the engine in one of two cards: **☁ Online · ElevenLabs** (very accurate, tags laughter and noises, uses your keys' credits) or **💻 Local · Whisper** (on your computer: offline and free, slower on older machines). The card of an engine that is not set up yet takes you to Settings; the choice is remembered. With neither set up, a warning and a button open **⚙ Settings → Transcription**. The **Transcript** screen opens, like a diff:

- **On the left, "What was said"**: everything exactly as spoken, with hesitations, repeated sentences, sounds ("(laughs)", coughs) and pauses ("⏸ 3.2 s"). What the AI suggests cutting shows **struck through**, with the reason (mistake, repetition, hesitation, sound, pause, off-topic). Click a cut to toggle it; uncertain suggestions come off (dashed underline). Drag over words (or Shift + click) and press **X** to cut a range yourself.
- **On the right, "Final text"**: the clean text, with punctuation, only what stays. It updates as the cuts change.
- **Preview** in the project's format, with the animated subtitle on top, to check the timing before inserting. The tabs next to it hold **Cuts** (pauses and selection), **Subtitles** (animation, font and parameters) and **AI** (summary and adjustment request).
- **Cut pauses longer than _N_ s**: cuts long silences between sentences (default 5 s).
- Click a word to listen from there; **▶ Play result** plays only what stays.
- **Reanalyze** (with instructions, e.g. "be more aggressive with hesitations") and **Transcribe again**.
- **Approve and insert on the timeline**: the video goes in at the cursor already cut, one clip per range. With **Make subtitles from the final text** checked (the default), the subtitles go along, with each word's timing. Ctrl+Z undoes it all at once.
- **Edit transcript** (right-click the clip on the timeline): back to this screen with the previous choices; **Update on the timeline** replaces the video and its linked subtitles in place.

## Edit the video by editing the text (Script tab)

The **Script** tab, on the left next to Media, Resources and Music, shows everything said on the timeline as text, like a document: every transcribed clip in timeline order, one paragraph per file (with its name, start time and speaker), several files in a row. Pauses of 1 s or more show as small "2.1 s" chips. Editing the text edits the video:

- **Click a word** and the playhead goes there; it is also the cursor for pasting.
- **Drag over words** (or Shift + click) to select them. **Delete** (or Backspace) cuts them from the video: the clip is split and everything after moves left (all tracks), linked subtitles follow. Select a pause chip and delete it to shorten the silence (a little air stays on each side).
- **Struck-through words** are parts of the file that are not on the timeline: cut in the text, trimmed on the timeline or skipped by the automatic cuts. Select them and press **Restore** (or Delete again) to bring them back in place; the clip grows again.
- **Drag a selection** onto another word to move that sentence there (a marker shows where it lands). **Ctrl+C / Ctrl+X / Ctrl+V** copy, cut and paste words: pasting goes in before the cursor or the selected word.
- **Drag a file's tag** (the name above a paragraph) onto another paragraph to move the whole paragraph before it (a line shows where it lands; a click on the tag goes to its start). It moves that stretch of the timeline: its clips plus everything on any track that lies entirely inside it (b-roll, titles, sounds) and its captions; what comes after closes up, and the target opens up for it. Clips crossing its edges, like a music bed, are neither cut nor moved. Every clip keeps its dissolves: a cross dissolve belongs to the clip on the right of the cut, so after the move it crosses into whatever now touches that clip. On a track that receives a clip, one playing across the target point is split there.
- **Several tracks:** the text shows the transcribed clips of every track that is not muted, in timeline order (at the same instant, the upper track first). Mute a track (or a clip's audio) to leave it out of the text.
- **Find** (Ctrl+F): ignores case and accents ("edicao" finds "edição"); Enter goes to the next match and moves the playhead.
- **▶ Follow playhead**: the word being played lights up and stays in view.
- The timeline and the text are the same edit: a trim or split on the timeline shows up in the text right away, and Ctrl+Z undoes either.
- Files on the timeline without a transcript are listed at the bottom with a **Transcribe** button.

The chat assistant can do this too ("transcribe the raw footage and suggest cuts"), but it always asks for your approval before inserting. Transcripts are kept in `.chris-cache/transcripts/` (named in the app's language) in the project folder; transcribing the same file again costs no credits unless you ask.

**ElevenLabs keys:** in **⚙ Settings → Transcription**, add one or more keys (create them at elevenlabs.io → API Keys). They are tried in order: if one runs out of credit, is refused or hits its limit, the app moves to the next and marks the error in the list. **Test** shows the remaining credits. Keys stay on your computer (encrypted in the app) and never come back to the screen.

**Local transcription (Whisper):** in **⚙ Settings → Transcription**, the **Local model** line downloads OpenAI's Whisper (large-v3-turbo, about 550 MB, once) with the ⬇ button; ⏸ pauses the download (it resumes where it stopped) and 🗑 removes the model. Once it is downloaded, transcription works with no internet and no credits, on your computer (Apple Silicon Macs use the graphics chip). The words come with their timings like ElevenLabs', so the animated subtitles work the same; sounds such as laughter are not always tagged. **Default engine** chooses which card starts selected. The engine itself (whisper.cpp) comes with the app.
