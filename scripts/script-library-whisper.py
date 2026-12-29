"""Transcribe one audio file with faster-whisper for the script library (script-library.cjs).
Usage: python script-library-whisper.py AUDIO [cpu|auto] [model]
Prints one JSON line: {"model","device","duration","segments":[{"start","end","text"}]}.
'cpu' is used while another render holds the GPU; 'auto' tries CUDA first and falls back to CPU."""
import json, sys

def main():
    audio = sys.argv[1]
    mode = sys.argv[2] if len(sys.argv) > 2 else 'auto'
    size = sys.argv[3] if len(sys.argv) > 3 else 'small'
    from faster_whisper import WhisperModel
    model, device = None, 'cpu'
    if mode != 'cpu':
        try:
            model, device = WhisperModel(size, device='cuda', compute_type='float16'), 'cuda'
        except Exception:
            model = None
    if model is None:
        model, device = WhisperModel(size, device='cpu', compute_type='int8'), 'cpu'
    segs, info = model.transcribe(audio, language='en', vad_filter=True, beam_size=1)
    out = [{'start': round(s.start, 2), 'end': round(s.end, 2), 'text': s.text.strip()} for s in segs]
    print(json.dumps({'model': 'faster-whisper ' + size, 'device': device, 'duration': info.duration, 'segments': out}))

if __name__ == '__main__':
    main()
