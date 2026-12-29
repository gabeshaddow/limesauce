// Dump catalog entries relevant to the presets work.
const path = require('path');
const repo = path.join(__dirname, '..', '..');
const { createModelBridge } = require(path.join(repo, 'local-models.cjs'));
const b = createModelBridge(path.join(repo, 'config'));
setTimeout(() => {
  const cat = b.catalog();
  const items = cat.items || cat.models || cat;
  const pick = ['name','title','kind','base','action','compatible','blocker','baseCkpt','size','folder','role','category','engine','trigger','triggers','trainedWords','description'];
  const out = (Array.isArray(items) ? items : []).map(m => { const o = {}; for (const k of pick) if (m[k] !== undefined) o[k] = m[k]; o.keys = Object.keys(m).join(','); return o; });
  require('fs').writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
  console.log('items', out.length, Object.keys(cat).join(','));
  process.exit(0);
}, 1500);
