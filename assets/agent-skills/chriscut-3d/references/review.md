# Checking the frames

Before `add_hyperframes`, look at one still per beat (`hyperframes snapshot --at <the middle of each beat, comma-separated> --no-end`; the draft tier is enough for framing; `--timeout 120000` if the setup is slow) and fix what fails:

- **Who is on screen**: every character the narration talks about is in frame, not cut at the head or the hands. A group shot that crops someone: `"size": "wide"` or `"distance": 1.2`.
- **Faces**: you see the face of whoever acts in the beat (not the back of the head). Wrong side: `"angle": "left"`/`"right"` or `"yaw"`.
- **Labels**: readable, inside the frame, not over a face. Too long: shorter text. Over the face: `"y"` higher or a label on the place instead of the person.
- **Props**: a held prop is between the hands; a thrown one is visible during its flight (camera `wide` or `high` on that beat).
- **Rhythm**: the cut lands with the word (`start` a little before the first word of the beat); no beat shorter than ~1.2 s unless it is a gag.
- **Variety**: two beats in a row with the same size and angle look like a jump cut: change the size.
- **Errors**: the console has no `toy3d:` error (unknown set, character or anchor names are reported with the beat's id).

Then the user sees it in the preview (draft quality). The final render uses the clip's quality (`auto` → standard without a graphics card).
