// The notetaker spans three files that must agree on channel names: main.js
// (handlers), preload.js (overlay) and notebook-preload.js (notebook window).
// A mismatch fails only at runtime, in a window the UI tests stub out, so it
// is checked here statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const main = read('main.js');
const invoked = (src) => [...src.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
const handled = new Set([
  ...[...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]),
  // notes:* handlers are registered from a table: ['notes:list', …]
  ...[...main.matchAll(/\[\s*'(notes:[a-z-]+)'\s*,/g)].map((m) => m[1]),
]);

test('every notes channel either preload invokes has a handler in main.js', () => {
  const channels = [...invoked(read('preload.js')), ...invoked(read('notebook-preload.js'))].filter((c) => c.startsWith('notes:'));
  assert.ok(channels.length >= 15, 'expected the notes channels to be found');
  for (const c of channels) assert.ok(handled.has(c), `${c} has no handler in main.js`);
});

test('the notebook preload exposes only notes channels', () => {
  for (const c of invoked(read('notebook-preload.js'))) assert.match(c, /^notes:/, `${c} should not be reachable from the notebook window`);
});

test('events main.js sends to the windows are allowed by the preload that receives them', () => {
  const overlayAllowed = read('preload.js').match(/const allowed = \[([^\]]+)\]/)[1];
  const notebookAllowed = read('notebook-preload.js').match(/const EVENTS = \[([^\]]+)\]/)[1];
  for (const c of ['capture:owners', 'notes:session-state', 'notes:audio-request']) assert.ok(overlayAllowed.includes(`'${c}'`), `overlay drops ${c}`);
  for (const c of ['capture:owners', 'notes:session-state', 'notes:close-request', 'notes:select']) assert.ok(notebookAllowed.includes(`'${c}'`), `notebook drops ${c}`);
  for (const c of ['notes:audio-request', 'notes:close-request', 'notes:select', 'notes:session-state', 'capture:owners']) assert.ok(main.includes(`'${c}'`), `main never sends ${c}`);
});
