---
name: chriscut-footage
description: Understanding and choosing footage in the ChrisCut video editor. Read this first when the person asks what is in their videos, where something shows, is said or is written on screen, to find a shot, to cover speech or a cut with b-roll, to pick the best take, to drop repeated or weak shots, to build a sequence from pictures without speech, or to follow the rhythm of a reference video. Covers the visual log (what is seen), the transcript (what is said), the text read on screen, the footage search, and placing a shot over speech correctly.
---

# Understanding and choosing footage in ChrisCut

You cannot edit what you have not seen. Four things tell you what the footage holds:

- **what is said**: the transcript of each file (`read_transcript`) and the script of the edit (`get_script`);
- **what is seen**: the visual log of each file (`read_visual_log`): its scenes with times, one line each, and a summary;
- **what is written**: the text on screen of each file (`read_screen_text`);
- **where something is**: the footage search (`search_footage`, `find_similar`), over the pictures, the words, what they mean and the text on screen.

`screenshot` shows one instant of the **edit**; it checks a choice, it does not replace knowing the material. The visual log, the text on screen and the search tools are not on every computer: «What this editor can do here» in your instructions, or `get_capabilities`, says what is ready.

## Know the material first

1. **Visual logs.** `read_visual_log()` without arguments reads every video and image on the timeline; `asset` reads one whole. The editor makes them by itself in the background for the media on the timeline (unless that is off in Settings), so they are often there already. For a file without one: `make_visual_log({ asset })` returns contact sheets (grids of frames, each labelled with its scene number and time) and the scene list; describe **every** scene in one short factual sentence (who or what is on screen, where, the action, the shot size, any text on screen), up to five `tags`, and store them with `save_visual_log`; with the last page send the `summary` (two to five sentences with the times of the key moments). Scenes may come with `— written: "…"` (read on screen): quote text from there. Long files come in pages (`page`). The frames go to the AI provider the person chose; the app's terms cover it: do not ask.
2. **Text on screen.** `read_screen_text({ asset })`: name tags, titles, slides, with times and place. Do not cover it with a title or captions; a name may have a letter wrong: check with `screenshot`.
3. **Transcripts.** Missing for a file with speech: `transcribe_video` (or `ensure_transcripts` inside an auto edit).
4. **Take notes as you read**: who speaks and about what; the strongest lines; names on screen; the best shots (sharp, well framed, something happening); the weak ones (shaky, out of focus, a hand over the lens, the start and end of a recording); which shots show what the speech talks about.

Times in a log, a transcript and a search hit are seconds **in the file**. On the timeline, a file time `t` played by a clip is at `clip.start + (t - clip.in) / speed`; a search hit's `timeline` field gives it when the moment is in the edit.

## Find a shot

`search_footage({ query })`: say what you want in plain words, as a short phrase: "a hand opening a door", "wide shot of the city at night", "two people laughing at a table", "where she talks about leaving her job". Not a question, not a list of keywords. One search looks four ways: at the pictures, at the words that were said, when the meaning model is downloaded at what was said in other words (a passage about the same thing, even in another language), and at the text on screen.

- `scope: "library"` (default) looks at every file of the project, also the ones not on the timeline; `"timeline"` only at what the clips play. `assets` limits it to some files.
- Each hit: `asset`, `at` (the best second; for a `"log"` hit, the frame of the described scene that looks most like the query), `range` (start and end of the moment), `by` (`"visual"`, `"speech"`, `"log"` or `"screen"`, with `where`), `score`, `weak`. Scenes whose description matches equally come ordered by how much their picture looks like the query.
- `score` (0..1) is how likely the hit is what was asked, comparable between hits found by picture, by words, by meaning and on screen: the list is in that order. Under 0.3 the hit is marked `weak`: it may not be about that at all. `also` lists the other ways that found the same moment (a picture that shows what is being said there, or `"screen"`: also written there): such a hit is usually right.
- A hit with `match: "meaning"` was found by what is said, not by its words: its `range` is a passage of several sentences. Before cutting there, read the script at that place with `get_script` and choose the exact sentence.
- The picture search is good at scenes, people, actions and places. It is weak at colours, visual style and small objects; text on screen is the `"screen"` way's job. It always answers its best guess: a `weak` hit may not be there at all. **Look before you rely on it**: for a moment on the timeline, `screenshot` at its timeline time; otherwise the visual log's line for that scene.
- The answer says how much of the footage it looked at: while the indexes are being made, some files are not searched yet (pictures, meaning or text on screen). Say so rather than "there is no such shot".
- `find_similar({ asset, time })` finds moments that look like one you have: more of the same place or subject, and the near-duplicates of a shot.

Without the search tools: the visual logs' scene lines are your index; read them and choose by their times.

## B-roll over speech

A shot that shows what is being said, while the voice goes on underneath. It illustrates, and it hides the cuts in the speech.

1. **The sentence.** In `get_script`, the first and the last word of the passage give its timeline start and end.
2. **The shot.** `search_footage` with what the sentence talks about (the thing, the place, the action: not the sentence's words). No literal match: something of the same place or mood. Nothing fits: leave the speaker on screen; a wrong shot is worse than none.
3. **Place it** on a track **above** the speaking clip: a new clip of that asset with `in` at the moment's start, `start` at the sentence's start and `duration` up to the sentence's end; `audio.muted: true` (or `audio.volume` 0.05 to 0.1 when its ambience helps); `transform.fit: "cover"` (the `chriscut-framing` skill when it needs more).
4. **Length.** At least 1.5 s; 2 to 4 s is the usual; a long sentence takes two or three different shots rather than one long one. Start it a few frames after the sentence starts or exactly on a cut in the speech; end it before the next sentence that needs the speaker's face (an emotional line, the closing line).
5. **Do not cover**: the first sentence someone says (the viewer needs to see who speaks), a line whose point is the face, a lower third.
6. **Check**: `screenshot({ phrase: "…" })` with words of the sentence: the b-roll is what shows, the caption is readable over it, nothing is black.

A cut in the speech that jumps (the same person, the same framing, a different instant) is the first place to put b-roll: cover from about 0.5 s before the cut to 1 s or more after it.

With the option or the request to use library media, files that are not on the timeline are material too (`scope: "library"`); otherwise use only what the person put on the timeline, and say when a better shot exists in the library.

## Pick the best take

Repeated lines and repeated shots are takes: keep one.

- **Speech**: repetitions show in the transcript (`read_transcript`; its suggested cuts mark them when the file was analysed). Compare the takes: complete, fluent, the right words, no stumble; in the visual log, the framing and the focus. The last complete take is usually the keeper, because people repeat until they get it right. Cut the others with `cut_script_ranges` (whole takes, sentence to sentence) and say which stayed and why.
- **Pictures**: `find_similar` on a shot shows its near-duplicates. Keep the sharpest, best framed, with the action whole; of several good ones, the one that differs most from the shots around it.
- In doubt between two takes, keep the one you chose and name the other in your answer with its file time, so the person can swap.

## A sequence from pictures without speech

1. Read every visual log; group the shots by place, subject or moment.
2. Order: the strongest shot first; then wide shots to place the viewer, closer shots for detail, people and reactions, and a closing shot (a wide one, a sunset, a door closing, the logo).
3. Never two shots of the same size and subject in a row; alternate wide, medium and close.
4. Length: 1 to 3 s for action and detail, 3 to 5 s for wide shots and anything that needs reading. Use the middle of a shot: drop its first and last half second (the camera settling, the hand reaching for the button).
5. With music, cut on the beat (`chriscut-audio`).

## Follow a reference video

The person gives a video whose rhythm or structure they like.

1. `import_media` the reference **without** placing it on the timeline.
2. Make its visual log (and its transcript when it speaks).
3. Read the pattern, not the content: how long the shots are and how that changes; where the title, the captions and the music come in; how the opening is built (a line first? a montage?); how it ends.
4. Apply those durations and that structure to this project's own material. Do not copy the reference's pictures, texts or music.
5. Say what you took from it in two lines.

## Answering "what is in my footage?"

From the logs and transcripts: one line per file (what it shows, its length, whether someone speaks), then the highlights with file times. Offer what could be done with it. Do not dump the logs.

## Checklist before you answer

- You read the logs (or made them) before choosing shots; you did not choose by file names.
- Every search hit you used was looked at.
- Every b-roll is above the speech, muted or low, long enough, and checked with `screenshot`.
- You said which takes stayed, and what you left out and why.
