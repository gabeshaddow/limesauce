"""Word timestamps for captions: one entry point for every caption place (Clips, Faceless, Post, Editor).

transcribe(audio, engine='auto') -> (words, info)
  words: [{w, s, e, p}] in seconds, in order, never overlapping
  info:  {engine, model, device, compute, language, fallback?}

Engines (head-to-head in docs/evolve/PHASE-CAPTIONS-UPGRADE.md):
  whisperx   faster-whisper large-v3-turbo + wav2vec2 forced alignment (WhisperX). The default.
  stable-ts  faster-whisper large-v3-turbo + stable-ts timestamp stabilisation
  fw-turbo   faster-whisper large-v3-turbo, its own word timestamps
  fw-small   faster-whisper small on CPU int8 (the old default, kept as the last fallback)
'auto' = whisperx, falling back to fw-turbo, then fw-small, when a package or the model is missing.

GPU rule: CUDA is used only when LimeSauce's ComfyUI queue (127.0.0.1:8288/queue, comfy-address.cjs) and that of another
ComfyUI on the default port 8188 are empty and enough VRAM is
free; otherwise everything runs on the CPU. CAPTIONS_DEVICE=cpu|cuda forces a device and
CAPTIONS_ENGINE picks the engine.
"""
import json, os, sys, urllib.request

TURBO = 'large-v3-turbo'
ENGINES = ('whisperx', 'stable-ts', 'fw-turbo', 'fw-small')
CHAIN = {'auto': ['whisperx', 'fw-turbo', 'fw-small'], 'whisperx': ['whisperx', 'fw-turbo', 'fw-small'],
         'stable-ts': ['stable-ts', 'fw-turbo', 'fw-small'], 'fw-turbo': ['fw-turbo', 'fw-small'], 'fw-small': ['fw-small']}
# free VRAM needed before CUDA is tried (measured peaks over baseline: WhisperX 4.3 GB, fw-turbo 2.8 GB,
# stable-ts 12.7 GB on the 5090) plus headroom; below it the engine runs on the CPU instead
NEED_MB = {'whisperx': 5000, 'stable-ts': 14000, 'fw-turbo': 3500, 'fw-small': 1200}


def cuda_dlls():
    """CTranslate2 (faster-whisper) needs cuBLAS 12 / cuDNN 9 on Windows; the venv's CUDA torch ships them."""
    try:
        import torch
        lib = os.path.join(os.path.dirname(torch.__file__), 'lib')
        if os.path.isdir(lib) and lib not in os.environ.get('PATH', ''):
            os.add_dll_directory(lib)
            os.environ['PATH'] = lib + os.pathsep + os.environ.get('PATH', '')
    except Exception:
        pass


def comfy_busy(url=None):
    """True while our ComfyUI, or another one on the default port (Comfy Desktop), runs or queues anything. Unreachable = not busy."""
    if url is None:
        own = 'http://127.0.0.1:%s/queue' % (os.environ.get('CC_COMFY_PORT') or '8288')
        return comfy_busy(own) or comfy_busy('http://127.0.0.1:8188/queue')
    try:
        with urllib.request.urlopen(url, timeout=1.5) as r:
            q = json.loads(r.read().decode('utf8'))
        return bool(q.get('queue_running') or q.get('queue_pending'))
    except Exception:
        return False


def free_vram_mb():
    try:
        import torch
        if not torch.cuda.is_available():
            return 0
        free, _ = torch.cuda.mem_get_info()
        return free // (1024 * 1024)
    except Exception:
        pass
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() < 1:
            return 0
    except Exception:
        return 0
    try:
        import subprocess
        out = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=5).stdout
        return int(out.strip().splitlines()[0])
    except Exception:
        return 0


def pick_device(engine):
    forced = os.environ.get('CAPTIONS_DEVICE', '').lower()
    if forced in ('cpu', 'cuda'):
        return forced, 'forced'
    if engine == 'fw-small':
        return 'cpu', 'small model runs on the CPU'
    if comfy_busy():
        return 'cpu', 'ComfyUI is rendering'
    free = free_vram_mb()
    if free < NEED_MB.get(engine, 3000):
        return 'cpu', f'only {free} MB VRAM free'
    return 'cuda', f'{free} MB VRAM free'


def load_audio(path, sr=16000):
    """Mono float32 at 16 kHz (any file ffmpeg reads)."""
    import numpy as np
    import subprocess
    ff = os.environ.get('FFMPEG_DIR', os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin'))
    ffmpeg = os.path.join(ff, 'ffmpeg.exe') if os.path.isdir(ff) else 'ffmpeg'
    raw = subprocess.run([ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', path, '-f', 's16le', '-ac', '1', '-ar', str(sr), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0


def clean(words, duration=None):
    """Order, de-overlap and bound word times: start < end, each word starts at or after the last one ends."""
    out = []
    for w in words:
        t = str(w.get('w', '')).strip()
        if not t:
            continue
        s, e = float(w['s']), float(w['e'])
        if duration:
            s, e = min(s, duration), min(e, duration)
        if out and s < out[-1]['e']:
            # overlap: the earlier word ends where this one starts, never reorder
            out[-1]['e'] = max(out[-1]['s'] + 0.02, s)
            s = max(s, out[-1]['e'])
        e = max(e, s + 0.02)
        out.append({'w': t, 's': round(s, 3), 'e': round(e, 3), 'p': round(float(w.get('p', 1.0)), 3)})
    for w in out:
        w['s'], w['e'] = round(w['s'], 3), round(w['e'], 3)
    return out


def _fw(audio, model_name, device, beam):
    from faster_whisper import WhisperModel
    compute = 'float16' if device == 'cuda' else 'int8'
    m = WhisperModel(model_name, device=device, compute_type=compute)
    segs, info = m.transcribe(audio, word_timestamps=True, vad_filter=True, beam_size=beam, language=os.environ.get('CAPTIONS_LANG') or None)
    words = [{'w': w.word, 's': w.start, 'e': w.end, 'p': w.probability} for s in segs for w in (s.words or [])]
    return words, {'model': model_name, 'compute': compute, 'language': info.language}


LONG_GAP = 2.0  # seconds without a voice


def split_chunk(chunk, gap=LONG_GAP):
    """The pieces of one listening chunk, cut where nobody speaks or sings for longer than gap. One piece = nothing to cut."""
    out = []
    for s, e in chunk.get('segments') or [(chunk['start'], chunk['end'])]:
        if out and s - out[-1]['end'] <= gap:
            out[-1]['end'] = max(out[-1]['end'], e)
            out[-1]['segments'].append((s, e))
        else:
            out.append({'start': s, 'end': e, 'segments': [(s, e)]})
    return out


def keep_pieces(whole, pieces):
    """The pieces only replace the whole chunk when they heard about as many words, so faint singing is never lost."""
    n = lambda t: len(t.split()) or len(t)
    got = [p for p in pieces if p['text'].strip()]
    return got if got and sum(n(p['text']) for p in got) >= 0.9 * n(whole['text']) else [whole]


def _split_at_gaps(m, audio, segments, chunks, batch, lang):
    """
    WhisperX listens in chunks of up to 30 s, and one chunk can hold a verse, a long stretch of only music and the next
    line. The aligner then puts that next line right after the verse, many seconds early. So such a chunk is listened to
    again, one sung piece at a time.
    """
    if len(chunks) != len(segments):
        return segments
    split = [split_chunk(c) for c in chunks]
    todo = [p for ps in split if len(ps) > 1 for p in ps]
    if not todo:
        return segments
    m.vad_model.merge_chunks = lambda *a, **k: todo
    again = iter(m.transcribe(audio, batch_size=batch, language=lang)['segments'])
    out = []
    for seg, ps in zip(segments, split):
        out += keep_pieces(seg, [next(again) for _ in ps]) if len(ps) > 1 else [seg]
    return out


def _whisperx(audio, device):
    import whisperx
    # CPU: float32, not int8. Measured on a sung clip: int8 kept 10 of 86 words, float32 all 86.
    compute = 'float16' if device == 'cuda' else 'float32'
    lang = os.environ.get('CAPTIONS_LANG') or None
    m = whisperx.load_model(TURBO, device, compute_type=compute, language=lang, asr_options={'beam_size': 5}, threads=max(4, (os.cpu_count() or 8) // 2))
    batch, chunks, merge = 8 if device == 'cuda' else 4, [], getattr(m.vad_model, 'merge_chunks', None)
    if merge:  # remember where the voice was inside every chunk
        def listen(*a, **k):
            got = merge(*a, **k)
            chunks[:] = got
            return got
        m.vad_model.merge_chunks = listen
    r = m.transcribe(audio, batch_size=batch, language=lang)
    lang = r.get('language') or 'en'
    if chunks:
        try:
            r['segments'] = _split_at_gaps(m, audio, r['segments'], chunks, batch, lang)
        except Exception as e:  # the first pass is still a good answer
            sys.stderr.write(f'pieces: {type(e).__name__}: {str(e)[:160]}\n')
    del m
    am, meta = whisperx.load_align_model(language_code=lang, device=device)
    a = whisperx.align(r['segments'], am, meta, audio, device, return_char_alignments=False)
    words = []
    for seg in a.get('segments', []):
        ws = seg.get('words') or []
        # numbers and symbols have no letters for the aligner: give them the gap between their neighbours
        for i, w in enumerate(ws):
            if 'start' not in w or 'end' not in w:
                prev_e = next((x['end'] for x in reversed(ws[:i]) if 'end' in x), seg.get('start', 0))
                nxt_s = next((x['start'] for x in ws[i + 1:] if 'start' in x), seg.get('end', prev_e + 0.3))
                w = {**w, 'start': prev_e, 'end': max(prev_e + 0.05, nxt_s)}
            words.append({'w': w['word'], 's': w['start'], 'e': w['end'], 'p': w.get('score', 1.0)})
    return words, {'model': TURBO + ' + wav2vec2', 'compute': compute, 'language': lang}


def _stable(audio, device):
    import stable_whisper
    compute = 'float16' if device == 'cuda' else 'int8'
    m = stable_whisper.load_faster_whisper(TURBO, device=device, compute_type=compute)
    r = m.transcribe(audio, word_timestamps=True, beam_size=5, vad=False, verbose=None, language=os.environ.get('CAPTIONS_LANG') or None)
    words = [{'w': w.word, 's': w.start, 'e': w.end, 'p': w.probability if w.probability is not None else 1.0} for w in r.all_words()]
    return words, {'model': TURBO, 'compute': compute, 'language': r.language}


def run_engine(engine, audio, device):
    if engine in os.environ.get('CAPTIONS_TEST_FAIL', '').split(','):  # test hook: prove the fallback chain
        raise RuntimeError('forced failure for ' + engine)
    if device == 'cuda':
        cuda_dlls()
    if engine == 'fw-small':
        return _fw(audio, 'small', device, 1)
    if engine == 'fw-turbo':
        return _fw(audio, TURBO, device, 5)
    if engine == 'whisperx':
        return _whisperx(audio, device)
    if engine == 'stable-ts':
        return _stable(audio, device)
    raise ValueError('unknown engine ' + engine)


def transcribe(path_or_audio, engine=None, duration=None, language=None):
    engine = (engine or os.environ.get('CAPTIONS_ENGINE') or 'auto').lower()
    if language:
        os.environ['CAPTIONS_LANG'] = language
    audio = load_audio(path_or_audio) if isinstance(path_or_audio, str) else path_or_audio
    tried = []
    for eng in CHAIN.get(engine, CHAIN['auto']):
        device, why = pick_device(eng)
        for dev in ([device, 'cpu'] if device == 'cuda' else [device]):
            try:
                # engines log to stdout; callers read one JSON document from stdout, so keep it clean
                import contextlib
                with contextlib.redirect_stdout(sys.stderr):
                    words, info = run_engine(eng, audio, dev)
                info.update({'engine': eng, 'device': dev, 'deviceWhy': why if dev == device else 'CUDA failed, CPU used'})
                if tried:
                    info['fallback'] = tried
                return clean(words, duration), info
            except Exception as e:  # missing package, model, CUDA OOM: try the next one
                tried.append(f'{eng}/{dev}: {type(e).__name__}: {str(e)[:160]}')
    raise RuntimeError('No caption engine worked: ' + ' | '.join(tried))


if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser(); ap.add_argument('audio'); ap.add_argument('--engine', default=None)
    a = ap.parse_args()
    w, i = transcribe(a.audio, a.engine)
    print(json.dumps({'info': i, 'words': w}))
