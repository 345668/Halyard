#!/usr/bin/env node
// Copy the Silero VAD model and the ONNX WASM runtime into renderer/vendor.
//
// They cannot be fetched from a CDN at runtime: the renderer's CSP is
// `script-src 'self'` and that is deliberate. Vendoring also keeps the app
// working offline, which matters for a tool whose selling point is that audio
// never leaves the machine.
//
// Only the files actually loaded are copied — onnxruntime-web ships ~139 MB of
// backends (webgpu, webgl, training) and this needs about 15 MB of it.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'renderer', 'vendor', 'vad');

const FILES = [
  ['@ricky0123/vad-web/dist/bundle.min.js', 'bundle.min.js'],
  ['@ricky0123/vad-web/dist/silero_vad_v5.onnx', 'silero_vad_v5.onnx'],
  ['@ricky0123/vad-web/dist/vad.worklet.bundle.min.js', 'vad.worklet.bundle.min.js'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.wasm'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.mjs'],
];

fs.mkdirSync(OUT, { recursive: true });
let copied = 0;
const missing = [];
for (const [from, to] of FILES) {
  const src = path.join(ROOT, 'node_modules', from);
  if (!fs.existsSync(src)) { missing.push(from); continue; }
  fs.copyFileSync(src, path.join(OUT, to));
  copied++;
}
if (missing.length) {
  console.error('Missing from node_modules:\n  ' + missing.join('\n  ') +
    '\nRun `npm install` first. The renderer falls back to the energy VAD without these.');
  process.exitCode = 1;
}
const bytes = fs.readdirSync(OUT).reduce((n, f) => n + fs.statSync(path.join(OUT, f)).size, 0);
console.log(`Vendored ${copied} VAD asset(s) into renderer/vendor/vad (${(bytes / 1e6).toFixed(1)} MB)`);
