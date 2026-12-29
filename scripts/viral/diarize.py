"""Who speaks when (two-person diarization) from the audio, local and on CPU.

python diarize.py VIDEO [--words WORDS.json] [--model PATH]
Prints JSON: { model, win, hop, frames:[{t, k, d}], segs:[{t0, t1, k}], speakers, share, sim }
  Speech regions come from the Whisper words when given (the engine passes them), else from an RMS gate.
  Every `hop` seconds a `win`-second window of speech is turned into a speaker embedding with WeSpeaker
  ResNet34-LM (VoxCeleb, CC BY 4.0, ONNX in agent-apps/viral-edit/models), on 80-band log-mel features with
  per-window mean removal (the Kaldi fbank recipe the model was trained on, computed with librosa).
  The embeddings are split into two groups (agglomerative, cosine, average link). If the two group centres
  are nearly the same voice (cosine similarity over 0.75) or one group holds under 6% of the speech, the clip
  has one speaker and every frame is k=0. d = how much nearer the frame sits to its own centre than to the
  other one (0 = undecided), so the planner can ignore weak frames.
The face linking and the switch rules live in viral-speakers.cjs so they are unit tested.
"""
import json, os, sys, argparse, subprocess, tempfile
import numpy as np

FF = os.environ.get('FFMPEG', os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin/ffmpeg.exe'))
DEFAULT_MODEL = os.environ.get('SPK_MODEL', os.path.expanduser('~/agent-apps/viral-edit/models/wespeaker_resnet34_LM.onnx'))
SR = 16000


def load(path):
    tmp = tempfile.mktemp(suffix='.f32')
    subprocess.run([FF, '-y', '-hide_banner', '-loglevel', 'error', '-i', path, '-vn', '-ac', '1', '-ar', str(SR), '-f', 'f32le', tmp], check=True)
    y = np.fromfile(tmp, dtype=np.float32); os.remove(tmp); return y


def fbank(y):
    import librosa
    S = librosa.feature.melspectrogram(y=y * 32768.0, sr=SR, n_fft=512, win_length=400, hop_length=160, window='hamming', center=False, n_mels=80, fmin=20, fmax=7600, htk=True, norm=None, power=2.0)
    return np.log(np.maximum(S, 1.0)).T.astype(np.float32)  # (frames, 80), 100 frames per second


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('video'); ap.add_argument('--words'); ap.add_argument('--model', default=DEFAULT_MODEL)
    ap.add_argument('--win', type=float, default=1.5); ap.add_argument('--hop', type=float, default=0.25)
    a = ap.parse_args()
    import onnxruntime as ort
    from sklearn.cluster import AgglomerativeClustering
    y = load(a.video); dur = len(y) / SR
    F = fbank(y)
    speech = np.zeros(len(F), dtype=bool)
    words = json.load(open(a.words, encoding='utf-8')) if a.words else None
    if words:
        for w in words:
            s, e = int(max(0, w['s'] - 0.05) * 100), int((w['e'] + 0.05) * 100)
            speech[s:e] = True
    else:
        e = F.mean(1); speech[:] = e > np.percentile(e, 35)
    sess = ort.InferenceSession(a.model, providers=['CPUExecutionProvider'])
    iname = sess.get_inputs()[0].name
    half = int(a.win * 50); frames, embs = [], []
    t = a.hop / 2
    while t < dur:
        c = int(t * 100); lo, hi = max(0, c - half), min(len(F), c + half)
        if hi - lo >= 50 and speech[c if c < len(F) else -1] and speech[lo:hi].mean() >= 0.5:
            seg = F[lo:hi][speech[lo:hi]]
            if len(seg) >= 50:
                seg = seg - seg.mean(0, keepdims=True)
                e = sess.run(None, {iname: seg[None]})[0][0]
                embs.append(e / (np.linalg.norm(e) + 1e-9)); frames.append(round(float(t), 3))
        t += a.hop
    out = {'model': os.path.basename(a.model), 'win': a.win, 'hop': a.hop, 'duration': round(dur, 3), 'frames': [], 'segs': [], 'speakers': 1, 'share': [1.0], 'sim': None}
    if len(embs) >= 8:
        X = np.array(embs)
        lab = AgglomerativeClustering(n_clusters=2, metric='cosine', linkage='average').fit_predict(X)
        # refine: two passes of nearest-centre (k-means on the sphere) from the agglomerative start
        for _ in range(3):
            C = np.array([X[lab == k].mean(0) if (lab == k).any() else X.mean(0) for k in (0, 1)])
            C /= np.linalg.norm(C, axis=1, keepdims=True) + 1e-9
            sims = X @ C.T; lab = sims.argmax(1)
        share = [float((lab == k).mean()) for k in (0, 1)]
        sim = float(C[0] @ C[1])
        # k=0 is the voice that talks most
        if share[1] > share[0]:
            lab = 1 - lab; sims = sims[:, ::-1]; share = share[::-1]
        out['sim'] = round(sim, 3); out['share'] = [round(s, 3) for s in share]
        two = sim < 0.75 and min(share) >= 0.06
        out['speakers'] = 2 if two else 1
        for i, t in enumerate(frames):
            k = int(lab[i]) if two else 0
            d = float(sims[i, k] - sims[i, 1 - k]) if two else 1.0
            out['frames'].append({'t': t, 'k': k, 'd': round(d, 3)})
    elif embs:
        out['frames'] = [{'t': t, 'k': 0, 'd': 1.0} for t in frames]
    # merged segments, each frame owning +-hop/2
    for f in out['frames']:
        t0, t1 = round(f['t'] - a.hop / 2, 3), round(f['t'] + a.hop / 2, 3)
        p = out['segs'][-1] if out['segs'] else None
        if p and p['k'] == f['k'] and abs(p['t1'] - t0) < 1e-3: p['t1'] = t1
        else: out['segs'].append({'t0': t0, 't1': t1, 'k': f['k']})
    print(json.dumps(out))


if __name__ == '__main__':
    main()
