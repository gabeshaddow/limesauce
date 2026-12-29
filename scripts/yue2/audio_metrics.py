# Ear-proxy metrics for one or more audio files (numpy + soundfile, VoiceStudio venv).
# Loudness and true peak come from ffmpeg ebur128; the rest from the spectrum of the stereo signal.
# Usage: python audio_metrics.py OUT.json FILE [FILE...]
import json, os, re, subprocess, sys
import numpy as np
import soundfile as sf

FF = os.environ.get('FFMPEG') or os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin/ffmpeg.exe')

def ebur(path):
    r = subprocess.run([FF, "-hide_banner", "-nostats", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True)
    t = r.stderr
    i = re.findall(r"I:\s+(-?[\d.]+) LUFS", t); lra = re.findall(r"LRA:\s+([\d.]+) LU", t); tp = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", t)
    return {"lufs": float(i[-1]) if i else None, "lra": float(lra[-1]) if lra else None, "true_peak_db": float(tp[-1]) if tp else None}

def metrics(path):
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    mono = x.mean(1)
    n = 4096; hop = 2048
    frames = np.lib.stride_tricks.sliding_window_view(mono, n)[::hop] * np.hanning(n)
    mag = np.abs(np.fft.rfft(frames, axis=1)) + 1e-12
    f = np.fft.rfftfreq(n, 1 / sr)
    p = mag ** 2
    tot = p.sum(1)
    loud = tot > np.percentile(tot, 20)
    cen = (p * f).sum(1) / tot
    cum = np.cumsum(p, 1) / tot[:, None]
    roll = f[(cum < 0.85).sum(1).clip(max=len(f) - 1)]
    flat = np.exp(np.log(mag).mean(1)) / mag.mean(1)
    hf = p[:, f >= 10000].sum(1) / tot
    mid = (x[:, 0] + x[:, 1]) / 2; side = (x[:, 0] - x[:, 1]) / 2
    rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
    out = {
        "seconds": round(len(mono) / sr, 2), "sample_rate": sr, "channels": x.shape[1],
        "spectral_centroid_hz": round(float(np.median(cen[loud]))),
        "rolloff85_hz": round(float(np.median(roll[loud]))),
        "flatness": round(float(np.median(flat[loud])), 4),
        "energy_above_10k": round(float(np.median(hf[loud])), 5),
        "stereo_side_vs_mid_db": round(20 * np.log10(rms(side) / max(rms(mid), 1e-9)), 1),
        "clipped_share": round(float((np.abs(x) >= 0.999).mean()), 6),
        "silent_share": round(float((tot < 1e-6 * tot.max()).mean()), 3),
    }
    out.update(ebur(path))
    return out

if __name__ == "__main__":
    res = {p: metrics(p) for p in sys.argv[2:]}
    json.dump(res, open(sys.argv[1], "w"), indent=1)
    print(json.dumps(res, indent=1))
