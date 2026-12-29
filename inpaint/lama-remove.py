"""Shared video text/object removal (Fireplace tune + Clips) with the local LaMa model.

One tool, two entry points, the same inpaint code:
  render  - the full video, streamed through ffmpeg pipes (no frame dump on disk)
  serve   - a warm worker: reads JSON requests on stdin, one line each, and answers
            single-frame previews in well under a second once the model is loaded

Region modes
  static  - fixed boxes on every frame (channel logos, watermarks, captions, overlays)
  track   - the boxes are where the object is at --anchor seconds; each box is followed
            across the video by template matching (forward and backward from the anchor)

Quality / flicker
  - inference runs on a crop around the mask (context = the box size, min 128 px), so a
    small logo on a 1080p frame costs a few ms, and LaMa sees local texture only
  - the fill is composited with a feathered mask: pixels outside the padded box are the
    original pixels, bit for bit before re-encode
  - static mode blends each frame's fill with the previous fill, weighted by how still the
    ring of pixels around the box is (still background -> stable fill, moving background
    such as flames -> mostly the fresh fill), which removes most per-frame LaMa shimmer

Model: big-lama.pt TorchScript (Apache-2.0), same file the Clips inpaint tier already uses.

stdout protocol (parsed by video-remove.cjs):
  REMOVE_PROGRESS <i>/<total> <elapsed_s>
  REMOVE_DONE <json>
  REMOVE_ERROR <message>
  serve: READY <json> once, then one RESULT <json> per request line
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

import cv2
import numpy as np
import torch

LAMA_MODEL = os.environ.get("LAMA_MODEL", r"D:\ComfyUI_windows_portable\ComfyUI\models\lama\big-lama.pt")
NOWIN = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW


def probe(ffbin, video):
    r = subprocess.run([os.path.join(ffbin, "ffprobe.exe"), "-v", "error", "-select_streams", "v:0",
                        "-show_entries", "stream=width,height,r_frame_rate,nb_frames",
                        "-show_entries", "format=duration", "-of", "json", video],
                       capture_output=True, text=True, timeout=120, creationflags=NOWIN)
    if r.returncode != 0:
        raise RuntimeError("ffprobe failed: " + r.stderr[-200:])
    j = json.loads(r.stdout)
    s = j["streams"][0]
    m = re.match(r"(\d+)/(\d+)", s.get("r_frame_rate", "30/1"))
    fps = int(m.group(1)) / int(m.group(2)) if m and int(m.group(2)) else 30.0
    dur = float(j.get("format", {}).get("duration") or 0)
    return int(s["width"]), int(s["height"]), fps, dur


class Lama:
    def __init__(self, device, benchmark=True, profiling=True):
        if not os.path.exists(LAMA_MODEL):
            raise RuntimeError("LaMa model not found: " + LAMA_MODEL)
        if device == "cuda" and not torch.cuda.is_available():
            device = "cpu"
        self.device = torch.device(device)
        torch.set_num_threads(8)
        if not profiling:
            # previews change the input shape per request: the plain executor runs any shape at a steady
            # ~0.15 s instead of a 1-2 s re-specialisation on every new shape
            torch._C._jit_set_profiling_executor(False)
            torch._C._jit_set_profiling_mode(False)
        self.model = torch.jit.load(LAMA_MODEL, map_location=self.device)
        self.model.eval()
        # cudnn autotune pays off on a long render (one crop shape); previews change shape per request
        torch.backends.cudnn.benchmark = benchmark

    def run(self, img, mask, max_px=520000):
        """img HxWx3 uint8 RGB, mask HxW uint8 (255 = remove). Returns the filled image (full size).
        Each separate hole (a logo top-left, a caption bottom) gets its own crop with local context; the
        crops are padded to one common size and run as ONE batch, so a static mask gives the model the same
        input shape on every frame (TorchScript re-specialises, slowly, whenever the shape changes)."""
        out = img.copy()
        H, W = mask.shape
        n, lab, stats, _ = cv2.connectedComponentsWithStats((mask > 0).astype(np.uint8), connectivity=8)
        jobs = []
        for k in range(1, n):
            x1, y1, w, h = (int(v) for v in stats[k, :4])
            x2, y2 = x1 + w, y1 + h
            # context: the short side of the hole, 64..256 px (a wide caption band does not pull the whole
            # frame into the model; a small logo still gets enough surroundings)
            ctx = int(max(64, min(256, min(h, w) * 1.2)))
            cy1, cy2, cx1, cx2 = max(0, y1 - ctx), min(H, y2 + ctx), max(0, x1 - ctx), min(W, x2 + ctx)
            crop = img[cy1:cy2, cx1:cx2]
            mk = np.where(lab[cy1:cy2, cx1:cx2] == k, 255, 0).astype(np.uint8)
            h0, w0 = mk.shape
            # big holes run at a reduced size (LaMa is trained at 256-512 px; the fill is smooth anyway)
            sc = min(1.0, (max_px / float(h0 * w0)) ** 0.5)
            if sc < 1.0:
                crop = cv2.resize(crop, (max(8, int(w0 * sc)), max(8, int(h0 * sc))), interpolation=cv2.INTER_AREA)
                mk = cv2.dilate(cv2.resize(mk, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_NEAREST), np.ones((3, 3), np.uint8))
            jobs.append((crop, mk, (cy1, cy2, cx1, cx2), (h0, w0), sc))
        if not jobs:
            return out
        Hb = max(j[1].shape[0] for j in jobs); Wb = max(j[1].shape[1] for j in jobs)
        Hb += (-Hb) % 8; Wb += (-Wb) % 8
        ims = np.stack([np.pad(c, ((0, Hb - c.shape[0]), (0, Wb - c.shape[1]), (0, 0)), mode="symmetric") for c, *_ in jobs])
        mks = np.stack([np.pad(m, ((0, Hb - m.shape[0]), (0, Wb - m.shape[1])), mode="constant") for _, m, *_ in jobs])
        x = torch.from_numpy(np.ascontiguousarray(ims.transpose(0, 3, 1, 2))).to(self.device).float().div_(255.0)
        m = torch.from_numpy(np.ascontiguousarray(mks > 0)).to(self.device).float().unsqueeze(1)
        with torch.inference_mode():
            o = self.model(x, m).clamp_(0, 1).mul_(255).byte().permute(0, 2, 3, 1).cpu().numpy()
        for i, (c, mk, (cy1, cy2, cx1, cx2), (h0, w0), sc) in enumerate(jobs):
            r = o[i, :mk.shape[0], :mk.shape[1]]
            if sc < 1.0:
                r = cv2.resize(r, (w0, h0), interpolation=cv2.INTER_CUBIC)
            sel = mask[cy1:cy2, cx1:cx2] > 0
            out[cy1:cy2, cx1:cx2][sel] = r[sel]
        return out


def box_px(r, W, H, pad):
    x1 = max(0, int(round((r["x1"] - pad) * W)))
    y1 = max(0, int(round((r["y1"] - pad) * H)))
    x2 = min(W, int(round((r["x2"] + pad) * W)))
    y2 = min(H, int(round((r["y2"] + pad) * H)))
    return x1, y1, x2, y2


def mask_from_boxes(W, H, boxes):
    mask = np.zeros((H, W), dtype=np.uint8)
    for (x1, y1, x2, y2) in boxes:
        if x2 - x1 >= 2 and y2 - y1 >= 2:
            mask[y1:y2, x1:x2] = 255
    return mask


def feather(mask):
    """Soft alpha inside the mask edge (0 outside the padded box, 1 well inside)."""
    a = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (0, 0), 2.0)
    a = np.minimum(a * 2.0, 1.0)  # keep full strength inside, soften only the rim
    a[mask == 0] = 0.0
    return a[:, :, None]


class Remover:
    """Per-frame removal with temporal smoothing for static masks. All per-pixel work stays inside the
    bounding box of the (dilated) mask; alpha and ring are cached per mask."""

    def __init__(self, lama, smooth=True):
        self.lama = lama
        self.smooth = smooth
        self.prev_orig = None
        self.prev_fill = None
        self.prev_mask_key = None
        self.cache = {}

    def _geom(self, mask):
        key = hash(mask.tobytes())
        g = self.cache.get(key)
        if g is None:
            k = np.ones((3, 3), np.uint8)
            outer = cv2.dilate(mask, k, iterations=14)
            ys, xs = np.nonzero(outer)
            y1, y2, x1, x2 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
            m = mask[y1:y2, x1:x2]
            inner = cv2.dilate(m, k, iterations=2)
            ring = (outer[y1:y2, x1:x2] > 0) & (inner == 0)
            g = (key, (y1, y2, x1, x2), np.ascontiguousarray(feather(m)), ring, m > 0)
            if len(self.cache) > 64:
                self.cache.clear()
            self.cache[key] = g
        return g

    def frame(self, img, mask):
        if not mask.any():
            return img
        key, (y1, y2, x1, x2), a, ring, sel = self._geom(mask)
        filled = self.lama.run(img, mask)
        orig = img[y1:y2, x1:x2]
        fill = filled[y1:y2, x1:x2]
        if self.smooth and self.prev_fill is not None and key == self.prev_mask_key and ring.any():
            g1 = cv2.cvtColor(self.prev_orig, cv2.COLOR_RGB2GRAY).astype(np.int16)
            g2 = cv2.cvtColor(orig, cv2.COLOR_RGB2GRAY).astype(np.int16)
            d = float(np.abs(g1 - g2)[ring].mean())
            wprev = float(np.clip(0.8 - d / 10.0, 0.0, 0.8))
            if wprev > 0:
                f = fill.astype(np.float32)
                f[sel] = wprev * self.prev_fill.astype(np.float32)[sel] + (1 - wprev) * f[sel]
                fill = f.astype(np.uint8)
        self.prev_orig, self.prev_fill, self.prev_mask_key = orig.copy(), fill, key
        out = img.copy()
        a2 = a[:, :, 0]
        out[y1:y2, x1:x2] = cv2.blendLinear(np.ascontiguousarray(fill), np.ascontiguousarray(orig), a2, 1.0 - a2)
        return out


def reader(ffbin, video, W, H, ss=None, frames=None):
    args = [os.path.join(ffbin, "ffmpeg.exe"), "-hide_banner", "-loglevel", "error"]
    if ss is not None:
        args += ["-ss", "%.3f" % ss]
    args += ["-i", video]
    if frames:
        args += ["-frames:v", str(frames)]
    args += ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=NOWIN)
    n = W * H * 3

    def gen():
        try:
            while True:
                b = p.stdout.read(n)
                if len(b) < n:
                    break
                yield np.frombuffer(b, np.uint8).reshape(H, W, 3)
        finally:
            try:
                p.kill()
            except Exception:
                pass
    return gen()


def track_boxes(ffbin, video, W, H, fps, boxes, anchor_t, progress):
    """Follow each box from the anchor frame forward and backward. Returns list[frame] of boxes."""
    s = 0.5 if max(W, H) > 960 else 1.0
    anchor = int(round(anchor_t * fps))
    grays, positions = [], []
    tmpl = None
    cur = None
    t0 = time.time()
    for i, fr in enumerate(reader(ffbin, video, W, H)):
        g = cv2.resize(cv2.cvtColor(fr, cv2.COLOR_RGB2GRAY), None, fx=s, fy=s)
        if i < anchor:
            grays.append(g)
            positions.append(None)
            continue
        if i == anchor or tmpl is None:
            cur = [tuple(int(v * s) for v in b) for b in boxes]
            tmpl = [g[y1:y2, x1:x2].copy() for (x1, y1, x2, y2) in cur]
            anchor = i
        else:
            cur = [match(g, t, c) for t, c in zip(tmpl, cur)]
        grays.append(None)
        positions.append(cur)
        if i % 50 == 0:
            progress("track %d" % i, t0)
    if tmpl is None:  # anchor beyond the end: track from the last frame
        raise RuntimeError("anchor time is past the end of the video")
    cur = positions[anchor]
    for i in range(anchor - 1, -1, -1):
        cur = [match(grays[i], t, c) for t, c in zip(tmpl, cur)]
        positions[i] = cur
    inv = 1.0 / s
    return [[(int(x1 * inv), int(y1 * inv), int(x2 * inv), int(y2 * inv)) for (x1, y1, x2, y2) in p] for p in positions]


def match(g, t, c):
    x1, y1, x2, y2 = c
    bw, bh = x2 - x1, y2 - y1
    if bw < 4 or bh < 4:
        return c
    m = max(16, max(bw, bh))
    sx1, sy1 = max(0, x1 - m), max(0, y1 - m)
    sx2, sy2 = min(g.shape[1], x2 + m), min(g.shape[0], y2 + m)
    win = g[sy1:sy2, sx1:sx2]
    if win.shape[0] < bh or win.shape[1] < bw:
        return c
    r = cv2.matchTemplate(win, t, cv2.TM_CCOEFF_NORMED)
    _, score, _, loc = cv2.minMaxLoc(r)
    if score < 0.45:
        return c
    nx, ny = sx1 + loc[0], sy1 + loc[1]
    return (nx, ny, nx + bw, ny + bh)


def do_render(args):
    t0 = time.time()
    regions = json.loads(args.regions)
    W, H, fps, dur = probe(args.ffbin, args.video)
    total = max(1, int(round(dur * fps)))
    boxes = [box_px(r, W, H, args.pad) for r in regions]

    def progress(_tag, _t):
        pass

    per_frame = None
    if args.mode == "track":
        print("REMOVE_PROGRESS 0/%d 0" % total, flush=True)
        per_frame = track_boxes(args.ffbin, args.video, W, H, fps,
                                [box_px(r, W, H, 0) for r in regions], args.anchor, progress)
        pw, ph = int(args.pad * W), int(args.pad * H)
        per_frame = [[(max(0, a - pw), max(0, b - ph), min(W, c + pw), min(H, d + ph)) for (a, b, c, d) in p] for p in per_frame]
        total = len(per_frame)
    lama = Lama(args.device)
    rem = Remover(lama, smooth=(args.mode == "static"))
    static_mask = mask_from_boxes(W, H, boxes)
    part = args.out + ".part.mp4"
    enc = subprocess.Popen([os.path.join(args.ffbin, "ffmpeg.exe"), "-y", "-hide_banner", "-loglevel", "error",
                            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H), "-r", "%.6f" % fps, "-i", "-",
                            "-i", args.video, "-map", "0:v", "-map", "1:a?",
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
                            "-c:a", "copy", "-movflags", "+faststart", part],
                           stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NOWIN)
    n = 0
    print("REMOVE_PROGRESS 0/%d %.0f" % (total, time.time() - t0), flush=True)
    for i, fr in enumerate(reader(args.ffbin, args.video, W, H)):
        mask = static_mask if per_frame is None else mask_from_boxes(W, H, per_frame[min(i, len(per_frame) - 1)])
        enc.stdin.write(rem.frame(fr, mask).tobytes())
        n = i + 1
        if n % 10 == 0:
            print("REMOVE_PROGRESS %d/%d %.0f" % (n, total, time.time() - t0), flush=True)
    enc.stdin.close()
    err = enc.stderr.read().decode("utf8", "replace")
    if enc.wait() != 0:
        raise RuntimeError("encode failed: " + err[-200:])
    os.replace(part, args.out)
    print("REMOVE_PROGRESS %d/%d %.0f" % (n, n, time.time() - t0), flush=True)
    print("REMOVE_DONE " + json.dumps({"out": args.out, "frames": n, "seconds": round(time.time() - t0, 2),
                                       "fps": fps, "mode": args.mode, "device": str(lama.device)}), flush=True)


def preview(lama, ffbin, req):
    t0 = time.time()
    video = req["video"]
    W, H, fps, dur = probe(ffbin, video)
    at = max(0.0, min(float(req.get("at") or 0), max(0.0, dur - 0.1)))
    fr = next(reader(ffbin, video, W, H, ss=at, frames=1), None)
    if fr is None:
        raise RuntimeError("could not read a frame at %.2fs" % at)
    t1 = time.time()
    mask = mask_from_boxes(W, H, [box_px(r, W, H, float(req.get("pad", 0.012))) for r in req["regions"]])
    out = Remover(lama, smooth=False).frame(fr, mask)
    t2 = time.time()
    cv2.imwrite(req["before"], fr[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, 92])
    cv2.imwrite(req["after"], out[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, 92])
    return {"ok": True, "at": at, "width": W, "height": H, "before": req["before"], "after": req["after"],
            "msRead": round((t1 - t0) * 1000), "msInpaint": round((t2 - t1) * 1000), "ms": round((time.time() - t0) * 1000)}


def do_serve(args):
    t0 = time.time()
    lama = Lama(args.device, benchmark=False, profiling=False)
    warm = np.zeros((256, 256), np.uint8)
    warm[96:160, 96:160] = 255
    for _ in range(2):  # first-call CUDA/cuFFT init happens here, not in the first preview
        lama.run(np.zeros((256, 256, 3), np.uint8), warm)  # first-call CUDA init happens here, not in the first preview
    print("READY " + json.dumps({"device": str(lama.device), "loadMs": round((time.time() - t0) * 1000)}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            if req.get("op") == "quit":
                break
            res = preview(lama, args.ffbin, req)
        except Exception as e:  # report and keep serving
            res = {"ok": False, "error": str(e)[:300]}
        res["id"] = rid
        print("RESULT " + json.dumps(res), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["render", "serve"])
    ap.add_argument("--video")
    ap.add_argument("--regions", help="JSON list of {x1,y1,x2,y2} fractions")
    ap.add_argument("--out")
    ap.add_argument("--ffbin", required=True)
    ap.add_argument("--pad", type=float, default=0.012)
    ap.add_argument("--mode", choices=["static", "track"], default="static")
    ap.add_argument("--anchor", type=float, default=0.0, help="track: seconds where the boxes are drawn")
    ap.add_argument("--device", default="cuda")
    args = ap.parse_args()
    try:
        if args.cmd == "serve":
            do_serve(args)
        else:
            do_render(args)
    except Exception as e:
        print("REMOVE_ERROR %s" % e, flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
