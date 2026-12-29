#!/usr/bin/env python3
"""Score helpers for Mission Control's Music Generator (standard library only).

Reads one JSON request on stdin, writes one JSON answer on stdout.
  {"op": "instrumental", "abc": "..."}  -> {"ok": true, "abc": "...", "tags": "[Intro]\n\n[Verse]...", "mode": "full"|"melody", "check": {...}}
  {"op": "strip-chords", "abc": "..."}  -> {"ok": true, "abc": "..."}   (melody-only score for covers)
  {"op": "tags", "abc": "..."}          -> {"ok": true, "tags": "..."}
  {"op": "check", "abc": "..."}         -> {"ok": true, "report": {...}}

The instrumental op follows the official YuE2 instrumental workflow (skills/yue2-music/instrumental,
MIT, files abc_tools.py, common.py, compile_score.py, instrumentalize.py vendored next to this file):
every Vocal note moves to the Ins voice, the Vocal voice keeps only rests and chords, and the final
lyrics are only the score's section tags, so the model has no sung line to render.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from abc_tools import parse_abc, report, strip_chords  # noqa: E402
from instrumentalize import convert_score  # noqa: E402


def lyric_tags(text: str) -> str:
    labels = [line[2:] for line in text.splitlines() if line.startswith('% ')]
    return '\n\n'.join('[' + x.title() + ']' for x in labels) + ('\n' if labels else '')


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or '{}')
        op, abc = req.get('op'), req.get('abc') or ''
        if not isinstance(abc, str) or not abc.strip():
            raise ValueError('Need a nonempty score')
        if op == 'instrumental':
            converted, check = convert_score(abc, overlap='vocal', keep_chords=req.get('keepChords', True))
            score = parse_abc(converted)
            mode = 'full' if score.voices['Vocal'].chords else 'melody'
            ans = {'ok': True, 'abc': converted, 'tags': lyric_tags(converted), 'mode': mode,
                   'check': {k: check[k] for k in ('vocal_notes_before', 'vocal_notes_after', 'output_ins_notes', 'nominal_seconds', 'chords')}}
        elif op == 'strip-chords':
            ans = {'ok': True, 'abc': strip_chords(abc)}
        elif op == 'tags':
            ans = {'ok': True, 'tags': lyric_tags(abc)}
        elif op == 'check':
            ans = {'ok': True, 'report': report(parse_abc(abc))}
        else:
            raise ValueError('Unknown op ' + str(op))
    except Exception as exc:  # noqa: BLE001 - one JSON error line for the caller
        ans = {'ok': False, 'error': f'{type(exc).__name__}: {exc}'}
    sys.stdout.write(json.dumps(ans, ensure_ascii=False, default=str))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
