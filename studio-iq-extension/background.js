// LimeSauce for YouTube: the only network calls go to LimeSauce on this PC.
const BASE = 'http://127.0.0.1:37831';
async function call(name, args) {
  const { siqToken } = await chrome.storage.local.get('siqToken');
  if (!siqToken) return { ok: false, error: 'Paste the pairing token in the options of this add-on.' };
  try {
    const r = await fetch(BASE + '/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-siq-token': siqToken }, body: JSON.stringify(args || {}) });
    return await r.json();
  } catch (e) { return { ok: false, error: 'LimeSauce is not running (its YouTube helper on 127.0.0.1:37831).' }; }
}
const ALLOWED = new Set(['videoCard', 'videoCards', 'indexVideo', 'jobs', 'ping']);
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || !ALLOWED.has(msg.name)) { reply({ ok: false, error: 'Not allowed.' }); return false; }
  call(msg.name, msg.args).then(reply);
  return true;
});
