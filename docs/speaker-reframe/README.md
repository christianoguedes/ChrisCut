# Speaker reframe: the prototype behind the plan

The scripts that produced the numbers of section 2 of `docs/PLAN-SPEAKER-REFRAME.md`. They are a reference for the mouth reading (`src/core/reframe-face.ts`) and for the real-video check of package P10. They are not part of the app and are not run by the tests.

Needs Python with `numpy` and `onnxruntime`, ffmpeg, and a folder with `yolox_s.onnx`, `face_detector.onnx` and `face_landmarks_detector.onnx` (the sources and checksums are in the plan, section 3.5, and in `src/server/reframe-model.ts`).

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
