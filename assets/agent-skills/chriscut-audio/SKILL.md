---
name: chriscut-audio
description: Sound in the ChrisCut video editor. Read this first when the person asks for background music (choose, change, by mood), to lower the music under speech (ducking), to clean or improve a voice, for a narration or voice-over spoken by a synthetic voice (text to speech), to cut on the beat of the music, for sound effects (a whoosh, a pop, a click, applause), for music composed to order, to make voices equally loud, or to fix volumes, fades and the mix. Covers the free music catalog, ducking, the two voice cleaners, narration on the timeline with its cost, beats, sound effects (free catalog or made to order), music made to order with its cost, level volume and the render's standard volume, and the levels of a good mix.
---

# Sound in ChrisCut

Sound is fields of the clip (`clips[].audio`: `volume`, `muted`, `fadeIn`, `fadeOut`, `voice`, `duck`; `keyframes.volume`), changed with `patch_project`, plus tools for music (`search_music`, `use_music`), narration (`list_voices`, `voice_sample`, `estimate_narration`, `generate_narration`), beats (`find_beats`) and sound effects and music made to order (below). Some of these are missing on some computers: «What this editor can do here» in your instructions, or `get_capabilities`, says which are ready and what each costs. The manual's `audio` section has every field's limits.

You cannot hear. Judge the mix by the numbers below and by what the tools answer, and say so when the person should listen to something ("listen to 0:12–0:20: the music comes back up there").

## A mix that works

| Sound | `audio.volume` | Notes |
|---|---|---|
| Speech, narration | 1 | the reference; a quiet or uneven recording: `level_volume` (see "Even volumes"), not `volume` by ear |
| Music under speech | 0.15 to 0.3, with `duck: {}` | `use_music` places it at 0.3 with ducking |
| Music alone (montage, opening, end) | 0.6 to 0.8 | with ducking on, it comes up by itself in the pauses: keep the base volume at what it should be when nobody speaks, and let `duck.amount` do the lowering |
| B-roll over speech | `muted: true`, or 0.05 to 0.1 for ambience | never two voices at once |
| Sound effect | 0.5 to 0.8 | placed at 0.7; lower when it lands on a word |
| Sound of an animation | set inside the animation, times the clip's volume | the animation engine's skill |

- Music starts and ends on purpose: `audio.fadeIn` 0.5 to 1 s, `audio.fadeOut` 2 s at the end of the video, and the music clip ends with the picture (`out`).
- A cut between two speech clips needs no fade: every cut already gets a 12 ms fade by itself, so it never clicks. Never add tiny `fadeIn`/`fadeOut` to hide a cut. A clip of ambience or music that starts mid-sound needs `fadeIn` 0.1 to 0.3 (a fade meant to be heard).
- Volume that changes over time: `keyframes.volume` (0 to 4; seconds from the clip's start). With keys, `audio.volume` is ignored.

## Music

1. **Is there music already?** On the timeline (a clip the `<auto-edit>` block calls `music`, or an audio clip with `duck`) or in the person's resources (`list_recursos`, category music; `use_recurso` places it). Their own music wins over the catalog. A memory may name the track or the mood.
2. **Search**: `search_music`. The default provider (`"incompetech"`) answers with its `genres` and `moods` ids: call it once to see them, then filter by `mood` and `genre`, and by `length` (`"short"` under 1 min, `"medium"` 1 to 3, `"long"` over 3). `provider: "openverse"` searches many artists by words in English (`q`); `commercial: true` leaves out licenses that forbid commercial use: pass it when the video sells something or is for a company.
3. **Choose** by the video, not by the first result: the mood of the subject, a `bpm` that fits the pace (under 90 calm, 90 to 120 neutral, over 120 energetic), a `duration` at least as long as the edit (a shorter track has to be repeated: place it twice and cross the join with a dissolve, or choose another). Say which track and why in one line.
4. **Place**: `use_music({ id })` downloads it and puts it on a "Music" track from the start to the end of the video, at 30%, with ducking and a 2 s fade at the end. Then adjust: the base `volume` by the table above, `out` so it ends with the video.
5. **Credit**: a CC BY track needs its credit line in the video's description. The asset keeps it (`credit`); remind the person once (the "Credits" button of the Media tab copies them).

Changing the music: remove the old music clip (the file stays in the resources) and place the new one; if shots were cut on the old track's beat, say that the cuts no longer match and offer to redo them.

## Ducking

`audio.duck: {}` on the **music** clip: it goes down while someone speaks in the other clips and comes back in the pauses. It is a rule, worked out again whenever the edit changes, so set it once and leave it.

- `amount` (dB down, default 12): 8 for a soft voice-over feel, 15 to 18 when the speech must be very clear or the music is busy.
- `lead` (s before the speech, default 0.3), `release` (s to come back, default 0.8), `gap` (pauses shorter than this stay down, default 1). A music that pumps up and down between sentences: raise `gap` to 2 or 3.
- Speech comes from the transcripts (a narration included); a file without a transcript uses a voice detector. A ducked clip never counts as speech.
- `"locked": true` means the person turned the curve into volume keyframes: leave it as it is unless they ask.

## A cleaner voice

`audio.voice` on the clips with speech: a cleaned copy plays (noise and room echo out); the file is never changed and removing `voice` brings the original back.

- `{ "engine": "local" }`: on the computer, free. `"strength"`: `"light"` (a good recording with a little hiss), `"medium"` (default), `"strong"` (a noisy room, a street, a fan; may sound thin: say so). Use it without asking when the person wants better sound, when a memory says so, or in an auto edit with the `voice` option.
- `{ "engine": "elevenlabs" }`: online, spends credits by the minute. Only when the person asks for it.
- The copy is made in the background per clip; until it is ready the original plays. Put it on every speech clip of the same recording, so the sound does not change from one cut to the next.
- It does not fix clipping, a far-away microphone or wind hits: say what it will not solve rather than promise.

## Narration (text to speech)

A text you write, spoken by a synthetic voice, as an audio clip on the timeline with the exact time of every word. It gets a transcript, so captions, the script and ducking work on it like on a recording. It **spends the person's ElevenLabs credits** (about one per character; half with the fast model): never add a narration nobody asked for, and generate only the text they agreed to. (The exception is an auto edit with the `narrator` option on: that is the agreement; still estimate first and say the cost in the report.)

1. **Write for the ear.** Short sentences, one idea each, the words people say rather than write, numbers as they are spoken. About 2.5 words per second: 30 s of video is about 75 words. With pictures already cut, write to them: one sentence per shot or group of shots.
2. **The voice.** `list_voices` (name, gender, accent, language, `usable`, the account's `plan` and `recommended`, the best for this language and plan). Offer only voices the plan can say: on Free only the listed ones (the Library needs a paid plan), on a paid plan the best for the subject (the recommended first), with the plan unknown those with `usable: true`. Use the voice the person named, else the one a memory names (if `list_voices` still has it as usable), else choose one that fits the subject, from the recommended, and say which. `voice_sample` plays a voice in the chat, free: play it when you propose a voice. Once they choose, save it as a memory (project, kind `voice`; global when they say it is their usual voice).
3. **Fit it.** `estimate_narration({ text, speed })` answers the seconds and the credits, free. Rewrite until it fits the edit (within about 10%); `speed` 0.7 to 1.2 is for small corrections, not for squeezing a long text.
4. **Show the text and the cost, and wait for the OK** (outside an auto edit).
5. **Generate.** `generate_narration({ text, voice, … })`: `model` `"expressive"` (default; reads tone tags written in the text such as `[excited]`, `[whispers]`) or `"fast"` (half the credits, no tags); `place: { start, track }` to choose where it goes (`place: false` generates without placing); `captions: true` for captions of it. A long text goes paragraph by paragraph, each call placed at the end of the one before. The same text with the same voice and settings is never paid twice.
6. **Build around it.** Lay the pictures over it (`chriscut-footage` for choosing them), duck the music under it, and check the length.

To change what a narration says, generate that paragraph again; `correct_script_words` changes only its captions, never the voice.

The voice-over **inside** an animation is another tool (`narrate`): the animation engine's skill covers it.

## Cutting on the beat

For sequences without speech (an event, a trip, a product, the montage part of a vlog).

1. `find_beats({ asset })` on the music's asset: `bpm`, `confidence`, the beats in file seconds and, when the music is on the timeline, in **timeline** seconds (`timeline`): cut on those. Without the tool, or under the confidence it names: there is no steady beat; cut by the picture and say so.
2. Read it honestly: half and double time are ambiguous (140 may be felt as 70): choose the one that gives shots of a length that suits the pace. `downbeat` (the first beat of a bar) is a guess that assumes 4/4.
3. A shot changes **on** a beat: move each cut point to the nearest beat. Bigger changes (a new place, a new part of the story) on a downbeat; shots of one, two or four beats, not all the same length.
4. Never move a cut into the middle of a word: where someone speaks, the speech decides and the beat gives way.
5. A song that changes tempo: `from` / `to` analyse one part at a time.
6. Captions and animations can land on beats too: a title entering on a downbeat reads as intended.

## Music by mood, quickly

| The video is | Mood / genre to look for | Tempo |
|---|---|---|
| Calm explanation, institutional | uplifting, bright, corporate, acoustic | 80 to 110 |
| Emotional testimony, documentary | calming, somber, cinematic, piano | under 90 |
| Energetic short, promo, sports | driving, epic, electronic, rock | over 120 |
| Vlog, trip, food | happy, funky, pop, world | 100 to 125 |
| Tutorial | none, or very soft and steady | under 100 |

The catalog's own ids differ from these words: use the ones `search_music` answers.

## Sound effects

A sound effect marks something the eye sees: a whoosh on a transition or a fast zoom, a pop when a text appears, a riser before a reveal, an impact on a title. Few, on the frame of what they mark (a riser ends there), never under every cut, never over a word.

1. **The person's own** first: `list_recursos` (category `efeitos`), `use_recurso({ path, category: "efeitos" })` at the playhead.
2. **Free**: `search_sound_effects({ q })` (English words: "whoosh", "camera shutter") and `use_sound_effect({ id, start })`. `commercial: true` for a video that sells; a CC BY sound needs its credit.
3. **Made to order** (`generate_sound_effect`), when nothing fits or the person asks. It spends credits, so **ask first**: `estimate_sounds` with the list, show each one with its time and cost and the total, and generate only what was agreed. `text`: what is heard, concrete, in English, one sound per call; `seconds` only when the length matters. A request is paid once: the same sound at another place is the same call with another `place.start` (`cached: true`). `take: 2` is another version, paid again.
4. Each lands on an "Effects" track at 70 %; two that overlap get a second track. Say the times, so the person can listen.

## Music made to order

`generate_music` composes a piece from a description and places it like catalog music. It is the costliest request there is, and the free ElevenLabs plan may not include music nor commercial use: the person's own music and the free catalog (`search_music`) come first.

- **Ask first**, always: the style, the length (the edit's, 3 s to 10 min) and the cost from `estimate_sounds`, with the free catalog as the alternative. One request, not three to compare.
- `prompt` in English: genre, mood, instruments, tempo, how it moves ("warm lo-fi hip hop, mellow electric piano, 80 bpm, steady"). Never an artist, a band or a song.
- `instrumental` stays true under a voice.
- A new length is a new request, paid again: settle the edit's length first; when the edit grows a little, end the music with `out` and its fade.

## Even volumes, and the standard volume

Two different things, both one constant gain (nothing is compressed, so fades, ducking and the balance you set stay):

- **Level volume** (`level_volume`): when people or files sound at different volumes ("the interviewer is too quiet", "make all the voices the same"). Each clip plays at the standard loudness for speech (-16 LUFS) whatever level its file was recorded at: the file is measured once (local, free) and the gain is stored on the clip (`audio.level.gain`, dB, on top of `audio.volume`). Without `clips` it levels every clip with sound that is not ducked music; `off: true` turns it off. Never write `audio.level` by hand: the gain comes from a measurement. After it, the table above still holds: `audio.volume` 1 for speech, and to make one levelled clip louder or quieter change its `volume`, not the gain. Prefer it to raising `volume` by ear for a quiet recording.
- **Standard volume** (the render): a final render brings the whole finished mix to -14 LUFS, what YouTube, Instagram and TikTok play at, with a limiter that only holds the peaks that would distort. It never raises a mix more than 12 dB (a very quiet one would bring its noise up with it): such a render ends under -14 LUFS and its result is marked; the way there is the clips' own volume or Level volume. It is on by default in the render window and in `render_video` with `draft: false`; drafts keep the mix as edited. So do not chase an absolute loudness by raising every clip: set the balance (voice against music) and let the render set the level. Tell the person when a video will come out much louder or quieter than what they hear in the preview (a very quiet mix).

## Checklist before you answer

- Every music clip under speech has `duck`; no clip is left muted or loud by mistake (`get_project`).
- The music ends with the video, with a fade.
- Credits spent (narration, the online cleaner, sounds made to order) and music or sound credits (CC BY) are said; nothing paid was generated without the person's yes.
- You named what the person should listen to, with times.
