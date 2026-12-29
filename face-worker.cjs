'use strict';
// One thread of the face finder: a picture comes in, the faces and the lines of text in it go back, and so does the memory it came in.
const { parentPort, workerData } = require('node:worker_threads');
const { createDetector } = require('./face-net.cjs');
const { findText } = require('./text-finder.cjs');
const detector = createDetector(workerData.model, { simd: workerData.simd !== false });
parentPort.on('message', ({ id, room, w, h }) => {
  const px = new Uint8Array(room), faces = detector.find(px, w, h), text = findText(px, w, h);
  parentPort.postMessage({ id, faces, text, room }, [room]);
});
