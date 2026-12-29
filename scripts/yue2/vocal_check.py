# Vocal-presence check for a music file: Demucs htdemucs (local weights, VoiceStudio venv) splits
# vocals from the rest; we report how loud the vocal stem is next to the full mix and in how many
# 1 s windows the vocal stem is within 20 dB of the mix (a sung line), plus a 300 Hz to 3 kHz band
# ratio of the vocal stem as a second measure. Usage: python vocal_check.py OUT.json FILE [FILE...]
import json, sys, subprocess, os, tempfile
import numpy as np
import soundfile as sf
import torch
from demucs.pretrained import get_model
from demucs.apply import apply_model

def load(path):
    ff = os.environ.get('FFMPEG') or os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin/ffmpeg.exe')
    tmp = tempfile.mktemp(suffix=".wav")
    subprocess.run([ff, "-v", "error", "-y", "-i", path, "-ac", "2", "-ar", "44100", tmp], check=True)
    x, sr = sf.read(tmp, dtype="float32", always_2d=True)
    os.remove(tmp)
    return x.T, sr

def db(v):
    return float(20 * np.log10(max(v, 1e-9)))

def band_energy(sig, sr, lo=300, hi=3000):
    spec = np.abs(np.fft.rfft(sig)) ** 2
    f = np.fft.rfftfreq(len(sig), 1 / sr)
    return float(spec[(f >= lo) & (f <= hi)].sum())

def main():
    out_path, files = sys.argv[1], sys.argv[2:]
    dev = "cuda" if os.environ.get("VC_DEVICE") == "cuda" and torch.cuda.is_available() else "cpu"
    model = get_model("htdemucs"); model.eval()
    vi = model.sources.index("vocals")
    results = []
    for p in files:
        x, sr = load(p)
        wav = torch.from_numpy(x)
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        with torch.no_grad():
            src = apply_model(model, ((wav - mean) / std)[None], device=dev, split=True, overlap=0.25, progress=False)[0]
        src = src * std + mean
        voc = src[vi].mean(0).numpy(); mix = x.mean(0)
        rest = (src.sum(0) - src[vi]).mean(0).numpy()
        rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
        win = sr
        sung = 0; n = 0; where = []
        for i in range(0, len(mix) - win, win):
            m = rms(mix[i:i + win]); v = rms(voc[i:i + win])
            if m < 1e-4: continue
            n += 1
            if db(v) - db(m) > -20: sung += 1; where.append(i // win)
        r = {
            "file": p, "seconds": round(len(mix) / sr, 2),
            "vocal_vs_mix_db": round(db(rms(voc)) - db(rms(mix)), 1),
            "sung_seconds": sung, "sung_share": round(sung / max(n, 1), 3), "sung_at": where[:60],
            "vocal_band_share_300_3k": round(band_energy(voc, sr) / max(band_energy(voc, sr) + band_energy(rest, sr), 1e-9), 4),
        }
        r["verdict"] = "vocals" if (r["sung_share"] > 0.1 or r["vocal_vs_mix_db"] > -18) else "no vocals"
        print(json.dumps(r), flush=True)
        results.append(r)
    json.dump(results, open(out_path, "w"), indent=1)

if __name__ == "__main__":
    main()
