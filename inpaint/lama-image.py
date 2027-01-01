"""Remove text from one image with the local LaMa inpaint model (big-lama.pt, TorchScript).

Same model as inpaint/lama-remove.py (the Clips text removal), for a single still:
    python lama-image.py --image IN.png --regions '[{"x1":..,"y1":..,"x2":..,"y2":..}]' --out OUT.png
Prints INPAINT_DONE <out> <seconds> or INPAINT_ERROR <message>. Runs in ComfyUI's embedded python.
"""
import argparse
import json
import os
import sys
import time

import cv2
import numpy as np
import torch

LAMA_MODEL = os.environ.get("LAMA_MODEL", "")


def build_mask(W, H, regions, pad):
    """White (255) rectangle mask for the regions, padded, as uint8 HxW."""
    mask = np.zeros((H, W), dtype=np.uint8)
    for r in regions:
        x1 = max(0, int(round((r["x1"] - pad) * W)))
        y1 = max(0, int(round((r["y1"] - pad) * H)))
        x2 = min(W, int(round((r["x2"] + pad) * W)))
        y2 = min(H, int(round((r["y2"] + pad) * H)))
        if x2 - x1 >= 2 and y2 - y1 >= 2:
            mask[y1:y2, x1:x2] = 255
    return mask


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--regions", required=True, help="JSON list of {x1,y1,x2,y2} fractions")
    ap.add_argument("--out", required=True)
    ap.add_argument("--pad", type=float, default=0.008, help="mask padding, fraction of image size")
    args = ap.parse_args()
    t0 = time.time()
    try:
        regions = [r for r in json.loads(args.regions) if all(isinstance(r.get(k), (int, float)) for k in ("x1", "y1", "x2", "y2"))]
        if not regions:
            raise RuntimeError("no valid regions")
        raw = cv2.imdecode(np.fromfile(args.image, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
        if raw is None:
            raise RuntimeError("could not read the image")
        alpha = raw[:, :, 3] if raw.ndim == 3 and raw.shape[2] == 4 else None
        img = cv2.cvtColor(raw, cv2.COLOR_GRAY2BGR) if raw.ndim == 2 else raw[:, :, :3]
        H, W = img.shape[:2]
        mask = build_mask(W, H, regions, args.pad)
        if not mask.any():
            raise RuntimeError("mask is empty (regions too small or out of frame)")
        if not os.path.exists(LAMA_MODEL):
            raise RuntimeError(f"LaMa model not found: {LAMA_MODEL}")
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        model = torch.jit.load(LAMA_MODEL, map_location=device)
        model.eval()
        pad_h, pad_w = (-H) % 8, (-W) % 8
        rgb = img[:, :, ::-1]
        im = np.pad(rgb, ((0, pad_h), (0, pad_w), (0, 0)), mode="symmetric")
        mk = np.pad(mask, ((0, pad_h), (0, pad_w)), mode="constant")
        x = torch.from_numpy(np.ascontiguousarray(im.transpose(2, 0, 1).astype(np.float32) / 255.0)).unsqueeze(0).to(device)
        m = torch.from_numpy((mk > 0).astype(np.float32)).unsqueeze(0).unsqueeze(1).to(device)
        with torch.inference_mode():
            out = model(x, m)[0][:, :H, :W].permute(1, 2, 0).detach().cpu().numpy()
        out = (np.clip(out, 0, 1) * 255).astype(np.uint8)[:, :, ::-1]
        # outside the mask keep the original pixels exactly (the model can shift colours slightly)
        keep = (mask == 0)
        out[keep] = img[keep]
        if alpha is not None:
            out = np.dstack([out, alpha])
        ext = os.path.splitext(args.out)[1] or ".png"
        ok, buf = cv2.imencode(ext, out, [cv2.IMWRITE_JPEG_QUALITY, 96] if ext.lower() in (".jpg", ".jpeg") else [])
        if not ok:
            raise RuntimeError("could not encode the result")
        buf.tofile(args.out)
        print(f"INPAINT_DONE {args.out} {time.time() - t0:.2f} {device.type}", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"INPAINT_ERROR {e}", flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
