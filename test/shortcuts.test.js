const test = require('node:test');
const assert = require('node:assert');
const { DEFAULTS, resolveShortcuts, findConflicts, isValid } = require('../src/shortcuts');

test('defaults cover the core actions', () => {
  assert.strictEqual(DEFAULTS.assist, 'CommandOrControl+Return');
  assert.ok(DEFAULTS.leetcode);
  assert.ok(DEFAULTS.quit);
});

test('resolveShortcuts merges overrides', () => {
  const map = resolveShortcuts({ leetcode: 'CommandOrControl+L' });
  assert.strictEqual(map.leetcode, 'CommandOrControl+L');
  assert.strictEqual(map.assist, DEFAULTS.assist);
});

test('findConflicts detects duplicate accelerators', () => {
  const map = resolveShortcuts({ leetcode: 'CommandOrControl+Return' });
  const conflicts = findConflicts(map);
  assert.ok(conflicts.some(([a, b]) => (a === 'assist' && b === 'leetcode') || (a === 'leetcode' && b === 'assist')));
});

test('no conflicts in the default set', () => {
  assert.strictEqual(findConflicts(resolveShortcuts()).length, 0);
});

test('isValid accepts good accelerators and rejects junk', () => {
  assert.ok(isValid('CommandOrControl+Return'));
  assert.ok(isValid('Shift+Q'));
  assert.ok(isValid('F1'));
  assert.strictEqual(isValid(''), false);
  assert.strictEqual(isValid('++'), false);
  assert.strictEqual(isValid(null), false);
});
// ── Quit ───────────────────────────────────────────────────────────────────
// The ✕ button existed with no click handler for months (lost in b39b094).
test('the quit button is wired to quit, and main handles it once', () => {
  const fsq = require('node:fs');
  const pathq = require('node:path');
  const renderer = fsq.readFileSync(pathq.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const mainSrc = fsq.readFileSync(pathq.join(__dirname, '..', 'main.js'), 'utf8');
  const preload = fsq.readFileSync(pathq.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(renderer, /\$\('#quit-btn'\)\.addEventListener\('click', \(\) => halyard\.quit\(\)\)/);
  assert.match(preload, /quit: \(\) => ipcRenderer\.send\('app:quit'\)/);
  assert.equal((mainSrc.match(/ipcMain\.on\('app:quit'/g) || []).length, 1);
  assert.equal((mainSrc.match(/app\.on\('window-all-closed'/g) || []).length, 1, 'one handler, so the permissions-window guard is live');
});

// ── runFeature regression (2026-09-23) ──────────────────────────────────────
// `const full` was declared inside the try and read after it: every answer was
// replaced by "full is not defined" the moment it finished streaming.
test('runFeature declares the streamed answer where it is read', () => {
  const fsr = require('node:fs');
  const pathr = require('node:path');
  const src = fsr.readFileSync(pathr.join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf('async function runFeature('), src.indexOf('// -------- IPC --------'));
  const decl = body.indexOf("let full = '';");
  assert.ok(decl > 0, 'full is declared at function level');
  assert.ok(decl < body.indexOf('full = await Promise.race('), 'declared before it is assigned');
  assert.ok(decl < body.indexOf('rememberSuggestion(mode, full)'), 'and before it is read');
  assert.doesNotMatch(body, /const full = await/);
});

test('auto-answer is wired to the question-complete pause and cancels on speech', () => {
  const fsr = require('node:fs');
  const pathr = require('node:path');
  const r = fsr.readFileSync(pathr.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.match(r, /if \(autoAnswerOn\(\)\) autoAnswer\(\);/);
  assert.match(r, /channel === 'them' && speaking && autoAnswerOn\(\)\) clearTimeout\(questionFinalizeTimer\)/);
  assert.match(r, /cancelAutoAnswer\(\);\s*\n\s*\/\/ Soft clear/);
  assert.match(r, /if \(autoAnswerPending && autoAnswerOn\(\)\) autoAnswer\(\);/);
  assert.doesNotMatch(r, /discounted cash flow/i, 'no demo answer on start');
});

// ── Toolbar (2026-09-24) ─────────────────────────────────────────────────────
test('pause drops audio in main and is cleared when capture stops', () => {
  const fsr = require('node:fs');
  const pathr = require('node:path');
  const src = fsr.readFileSync(pathr.join(__dirname, '..', 'main.js'), 'utf8');
  for (const ch of ["'mic:pcm'", "'system:pcm'"]) {
    assert.match(src, new RegExp(`ipcMain\\.on\\(${ch}, \\(_e, arrayBuffer\\) => \\{\\n  if \\(!state\\.capturing \\|\\| state\\.paused\\) return;`));
  }
  assert.match(src, /if \(!state\.capturing \|\| state\.paused \|\| !payload\?\.pcm\) return;/);
  assert.match(src, /state\.capturing = false;\n  state\.paused = false;/);
  assert.match(src, /ipcMain\.handle\('capture:pause'/);
  const preload = fsr.readFileSync(pathr.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /capturePause: \(paused\) => ipcRenderer\.invoke\('capture:pause', paused\)/);
});

test('the toolbar carries the Halyard name, and every menu item is wired', () => {
  const fsr = require('node:fs');
  const pathr = require('node:path');
  const html = fsr.readFileSync(pathr.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const r = fsr.readFileSync(pathr.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.match(html, /<span class="tb-name">Halyard<\/span>/);
  for (const id of ['hide-btn', 'menu-guide', 'menu-settings', 'menu-quit', 'pause-btn', 'stop-btn', 'quit-btn']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
    assert.match(r, new RegExp(`\\$\\('#${id}'\\)\\.addEventListener\\('click'`), id + ' has a click handler');
  }
  assert.doesNotMatch(r, /#logo-btn|\.tb-hide/, 'no references to removed controls');
});

test('the coding solver no longer takes macOS "Hide app" (⌘H)', () => {
  assert.strictEqual(DEFAULTS.leetcode, 'CommandOrControl+Shift+H');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(src, /register\('CommandOrControl\+H'/);
  assert.match(src, /register\('CommandOrControl\+Shift\+H'/);
  assert.deepStrictEqual(findConflicts(resolveShortcuts()), []);
});
