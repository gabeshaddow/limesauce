'use strict';
// Local media server: streams model previews and Studio outputs to the renderer with HTTP range support.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pipeline } = require('node:stream');
const { MEDIA_PORT } = require('./shared.cjs');

// resolveKey(key) -> absolute file path or null; onPort(port) is called once the server listens.
function createMediaServer({ resolveKey, onPort }) {
  const answer = (res, code, text) => { res.writeHead(code); res.end(text); };
  // Sends the file once it is really open, so one that is locked or just gone is a plain 404. A read that fails half way
  // ends this one answer, and a page that stops listening closes the file again.
  const sendFile = (res, file, code, headers, range) => {
    const stream = fs.createReadStream(file, range);
    stream.once('error', () => { if (!res.headersSent) answer(res, 404, 'Not found'); });
    stream.once('open', () => { res.writeHead(code, headers); pipeline(stream, res, () => {}); });
  };
  const server = http.createServer((req, res) => {
    // Links always name this PC. Another name means a web page is trying to reach the server through its own address.
    const at = /^(127\.0\.0\.1|localhost|\[::1\]):(\d+)$/i.exec(req.headers.host || '');
    if (!at || Number(at[2]) !== req.socket.localPort) { answer(res, 403, 'Not allowed'); return; }
    let key, p, stat;
    try { key = new URL(req.url, 'http://127.0.0.1').pathname.slice(1); } catch { answer(res, 400, 'Bad address'); return; }
    try { p = resolveKey(key); stat = p ? fs.statSync(p) : null; } catch { stat = null; }
    if (!stat || !stat.isFile()) { answer(res, 404, 'Not found'); return; }
    const ext = path.extname(p).toLowerCase();
    const type = ({ '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' })[ext] || 'application/octet-stream';
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]), end = Math.min(Number(range[2] || stat.size - 1), stat.size - 1);
      if (start >= stat.size || end < start) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); res.end(); return; }
      sendFile(res, p, 206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end-start+1, 'Accept-Ranges': 'bytes' }, { start, end });
    } else sendFile(res, p, 200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
  });
  // A STABLE port so media URLs saved by the renderer keep working after a
  // restart. If it is taken (a second app instance or a test harness), try the
  // next few, then any free port; the renderer re-resolves URLs to whichever
  // port is live (mediaPort()).
  const wanted = Number(process.env.CC_MEDIA_PORT) || MEDIA_PORT;
  const tryListen = (n) => {
    const port = n < 10 ? wanted + n : 0;
    const onErr = (err) => { if (err && err.code === 'EADDRINUSE' && n < 10) tryListen(n + 1); };
    server.once('error', onErr);
    server.listen(port, '127.0.0.1', () => { server.off('error', onErr); onPort(server.address().port); });
  };
  tryListen(0);
  server.unref();
  return server;
}

module.exports = { createMediaServer };
