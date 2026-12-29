#!/usr/bin/env python3
"""Local voiceover for the Faceless pipeline.
Uses Kokoro (kokoro-onnx) from the youtube-pipeline venv, CPU, free.
Usage: python faceless-voice.py <pipeline_dir> <text_file> <out.wav> [voice] [speed]"""
import os
import sys

pipe, text_file, out = sys.argv[1], sys.argv[2], sys.argv[3]
voice = sys.argv[4] if len(sys.argv) > 4 else 'am_adam'
speed = float(sys.argv[5]) if len(sys.argv) > 5 else 1.1
sys.path.insert(0, pipe)
os.chdir(pipe)  # Kokoro model files live (and auto-download) next to youtube_pipeline.py
import youtube_pipeline as yp  # noqa: E402

with open(text_file, encoding='utf-8') as f:
    text = f.read().strip()
samples, sr = yp.tts_segment(text, voice, speed)
yp.write_wav(yp.Path(out), samples, sr)
print('VOICE_OK', out, round(len(samples) / sr, 2))
