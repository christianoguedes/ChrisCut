---
name: chriscut-subtitles
description: Subtitles, captions and the script (edit by text) in the ChrisCut video editor. Read this first whenever the person asks to fix words in the captions, cut or summarize a video by its text, remove filler words or repetitions, or change how the captions look or animate, above all when they talk to you from the Text screen.
---

# Subtitles and the script in ChrisCut

ChrisCut edits a project file (`.chris`, JSON). Spoken videos are transcribed word by word (ElevenLabs); from the transcripts the editor builds the **script** of the edit and the **captions** (subtitles). The person sees both side by side on the **Text** screen, with you next to them; the `<editor>` block of their message says `screen: Text` while they talk to you from there.

Everything you do goes through the `editor` tools: it shows at once on the timeline and in the preview, and the person can undo it with Ctrl+Z, step by step. Never write the project file yourself.

## The one rule: TEXT is not CUT

Every request about the text is one of two things. Decide which before you touch anything.

| | (a) Fix the TEXT | (b) CUT the edit |
|---|---|---|
| Examples | a misheard word, the spelling of a name, punctuation, casing, "it's Ana, not Anna" | remove filler words, repetitions, a false start, a sentence; "summarize to 30 s"; "keep only the part about X" |
| What changes | only what the captions say | the video itself: clips are cut at word boundaries and everything after moves left (ripple, on every track) |
| Timing | nothing moves | the edit gets shorter; captions linked to the clips follow |
| Tool | `correct_script_words` | `cut_script_ranges` (undo a cut: `restore_script_ranges`) |

- A wrong word in the captions is **never** fixed by cutting it: the person still says it, the audio stays. Fix its text.
- A filler or a repetition is **never** fixed by blanking its caption text: the person still hears it. Cut it — unless they explicitly asked only to tidy the captions ("leave the audio, just clean the subtitles"), then `correct_script_words` with `""` drops the word from the caption only.
- When a request is ambiguous ("remove the 'um's"), cutting is the usual meaning in a video editor; say in one line what you did.

## Workflow

1. `get_script` — the words of the edit in timeline order, numbered: `index@time word`, `[pause N s]` for silences of 1 s or more, `~~word~~` for words the edit does not play (cut, restorable), `{caption: "x"}` where the caption shows a different text. It also gives the duration of the edit and a `revision`. Long video: `from`/`to` read a range.
2. Decide (a) or (b), pick the indices.
3. One call for the whole change: `cut_script_ranges { ranges: [{from, to}, …], revision }` or `correct_script_words { corrections: [{index, text}, …], revision }`. All ranges refer to the same reading; pass the `revision` you read so an edit the person made in the meantime is refused instead of cutting the wrong words.
4. Indices change after every cut or restore: call `get_script` again before the next change.
5. Report: what changed, how many seconds came out, the new duration; the person can press Ctrl+Z.

If `get_script` says nothing is transcribed, or lists files "without a transcript", offer to transcribe them (`transcribe_video`, then wait: `read_transcript` tells when it is ready). `read_transcript` / `apply_transcript_cuts` are for a file that is not on the timeline yet (they insert it already cut); for what is already on the timeline use the script tools.

## Cutting well

- Ranges are whole words (and pauses): the editor cuts between words, keeping a little air after the previous word. You cannot cut mid-word, and you should not cut mid-sentence either unless the person asked for that exact phrase.
- **Filler words and repetitions**: cut "um", "uh", "like" used as filler, doubled words ("the the"), false starts ("we go— we went"): keep the last good take, which is usually the complete one. Keep fillers that carry meaning ("well," opening an answer may be fine) and anything the person asked to keep. Long pauses (`[pause 2.4 s]`) can be cut too; leave short breaths alone, they make speech natural.
- **Summarizing to a target length** ("~30 s", "half", "a 15 s teaser") is choosing ranges to cut, nothing more — there is no hidden summarizer:
  1. Read the whole script. Note the duration of the edit and of each sentence (a sentence ends at a word carrying `.` `!` `?`; use the times).
  2. Keep the core: the hook/opening idea, the main point, the conclusion or call to action. Cut digressions, examples that repeat a point, asides, greetings and sign-offs that are not needed, fillers and long pauses.
  3. Cut whole sentences (or whole clauses that stand on their own), so what remains reads and sounds natural; check the joins read as connected speech.
  4. Aim at the target within about ±10 % (for very short targets, ±2 s); the result also counts what is not speech (b-roll, animations on other tracks follow the ripple).
  5. Make the cut in one `cut_script_ranges` call, then `get_script` to check the new duration; adjust with one more cut or a `restore_script_ranges` if you missed by much.
  6. Tell the person which sentences went (quote a few words of each), the seconds removed and the new length.
- Cutting is live and undoable: do it, then report. Ask first only when the request is unclear about what matters ("summarize" a 20-minute talk with several topics: ask which topic, or propose an outline in one message).
- Pieces of other tracks lying inside a cut stretch move with the ripple; music crossing the cut is not cut. If the person keeps a b-roll exactly where it is, mention that the ripple moved it.

## Fixing text well

- Names, brands and technical terms are the usual errors. Fix every occurrence (search the script for each).
- Keep the speaker's words: correcting is not rewriting. Do not paraphrase or "improve" what was said in captions unless asked.
- Punctuation and casing belong to the word they stick to (`science.`, `Ana,`).
- `correct_script_words` also keeps each correction with the transcript (`assets[].transcriptEdits.text` by word id), so the script and the Text screen read the corrected word and captions made again from the text keep it; it reports words that have no caption (captions not created yet, deleted, or the clip has none). If captions are missing, say so; you can create them with `patch_project` on `subtitles.items` (text, timeline `start`/`end`, `words` with the times `get_script` gives, `clip` = the clip id), or, for a file not on the timeline yet, insert it with `apply_transcript_cuts` and `captions: true`.

## The subtitle model (project file)

`subtitles` = `{ hidden, style, items[] }`.

- `items[]`: `{ id, start, end, text, words?, clip?, x?, y? }`. `start`/`end` are **timeline** seconds (the edited video, not the source file).
  - `words[]`: `{ text, start, end }` per word, timeline seconds (from the transcription). The animated styles need them; items without words stay still.
  - `clip`: the clip the caption belongs to (captions of a transcription). A linked caption moves, splits and goes away with its clip; script cuts keep them in step for you. Removing `clip` unlinks it.
  - `text` is what shows; a line break in it starts a new phrase. Editing an item's text keeps its words' timings (matched word by word), so a small text fix does not need the words rewritten; the script tools keep `text` and `words` consistent anyway.
- `style` (applies to every item; full field list in [references/style.md](references/style.md)):
  - look: `fontFamily`, `fontSize` (px), `bold`, `italic`, `uppercase` (capitals on screen, the text stays as typed), `color`, `outlineColor`, `outlineWidth` (px), `backgroundColor` + `backgroundOpacity` (box behind the text), `shadow` (drop shadow; unset: on for animated captions, off for static), `letterSpacing` (px, negative tighter), `align`, `x`/`y` (y is the baseline), `maxWidth`;
  - animation (items with words only): `animation` — `palavra` (Highlight, default: the spoken word takes `highlightColor`), `subir` (Rise), `maquina` (Typewriter), `negrito` (Bold on speech; `dimOpacity`), `karaoke` (`highlightColor`, `dimOpacity`), `caixa` (box on the word; `boxColor`), `foco` (word in focus; `emphasisScale`), `cor` (Color only), `custom` (one you made, see "Custom caption animation" below), `none`;
  - how much shows at once: `lines` — `one` (default: the words that fit in one line, up to `wordsPerGroup`), `two` (two lines), `word` (only the word being said); exact on screen (a phrase that would take more lines is scaled down to fit); `wordsPerGroup` caps the words per group.
- **Ready-made looks** (the inspector's gallery; `src/core/caption-looks.ts`): Highlight (`destaque`: white, dark outline, spoken word orange), Clean (`limpa`: thin outline, `subir`, two lines), Yellow karaoke (`karaoke`), News box (`jornal`: capitals on a dark box, `cor`, two lines), Word marker (`marca`: capitals, purple `caixa`), Word pop (`pop`: one big word at a time, `lines: "word"`). A look sets colors, outline, box, shadow, capitals, size, animation and line mode, and keeps the placement and the font. To give a project one of them, set the same fields with `patch_project` (sizes are for a 1080 px short side: scale them to the frame).
- **My default look**: the person can save the current style as their own default (inspector → subtitles style → "save as my default"); new projects start with it, and "apply my default" sets it on a project. It lives in the user's settings, not in the project: do not try to change it; to give a project that look, set the same style fields.
- Same look in the preview, the drafts and the final render.

### Style or text?

"Make the captions bigger / yellow / one line at a time / neon-ish / with a box / letter by letter" is a **style** change: `patch_project` on `/subtitles/style/<field>` (e.g. `{"op":"replace","path":"/subtitles/style/lines","value":"word"}`). It applies to every caption; do not edit items for it. "Split captions into one line" = `lines: "one"` (or `"word"` for single words); fewer words per group = `wordsPerGroup`. A glow/neon look, a motion none of the animations has, or anything they describe as a new animation is a custom animation (`set_caption_animation`, below). Use `screenshot` (e.g. `phrase: "…"`) to check the result.

## The script model (how the editor computes it)

- One entry per spoken word (or sound, like "(laughs)") of every clip that comes from a transcribed file and is audible, in timeline order; a `[pause]` entry for each silence of 1 s or more inside a clip.
- A word the edit does not play is shown cut (`~~struck~~`) where it was: between two clips of the same file whose source skips it, and before the first / after the last piece of a transcription insert. Cuts made on the timeline by hand show up the same way.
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
