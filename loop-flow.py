"""Optical-flow continuity across a loop seam (hardening Phase 2).

Reads grey frames from ffmpeg (so every codec ffmpeg decodes works, 10-bit HEVC included),
measures dense Farneback flow for every adjacent pair and for the wrap pair (last -> first),
and prints one JSON object. Runs in the viral-edit venv (numpy + opencv-python-headless).

Usage: python loop-flow.py <ffmpeg> <video> [width=320] [window=2]
"""
import json
import subprocess
import sys

import cv2
import numpy as np


def frames(ffmpeg, video, width):
    probe = subprocess.run([ffmpeg, '-v', 'error', '-i', video, '-frames:v', '1', '-vf', f'scale={width}:-2,format=gray', '-f', 'rawvideo', 'pipe:1'], capture_output=True, check=True).stdout
    # height from the first frame size
    height = len(probe) // width
    raw = subprocess.run([ffmpeg, '-v', 'error', '-i', video, '-an', '-vf', f'scale={width}:{height},format=gray', '-f', 'rawvideo', 'pipe:1'], capture_output=True, check=True).stdout
    n = len(raw) // (width * height)
    return np.frombuffer(raw[: n * width * height], dtype=np.uint8).reshape(n, height, width), height


def mag(a, b):
    f = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 3, 15, 3, 5, 1.2, 0)
    return float(np.mean(np.hypot(f[..., 0], f[..., 1])))


def main():
    ffmpeg, video = sys.argv[1], sys.argv[2]
    width = int(sys.argv[3]) if len(sys.argv) > 3 else 320
    window = int(sys.argv[4]) if len(sys.argv) > 4 else 2
    fr, height = frames(ffmpeg, video, width)
    n = len(fr)
    if n < 4:
        print(json.dumps({'ok': False, 'error': f'only {n} frames'}))
        return
    inner = [mag(fr[i], fr[i + 1]) for i in range(n - 1)]
    wrap = mag(fr[n - 1], fr[0])
    median = float(np.median(inner))
    # The seam neighbourhood: `window` pairs before the wrap, the wrap, `window` pairs after it.
    near = [('pair', i, inner[i]) for i in range(max(0, n - 1 - window), n - 1)] + [('wrap', n - 1, wrap)] + [('pair', i, inner[i]) for i in range(0, min(window, n - 1))]
    worst = max(near, key=lambda x: x[2])
    floor = 1e-3  # px: below this a pair is a still picture, a ratio would only measure noise
    ratio = wrap / max(median, floor)
    worst_ratio = worst[2] / max(median, floor)
    print(json.dumps({
        'ok': True, 'frames': n, 'width': width, 'height': height,
        'median': round(median, 5), 'p90': round(float(np.percentile(inner, 90)), 5), 'max': round(float(max(inner)), 5),
        'wrap': round(wrap, 5), 'wrapRatio': round(ratio, 3),
        'seamWorst': {'kind': worst[0], 'index': worst[1], 'flow': round(worst[2], 5), 'ratio': round(worst_ratio, 3)},
        'window': window,
        'pairs': [round(x, 5) for x in inner],
    }))


if __name__ == '__main__':
    main()
