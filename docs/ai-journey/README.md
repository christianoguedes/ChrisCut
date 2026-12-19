# The AI journey: pictures of every screen

These pictures go with `docs/AI-JOURNEY.md` (the specification, screen by screen) and `docs/PLAN-AI-JOURNEY-MEMORY.md` (how the assistant fills the steps, learns and forgets).

- They were captured from the design prototype (a canvas that is private to the owner's account, so it cannot be opened from here). Each picture is one board of it, 1440 × 900.
- Labels are in Portuguese and the data is made up (a dental clinic, "Dra. Ana").
- **When a picture and the specification disagree, the specification wins.** Every known difference is listed in its screen's section under "Differs from the picture".
- Colours, spacing and type in the pictures are the intended look. Use the variables of `web/src/style.css`; the journey's green is the Auto edit's (`web/src/styles/auto-edit.css`).

| Spec section | Screen | Picture |
|---|---|---|
| 8 (S0) | The timeline: the green button, the "Stretches" lane, the toast after a build | [00-timeline-entry.png](00-timeline-entry.png) |
| 9 (S1) | Request, in a project that already has a timeline | [01-request.png](01-request.png) |
| 9 (S1) | Request: files of the library suggested for this request (dashed) | [01b-request-suggested-files.png](01b-request-suggested-files.png) |
| 9 (S1) | Request, in a new project: the files given and the format | [01c-request-new-video.png](01c-request-new-video.png) |
| 9, 10, 11, 17 | Detail sheet: "the usual", the single question, what cannot be done, no assistant, no transcription engine, the kept draft, a build that stopped | [01d-request-states.png](01d-request-states.png) |
| 10 (S2), 17 (S9) | Waiting for the plan; the same layout serves the build | [02-waiting.png](02-waiting.png) |
| 11 (S3) | Text: cuts by the text | [03-text.png](03-text.png) |
| 12 (S4) | Script of a video led by speech (a sequence of shots) | [04-script-talk.png](04-script-talk.png) |
| 12 (S4) | Script of a clip with pieces on top (layers) | [04b-script-layers.png](04b-script-layers.png) |
| 12 (S4) | Script of one animation (a piece) | [04c-script-piece.png](04c-script-piece.png) |
| 12 (S4) | Script of an animated video with narration (scenes) | [04d-script-animated.png](04d-script-animated.png) |
| 13 (S5) | Framing | [05-framing.png](05-framing.png) |
| 14 (S6) | Narration, paid ElevenLabs plan | [06-narration-paid.png](06-narration-paid.png) |
| 14 (S6) | Narration, free plan (Library voices locked) | [06b-narration-free.png](06b-narration-free.png) |
| 15 (S7) | Music | [07-music.png](07-music.png) |
| 16 (S8) | Captions: the look | [08-captions-look.png](08-captions-look.png) |
| 16 (S8) | Captions: the lines | [08b-captions-lines.png](08b-captions-lines.png) |
| 6.3, 12 | A step that was left out (captions), and the three quiet ways to add it | [09-step-left-out.png](09-step-left-out.png) |
| 6.3 | The "+" menu of the trail | [09b-add-step-menu.png](09b-add-step-menu.png) |
| 6.6 | Detail sheet: the source marks of a pre-filled control, their popover, the trail's reasons | [10-source-marks.png](10-source-marks.png) |
| 18 (S10) | Review | [11-review.png](11-review.png) |
| 19.1 (S11) | The render dialog when a final render ends | [12-render-done.png](12-render-done.png) |
| 19.2 (S11) | Detail sheet: Settings › Memories, the three new sections | [13-settings-memories.png](13-settings-memories.png) |
| — | Context: the prototype's first board (the timeline before a journey) | [90-prototype-start.png](90-prototype-start.png) |
| — | Context: today's Auto edit card, which this journey replaces | [91-today-auto-edit-card.png](91-today-auto-edit-card.png) |

"Detail sheets" are not screens: each shows several small states side by side, numbered, and the specification refers to them by that number ("`01d`, panel 4").
