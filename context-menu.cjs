'use strict';
// Right-click menu for every page in LimeSauce (the app, webviews, popups). Electron has none by
// default, so right-click did nothing. Shows only what fits the spot: text editing in a field,
// Copy for selected text, Copy link, Copy image, spelling fixes.
function itemsFor(p, { hasClipboardText = true } = {}) {
  const f = p.editFlags || {};
  const out = [];
  if (p.misspelledWord && Array.isArray(p.dictionarySuggestions)) {
    for (const s of p.dictionarySuggestions.slice(0, 4)) out.push({ label: s, action: 'replace', word: s });
    if (p.dictionarySuggestions.length) out.push({ type: 'separator' });
  }
  if (p.isEditable) {
    out.push({ role: 'undo', enabled: !!f.canUndo }, { role: 'redo', enabled: !!f.canRedo }, { type: 'separator' });
    out.push({ role: 'cut', enabled: !!f.canCut }, { role: 'copy', enabled: !!f.canCopy }, { role: 'paste', enabled: !!f.canPaste && hasClipboardText }, { type: 'separator' }, { role: 'selectAll' });
  } else if (p.selectionText && p.selectionText.trim()) {
    out.push({ role: 'copy' });
  }
  if (p.linkURL && /^https?:/i.test(p.linkURL)) out.push({ type: 'separator' }, { label: 'Copy link', action: 'copyLink', text: p.linkURL });
  if (p.mediaType === 'image' && p.srcURL) out.push({ type: 'separator' }, { label: 'Copy image', action: 'copyImage', x: p.x, y: p.y });
  while (out.length && out[0].type === 'separator') out.shift();
  while (out.length && out[out.length - 1].type === 'separator') out.pop();
  return out.filter((x, i, a) => !(x.type === 'separator' && a[i - 1] && a[i - 1].type === 'separator'));
}

function attach(wc, { Menu, clipboard }) {
  wc.on('context-menu', (e, p) => {
    const items = itemsFor(p, { hasClipboardText: true });
    if (!items.length) return;
    const tpl = items.map((x) => {
      if (x.action === 'replace') return { label: x.label, click: () => wc.replaceMisspelling(x.word) };
      if (x.action === 'copyLink') return { label: x.label, click: () => clipboard.writeText(x.text) };
      if (x.action === 'copyImage') return { label: x.label, click: () => wc.copyImageAt(x.x, x.y) };
      return x;
    });
    Menu.buildFromTemplate(tpl).popup();
  });
}

/** Call once at startup: every web page the app makes gets the menu. */
function install({ app, Menu, clipboard }) {
  app.on('web-contents-created', (e, wc) => attach(wc, { Menu, clipboard }));
}

module.exports = { itemsFor, attach, install };
