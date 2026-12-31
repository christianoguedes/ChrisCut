---
name: chriscut-subtitles
description: Subtitles, captions and the script (edit by text) in the ChrisCut video editor. Read this first whenever the person asks to fix words in the captions, cut or summarize a video by its text (to a target length, or by a cut level such as Light, Standard or Tight), remove filler words, pauses or repetitions, make key-word captions, or change how the captions look or animate, above all when they talk to you from the Text screen.
---

# Subtitles and the script in ChrisCut

ChrisCut edits a project file (`.chris`, JSON). Spoken videos are transcribed word by word (ElevenLabs online, or Whisper on the computer); from the transcripts the editor builds the **script** of the edit and the **captions** (subtitles). The person works on both in **Text mode**, a full-screen workspace next to the Timeline mode, with the preview and you in columns at the side. The `<editor>` block of their message says `screen: Text` while they talk to you from there, and a `text screen:` line says where they are:

- **the editor**, where Text mode always opens, with two tabs: **Text** (the text of the edit, cut by hand, with the proposed cuts above it: a switch per kind and the shortest pause that is cut; struck-through proposals leave the video only when the person presses "Remove" or the green Finish, which goes back to the timeline; a file with no transcript waits in its place with "Transcribe"; "Translate" too) and **Captions** (the captions' lines, one by one: fix words, split, key words, translate);
- the editor's tools, each opened from its toolbar or "More actions" and ending back in the editor: **Sources** (which files, in which order; passages of a file; "Translate to" a language for the captions) with transcribing, **Suggest cuts** and **Fit a length** (how much to cut, always starting on Manual; Summary for a length) with finding the cuts, and **Caption style** (everything, key words or nothing, and the style).

A guided path from a request to a built edit is not in Text mode: the person starts it with **Edit with AI** on the timeline (an empty timeline also offers it in the editor).

On those screens the AI only proposes. The person sees every proposal before it changes the video, and so do you: see "Ask before you cut" below.

Everything you do goes through the `editor` tools: it shows at once on the timeline and in the preview, and the person can undo it with Ctrl+Z, step by step. Never write the project file yourself.

## The one rule: TEXT is not CUT

Every request about the text is one of two things. Decide which before you touch anything.

| | (a) Fix the TEXT | (b) CUT the edit |
|---|---|---|
| Examples | a misheard word, the spelling of a name, punctuation, casing, "it's Ana, not Anna" | remove filler words, repetitions, a false start, a sentence; "summarize to 30 s"; "keep only the part about X" |
| What changes | only what the captions say | the video itself: clips are cut at word boundaries and everything after moves left (ripple, on every track) |
| Timing | nothing moves | the edit gets shorter; captions linked to the clips follow |
| Tool | `correct_script_words` | `cut_script_ranges` (undo a cut: `restore_script_ranges`); a clip with no transcript: `cut_time_ranges` |

- A wrong word in the captions is **never** fixed by cutting it: the person still says it, the audio stays. Fix its text.
- A filler or a repetition is **never** fixed by blanking its caption text: the person still hears it. Cut it — unless they explicitly asked only to tidy the captions ("leave the audio, just clean the subtitles"), then `correct_script_words` with `""` drops the word from the caption only.
- When a request is ambiguous ("remove the 'um's"), cutting is the usual meaning in a video editor; say in one line what you did.

## Ask before you cut

The person decides what leaves the video. When **you** choose what to cut (fillers, pauses, repetitions, a summary, a cut level), first show the plan in one message: what goes (quote a few words of each passage, or count them by kind), how many seconds come out and the new length. Cut after they agree. When their request names exactly what to cut ("cut 'so, basically' at 0:12", "remove the second sentence"), that request is the agreement: do it, then report. An automatic edit (the Auto edit button: an `<auto-edit>` block in the message, see `chriscut-auto-edit`) is the agreement too: state the plan and go on, its checkpoint undoes everything in one step. Text fixes (a) change nothing in the video and need no plan. This holds everywhere, whether the person talks to you from Text mode or from the timeline.

## Workflow

1. `get_script` — the words of the edit in timeline order, numbered: `index@time word`, `[pause N s]` for silences of 1 s or more, `~~word~~` for words the edit does not play (cut, restorable), `{caption: "x"}` where the caption shows a different text, and a mark right after a word that tells how a cut after it sounds: `word‖` a clear pause of the voice follows, `word|` a short pause (the best places to start or end a cut), `word=` the word runs straight into the next one (a cut between those two is audible). Entries are two spaces apart. It also gives the duration of the edit and a `revision`. Long video: `from`/`to` read a range.
2. Decide (a) or (b), pick the indices.
3. One call for the whole change: `cut_script_ranges { ranges: [{from, to}, …], revision }` or `correct_script_words { corrections: [{index, text}, …], revision }`. All ranges refer to the same reading; pass the `revision` you read so an edit the person made in the meantime is refused instead of cutting the wrong words.
4. Read the answer of a cut: `seams` counts how the cuts sound (`clean`, `soft`, `hard`) and `rough` lists each hard seam (the kept word next to it and, when there is one, `suggest`: a slightly wider range of the same reading whose two ends fall on pauses of the voice). A rough seam was already cut at the best point available and faded. Widen to `suggest` only when the meaning allows, at most once: `get_script` again, then cut the extra words.
5. Indices change after every cut or restore: call `get_script` again before the next change.
6. Report: what changed, how many seconds came out, the new duration; the person can press Ctrl+Z.

**Who speaks.** A file transcribed online (ElevenLabs) knows who says each word. `get_script` then puts `«Name»` before the first word of each turn: that person speaks until the next `«…»`. An unnamed person is "Person 1", "Person 2"… in the interface's language; the names live in the project, on the file: `assets[].speakers` (`{ "speaker_0": "Ana" }`, the transcript's speaker id → name; two ids with the same name are one person). When the person tells you who is who ("the first voice is Ana"), write the name there with `patch_project`; never guess a name. Requests about a person ("take out the interviewer's questions", "keep only what Ana says") are cuts like any other: read the turns, pick the ranges of that person, show the plan, cut with `cut_script_ranges`. A file transcribed on this computer has no speakers (no `«…»`): say that transcribing it again online brings them, and do not guess who speaks from the words.

If `get_script` says nothing is transcribed, or lists files "without a transcript", offer to transcribe them (`transcribe_video`, then wait: `read_transcript` tells when it is ready). `read_transcript` / `apply_transcript_cuts` are for a file that is not on the timeline yet (they insert it already cut); for what is already on the timeline use the script tools.

A narration made with `generate_narration` (text to speech) needs no transcription: it comes with its transcript (the text that was spoken, with the time of each word), so it is in the script and gets captions like a recording. Cutting its words cuts the audio as with any clip; `correct_script_words` only changes what its captions show, never the voice: to change what a narration says, generate it again.

## Cutting well

- Ranges are whole words (and pauses): the editor cuts between words, at the quietest point near the boundary (it listens to the file, not only the word times), and fades every cut by itself. You cannot cut mid-word, and you should not cut mid-sentence either unless the person asked for that exact phrase.
- Start and end every range at a `‖` or `|` mark (start right after a marked word, end on one) whenever one is within two words of where the meaning would put it; never at a `=` mark when another join is possible. Where the speaker leaves no pause (tightly edited shorts, music under the voice) the cut lands in the quietest point there is; it cannot sound like a cut in a natural pause, so choosing another place is the real fix.
- Speech is cut only with `cut_script_ranges`. Never cut speech by writing `clips[].in`/`out` with `patch_project` (its answer then lists `roughCuts`), and never add tiny fades to hide a cut: every cut is faded already. For a clip whose file has no transcript (music, ambience), `cut_time_ranges { clip, ranges: [{from, to}] }` cuts by timeline seconds and places each end at a quiet frame.
- **Filler words and repetitions**: cut "um", "uh", "like" used as filler, doubled words ("the the"), false starts ("we go— we went"): keep the last good take, which is usually the complete one. Keep fillers that carry meaning ("well," opening an answer may be fine) and anything the person asked to keep. Long pauses can be cut too: by default only pauses longer than **10 s** (the editor's pause cut, `PAUSE_CUT_DEFAULT`), unless the person gives another length ("cut pauses over 1 s"); leave short breaths alone, they make speech natural.
- Cutting is live and undoable (Ctrl+Z). Show the plan first when you chose what goes (see "Ask before you cut"); when the request is unclear about what matters ("summarize" a 20-minute talk with several topics), ask which part, or propose an outline in one message.
- Pieces of other tracks lying inside a cut stretch move with the ripple; music crossing the cut is not cut. If the person keeps a b-roll exactly where it is, mention that the ripple moved it.

## Cut levels

Suggest cuts on the Text screen offers five levels; the person may name one ("cut it at Standard", "just the light cuts"). Each level includes the one before it. The reasons are the `reason` values of the transcript's suggested cuts (`read_transcript`):

| Level | What it cuts | Reasons |
|---|---|---|
| Manual | nothing automatic: the person cuts by hand | — |
| Light | pauses longer than the pause cut (10 s unless the person set another), fillers and sounds | `pausa`, `hesitacao`, `som` |
| Standard | Light + repeated lines (the best take stays, the AI picks it) and mistakes | + `repeticao`, `erro` |
| Tight | Standard + digressions, off-topic and weak passages | + `fora` (and `outro`) |
| Summary | everything above, then whole passages until what stays fits a target length | see "Summarise to a target length" |

Asked for a level, read the script and the transcripts' suggested cuts, keep only the reasons of that level (a cut the analysis marked "off (uncertain)" stays unless the person wants it), and show the plan: how many cuts of each kind, the seconds and the new length. With their OK, make all of it in one `cut_script_ranges` call.

## Summarise to a target length

"~30 s", "half", "a 15 s teaser", "fit it in one minute": choosing ranges to cut, nothing more — there is no hidden summarizer.

1. Wanted length: take it from the request (ask only if there is none).
2. `get_script`: read the whole script. Note the duration of the edit and of each sentence (a sentence ends at a word carrying `.` `!` `?`; use the times).
3. Choose what to remove. Keep the core: the hook/opening idea, the main point, the conclusion or call to action. Remove fillers and long pauses first, then digressions, examples that repeat a point, asides, greetings and sign-offs that are not needed. Remove whole sentences (or whole clauses that stand on their own), so what remains reads and sounds natural; check the joins read as connected speech. Aim at the target within about ±10 % (for very short targets, ±2 s); the result also counts what is not speech (b-roll, animations on other tracks follow the ripple).
4. Show the plan: the sentences that go (a few words of each), the seconds removed and the new length. Wait for the person's OK.
5. `cut_script_ranges` with every range in one call, then `get_script` to check the new duration; adjust with one more cut or a `restore_script_ranges` if you missed by much.
6. Tell the person what went and the new length; Ctrl+Z brings it all back in one step.

## Fixing text well

- Names, brands and technical terms are the usual errors. Fix every occurrence (search the script for each).
- Keep the speaker's words: correcting is not rewriting. Do not paraphrase or "improve" what was said in captions unless asked.
- Punctuation and casing belong to the word they stick to (`science.`, `Ana,`).
- `correct_script_words` also keeps each correction with the transcript (`assets[].transcriptEdits.text` by word id), so the script and the Text screen read the corrected word and captions made again from the text keep it; it reports words that have no caption (captions not created yet, deleted, or the clip has none). If captions are missing, say so; you can create them with `patch_project` on `subtitles.items` (text, timeline `start`/`end`, `words` with the times `get_script` gives, `clip` = the clip id), or, for a file not on the timeline yet, insert it with `apply_transcript_cuts` and `captions: true`.

## The subtitle model (project file)

`subtitles` = `{ hidden, style, items[] }`.

- `items[]`: `{ id, start, end, text, words?, clip?, x?, y? }`. `start`/`end` are **timeline** seconds (the edited video, not the source file).
  - `words[]`: `{ text, start, end }` per word, timeline seconds (from the transcription). The animated styles need them; items without words stay still.
  - `clip`: the clip the caption belongs to (captions of a transcription). A linked caption moves, splits and goes away with its clip; script cuts keep them in step for you. Removing `clip` unlinks it. To move captions in time, all or from a point on, use `shift_timeline`: an item's `words` have timeline times of their own, and a patch of `start`/`end` alone leaves them behind.
  - Word timings without a transcription: `hyperframes transcribe <video>` (in the terminal) gives them; convert them to timeline time and write them in `words`.
  - `text` is what shows; a line break in it starts a new phrase. Editing an item's text keeps its words' timings (matched word by word), so a small text fix does not need the words rewritten; the script tools keep `text` and `words` consistent anyway.
- `style` (applies to every item; full field list in [references/style.md](references/style.md)). The default look: Work Sans, highlight `#FC831E`, outline `#0D2428`.
  - look: `fontFamily`, `fontSize` (px), `bold`, `italic`, `uppercase` (capitals on screen, the text stays as typed), `color`, `outlineColor`, `outlineWidth` (px), `backgroundColor` + `backgroundOpacity` (box behind the text), `shadow` (drop shadow; unset: on for animated captions, off for static) and `shadowColor` (`#RRGGBB`, the shadow's colour; unset: black), `letterSpacing` (px, negative tighter), `align`, `x`/`y` (y is the baseline), `maxWidth`;
  - animation (items with words only): `animation` — `palavra` (Highlight, default: the spoken word takes `highlightColor`), `subir` (Rise), `maquina` (Typewriter), `negrito` (Bold on speech; `dimOpacity`), `karaoke` (`highlightColor`, `dimOpacity`), `caixa` (box on the word; `boxColor`), `foco` (word in focus; `emphasisScale`), `cor` (Color only), `custom` (one you made, see "Custom caption animation" below), `none`;
  - how much shows at once: `lines` — `one` (default: the words that fit in one line, up to `wordsPerGroup`), `two` (two lines), `word` (only the word being said); exact on screen (a phrase that would take more lines is scaled down to fit); `wordsPerGroup` caps the words per group (12 shows as "Automatic" in the editor: as many as fit the width).
- **Ready-made looks** (the inspector's gallery; `src/core/caption-looks.ts`): Highlight (`destaque`: white, dark outline, spoken word orange), Clean (`limpa`: thin outline, `subir`, two lines), Yellow karaoke (`karaoke`), News box (`jornal`: capitals on a dark box, `cor`, two lines), Word marker (`marca`: capitals, purple `caixa`), Word pop (`pop`: one big word at a time, `lines: "word"`). A look sets colors, outline, box, shadow, capitals, size, animation and line mode, and keeps the placement and the font. To give a project one of them, set the same fields with `patch_project` (sizes are for a 1080 px short side: scale them to the frame).
- **Saved styles**: the person keeps named caption styles (the style cards of the Caption style tool: "My style", "Reels yellow", "Minimal", "Black box" and their own), one of them the default (marked with a star). A style holds the whole look: font, sizes, colours (`shadowColor` included), outline, box, capitals, animation (a custom one with its code) and line mode, and the position and width. "Save as my default" / "apply my default" in the inspector are the default style.
- **The last look**: whatever look the person used last, saved or not, is remembered ("Custom" when it matches no saved style). New projects and new captions made on the Text screen start from that last look, else from the default style.
- Saved styles, the default and the last look live in the user's settings, not in the project: do not try to change them. To give a project a look, set the same `subtitles.style` fields; to keep it, the person uses "Save as style".
- Same look in the preview, the drafts and the final render.

### Key-word captions

"Only the key words", "one word at a time, just the important ones": the Caption style tool and the editor's Captions tab do it with the AI ("Key words only"). The result is one caption per key word: `text` = the word, `start`/`end` = the word's times stretched to at least 0.6 s, `clip` = its clip, `words` = that one word, and `subtitles.style.lines = "word"`; about one key word every 2 to 4 s of speech. To do it yourself: `get_script`, choose the words that carry the meaning (names, numbers, verbs of the point being made; not fillers or function words), show the list, then write `subtitles.items` with `patch_project` in one change. Full captions come back from the Text screen (the same button offers "Back to full captions").

### Translated captions

The Captions tab's **Translate** button (globe) puts every caption of the project in another language: the person picks the language, the AI translates, and the captions on the video are replaced (one undo). `subtitles.language` records the language (BCP 47, e.g. `"pt-BR"`); unset means the language spoken. Each caption keeps its `start`/`end` and `clip`; its `words` are the translated words, timed over the time the original words were said (by length), so the word animations keep working. Key-word captions keep one word each (the translated word, at the original word's time). The menu's "Original" makes the captions again from the transcript.

When the person asks you to translate the captions, point them to Translate (they can read and fix each line in the Captions tab afterwards), or do it yourself: write every item's `text` and `words` (same `start`/`end`/`clip`; spread the words over the time of the original ones) and set `/subtitles/language`, in one `patch_project`. While `subtitles.language` is set, the captions are not the transcript's words: `correct_script_words` changes the transcript only, so fix a translated caption by editing its item. There is no separate translated `.srt` export.

### Which look for which video

When the person asks for captions and names no look, do not reach for the same one every time. In this order: a look their memories name; the project's own style when they already set one; otherwise choose by the video and say which you chose in one line.

| The video | Look |
|---|---|
| A short vertical for social feeds, fast speech | `palavra` or `caixa`, `lines: "one"` (or `"word"` when the speech is very fast), `uppercase: true`, large, `y` about 70 % of the height |
| One person explaining, an interview, a testimonial | `cor` or `negrito`, `lines: "two"`, sentence case, medium size |
| Institutional, a documentary, a lesson | `cor` or `none`, `lines: "two"`, the brand's font and colours when the memories have them, smaller |
| Music or lyrics, a quote read aloud | `karaoke` or `maquina` |
| An ad, key words rather than sentences | key-word captions (below), `lines: "word"`, `uppercase: true` |

Colours: the highlight (`highlightColor`, `boxColor`) is the brand's colour when the memories give one; otherwise one that stands out from the footage behind the captions (look with `screenshot`), never one that fights the lower thirds. Always check a caption being said with `screenshot({ phrase })`: readable, inside the frame, clear of faces. The `chriscut` skill's `references/styles.md` has the whole recipe per kind of video.

### Style or text?

"Make the captions bigger / yellow / one line at a time / neon-ish / with a box / letter by letter" is a **style** change: `patch_project` on `/subtitles/style/<field>` (e.g. `{"op":"replace","path":"/subtitles/style/lines","value":"word"}`). It applies to every caption; do not edit items for it. "Split captions into one line" = `lines: "one"` (or `"word"` for single words); fewer words per group = `wordsPerGroup`. In the editor, a style change that fits more or fewer words in a caption (`lines`, `fontSize`, `wordsPerGroup`, `maxWidth`) splits the captions made from the text again (each caption holds one line, or two with `lines: "two"`); through `patch_project` that does not happen: after such a change, make the captions again from the text (the Text screen's captions) or ask the person to. A glow/neon look, a motion none of the animations has, or anything they describe as a new animation is a custom animation (`set_caption_animation`, below). Use `screenshot` (e.g. `phrase: "…"`) to check the result.

## Hide the jumps (alternating zoom)

After cuts, "Hide the jumps" (the checkbox of Suggest cuts, the Text tab's toolbar, or "More actions" in the editor) alternates a slight zoom at each cut between two neighbouring clips of the same file, so a jump cut reads as a camera change: in each run of jumps the 2nd, 4th… clip gets `transform.scale` multiplied by 1.08 and the marker `clips[].autoZoom: 1.08` (the factor already in the scale). A new file or a gap starts the run again unzoomed; clips with scale keyframes are left alone. `autoZoom` is only a marker (render and preview ignore it): to undo the zoom of a clip, divide `transform.scale` by `autoZoom` and remove the field; do not set `autoZoom` on clips yourself. A zoom set by hand on such a clip (a new `transform.scale` or scale keyframes) is the person's: remove `autoZoom` from it at the same time, as the editor does. Cutting more later and running it again keeps it in step.

## The script model (how the editor computes it)

- One entry per spoken word (or sound, like "(laughs)") of every clip that comes from a transcribed file and is audible, in timeline order; a `[pause]` entry for each silence of 1 s or more inside a clip.
- A word the edit does not play is shown cut (`~~struck~~`) where it was: between two clips of the same file whose source skips it, and before the first / after the last piece of a transcription insert, or of a file whose first or last words were deleted from the text. Cuts made on the timeline by hand show up the same way.
- Captions made from the text are speech only: sounds (`(laughs)`, `[Música]`) are in the script but never captioned. Moving words (drag, or cut and paste) takes their captions along; a copy pasted elsewhere gets its own copy of them.
- Cutting words cuts that part of the clip out of the video and pulls everything that starts after it to the left on every track (ripple); captions linked to the clip follow. Restoring puts the words back next to the clip they were cut from and pushes the rest to the right. Clip speed is taken into account.
- The words' text in the script is the transcript's (with the analysis' clean spelling when there is one); the caption may differ after a text fix — `get_script` shows both.

## Custom caption animation (✦ AI)

When none of the built-in animations gives what the person asks for ("neon purple, the spoken word glowing", "words dropping in one by one", "the spoken word shakes"), make one with `set_caption_animation`. It becomes the **✦ <name> · AI** entry next to the built-in ones (the animation menu of the Text screen's caption bar and of the inspector), applies to every caption with word timings, and can be saved as the person's default. Read [references/custom-animation.md](references/custom-animation.md) first: the exact contract of the code, what is refused and a worked example.

- You write only how **one word looks at one instant**: `function draw(w, u)` returning `{opacity, x, y, scale, rotate, color, textShadow, backgroundColor, fontWeight, letters}`. The editor keeps the phrases, `lines`, the exact fitting, the raise over a lower third, fades and the push of neighbours when a word grows. Do not try to group words or position phrases yourself.
- Declare as `colors` every color the person may want to change (`{"glow": {"label": "Glow", "value": "#B48CFF"}}`, label in the interface language); use the style's `color` (`w.color`) for the base text. The person only gets font, size, text color and those colors in the interface: movement, timing and lines come back to you ("make the glow slower", "two lines").
- Adjusting: call `set_caption_animation` again with the **same name** (it rewrites the same file). Only colors/name: omit `code`. Built-in style fields (`lines`, `wordsPerGroup`, `fontSize`, `fontFamily`, `color`…) can go in `style` in the same call or through `patch_project`.
- A refusal says exactly why (forbidden name, syntax error at line:column, bad color): fix and call again. Then check with `screenshot` (e.g. `phrase: "…"` at a word being said).
- Prefer a built-in animation when one fits (a color change is `cor`, a pop is `palavra`, a box is `caixa`): a custom one is for looks they cannot give.
- Do not write HyperFrames compositions as a stand-in for the captions unless the person explicitly asks for a separate animated title.
