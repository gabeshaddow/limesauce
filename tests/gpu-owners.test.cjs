'use strict';
// Bug #23: a busy GPU names its owner from nvidia-smi compute-apps + process info.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseComputeApps, classify, ownerText, gpuOwners } = require('../gpu-owners.cjs');

const CSV = [
  '9792, C:\\Windows\\System32\\ShellHost.exe, [N/A]',
  '10584, C:\\Windows\\explorer.exe, [N/A]',
  '15900, D:\\ComfyUI_windows_portable\\python_embeded\\python.exe, 18000 MiB',
  '27016, C:\\tools\\llamacpp\\llama-server.exe, 300 MiB',
  '27100, C:\\tools\\llamacpp\\llama-server.exe, 9000 MiB',
  '41320, C:\\Users\\sam\\tools\\CommandCenter\\node_modules\\electron\\dist\\electron.exe, [N/A]',
  '11624, C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe, [N/A]',
].join('\r\n');
const procs = new Map([
  [27016, { name: 'llama-server.exe', ppid: 1, cmd: 'llama-server.exe --port 18434 --models-preset presets.ini' }],
  [27100, { name: 'llama-server.exe', ppid: 27016, cmd: 'llama-server.exe -m D:/m/Qwen3.6-27B-Q4.gguf' }],
]);

test('parses compute-apps rows, memory N/A becomes null', () => {
  const a = parseComputeApps(CSV);
  assert.equal(a.length, 7);
  assert.deepEqual(a[2], { pid: 15900, path: 'D:\\ComfyUI_windows_portable\\python_embeded\\python.exe', name: 'python.exe', memMb: 18000 });
  assert.equal(a[0].memMb, null);
});

test('maps PIDs to ComfyUI, the 27B router child, the router, Mission Control and other programs; drops the shell', () => {
  const o = classify(parseComputeApps(CSV), procs);
  assert.deepEqual(o.map((x) => x.owner), ['ComfyUI', 'the local 27B (llama-server router child)', 'the local model router (llama-server)', 'another program (chrome.exe)', 'LimeSauce (Electron)']);
});

test('owner sentence groups other programs', () => {
  const o = classify(parseComputeApps(CSV), procs);
  assert.equal(ownerText(o), 'used by ComfyUI, the local 27B (llama-server router child), the local model router (llama-server), LimeSauce (Electron) and another program (chrome.exe)');
  assert.equal(ownerText([]), 'no program reports using it (Windows itself or a short burst)');
  assert.equal(ownerText([{ owner: 'another program (a.exe)', kind: 'other' }, { owner: 'another program (b.exe)', kind: 'other' }]), 'used by other programs (a.exe, b.exe)');
});

test('gpuOwners runs on injected probes', async () => {
  const o = await gpuOwners({ computeApps: async () => CSV, procInfo: async () => procs });
  assert.equal(o[0].owner, 'ComfyUI');
});

