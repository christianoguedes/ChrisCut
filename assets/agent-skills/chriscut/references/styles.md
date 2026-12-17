# Styles: one recipe per kind of video

A style is a starting point, not a template. The order of what decides: what the person wrote, the options they marked, their memories, then this file. Adapt every recipe to the material: a recipe that asks for b-roll does nothing for a project with one file.

Each recipe names real fields and values. Caption animations are the values of `subtitles.style.animation` (`"palavra"` highlight, `"subir"` rise, `"maquina"` typewriter, `"negrito"` bold on speech, `"karaoke"`, `"caixa"` box, `"foco"` word in focus, `"cor"` colour only, `"none"`); `subtitles.style.lines` is `"one"`, `"two"` or `"word"`. Shot lengths are for shots without speech; speech is cut by sentences.

The ids below are the values of the auto edit option `style`.

## `reels` — short vertical for social feeds

- **For**: Reels, Shorts, TikTok; 15 to 60 s; 9:16.
- **Structure**: hook in the first 3 s (the strongest line or shot, moved or copied to the start) → one idea → a closing line or call to action. No greeting, no introduction.
- **Pace**: tight. Cut every pause of 1 s or more, fillers and false starts. A visual change every 2 to 4 s (a cut, a punch-in, b-roll, a caption change).
- **Captions**: on, word by word. `animation: "palavra"` or `"caixa"`, `lines: "one"` (or `"word"` for very fast speech), `uppercase: true`, large, in the lower third but above the platform's own buttons (`y` about 70% of the height).
- **Framing**: face filling the frame (`fit: "cover"`; auto reframe when the source is horizontal). Punch-ins of 1.15 on the key sentences.
- **Music**: on, energetic, at most 20% under the voice, ducked.
- **Graphics**: a callout on the key number or word; no long title; an end card only when there is a call to action.

## `talking_head` — one person explaining, horizontal or vertical

- **For**: opinion, advice, a statement; 1 to 5 min.
- **Structure**: the point in the first sentence → the argument in two or three parts → a summary.
- **Pace**: medium. Cut pauses over 1.5 s and mistakes; keep the breaths between ideas.
- **Captions**: on. `animation: "cor"` or `"negrito"`, `lines: "two"`, sentence case.
- **Framing**: alternate two sizes of the same shot (1.0 and 1.15) at the cuts to hide jumps; never three jump cuts in a row without a cutaway.
- **Music**: optional, calm, 10 to 15%, ducked.
- **Graphics**: a title at the start (2 to 3 s), a lower third with the name, key-word callouts for the parts.

## `interview` — two or more people, or a testimonial

- **For**: interviews, testimonials, podcasts on video.
- **Structure**: the best answer first (as a teaser, 5 to 10 s) → the answers in story order, questions cut when the answer stands alone → the strongest closing sentence.
- **Pace**: calm. Let the answers breathe; cut repetitions and digressions rather than pauses.
- **Captions**: on. `animation: "cor"`, `lines: "two"`.
- **Framing**: each person seen while speaking (auto reframe that follows who speaks, when the source is horizontal and the edit vertical). B-roll over every cut inside an answer.
- **Music**: very low (8 to 12%) or none; never over an emotional answer.
- **Graphics**: a lower third the first time each person speaks (name and role from the memories or the person: never guessed).

## `institutional` — a company, a school, a public body

- **For**: presentations, announcements, campaigns that carry a brand.
- **Structure**: the context → what was done or what is offered → the people → the signature (logo, sting).
- **Pace**: calm to medium; shots of 3 to 5 s; dissolves between places.
- **Captions**: on, sober. `animation: "cor"` or `"none"`, `lines: "two"`, the brand's font and colours from the memories.
- **Framing**: stable; slow push-ins (scale 1 → 1.06 over the shot) instead of punch-ins.
- **Music**: on, the brand's own when the resources have one; otherwise uplifting and neutral, 15 to 20%, ducked.
- **Graphics**: the brand's lower third, logo, sting and palette from the memories and the resources folder (see the `<resources>` block; `list_recursos`) before anything new. Nothing that the brand manual in the memories forbids.

## `documentary` — a story told with pictures and voices

- **For**: short documentaries, reports, case stories; 2 to 10 min.
- **Structure**: a cold open (a strong picture or line, no explanation) → the title → the story in acts → a quiet ending.
- **Pace**: slow. Shots of 4 to 8 s; silence is allowed; cut on action and on the end of a thought.
- **Captions**: on for speech, discreet. `animation: "none"` or `"cor"`, `lines: "two"`, smaller.
- **Framing**: wide shots to place, close shots to feel; slow pans with `x` keyframes on photos and landscapes.
- **Music**: atmospheric, low, entering and leaving with `audio.fadeIn` / `fadeOut` of 2 s or more; none under the key testimony.
- **Graphics**: a simple title, places and dates as small text, lower thirds; no callouts.

## `vlog` — a day, a trip, behind the scenes

- **For**: personal channels; 1 to 8 min.
- **Structure**: a teaser of the best moment → the day in order → a closing thought to the camera.
- **Pace**: lively. Speech cut tight; sequences without speech as montages of 1 to 2 s shots on the beat.
- **Captions**: on. `animation: "palavra"`, `lines: "one"`.
- **Framing**: handheld is fine; punch-ins for jokes and reactions.
- **Music**: on, changing with the parts of the day; montages at 40 to 60% (no speech), 15% under speech, ducked.
- **Graphics**: place names as titles, a fun callout now and then.

## `tutorial` — a lesson, a how-to, a screen recording

- **For**: teaching; any length.
- **Structure**: what will be learned (one sentence) → the steps in the recorded order → a recap.
- **Pace**: the teacher's. Keep the order (`keep_order`); cut only pauses, mistakes and repeated takes.
- **Captions**: on, plain. `animation: "none"` or `"cor"`, `lines: "two"`.
- **Framing**: zoom on what is pointed at (`scale` and `x`/`y` keyframes, 0.4 s in, hold, 0.4 s out); picture in picture for the teacher's face over the screen (`fit: "none"` or a small `scale`, a corner).
- **Music**: none, or very low under the opening and the recap only.
- **Graphics**: a numbered title per step; the chapters go in the answer (`0:00 Title` lines).

## `event` — pictures of something that happened, little or no speech

- **For**: parties, launches, conferences, sports, a product shown.
- **Structure**: the strongest shot → arrival and setting → the peak → the people → a closing shot and card.
- **Pace**: the music's. Find the beats (`find_beats`) and cut on them: stronger beats for bigger changes; shots of 1 to 3 s, longer for wide shots.
- **Captions**: off unless someone speaks; then only for that part.
- **Framing**: variety: never two shots of the same size and subject in a row (`find_similar` shows the near-duplicates to drop).
- **Music**: on and leading, 60 to 80% while nobody speaks.
- **Graphics**: a title with the event's name and date, an end card with the logo.

## `promo` — selling something in a few seconds

- **For**: ads, launches, calls to action; 10 to 30 s.
- **Structure**: the problem or the desire (2 s) → the thing → one proof → the call to action on screen for at least 2 s.
- **Pace**: fast and rising; the cut rate grows toward the end.
- **Captions**: large key words rather than full sentences (key-word captions, `lines: "word"`, `uppercase: true`).
- **Framing**: the product whole in the frame at least once; close details between.
- **Music**: on, with a clear beat; cut on it.
- **Graphics**: price or offer as a callout, the brand's colours, a final card with the action and the logo.

## Choosing when nobody named a style

1. A memory names one: that one.
2. No speech on the timeline: `event` (or `promo` when the request sells something).
3. One person speaking: vertical or under 60 s wanted → `reels`; otherwise `talking_head`.
4. Two or more people speaking: `interview`.
5. A screen recording: `tutorial`.
6. A brand, logo or sting in the memories or the resources and a formal subject: `institutional`.

Say in one line which style you followed and why; the person can name another.
