'use strict';
// Structured logging for the main process (Phase 8).
//
// Each record is one JSON line: { ts, level, scope, msg, data }. Records go to
// %APPDATA%/CommandCenter/logs/app.log (override with CC_LOG_DIR or the
// createLogger({ dir }) option), rotated at 5 MB into app.log.1 .. app.log.3.
//
// Redaction: any value whose key looks like a secret (key, token, secret,
// password, authorization, cookie, api_key ...) is replaced with "[redacted]",
// and any string that looks like a bearer token, an sk-... / ghp_... style key
// or a long hex/base64 blob next to "key=" / "token=" is masked. Nothing in
// this module ever prints a secret to the console either: console output is the
// same redacted record.
const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_KEEP = 3;

const SECRET_KEY_RE = /(^|_|-)(api[-_]?key|key|token|secret|password|passwd|pwd|authorization|auth|cookie|credential|bearer)s?$/i;
const SECRET_VALUE_RES = [
  /\b(bearer|basic)\s+[A-Za-z0-9._\-+/=]{8,}/gi,                 // Authorization headers
  /\b(sk|rk|pk|ghp|gho|ghu|ghs|xox[abp]|hf)_[A-Za-z0-9_\-]{8,}/g, // vendor key prefixes
  /\bsk-[A-Za-z0-9_\-]{8,}/g,                                     // OpenAI / Anthropic style
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,                                 // AWS access key ids
  /([?&;,\s]|^)(api[-_]?key|key|token|secret|password|access_token|refresh_token)=([^\s&;,"']+)/gi, // key=value in text
];

function redactString(s) {
  let out = s;
  for (const re of SECRET_VALUE_RES) {
    re.lastIndex = 0;
    out = out.replace(re, (m, ...g) => {
      // key=value form keeps the key name, masks the value
      if (/=/.test(m) && g.length >= 3 && typeof g[1] === 'string') return g[0] + g[1] + '=[redacted]';
      return '[redacted]';
    });
  }
  return out;
}

function redact(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (depth > 6) return '[depth]';
  if (value instanceof Error) return { name: value.name, message: redactString(String(value.message || '')), code: value.code, stack: redactString(String(value.stack || '')).split('\n').slice(0, 6).join('\n') };
  if (Array.isArray(value)) return value.slice(0, 200).map(v => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

function defaultDir() {
  if (process.env.CC_LOG_DIR) return process.env.CC_LOG_DIR;
  try { return require('./paths.cjs').LOG_DIR; } catch {
    const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming');
    return path.join(appData, 'CommandCenter', 'logs');
  }
}

function createLogger({ dir = defaultDir(), file = 'app.log', maxBytes = DEFAULT_MAX_BYTES, keep = DEFAULT_KEEP, level = process.env.CC_LOG_LEVEL || 'info', console: con = null, now = () => new Date() } = {}) {
  const full = path.join(dir, file);
  let minLevel = LEVELS[level] || LEVELS.info;
  let size = -1;
  let failed = false;

  function ensure() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (size < 0) { try { size = fs.statSync(full).size; } catch { size = 0; } }
      return true;
    } catch { failed = true; return false; }
  }

  function rotate() {
    // app.log.3 is dropped, .2 -> .3, .1 -> .2, app.log -> .1
    try { fs.rmSync(full + '.' + keep, { force: true }); } catch {}
    for (let i = keep - 1; i >= 1; i--) {
      try { fs.renameSync(full + '.' + i, full + '.' + (i + 1)); } catch {}
    }
    try { fs.renameSync(full, full + '.1'); } catch {}
    size = 0;
  }

  function write(levelName, scope, msg, data) {
    const num = LEVELS[levelName] || LEVELS.info;
    if (num < minLevel) return null;
    const rec = { ts: now().toISOString(), level: levelName, scope: String(scope || 'app'), msg: redactString(String(msg || '')) };
    if (data !== undefined) rec.data = redact(data);
    const line = JSON.stringify(rec) + '\n';
    if (con && typeof con[levelName === 'debug' ? 'log' : levelName] === 'function') {
      try { con[levelName === 'debug' ? 'log' : levelName]('[' + rec.scope + ']', rec.msg, rec.data !== undefined ? JSON.stringify(rec.data) : ''); } catch {}
    }
    if (!failed && ensure()) {
      try {
        if (size + Buffer.byteLength(line) > maxBytes) rotate();
        fs.appendFileSync(full, line);
        size += Buffer.byteLength(line);
      } catch { failed = true; }
    }
    return rec;
  }

  const api = {
    file: full,
    dir,
    setLevel(l) { minLevel = LEVELS[l] || minLevel; },
    debug: (scope, msg, data) => write('debug', scope, msg, data),
    info: (scope, msg, data) => write('info', scope, msg, data),
    warn: (scope, msg, data) => write('warn', scope, msg, data),
    error: (scope, msg, data) => write('error', scope, msg, data),
    /** Bind a scope: log.scoped('ipc').warn('msg', data). */
    scoped(scope) { return { debug: (m, d) => write('debug', scope, m, d), info: (m, d) => write('info', scope, m, d), warn: (m, d) => write('warn', scope, m, d), error: (m, d) => write('error', scope, m, d) }; },
    /** Wrap a sync or async fn: failures are logged at warn and `fallback` is returned (or the result of fallback(err)). */
    guard(scope, msg, fn, fallback) {
      const onErr = (err) => { write('warn', scope, msg, { error: err }); return typeof fallback === 'function' ? fallback(err) : fallback; };
      try {
        const r = fn();
        return r && typeof r.then === 'function' ? r.catch(onErr) : r;
      } catch (err) { return onErr(err); }
    },
  };
  return api;
}

let shared = null;
/** Process-wide logger (lazy; honours CC_LOG_DIR / CC_LOG_LEVEL). */
function getLogger() { if (!shared) shared = createLogger({ console: process.env.CC_LOG_CONSOLE ? console : null }); return shared; }

module.exports = { createLogger, getLogger, redact, redactString, LEVELS, DEFAULT_MAX_BYTES, DEFAULT_KEEP };
