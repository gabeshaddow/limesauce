"""Raw edit signals for one short clip (local, free). Prints one JSON object on stdout.

python measure.py VIDEO [--whisper small|none] [--ocr] [--frames DIR]

Signals (the node side, viral-measure.cjs, turns them into metrics):
  probe: w, h, fps, duration
  cuts: hard cut times (HSV content delta, PySceneDetect ContentDetector method, threshold 27)
  zooms: punch-in cuts (scale ratio across a cut with matched content) and slow zoom drift per shot
         (frame-to-frame similarity transform from ORB keypoints, estimateAffinePartial2D)
  faces: share of sampled frames with a frontal face (Haar), no-face runs (B-roll candidates)
  words: Whisper word timestamps (faster-whisper on CPU, int8, so the GPU stays free)
  audio: integrated LUFS and true peak (ffmpeg ebur128), speech vs pause level (music bed),
         transient onsets (SFX candidates), beat grid (librosa beat_track) and the tempo
  ocr: caption boxes per sampled frame (Windows OCR, scripts/viral/ocr-boxes.ps1) with fill colour
       and stroke/shadow evidence per word
  loop: first vs last frame similarity
"""
import json, os, subprocess, sys, tempfile, shutil, argparse
import numpy as np
import cv2

FF = os.environ.get('FFMPEG_DIR', os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin'))
FFMPEG = os.path.join(FF, 'ffmpeg.exe') if os.path.isdir(FF) else 'ffmpeg'
HERE = os.path.dirname(os.path.abspath(__file__))


def run(args, timeout=600):
    p = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout)
    return p.returncode, p.stdout, p.stderr


# ---------------------------------------------------------------- video pass
def video_pass(path, max_w=270):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    k = max_w / max(1, W)
    sw, sh = int(W * k) // 2 * 2, int(H * k) // 2 * 2
    orb = cv2.ORB_create(500)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    face = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    prev_hsv = None; prev_g = None; prev_kp = None; prev_des = None
    deltas = []; scales = []; faces = []; first = None; last = None
    i = 0
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        small = cv2.resize(fr, (sw, sh), interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.int16)
        g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        if first is None:
            first = small.copy()
        last = small
        if prev_hsv is not None:
            deltas.append(float(np.mean(np.abs(hsv - prev_hsv))))
        else:
            deltas.append(0.0)
        # scale between consecutive frames (every frame, ORB on the small frame)
        kp, des = orb.detectAndCompute(g, None)
        s = None
        if prev_des is not None and des is not None and len(kp) > 20 and len(prev_kp) > 20:
            m = bf.match(prev_des, des)
            if len(m) >= 15:
                a = np.float32([prev_kp[x.queryIdx].pt for x in m]); b = np.float32([kp[x.trainIdx].pt for x in m])
                M, inl = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=2.0)
                if M is not None and inl is not None and inl.sum() >= 12:
                    s = float(np.sqrt(M[0, 0] ** 2 + M[1, 0] ** 2))
        scales.append(s)
        if i % max(1, int(round(fps / 2))) == 0:
            f = face.detectMultiScale(g, 1.15, 4, minSize=(int(sw * 0.08), int(sw * 0.08)))
            faces.append({'t': round(i / fps, 2), 'n': int(len(f)), 'cx': float(np.mean([x + w / 2 for x, y, w, h in f]) / sw) if len(f) else None,
                          'fw': float(max(w for x, y, w, h in f) / sw) if len(f) else 0})
        prev_hsv, prev_g, prev_kp, prev_des = hsv, g, kp, des
        i += 1
    cap.release()
    n = i
    dur = n / fps if fps else 0
    # cuts: content delta over a fixed threshold, at least 0.25 s apart (ContentDetector default 27)
    cuts = []
    for j, d in enumerate(deltas):
        if d >= 27 * 0.9 * 1.0 and (not cuts or j / fps - cuts[-1] >= 0.25):
            cuts.append(round(j / fps, 3))
    # adaptive extra: jump cuts in the same framing have low HSV delta but a spike vs neighbours
    spikes = []
    arr = np.array(deltas)
    for j in range(2, len(arr) - 2):
        loc = np.median(np.r_[arr[j - 2:j], arr[j + 1:j + 3]])
        if arr[j] >= 8 and arr[j] > 4.5 * max(loc, 0.8) and all(abs(j / fps - c) > 0.25 for c in cuts) and (not spikes or j / fps - spikes[-1] > 0.25):
            spikes.append(round(j / fps, 3))
    return {'fps': fps, 'w': W, 'h': H, 'frames': n, 'duration': dur, 'cuts': cuts, 'jumpCuts': spikes,
            'scales': [None if s is None else round(s, 4) for s in scales], 'faces': faces,
            'first': first, 'last': last}


def zoom_events(scales, cuts, fps, path, sw=270):
    """Slow zoom drift per shot from the chained frame-to-frame scale; punch-ins across cuts."""
    bounds = [0] + [int(round(c * fps)) for c in cuts] + [len(scales)]
    drift = []
    for a, b in zip(bounds[:-1], bounds[1:]):
        acc = 1.0; got = 0
        for s in scales[a + 1:b]:
            if s is not None and 0.8 < s < 1.25:
                acc *= s; got += 1
        if b - a > fps * 0.8 and got > (b - a) * 0.5:
            drift.append({'start': round(a / fps, 2), 'end': round(b / fps, 2), 'scale': round(acc, 4)})
    return drift


def cut_scale(path, cuts, fps):
    """Scale ratio between the frame before and after each cut (punch-in / zoom-out on a jump cut)."""
    cap = cv2.VideoCapture(path)
    orb = cv2.ORB_create(800); bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    out = []
    for c in cuts:
        fr = []
        for t in (c - 1.5 / fps, c + 1.5 / fps):
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0, t) * 1000)
            ok, f = cap.read()
            fr.append(cv2.cvtColor(cv2.resize(f, (360, int(360 * f.shape[0] / f.shape[1]))), cv2.COLOR_BGR2GRAY) if ok else None)
        s = None
        if fr[0] is not None and fr[1] is not None:
            k1, d1 = orb.detectAndCompute(fr[0], None); k2, d2 = orb.detectAndCompute(fr[1], None)
            if d1 is not None and d2 is not None:
                m = bf.match(d1, d2)
                if len(m) >= 25:
                    a = np.float32([k1[x.queryIdx].pt for x in m]); b = np.float32([k2[x.trainIdx].pt for x in m])
                    M, inl = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=3.0)
                    if M is not None and inl is not None and inl.sum() >= 25 and inl.sum() / len(m) > 0.35:
                        s = float(np.sqrt(M[0, 0] ** 2 + M[1, 0] ** 2))
        out.append({'t': c, 'scale': None if s is None else round(s, 4)})
    cap.release()
    return out


# ---------------------------------------------------------------- audio pass
def audio_pass(path, tmp, whisper='small'):
    wav = os.path.join(tmp, 'a.wav')
    code, _, err = run([FFMPEG, '-y', '-hide_banner', '-loglevel', 'error', '-i', path, '-vn', '-ac', '1', '-ar', '22050', wav])
    res = {'hasAudio': code == 0 and os.path.exists(wav)}
    if not res['hasAudio']:
        return res
    # loudness
    _, _, e = run([FFMPEG, '-hide_banner', '-nostats', '-i', path, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'])
    import re
    m = re.findall(r'I:\s+(-?[\d.]+) LUFS', e); p = re.findall(r'Peak:\s+(-?[\d.]+) dBFS', e)
    res['lufs'] = float(m[-1]) if m else None
    res['truePeak'] = float(p[-1]) if p else None
    import librosa
    y, sr = librosa.load(wav, sr=22050, mono=True)
    hop = 512
    rms = librosa.feature.rms(y=y, hop_length=hop)[0]
    res['rmsDb'] = [round(float(x), 1) for x in librosa.amplitude_to_db(rms, ref=1.0)[::4]]  # ~93 ms grid
    res['rmsHop'] = hop * 4 / sr
    onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    on = librosa.onset.onset_detect(onset_envelope=onset, sr=sr, hop_length=hop, units='time', backtrack=False)
    # SFX candidates: strong broadband transients (onset envelope > mean + 3 sd, flatness > 0.2)
    flat = librosa.feature.spectral_flatness(y=y, hop_length=hop)[0]
    thr = float(onset.mean() + 3 * onset.std())
    hits = []
    for fi in np.where(onset > thr)[0]:
        t = fi * hop / sr
        if (not hits or t - hits[-1]['t'] > 0.3):
            hits.append({'t': round(float(t), 3), 'strength': round(float(onset[fi] / (onset.mean() + 1e-9)), 2), 'flat': round(float(flat[min(fi, len(flat) - 1)]), 3)})
    res['transients'] = hits
    res['onsets'] = len(on)
    tempo, beats = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=hop, units='time')
    res['tempo'] = round(float(np.atleast_1d(tempo)[0]), 1)
    res['beats'] = [round(float(b), 3) for b in beats]
    # beat strength: how periodic the onset envelope is (pulse clarity proxy)
    ac = librosa.autocorrelate(onset - onset.mean())
    res['pulseClarity'] = round(float(np.max(ac[10:200]) / (ac[0] + 1e-9)), 3) if len(ac) > 200 else None
    if whisper and whisper != 'none':
        from faster_whisper import WhisperModel
        mdl = WhisperModel(whisper, device='cpu', compute_type='int8')
        segs, info = mdl.transcribe(wav, word_timestamps=True, vad_filter=True, beam_size=1)
        words = []
        for s in segs:
            for w in (s.words or []):
                words.append({'w': w.word.strip(), 's': round(w.start, 3), 'e': round(w.end, 3), 'p': round(w.probability, 3)})
        res['words'] = words
        res['language'] = info.language
        res['langProb'] = round(info.language_probability, 3)
    return res


# ---------------------------------------------------------------- captions (OCR)
def ocr_pass(path, tmp, dur, every=0.5):
    d = os.path.join(tmp, 'ocr'); os.makedirs(d, exist_ok=True)
    run([FFMPEG, '-y', '-hide_banner', '-loglevel', 'error', '-i', path, '-vf', f'fps={1 / every},scale=720:-2', os.path.join(d, 'f%04d.png')])
    code, out, err = run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', os.path.join(HERE, 'ocr-boxes.ps1'), d], timeout=900)
    frames = []
    for line in out.splitlines():
        line = line.strip()
        if not line.startswith('{'):
            continue
        try:
            j = json.loads(line)
        except Exception:
            continue
        if 'lines' not in j:
            continue
        idx = int(j['file'][1:5]) - 1
        img = cv2.imread(os.path.join(d, j['file']))
        lines = j['lines'] if isinstance(j['lines'], list) else [j['lines']]
        outl = []
        for ln in lines:
            ws = ln.get('words') or []
            ws = ws if isinstance(ws, list) else [ws]
            wl = []
            for w in ws:
                x, y, ww, hh = w['x'], w['y'], w['w'], w['h']
                col, stroke = word_colour(img, x, y, ww, hh)
                wl.append({'t': w['t'], 'x': x, 'y': y, 'w': ww, 'h': hh, 'fill': col, 'stroke': stroke})
            outl.append({'text': ln.get('text', ''), 'words': wl})
        frames.append({'t': round(idx * every, 2), 'W': j['w'], 'H': j['h'], 'lines': outl})
    return frames


def word_colour(img, x, y, w, h):
    """Fill colour of a word = the brightest/most saturated pixel cluster; stroke = dark ring around it."""
    if img is None or w < 3 or h < 3:
        return None, None
    H, W = img.shape[:2]
    roi = img[max(0, y):min(H, y + h), max(0, x):min(W, x + w)]
    if roi.size == 0:
        return None, None
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV).reshape(-1, 3).astype(np.float32)
    lum = hsv[:, 2]; sat = hsv[:, 1]
    score = lum + sat * 0.6
    top = hsv[score >= np.percentile(score, 80)]
    hue = float(np.median(top[:, 0])) * 2; s = float(np.median(top[:, 1])) / 255; v = float(np.median(top[:, 2])) / 255
    name = 'white' if s < 0.25 and v > 0.7 else 'black' if v < 0.25 else (
        'red' if hue < 15 or hue >= 340 else 'orange' if hue < 40 else 'yellow' if hue < 70 else 'green' if hue < 165 else 'cyan' if hue < 200 else 'blue' if hue < 255 else 'purple' if hue < 290 else 'pink')
    pad = max(2, h // 5)
    ring = img[max(0, y - pad):min(H, y + h + pad), max(0, x - pad):min(W, x + w + pad)]
    g = cv2.cvtColor(ring, cv2.COLOR_BGR2GRAY)
    dark = float(np.mean(g < 45))
    return name, round(dark, 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('video'); ap.add_argument('--whisper', default='small'); ap.add_argument('--ocr', action='store_true')
    ap.add_argument('--frames', default=None)
    a = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix='vm-')
    try:
        v = video_pass(a.video)
        fps = v['fps']
        out = {'file': a.video, 'probe': {'w': v['w'], 'h': v['h'], 'fps': round(fps, 3), 'duration': round(v['duration'], 3)},
               'cuts': v['cuts'], 'jumpCuts': v['jumpCuts'], 'faces': v['faces']}
        out['shotZoom'] = zoom_events(v['scales'], sorted(v['cuts'] + v['jumpCuts']), fps, a.video)
        out['cutScale'] = cut_scale(a.video, sorted(v['cuts'] + v['jumpCuts']), fps)
        # frame-to-frame scale changes (eased zoom moves inside a shot): runs of |s-1| > 0.4 %/frame
        moves = []; run_ = None
        for i, s in enumerate(v['scales']):
            on = s is not None and abs(s - 1) > 0.004 and 0.8 < s < 1.25
            if on and run_ is None:
                run_ = [i, i, 1.0]
            if on:
                run_[1] = i; run_[2] *= s
            elif run_ is not None:
                if run_[1] - run_[0] >= 2 and abs(run_[2] - 1) > 0.04:
                    moves.append({'start': round(run_[0] / fps, 2), 'end': round(run_[1] / fps, 2), 'scale': round(run_[2], 3)})
                run_ = None
        out['zoomMoves'] = moves
        f, l = v['first'], v['last']
        if f is not None and l is not None:
            h1 = cv2.calcHist([cv2.cvtColor(f, cv2.COLOR_BGR2HSV)], [0, 1], None, [30, 32], [0, 180, 0, 256])
            h2 = cv2.calcHist([cv2.cvtColor(l, cv2.COLOR_BGR2HSV)], [0, 1], None, [30, 32], [0, 180, 0, 256])
            out['loopSimilarity'] = round(float(cv2.compareHist(h1, h2, cv2.HISTCMP_CORREL)), 3)
        out['audio'] = audio_pass(a.video, tmp, a.whisper)
        if a.ocr:
            out['ocr'] = ocr_pass(a.video, tmp, v['duration'])
        if a.frames:
            os.makedirs(a.frames, exist_ok=True)
            for t in (0.3, 1.0, 1.5, v['duration'] * 0.5, max(0, v['duration'] - 0.3)):
                run([FFMPEG, '-y', '-hide_banner', '-loglevel', 'error', '-ss', f'{t:.2f}', '-i', a.video, '-frames:v', '1', '-vf', 'scale=360:-2', os.path.join(a.frames, f't{t:06.2f}.jpg')])
        print(json.dumps(out))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
