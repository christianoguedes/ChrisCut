import sys, json, os, time, subprocess
import numpy as np
from faster_whisper import WhisperModel
model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8", cpu_threads=4)
for f in sys.argv[1:]:
    out = "work/" + os.path.splitext(os.path.basename(f))[0] + ".words.json"
    if os.path.exists(out): continue
    t0 = time.time()
    raw = subprocess.run(['ffmpeg','-v','error','-i',f,'-ac','1','-ar','16000','-f','s16le','-'],capture_output=True).stdout
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    segs, info = model.transcribe(audio, word_timestamps=True, vad_filter=True, beam_size=5)
    words = []
    for s in segs:
        for w in s.words or []:
            words.append({"text": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)})
    json.dump({"language": info.language, "duration": info.duration, "words": words}, open(out, "w"), ensure_ascii=False)
    print(f, info.language, len(words), "words", round(time.time() - t0), "s", flush=True)
