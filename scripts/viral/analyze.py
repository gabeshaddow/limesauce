"""Analyse a source clip for the viral edit engine (local; captions use the GPU only when ComfyUI is idle).

python analyze.py VIDEO [--whisper auto|whisperx|stable-ts|fw-turbo|fw-small|small|base|none] [--beats]
Prints JSON: { duration, w, h, words:[{w,s,e,p}], asr, faceCx, faceCy, faces:[{t,cx,cy}], beats, tempo, rms:{hop,db} }
"""
import json, os, subprocess, sys, tempfile, shutil, argparse
import numpy as np
import cv2

FF = os.environ.get('FFMPEG_DIR', os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin'))
FFMPEG = os.path.join(FF, 'ffmpeg.exe') if os.path.isdir(FF) else 'ffmpeg'


def faces(path, every=0.5):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cas = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    out = []
    rows = []; cols = []
    step = max(1, int(round(fps * every)))
    for i in range(0, n, step):
        cap.set(cv2.CAP_PROP_POS_FRAMES, i)
        ok, fr = cap.read()
        if not ok:
            break
        k = 480 / max(W, 1)
        g = cv2.cvtColor(cv2.resize(fr, (int(W * k), int(H * k))), cv2.COLOR_BGR2GRAY)
        rmax = g.max(axis=1); cmax = g.max(axis=0)
        rows.append(rmax); cols.append(cmax)
        f = cas.detectMultiScale(g, 1.15, 5, minSize=(int(g.shape[1] * 0.05),) * 2)
        if len(f):
            x, y, w, h = max(f, key=lambda r: r[2] * r[3])
            out.append({'t': round(i / fps, 2), 'cx': round((x + w / 2) / g.shape[1], 3), 'cy': round((y + h / 2) / g.shape[0], 3)})
    cap.release()
    content = None
    if rows:
        # letterbox / pillarbox: rows and columns that are near black in most samples (median), so a
        # mostly letterboxed clip is cropped even when one shot fills the frame
        rows = np.median(np.array(rows), axis=0); cols = np.median(np.array(cols), axis=0)
        ry = np.where(rows > 28)[0]; cx_ = np.where(cols > 28)[0]
        if len(ry) and len(cx_):
            kk = W / len(cols)
            x0, x1, y0, y1 = int(cx_[0] * kk), int((cx_[-1] + 1) * kk), int(ry[0] * kk), int((ry[-1] + 1) * kk)
            if (x1 - x0) < W * 0.97 or (y1 - y0) < H * 0.97:
                content = {'x': x0 // 2 * 2, 'y': y0 // 2 * 2, 'w': (x1 - x0) // 2 * 2, 'h': (y1 - y0) // 2 * 2}
    return out, W, H, n / fps if fps else 0, content


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('video'); ap.add_argument('--whisper', default='auto'); ap.add_argument('--beats', action='store_true')
    a = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix='va-')
    try:
        fc, W, H, dur, content = faces(a.video)
        if content:  # face positions relative to the content box
            for f in fc:
                f['cx'] = round(min(1, max(0, (f['cx'] * W - content['x']) / content['w'])), 3)
                f['cy'] = round(min(1, max(0, (f['cy'] * H - content['y']) / content['h'])), 3)
        out = {'w': W, 'h': H, 'duration': round(dur, 3), 'faces': fc, 'content': content,
               'faceCx': float(np.median([f['cx'] for f in fc])) if fc else 0.5,
               'faceCy': float(np.median([f['cy'] for f in fc])) if fc else 0.42}
        wav = os.path.join(tmp, 'a.wav')
        subprocess.run([FFMPEG, '-y', '-hide_banner', '-loglevel', 'error', '-i', a.video, '-vn', '-ac', '1', '-ar', '22050', wav], check=False)
        if os.path.exists(wav):
            import librosa
            y, sr = librosa.load(wav, sr=22050, mono=True)
            hop = 512
            rms = librosa.feature.rms(y=y, hop_length=hop)[0]
            out['rms'] = {'hop': hop * 2 / sr, 'db': [round(float(x), 1) for x in librosa.amplitude_to_db(rms, ref=1.0)[::2]]}
            if a.beats:
                onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
                tempo, beats = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=hop, units='time')
                out['tempo'] = round(float(np.atleast_1d(tempo)[0]), 1)
                out['beats'] = [round(float(b), 3) for b in beats]
            if a.whisper != 'none':
                if a.whisper in ('tiny', 'base', 'small', 'medium'):
                    # legacy: one faster-whisper size on the CPU (the pre-2026-10-25 default was 'small')
                    from faster_whisper import WhisperModel
                    m = WhisperModel(a.whisper, device='cpu', compute_type='int8')
                    segs, info = m.transcribe(wav, word_timestamps=True, vad_filter=True, beam_size=1)
                    out['words'] = [{'w': w.word.strip(), 's': round(w.start, 3), 'e': round(w.end, 3), 'p': round(w.probability, 3)} for s in segs for w in (s.words or [])]
                    out['language'] = info.language
                    out['asr'] = {'requested': a.whisper, 'engine': 'fw-' + a.whisper, 'device': 'cpu'}
                else:
                    # the caption engine (scripts/viral/words.py): WhisperX by default, with fallbacks
                    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
                    import words as caption_words
                    ws, info = caption_words.transcribe(a.video, engine=a.whisper, duration=out['duration'] or None)
                    out['words'] = ws
                    out['language'] = info.get('language')
                    out['asr'] = {'requested': a.whisper, **info}
        print(json.dumps(out))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
