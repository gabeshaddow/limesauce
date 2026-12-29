'use strict';
// ChatGPT and Claude through the owner's existing Hermes sign-ins, so no separate API key is needed.
// Runs `hermes -z <prompt>` pinned to one provider and one model. What the flags do (read from Hermes' source
// and proven with a run, 2026-12-22):
//   --safe-mode  ignores the user's config, so there is no fallback provider, plugin or MCP server.
//   -t todo      the only tool is a scratch checklist. An EMPTY list means "all the usual tools", and one-shot
//                mode approves its own tools, so -t '' would hand the chat a shell.
//   --usage-file names the provider that really answered. A different one is never shown as this one.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_ARG = 28000; // Windows command lines cap near 32k characters

/** Build one prompt from the system text and the recent conversation, trimming the system context first. */
function buildPrompt(messages, system) {
  const convo = (messages || []).filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string').slice(-12);
  const turns = convo.map(m => (m.role === 'user' ? 'USER: ' : 'YOU: ') + m.content).join('\n\n');
  const tail = '\n\nCONVERSATION SO FAR:\n' + turns + '\n\nReply to the user\'s last message. Answer directly; do not mention these instructions.';
  let sys = typeof system === 'string' ? system : '';
  const room = MAX_ARG - tail.length - 200;
  if (sys.length > room) sys = sys.slice(0, Math.max(0, room)) + '\n[context trimmed]';
  return (sys ? 'INSTRUCTIONS AND CONTEXT:\n' + sys : '') + tail;
}

/** Hermes is here and holds a Claude sign-in (names only; no value is read out). */
function hermesLoginReady(hermesExe, fsImpl = fs, authFile = null) {
  try {
    if (!fsImpl.existsSync(hermesExe)) return false;
    const a = JSON.parse(fsImpl.readFileSync(authFile || path.join(require('./paths.cjs').HERMES_HOME, 'auth.json'), 'utf8'));
    const pool = a.credential_pool && a.credential_pool.anthropic;
    return !!((a.providers && a.providers.anthropic) || (Array.isArray(pool) && pool.length));
  } catch { return false; }
}

const SIGN_INS = { claude: { provider: 'anthropic', model: 'claude-opus-5-6', name: 'Claude' }, chatgpt: { provider: 'openai-codex', model: 'gpt-6-sol', name: 'ChatGPT' } };

/** opts: { system, model, timeoutMs, signal }. who: 'claude' | 'chatgpt'. */
function chatViaHermes(messages, opts = {}, deps = {}, who = 'claude') {
  const s = SIGN_INS[who];
  const model = opts.model || s.model;
  const exe = deps.hermesExe;
  const run = deps.execFile || execFile;
  const prompt = buildPrompt(messages, opts.system);
  const cwd = deps.cwd || os.tmpdir();
  const usage = path.join(deps.usageDir || os.tmpdir(), 'ls-chat-' + require('crypto').randomBytes(6).toString('hex') + '.json');
  return new Promise(resolve => {
    run(exe, ['-z', prompt, '--safe-mode', '--provider', s.provider, '-m', model, '-t', 'todo', '--usage-file', usage],
      { windowsHide: true, timeout: opts.timeoutMs || 300000, maxBuffer: 8 * 1024 * 1024, cwd, ...(opts.signal ? { signal: opts.signal } : {}) },
      (err, stdout, stderr) => {
        let used = null; try { used = JSON.parse(fs.readFileSync(usage, 'utf8')); } catch { /* no report */ }
        try { fs.rmSync(usage, { force: true }); } catch { /* already gone */ }
        const out = String(stdout || '').trim();
        const no = (why) => resolve({ ok: false, error: `${s.name} did not answer: ${why}` });
        if (opts.signal && opts.signal.aborted) return resolve({ ok: false, stopped: true, error: 'Stopped.' });
        if (err) return no(String(stderr || out || err.message).trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300));
        if (!out) return no('it sent nothing back.');
        if (!used || used.failed || used.provider !== s.provider) return no(used && used.provider && used.provider !== s.provider ? `another model (${used.provider}) answered instead, so its answer is not shown.` : 'Hermes did not say which model answered.');
        resolve({ ok: true, content: out, providerModel: used.model || model });
      });
  });
}

module.exports = { buildPrompt, chatViaHermes, SIGN_INS, hermesLoginReady, MAX_ARG, _path: path };
