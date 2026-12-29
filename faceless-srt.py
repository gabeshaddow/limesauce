#!/usr/bin/env python3
"""Faceless SRT generator — transcribes a video file to SubRip .srt using
faster-whisper (runs in the youtube-pipeline venv). GPU (CUDA) preferred,
CPU fallback. First run downloads the Whisper model from Hugging Face."""
import sys, os
from pathlib import Path
# File names can hold characters the Windows code page lacks; printing them must not fail the run.
for s in (sys.stdout, sys.stderr):
    s.reconfigure(encoding='utf-8', errors='replace')
_DLL_HANDLES = []
for lib in ['cublas', 'cudnn', 'cuda_nvrtc']:
    directory = Path(sys.prefix) / 'Lib' / 'site-packages' / 'nvidia' / lib / 'bin'
    if directory.is_dir():
        os.environ['PATH'] = str(directory) + os.pathsep + os.environ.get('PATH', '')
        if hasattr(os, 'add_dll_directory'):
            _DLL_HANDLES.append(os.add_dll_directory(str(directory)))

def fmt(t: float) -> str:
    ms = max(0, round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

def cues_from_words(words, max_words=7, max_chars=42, max_gap=0.6):
    """SubRip cues from word timings: short lines that break on punctuation and pauses."""
    cues, cur = [], []
    for w in words:
        t = w['w'].strip()
        if not t:
            continue
        if cur and (len(cur) >= max_words or len(' '.join(x['w'] for x in cur)) + 1 + len(t) > max_chars or w['s'] - cur[-1]['e'] > max_gap):
            cues.append(cur); cur = []
        cur.append({**w, 'w': t})
        if t[-1] in '.?!':
            cues.append(cur); cur = []
    if cur:
        cues.append(cur)
    out = []
    for i, c in enumerate(cues):
        end = c[-1]['e'] + 0.15
        if i + 1 < len(cues):
            end = min(end, cues[i + 1][0]['s'])  # cues never overlap
        out.append((c[0]['s'], max(end, c[0]['s'] + 0.3), ' '.join(x['w'] for x in c)))
    return out


def engine_cues(video):
    """The caption engine (scripts/viral/words.py, WhisperX by default) when this python has it."""
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, 'scripts', 'viral'))
    import words as caption_words
    ws, info = caption_words.transcribe(video)
    print(f"DEVICE={info.get('device')} engine={info.get('engine')} model={info.get('model')}", flush=True)
    return cues_from_words(ws), info


def main():
    if len(sys.argv) < 3:
        print("usage: faceless-srt.py <video> <out.srt> [model_size|auto]")
        sys.exit(2)
    video, out = sys.argv[1], sys.argv[2]
    size = sys.argv[3] if len(sys.argv) > 3 else "small"
    if not os.path.isfile(video):
        raise FileNotFoundError(video)
    if size == 'auto':
        try:
            cues, info = engine_cues(video)
            if not cues:
                raise RuntimeError('No speech detected; no empty SRT written.')
            os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
            with open(out, "w", encoding="utf-8") as f:
                for i, (s, e, text) in enumerate(cues, 1):
                    f.write(f"{i}\n{fmt(s)} --> {fmt(e)}\n{text}\n\n")
            print(f"DONE segments={len(cues)} lang={info.get('language')} out={out}", flush=True)
            return
        except ImportError as e:  # an older venv without the caption engine: the faster-whisper path below
            print(f"caption engine missing ({e}); faster-whisper small", flush=True)
            size = 'small'
    from faster_whisper import WhisperModel
    try:
        model = WhisperModel(size, device='cuda', compute_type='float16')
        segments, info = model.transcribe(video, vad_filter=True, word_timestamps=False)
        segments = list(segments)
        print(f"DEVICE=cuda model={size}", flush=True)
    except Exception as e:
        print(f"GPU retry on CPU: {e}", flush=True)
        model = WhisperModel(size, device='cpu', compute_type='int8')
        segments, info = model.transcribe(video, vad_filter=True, word_timestamps=False)
        segments = list(segments)
        print(f"DEVICE=cpu model={size}", flush=True)
    if not segments:
        raise RuntimeError('No speech detected; no empty SRT written.')
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    n = 0
    with open(out, "w", encoding="utf-8") as f:
        for i, seg in enumerate(segments, 1):
            f.write(f"{i}\n{fmt(seg.start)} --> {fmt(seg.end)}\n{seg.text.strip()}\n\n")
            n += 1
            if n % 25 == 0:
                print(f"PROGRESS segments={n} t={seg.start:.0f}s/{info.duration:.0f}s", flush=True)
    print(f"DONE segments={n} lang={info.language} duration={info.duration:.0f}s out={out}", flush=True)

if __name__ == "__main__":
    main()
