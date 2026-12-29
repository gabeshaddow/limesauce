'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../viral-measure.cjs');

function fixture() {
  const words = [];
  let t = 0.4;
  const text = 'This one number changed my whole business. I made $700K this year. Follow for part 2'.split(' ');
  for (const w of text) { words.push({ w, s: t, e: t + 0.25 }); t += 0.33; }
  const ocr = [];
  for (let i = 0; i < 20; i++) {
    ocr.push({ t: i * 0.5, W: 720, H: 1280, lines: [
      { text: 'MY CHANNEL', words: [{ t: 'MY', x: 10, y: 10, w: 40, h: 20, fill: 'white', stroke: 0 }, { t: 'CHANNEL', x: 60, y: 10, w: 90, h: 20, fill: 'white', stroke: 0 }] },
      { text: 'WORD' + i, words: [{ t: 'WORD' + i, x: 300, y: 820, w: 160, h: 60, fill: i % 2 ? 'yellow' : 'white', stroke: 0.4 }] },
    ] });
  }
  return {
    probe: { w: 1080, h: 1920, fps: 30, duration: 10 },
    cuts: [2, 4], jumpCuts: [6, 8], cutScale: [{ t: 2, scale: 1.12 }, { t: 4, scale: 1.0 }, { t: 6, scale: null }, { t: 8, scale: 0.89 }],
    zoomMoves: [{ start: 1, end: 1.3, scale: 1.08 }], shotZoom: [{ start: 0, end: 2, scale: 1.05 }],
    faces: Array.from({ length: 20 }, (_, i) => ({ t: i * 0.5, n: i >= 10 && i < 13 ? 0 : 1 })),
    loopSimilarity: 0.5,
    audio: { lufs: -14.2, truePeak: -1.2, tempo: 120, rmsHop: 0.1, rmsDb: Array.from({ length: 100 }, () => -20), transients: [{ t: 1, strength: 6, flat: 0.3 }, { t: 5, strength: 2, flat: 0.5 }], words },
    ocr,
  };
}

test('metricsFromRaw: cuts, punch-ins, speech, captions, ending', () => {
  const m = M.metricsFromRaw(fixture());
  assert.equal(m.cutsPer10s, 4);
  assert.equal(m.medianShot, 2);
  assert.equal(m.punchInsPer10s, 3); // 2 punch cuts + 1 zoom move
  assert.equal(m.firstWordAt, 0.4);
  assert.ok(m.hookSeconds > 1 && m.hookSeconds < 3, 'hook = first sentence');
  assert.ok(m.wpm > 150 && m.wpm < 200);
  assert.equal(m.ending, 'cta');
  assert.equal(m.sfxPer10s, 1);
  assert.equal(m.faceIn1_5s, true);
  assert.equal(m.captions.persistentText, 1, 'channel name ignored as a caption');
  assert.equal(m.captions.wordsOnScreen, 1);
  assert.equal(m.captions.animation, 'pop');
  assert.equal(m.captions.case, 'upper');
  assert.equal(m.captions.positionPct, 66);
  assert.equal(m.captions.strokeShare, 1);
  assert.equal(m.captions.fill, 'white');
});

test('speechMetrics handles no speech; bed detection', () => {
  assert.equal(M.speechMetrics([], 10).speech, false);
  const b = M.bedMetrics({ rmsHop: 0.1, rmsDb: Array.from({ length: 100 }, (_, i) => (i >= 20 && i < 30 ? -30 : -15)) }, [{ w: 'a', s: 0, e: 1.9 }, { w: 'b', s: 3.1, e: 4 }, { w: 'c', s: 5, e: 6 }]);
  assert.ok(b.voiceBedGapDb > 0);
});

test('aggregate gives median and p10-p90 per genre', () => {
  const rows = [1, 2, 3, 4, 5].map(i => ({ genre: 'podcast', metrics: { ...M.metricsFromRaw(fixture()), cutsPer10s: i } }));
  const a = M.aggregate(rows);
  assert.equal(a.podcast.clips, 5);
  assert.equal(a.podcast.cutsPer10s.median, 3);
  assert.equal(a.podcast.cutsPer10s.p10, 1.4);
  assert.equal(a.podcast.ending.cta, 1);
});
