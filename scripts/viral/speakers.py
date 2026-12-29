"""Who is talking, per shot, on a raw 16:9 podcast source (local, CPU).

python speakers.py VIDEO [--every 3] [--model PATH]
Prints JSON: { fps, w, h, content, samples:[{t, faces:[{cx, cy, fw, fh, s, m}]}], cuts:[t] }
  faces: YuNet detections (OpenCV FaceDetectorYN, MIT model from opencv_zoo), cx/cy/fw/fh as fractions
         of the content box (letterbox removed), s = detector score,
  m:     mouth motion = mean absolute change of the mouth patch (from the two mouth-corner landmarks)
         between this frame and the frame just before it, minus half the change of the eye patch
         (cancels head and camera motion). Talking moves the mouth far more than the eyes.
  cuts:  shot changes: HSV histogram correlation below 0.55, or a jump in the 48x27 grey thumbnail difference
         (over 22 levels and 4x the recent median), which catches cuts inside one room with one palette.
The speaker choice itself (audio alignment, hysteresis) is in viral-speakers.cjs so it is unit tested.
"""
import json, os, sys, argparse
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_MODEL = os.environ.get('YUNET_MODEL', os.path.expanduser('~/agent-apps/viral-edit/models/face_detection_yunet_2023mar.onnx'))


def patch(gray, cx, cy, half_w, half_h, size=(32, 16)):
    h, w = gray.shape
    x0, x1 = int(max(0, cx - half_w)), int(min(w, cx + half_w))
    y0, y1 = int(max(0, cy - half_h)), int(min(h, cy + half_h))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    return cv2.resize(gray[y0:y1, x0:x1], size, interpolation=cv2.INTER_AREA).astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('video'); ap.add_argument('--every', type=int, default=3); ap.add_argument('--model', default=DEFAULT_MODEL)
    ap.add_argument('--width', type=int, default=960)
    a = ap.parse_args()
    cap = cv2.VideoCapture(a.video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    k = a.width / max(1, W)
    sw, sh = int(W * k) // 2 * 2, int(H * k) // 2 * 2
    det = cv2.FaceDetectorYN.create(a.model, '', (sw, sh), 0.6, 0.3, 50)
    samples, cuts = [], []
    prev_gray = None; prev_hist = None; prev_thumb = None; diffs = []
    rows, cols = [], []
    i = 0
    while True:
        ok = cap.grab()
        if not ok:
            break
        want = i % a.every == 0
        want_prev = (i + 1) % a.every == 0  # keep the frame right before each sample for mouth motion
        if want or want_prev:
            ok, fr = cap.retrieve()
            if not ok:
                break
            small = cv2.resize(fr, (sw, sh), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            full = cv2.GaussianBlur(cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY), (3, 3), 0)  # mouth patches at full resolution
            if want:
                t = round(i / fps, 3)
                hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
                hist = cv2.calcHist([hsv], [0, 1], None, [32, 32], [0, 180, 0, 256]); cv2.normalize(hist, hist)
                thumb = cv2.resize(gray, (48, 27), interpolation=cv2.INTER_AREA).astype(np.float32)
                d = float(np.mean(np.abs(thumb - prev_thumb))) if prev_thumb is not None else 0.0
                corr = cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL) if prev_hist is not None else 1.0
                diffs.append(d)
                recent = sorted(diffs[-17:-1]) or [0.0]
                if prev_hist is not None and (corr < 0.55 or (d > 22 and d > 4 * recent[len(recent) // 2] + 6)):
                    cuts.append(t)
                prev_hist = hist; prev_thumb = thumb
                if len(samples) % 4 == 0:
                    rows.append(gray.max(axis=1)); cols.append(gray.max(axis=0))
                _, faces = det.detect(small)
                out = []
                for f in (faces if faces is not None else []):
                    x, y, fw, fh = f[0:4]; s = float(f[14])
                    rex, rey, lex, ley = f[4:8]; mrx, mry, mlx, mly = f[10:14]
                    q = 1.0 / k  # landmarks -> full-resolution pixels
                    mcx, mcy = (mrx + mlx) / 2 * q, ((mry + mly) / 2 + fh * 0.04) * q
                    mw = max(8.0, (abs(mlx - mrx) * 0.8 + fw * 0.08) * q); mh = max(6.0, fh * 0.16 * q)
                    ecx, ecy = (rex + lex) / 2 * q, (rey + ley) / 2 * q
                    m = 0.0
                    if prev_gray is not None:
                        a1 = patch(full, mcx, mcy, mw, mh); a0 = patch(prev_gray, mcx, mcy, mw, mh)
                        e1 = patch(full, ecx, ecy, mw * 1.2, mh); e0 = patch(prev_gray, ecx, ecy, mw * 1.2, mh)
                        if a1 is not None and a0 is not None:
                            dm = float(np.mean(np.abs(a1 - a0)))
                            de = float(np.mean(np.abs(e1 - e0))) if e1 is not None and e0 is not None else 0.0
                            m = max(0.0, dm - 0.5 * de)
                    out.append({'cx': round(float(x + fw / 2) / sw, 4), 'cy': round(float(y + fh / 2) / sh, 4), 'fw': round(float(fw) / sw, 4), 'fh': round(float(fh) / sh, 4), 's': round(s, 3), 'm': round(m, 3)})
                samples.append({'t': t, 'faces': out})
            prev_gray = full
        i += 1
    cap.release()
    content = None
    if rows:
        rr = np.median(np.array(rows), axis=0); cc = np.median(np.array(cols), axis=0)
        ry = np.where(rr > 28)[0]; cx_ = np.where(cc > 28)[0]
        if len(ry) and len(cx_):
            x0, x1, y0, y1 = cx_[0] / sw, (cx_[-1] + 1) / sw, ry[0] / sh, (ry[-1] + 1) / sh
            if (x1 - x0) < 0.97 or (y1 - y0) < 0.97:
                content = {'x': int(x0 * W) // 2 * 2, 'y': int(y0 * H) // 2 * 2, 'w': int((x1 - x0) * W) // 2 * 2, 'h': int((y1 - y0) * H) // 2 * 2}
                for s in samples:
                    for f in s['faces']:
                        f['cx'] = round(min(1, max(0, (f['cx'] - x0) / (x1 - x0))), 4); f['cy'] = round(min(1, max(0, (f['cy'] - y0) / (y1 - y0))), 4)
                        f['fw'] = round(f['fw'] / (x1 - x0), 4); f['fh'] = round(f['fh'] / (y1 - y0), 4)
    print(json.dumps({'fps': fps, 'w': W, 'h': H, 'step': a.every / fps, 'content': content, 'samples': samples, 'cuts': cuts, 'detector': 'YuNet 2023mar (OpenCV FaceDetectorYN)'}))


if __name__ == '__main__':
    main()
