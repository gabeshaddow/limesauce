"""Analyse a music file for the lyric video / music promo template (local, CPU so the GPU stays free).

python lyric-analyze.py AUDIO [--whisper small|base|none] [--language en]
Prints JSON: { duration, tempo, beats:[t], downbeats:[t], rms:{hop, db:[...]}, words:[{w,s,e,p}], whisper }
Runs in the viral-edit venv (librosa 0.11 + faster-whisper). Beats: librosa beat_track on the onset envelope;
downbeats: the beat phase (0..3) with the strongest summed onset, every 4th beat from there.
"""
import json, os, subprocess, sys, tempfile, argparse
import numpy as np

FF = os.environ.get('FFMPEG_DIR', os.path.expanduser('~/AppData/Local/hermes/tools/ffmpeg-9.0.1-win32-x64/bin'))
FFMPEG = os.path.join(FF, 'ffmpeg.exe') if os.path.isdir(FF) else 'ffmpeg'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('audio'); ap.add_argument('--whisper', default='small'); ap.add_argument('--language', default=None)
    a = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix='lyric-')
    wav = os.path.join(tmp, 'a.wav')
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', a.audio, '-ac', '1', '-ar', '22050', wav], check=True)
    import librosa
    y, sr = librosa.load(wav, sr=22050, mono=True)
    hop = 512
    out = {'duration': round(len(y) / sr, 3)}
    onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=hop)
    beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop)
    out['tempo'] = round(float(np.atleast_1d(tempo)[0]), 2)
    out['beats'] = [round(float(b), 3) for b in beats]
    if len(beat_frames) >= 8:
        strength = [float(np.sum(onset[beat_frames[p::4]])) for p in range(4)]
        phase = int(np.argmax(strength))
        out['downbeats'] = [round(float(b), 3) for b in beats[phase::4]]
    else:
        out['downbeats'] = out['beats'][::4]
    rms = librosa.feature.rms(y=y, hop_length=2048)[0]
    db = librosa.amplitude_to_db(rms, ref=np.max)
    out['rms'] = {'hop': round(2048 / sr, 4), 'db': [round(float(v), 1) for v in db]}
    out['words'] = []
    out['whisper'] = None
    if a.whisper != 'none':
        import sys as _s, os as _o
        _s.path.insert(0, _o.path.join(_o.path.dirname(_o.path.abspath(__file__)), 'viral'))
        import words as caption_words
        # sung lyrics over a beat: the old faster-whisper small + VAD pass found 0 words on a real sung clip
        # where WhisperX found 86 (docs/evolve/PHASE-CAPTIONS-UPGRADE.md), so lyrics use the caption engine too
        ws, info = caption_words.transcribe(a.audio, engine=None if a.whisper == 'small' else a.whisper, language=a.language, duration=out.get('duration') or None)
        out['words'] = [w for w in ws if w['w'].strip()]
        out['whisper'] = {'model': info.get('model'), 'engine': info.get('engine'), 'device': info.get('device'), 'language': info.get('language'), 'languageProbability': None}
    print(json.dumps(out))


if __name__ == '__main__':
    main()
