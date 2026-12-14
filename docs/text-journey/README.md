# Text workspace: the approved prototype

Reference material for [`../TEXT-JOURNEY.md`](../TEXT-JOURNEY.md) (the spec) and [`../TEXT-JOURNEY-AGENTS.md`](../TEXT-JOURNEY-AGENTS.md) (the work packages). This is the prototype the owner reviewed and approved over four rounds.

- **Pictures** (`*.png`): one per screen, 1360 px wide.
- **Prototype** (`prototype/*.html`): the same screens as standalone HTML, no scripts, no network. Open `prototype/s0-start.html` in a browser: the main buttons link to the next screen, so the journey can be clicked through. Every element is styled inline, so sizes, spacing, radii and colours can be read straight from the file.
- **Canvas with all screens side by side and the owner's comment threads:** <https://claude.ai/artifact/L3MxCDuxEpN8X1aa37yvhB> (private to the owner's account; agents running in that account can read it with the artifacts tools).

How to use it:

1. Read the screen's section in the spec first. The spec says what each control does and every state it has.
2. Look at the picture for the layout, then open the HTML when you need an exact value.
3. Labels are in Portuguese and the data is made up (file names, counts, times). Real labels come from `t()` in four languages.
4. The prototype's colours are hard-coded; in the app use the CSS variables of `web/src/style.css` (`--bg`, `--panel`, `--accent`…) that match them.
5. **When the prototype and the spec disagree, the spec wins.** Known differences: the pause threshold shown as "> 1 s" (the spec's `PAUSE_CUT_DEFAULT` rules); the Finding cuts stages shown finishing one after the other (in the app the AI kinds finish together).

| Spec section | Screen | Picture | Prototype |
|---|---|---|---|
| S0 | Start: Automatic or Step by step | [`s0-start.png`](s0-start.png) | [`prototype/s0-start.html`](prototype/s0-start.html) |
| S0b | Automatic working (loading) | [`s0b-automatic-working.png`](s0b-automatic-working.png) | [`prototype/s0b-automatic-working.html`](prototype/s0b-automatic-working.html) |
| S1 | Sources | [`s1-sources.png`](s1-sources.png) | [`prototype/s1-sources.html`](prototype/s1-sources.html) |
| S1b | Passages of one file | [`s1b-passages.png`](s1b-passages.png) | [`prototype/s1b-passages.html`](prototype/s1b-passages.html) |
| S1c | Transcribing (loading) | [`s1c-transcribing.png`](s1c-transcribing.png) | [`prototype/s1c-transcribing.html`](prototype/s1c-transcribing.html) |
| S2 | Cuts, opening on Manual | [`s2-cuts-manual.png`](s2-cuts-manual.png) | [`prototype/s2-cuts-manual.html`](prototype/s2-cuts-manual.html) |
| S2 | Cuts with a level chosen | [`s2-cuts-level.png`](s2-cuts-level.png) | [`prototype/s2-cuts-level.html`](prototype/s2-cuts-level.html) |
| S2b | Finding cuts (loading) | [`s2b-finding-cuts.png`](s2b-finding-cuts.png) | [`prototype/s2b-finding-cuts.html`](prototype/s2b-finding-cuts.html) |
| S2c | Review of the cuts | [`s2c-review.png`](s2c-review.png) | [`prototype/s2c-review.html`](prototype/s2c-review.html) |
| S3 | Captions: what and how | [`s3-captions.png`](s3-captions.png) | [`prototype/s3-captions.html`](prototype/s3-captions.html) |
| E1 | Editor, Cut tab | [`e1-editor-cut.png`](e1-editor-cut.png) | [`prototype/e1-editor-cut.html`](prototype/e1-editor-cut.html) |
| E2 | Editor, Captions tab | [`e2-editor-captions.png`](e2-editor-captions.png) | [`prototype/e2-editor-captions.html`](prototype/e2-editor-captions.html) |
| E3 | More actions and Highlights | [`e3-more-actions-highlights.png`](e3-more-actions-highlights.png) | [`prototype/e3-more-actions-highlights.html`](prototype/e3-more-actions-highlights.html) |
| E4 | Finish: back to the timeline | [`e4-back-to-timeline.png`](e4-back-to-timeline.png) | [`prototype/e4-back-to-timeline.html`](prototype/e4-back-to-timeline.html) |
| 4 | Loading patterns (six panels) | [`x-ai-loading-patterns.png`](x-ai-loading-patterns.png) | [`prototype/x-ai-loading-patterns.html`](prototype/x-ai-loading-patterns.html) |

The journey in order: S0 → (S0b) → S1 → (S1b) → S1c → S2 → (S2b → S2c) → S3 → E1. Later visits open on E1.
