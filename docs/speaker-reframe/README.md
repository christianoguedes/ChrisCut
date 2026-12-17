# Speaker reframe: the screens and the prototype behind the plan

Reference material for `docs/PLAN-SPEAKER-REFRAME.md`. Nothing here is part of the app or run by the tests.

## The screens

Drawn screens of the whole journey (labels in Portuguese, the owner's language; the people are drawings, not footage). Each picture is 1360 px wide; the standalone page of each one is in `prototype/` (no scripts, links between screens), made by `python3 prototype/build.py`.

| # | Picture | Page | What it shows |
|---|---|---|---|
| 1 | `r1-menu.png` | `prototype/r1-menu.html` | The clip's context menu: "Auto reframe…" |
| 2 | `r2-window-person.png` | `prototype/r2-window-person.html` | The window with Follow = One person (today's flow) and the hint: one piece, one person; cut the clip to frame different people |
| 3 | `r3-window-speaker.png` | `prototype/r3-window-speaker.html` | Follow = Who speaks, Change of person = Cut / Smooth, the hint says the clip will be cut |
| 3b | `r3b-face-model.png` | `prototype/r3b-face-model.html` | "Who speaks" without the face model: the download card |
| 4 | `r4-analysing.png` | `prototype/r4-analysing.html` | Analysing: the bar on the clip, the badge in the inspector |
| 5 | `r5-result.png` | `prototype/r5-result.html` | The clip cut into pieces, a dot per person, one "?" piece |
| 6 | `r6-ai-check.png` | `prototype/r6-ai-check.html` | Doubt: the message in the open conversation; the assistant looks at the frames of the unsure piece |
| 6b | `r6b-ai-done.png` | `prototype/r6b-ai-done.html` | The assistant changed the piece's person and says so |
| 7 | `r7-change-menu.png` | `prototype/r7-change-menu.html` | Changing a piece's person: select the piece, same menu entry |
| 8 | `r8-change-window.png` | `prototype/r8-change-window.html` | The window on that piece: the current person marked, another one chosen |
| 9 | `r9-changed.png` | `prototype/r9-changed.html` | Applied at once, one undo |

In `r6` the chat shows the check as a card; the plan (3.12) builds it from pieces the chat already has (the person's bubble with a tag, the tool lines). The picture shows the intent, not a new component.

## The measurement scripts

The scripts that produced the numbers of section 2 of the plan. They are a reference for the mouth reading (`src/core/reframe-face.ts`) and for the real-video check of package P10.

Needs Python with `numpy` and `onnxruntime`, ffmpeg, and a folder with `yolox_s.onnx`, `face_detector.onnx` and `face_landmarks_detector.onnx` (the sources and checksums are in the plan, section 3.4, and in `src/server/reframe-model.ts`).

```
# people, faces and mouth opening of a 1280x720 video: start (s), length (s), frames per second, output, video, models folder
python3 proto.py 0 240 12 mouths.json video.mp4 models/

# the truth: the voice's pitch over time (works when the two voices differ, e.g. a man and a woman)
ffmpeg -t 240 -i video.mp4 -ac 1 -ar 16000 -f s16le audio.raw
python3 f0.py audio.raw pitch.npy

# how often the person whose mouth moves most is the one speaking
python3 evalp.py mouths.json pitch.npy turns.json
```

`proto.py` assumes two people (the left one is index 0) and a 1280×720 source; `evalp.py` assumes the left person has the higher voice. Change those lines for another video.
