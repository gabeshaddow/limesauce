# Second vocal check: faster-whisper (local, CPU) transcribes the track; sung words show up as text.
# Usage: python words_check.py OUT.json FILE [FILE...]
import json, sys
from faster_whisper import WhisperModel

m = WhisperModel("small", device="cpu", compute_type="int8")
res = {}
for p in sys.argv[2:]:
    segs, info = m.transcribe(p, vad_filter=True, language="en", condition_on_previous_text=False)
    words = []
    for s in segs:
        if s.no_speech_prob < 0.6 and s.avg_logprob > -1.0:
            words.append({"start": round(s.start, 1), "end": round(s.end, 1), "text": s.text.strip()})
    n = sum(len(w["text"].split()) for w in words)
    res[p.replace("\\", "/").split("/")[-1]] = {"word_count": n, "segments": words[:20]}
    print(p, n, [w["text"] for w in words[:6]], flush=True)
json.dump(res, open(sys.argv[1], "w", encoding="utf-8"), indent=1, ensure_ascii=False)
