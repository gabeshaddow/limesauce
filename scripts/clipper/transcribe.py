"""Clipper: the words of a long recording with a time for every word, plus how loud each half second is.

python transcribe.py AUDIO.wav --out OUT.json [--engine auto] [--chunk 300]

AUDIO.wav is 16 kHz mono 16-bit (clipper.cjs makes it with ffmpeg). The speech model is the same one
every caption in LimeSauce uses (scripts/viral/words.py: WhisperX by default, faster-whisper as the
fallback, the graphics card only while it is free). A long file is read in pieces cut at quiet spots,
so progress is real, memory stays flat and Cancel takes effect between pieces.

Progress goes to stderr as lines that start with @@ and hold one JSON object: {"p": 0.42, "piece": 3, "pieces": 7}.
OUT.json: { duration, words:[{w,s,e,p}], info:{engine, model, device, language, ...}, loud:{hop, db:[...]}, pieces, seconds }
"""
import argparse, json, os, sys, time, wave
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'viral'))
SR = 16000


def say(**kw):
    sys.stderr.write('@@' + json.dumps(kw) + '\n')
    sys.stderr.flush()


def read_wav(path):
    with wave.open(path, 'rb') as w:
        if w.getframerate() != SR or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise RuntimeError('expected 16 kHz mono 16-bit sound')
        raw = w.readframes(w.getnframes())
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0


def loudness(audio, hop=0.5):
    n = int(SR * hop)
    out = []
    for i in range(0, len(audio), n):
        seg = audio[i:i + n]
        rms = float(np.sqrt(np.mean(seg * seg))) if len(seg) else 0.0
        out.append(round(20 * np.log10(rms), 1) if rms > 1e-6 else -90.0)
    return {'hop': hop, 'db': out}


def cut_points(audio, chunk, search=20.0):
    """Sample indexes where the file is cut: near every `chunk` seconds, at the quietest half second around it."""
    total = len(audio)
    step, win, half = int(chunk * SR), int(0.5 * SR), int(search * SR)
    cuts = [0]
    at = step
    while at < total - step // 3:
        lo, hi = max(cuts[-1] + win, at - half), min(total - win, at + half)
        best, best_e = at, None
        for i in range(lo, hi, win // 2):
            seg = audio[i:i + win]
            e = float(np.mean(seg * seg))
            if best_e is None or e < best_e:
                best, best_e = i + win // 2, e
        cuts.append(best)
        at = best + step
    cuts.append(total)
    return cuts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('audio'); ap.add_argument('--out', required=True)
    ap.add_argument('--engine', default='auto'); ap.add_argument('--chunk', type=float, default=300.0)
    a = ap.parse_args()
    t0 = time.time()
    audio = read_wav(a.audio)
    duration = len(audio) / SR
    say(p=0.0, note='loaded', seconds=round(duration, 1))
    import words as W
    cuts = cut_points(audio, a.chunk)
    pieces = len(cuts) - 1
    say(p=0.0, note='listening', pieces=pieces)
    all_words, info = [], None
    for k in range(pieces):
        lo, hi = cuts[k], cuts[k + 1]
        ws, inf = W.transcribe(audio[lo:hi], a.engine, duration=(hi - lo) / SR)
        off = lo / SR
        for w in ws:
            all_words.append({'w': w['w'], 's': round(w['s'] + off, 3), 'e': round(w['e'] + off, 3), 'p': w.get('p', 1.0)})
        if info is None or inf.get('fallback'):
            info = {**inf, 'pieceWithInfo': k + 1}
        say(p=round(hi / max(1, len(audio)), 4), piece=k + 1, pieces=pieces, words=len(all_words), engine=inf.get('engine'), device=inf.get('device'))
    out = {'duration': round(duration, 3), 'words': W.clean(all_words, duration), 'info': info or {}, 'loud': loudness(audio), 'pieces': pieces, 'seconds': round(time.time() - t0, 1)}
    with open(a.out, 'w', encoding='utf8') as f:
        json.dump(out, f)
    say(p=1.0, note='done', words=len(out['words']))


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # one plain line for the page; the details stay in the log
        sys.stderr.write('@@' + json.dumps({'error': f'{type(e).__name__}: {str(e)[:400]}'}) + '\n')
        sys.exit(1)
