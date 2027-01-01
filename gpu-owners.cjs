// Who is using the GPU (bug #23). nvidia-smi --query-compute-apps lists the PIDs that hold a context on the
// card; one CIM query maps each PID to its name, parent and command line, and classify() turns that into a
// plain owner: ComfyUI, the local 27B (llama-server router child), the model router, Ollama, Mission Control
// (Electron) or "another program (name)". Desktop shell processes that every Windows session puts on the card
// are ignored. Read-only: never touches any process.
'use strict';
const childProcess = require('node:child_process');

// Windows desktop and overlay processes that hold a tiny graphics context on every PC.
const SHELL = new Set(['explorer.exe', 'dwm.exe', 'shellhost.exe', 'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe',
  'textinputhost.exe', 'crossdeviceresume.exe', 'widgetboard.exe', 'applicationframehost.exe', 'systemsettings.exe', 'phoneexperiencehost.exe',
  'nvidia overlay.exe', 'msedgewebview2.exe', 'amdrssrcext.exe', 'radeonsoftware.exe', 'adobenotificationclient.exe', 'onedrive.exe',
  'snippingtool.exe', 'windowsterminal.exe', 'notepad.exe', 'lockapp.exe', 'csrss.exe']);

const base = (p) => String(p || '').split(/[\\/]/).pop();

/** "pid, path, mem" lines -> [{pid, name, path, memMb|null}] */
function parseComputeApps(csv) {
  return String(csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const parts = l.split(/\s*,\s*/);
    const pid = Number(parts[0]);
    const mem = Number(String(parts[parts.length - 1]).replace(/[^\d.]/g, ''));
    const p = parts.slice(1, parts.length - 1).join(',');
    return { pid, path: p, name: base(p), memMb: Number.isFinite(mem) && /\d/.test(parts[parts.length - 1]) ? mem : null };
  }).filter((a) => Number.isFinite(a.pid) && a.pid > 0);
}

/**
 * apps: parseComputeApps output; procs: Map pid -> {name, ppid, cmd}.
 * Returns owners [{pid, owner, kind, memMb}] heaviest known first, shell processes dropped.
 */
function classify(apps, procs = new Map()) {
  const out = [];
  for (const a of apps) {
    const name = (a.name || (procs.get(a.pid) || {}).name || '').toLowerCase();
    const info = procs.get(a.pid) || {};
    const cmd = String(info.cmd || a.path || '');
    const parent = procs.get(info.ppid) || {};
    let owner, kind;
    if (/comfyui/i.test(a.path + ' ' + cmd)) { owner = 'ComfyUI'; kind = 'comfyui'; }
    else if (name === 'llama-server.exe' || name === 'llama-server') {
      const child = /llama-server/i.test(String(parent.name || '')) || (/--model\b|\s-m\s/i.test(cmd) && !/--models-preset/i.test(cmd));
      owner = child ? `the local ${/27b/i.test(cmd) ? '27B' : 'language model'} (llama-server router child)` : 'the local model router (llama-server)';
      kind = child ? 'llm' : 'router';
    }
    else if (/^ollama/.test(name)) { owner = 'Ollama'; kind = 'ollama'; }
    else if (name === 'electron.exe' && /commandcenter/i.test(a.path + ' ' + cmd)) { owner = 'LimeSauce (Electron)'; kind = 'app'; }
    else if (SHELL.has(name)) continue;
    else { owner = `another program (${a.name || info.name || 'pid ' + a.pid})`; kind = 'other'; }
    out.push({ pid: a.pid, owner, kind, memMb: a.memMb });
  }
  const rank = { comfyui: 0, llm: 1, ollama: 2, router: 3, other: 4, app: 5 };
  return out.sort((x, y) => (y.memMb || 0) - (x.memMb || 0) || rank[x.kind] - rank[y.kind]);
}

/** One sentence: "used by ComfyUI and another program (chrome.exe)". Duplicate owners merge. */
function ownerText(owners, max = 3) {
  const list0 = owners || [];
  const known = [...new Set(list0.filter((o) => o.kind !== 'other').map((o) => o.owner))];
  const others = [...new Set(list0.filter((o) => o.kind === 'other').map((o) => o.owner.replace(/^another program \((.*)\)$/, '$1')))];
  const names = others.length ? known.concat(`${others.length > 1 ? 'other programs' : 'another program'} (${others.slice(0, max).join(', ')}${others.length > max ? ', ...' : ''})`) : known;
  if (!names.length) return 'no program reports using it (Windows itself or a short burst)';
  const shown = names.slice(0, 5);
  const more = names.length - shown.length;
  const list = shown.length > 1 ? shown.slice(0, -1).join(', ') + ' and ' + shown[shown.length - 1] : shown[0];
  return 'used by ' + list + (more > 0 ? ` and ${more} more` : '');
}

function run(exe, args, ms = 6000) {
  return new Promise((resolve) => childProcess.execFile(exe, args, { windowsHide: true, timeout: ms, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? '' : String(out))));
}

async function processInfo(pids) {
  const map = new Map();
  if (!pids.length || process.platform !== 'win32') return map;
  const ps = 'try{[Console]::OutputEncoding=[Text.Encoding]::UTF8}catch{};Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
  try {
    const rows = JSON.parse(await run('powershell.exe', ['-NoProfile', '-Command', ps], 15000) || '[]');
    for (const r of [].concat(rows)) map.set(r.ProcessId, { name: r.Name, ppid: r.ParentProcessId, cmd: r.CommandLine || '' });
  } catch {}
  return map;
}

/** Live owners from nvidia-smi + CIM. deps let tests inject both. */
async function gpuOwners({ smi = 'nvidia-smi', computeApps, procInfo = processInfo } = {}) {
  const csv = computeApps ? await computeApps() : await run(smi, ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader']);
  const apps = parseComputeApps(csv);
  return classify(apps, await procInfo(apps.map((a) => a.pid)));
}

module.exports = { parseComputeApps, classify, ownerText, gpuOwners, SHELL };
