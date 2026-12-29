const $ = (id) => document.getElementById(id);
chrome.storage.local.get('siqToken').then(({ siqToken }) => { if (siqToken) $('msg').textContent = 'A token is saved.'; });
$('save').onclick = async () => {
  const t = $('tok').value.trim();
  if (t) await chrome.storage.local.set({ siqToken: t });
  chrome.runtime.sendMessage({ name: 'ping' }, (r) => { $('msg').textContent = r && r.ok ? 'Connected to LimeSauce.' : (r && r.error) || 'Could not reach LimeSauce.'; });
  $('tok').value = '';
};
