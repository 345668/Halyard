// UI tests: the real renderer in a frameless, transparent Electron window like
// Halyard's, driven with real input events.
//
//   npm run test:ui
//
// Why a separate runner: node --test cannot load a BrowserWindow, and the bug
// that made these tests necessary was invisible to element.click() — on
// 2026-09-24 the toolbar's ::after layer inherited -webkit-app-region: drag,
// and because Chromium resolves drag regions in document order, the whole
// toolbar became a drag handle that swallowed every click. So every clickable
// control is checked two ways: a real mouse click at its centre, and a replay
// of the drag-region order at that point.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');
const { configureSkillRoots, listSkills } = require(path.join(ROOT, 'src', 'skills'));
configureSkillRoots([{ dir: path.join(ROOT, 'skills'), source: 'app' }]);
process.env.HALYARD_UI_MODES = JSON.stringify(listSkills());

const results = [];
let win;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async () => { const $ = (s) => document.querySelector(s); const wait = (ms) => new Promise(r => setTimeout(r, ms)); ${code} })()`, true);

async function test(name, fn) {
  try { await fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, error: e && e.message ? e.message : String(e) }); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

/** Real mouse click at the centre of a selector. */
async function click(selector) {
  const c = await js(`const e = $(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); if (!b.width) return null; return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };`);
  assert(c, `${selector} is not on screen`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: c.x, y: c.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: c.x, y: c.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: c.x, y: c.y, button: 'left', clickCount: 1 });
  await wait(250);
}
/** Poll until fn() is truthy (UI work such as opening an audio graph takes a variable time). */
async function until(fn, ms = 5000) { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await wait(100); return v; }
const calls = (name) => js(`return window.__ui.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.args ?? null);`);
const visible = (sel) => js(`const e = $(${JSON.stringify(sel)}); return !!e && getComputedStyle(e).display !== 'none' && !e.classList.contains('hidden') && e.getBoundingClientRect().width > 0;`);

// Replays Chromium's drag-region collection: every box (and ::before/::after
// with content) in tree order, each with its computed app-region; the last
// region containing a point wins. Returns the controls that end up in a drag
// region although they should be clickable.
const DRAG_AUDIT = `
  const regionOf = (el, pseudo) => { const cs = getComputedStyle(el, pseudo); return cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region'); };
  const hasPseudo = (el, p) => { const c = getComputedStyle(el, p).content; return c && c !== 'none' && c !== 'normal'; };
  const regions = [];
  const walk = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const rect = el.getBoundingClientRect();
    if (rect.width && rect.height) regions.push({ rect, mode: regionOf(el), who: el.id || el.className });
    if (hasPseudo(el, '::before')) regions.push({ rect, mode: regionOf(el, '::before'), who: (el.id || el.className) + '::before' });
    for (const child of el.children) walk(child);
    if (hasPseudo(el, '::after')) regions.push({ rect, mode: regionOf(el, '::after'), who: (el.id || el.className) + '::after' });
  };
  walk(document.body);
  const at = (x, y) => { let last = null; for (const r of regions) if (x >= r.rect.left && x <= r.rect.right && y >= r.rect.top && y <= r.rect.bottom && (r.mode === 'drag' || r.mode === 'no-drag')) last = r; return last; };
  const bad = [];
  for (const el of document.querySelectorAll('button, [role=tab], input, textarea, select, a')) {
    const b = el.getBoundingClientRect();
    if (!b.width || getComputedStyle(el).visibility === 'hidden') continue;
    const r = at(b.left + b.width / 2, b.top + b.height / 2);
    if (r && r.mode === 'drag') bad.push((el.id || el.className || el.tagName) + ' ← ' + r.who);
  }
  const grip = document.querySelector('.tb-grip'); const gb = grip.getBoundingClientRect();
  const gripRegion = at(gb.left + gb.width / 2, gb.top + gb.height / 2);
  return { bad, gripDraggable: !!gripRegion && gripRegion.mode === 'drag' };
`;

async function run() {
  // ── drag regions ────────────────────────────────────────────────────────
  await test('no clickable control sits in a window-drag region (main view)', async () => {
    const r = await js(DRAG_AUDIT);
    eq(r.bad, [], 'controls swallowed by a drag region');
    assert(r.gripDraggable, 'the ⋮⋮ grip must still drag the window');
  });

  // ── toolbar ─────────────────────────────────────────────────────────────
  await test('Halyard pill opens its menu; Esc closes it', async () => {
    await click('#brand-btn');
    assert(await visible('#brand-menu'), 'menu did not open on a real click');
    await js(`$('#brand-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`);
    assert(!(await visible('#brand-menu')), 'Esc did not close the menu');
  });
  await test('brand menu: Hide panel / Show panel', async () => {
    await click('#brand-btn'); await click('#hide-btn');
    assert(await js(`return $('#panel').classList.contains('collapsed');`), 'panel not hidden');
    await click('#brand-btn'); await click('#hide-btn');
    assert(!(await js(`return $('#panel').classList.contains('collapsed');`)), 'panel not shown again');
  });
  await test('brand menu: Guide opens and Skip closes', async () => {
    await click('#brand-btn'); await click('#menu-guide');
    assert(await visible('#onboard-scrim'), 'guide did not open');
    await click('#ob-skip');
    assert(!(await visible('#onboard-scrim')), 'guide did not close');
  });
  await test('brand menu: Settings opens and Done closes', async () => {
    await click('#brand-btn'); await click('#menu-settings');
    assert(await visible('#settings-scrim'), 'settings did not open');
    await click('#s-close'); await wait(200);
    assert(!(await visible('#settings-scrim')), 'settings did not close');
  });
  await test('Listen starts capture (screen share first, then capture toggle)', async () => {
    await click('#stop-btn');
    assert(await until(async () => (await calls('getDisplayMedia')).length === 1), 'no screen/audio request');
    assert(await until(async () => (await calls('captureToggle')).length === 1), 'capture not toggled');
  });
  await test('a double click on Listen toggles capture only once', async () => {
    await js(`window.__ui.handlers['capture:state']({ active: false });`);
    const before = (await calls('captureToggle')).length;
    const c = await js(`const b = $('#stop-btn').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };`);
    for (let i = 0; i < 2; i++) {
      win.webContents.sendInputEvent({ type: 'mouseDown', x: c.x, y: c.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: c.x, y: c.y, button: 'left', clickCount: 1 });
    }
    await until(async () => (await calls('captureToggle')).length > before);
    await wait(800);
    eq((await calls('captureToggle')).length - before, 1, 'toggles from a double click');
    await js(`window.__ui.handlers['capture:state']({ active: false });`);
  });
  await test('while listening: pause and resume reach main; stop toggles capture', async () => {
    await js(`window.__ui.handlers['capture:state']({ active: true, mode: 'local' });`);
    assert(await visible('#pause-btn'), 'pause button not shown while listening');
    await click('#pause-btn'); await click('#pause-btn');
    eq(await calls('capturePause'), [true, false], 'pause / resume');
    const n = (await calls('captureToggle')).length;
    await click('#stop-btn');
    assert(await until(async () => (await calls('captureToggle')).length === n + 1), 'stop did not toggle capture');
    await js(`window.__ui.handlers['capture:state']({ active: false });`);
  });
  await test('✕ and the menu item both quit', async () => {
    await click('#quit-btn');
    await click('#brand-btn'); await click('#menu-quit');
    assert((await calls('quit')).length === 2, 'quit not called twice');
  });

  // ── notetaker in the overlay (docs/notetaker-glass-2026-09-25.md) ──────
  await test('brand menu: Notes opens the notebook window', async () => {
    await click('#brand-btn'); await click('#menu-notes');
    eq(await calls('notesOpen'), [null], 'notesOpen');
  });
  await test('brand menu: Take notes starts a session from the click, shows the Notes pill, then pauses', async () => {
    const shares = (await calls('getDisplayMedia')).length;
    await click('#brand-btn'); await click('#menu-take-notes');
    assert(await until(async () => (await calls('notesSessionToggle')).length === 1), 'session not toggled');
    eq(await calls('notesSessionToggle'), [true], 'toggle on');
    assert((await calls('getDisplayMedia')).length > shares, 'meeting audio was not requested from the click');
    assert(await visible('#notes-pill'), 'Notes pill not shown while taking notes');
    eq(await js(`return $('#take-notes-state').textContent;`), 'On', 'menu state');
    await click('#brand-btn'); await click('#menu-take-notes');
    assert(await until(async () => (await calls('notesSessionToggle')).length === 2), 'second toggle');
    eq((await calls('notesSessionToggle'))[1], false, 'toggle off');
    assert(await js(`return $('#notes-pill').classList.contains('paused');`), 'pill should show paused');
    await click('#notes-pill');
    eq((await calls('notesOpen')).pop(), 'n1', 'pill opens the session note');
    await js(`window.__ui.handlers['notes:session-state']({ active: false, noteId: null, phase: 'idle', characters: 0 });`);
    assert(!(await visible('#notes-pill')), 'pill should hide when no session');
  });
  await test('a notes-only session keeps Listen idle; Listen joining later shows as listening', async () => {
    await js(`window.__ui.handlers['capture:state']({ active: true, coreActive: false, notesActive: true, mode: 'local' });`);
    assert(!(await js(`return $('#stop-btn').classList.contains('active');`)), 'Listen should stay idle for notes-only audio');
    assert(!(await visible('#pause-btn')), 'no pause button for notes-only audio');
    await js(`window.__ui.handlers['capture:owners']({ core: true, notetaker: true, active: true });`);
    assert(await js(`return $('#stop-btn').classList.contains('active');`), 'Listen should show listening once the copilot joins');
    await js(`window.__ui.handlers['capture:owners']({ core: false, notetaker: true, active: true });`);
    assert(!(await js(`return $('#stop-btn').classList.contains('active');`)), 'Listen idle again');
    await js(`window.__ui.handlers['capture:state']({ active: false, coreActive: false, notesActive: false });`);
  });
  await test('Transcript tab: Save to Notes saves the call so far and links to it', async () => {
    await click('#tab-transcript');
    await click('#save-to-notes-btn');
    eq((await calls('notesFromLive')).length, 1, 'notesFromLive');
    assert(/Saved/.test(await js(`return $('#ts-notes-status').textContent;`)), 'no confirmation');
    await click('#ts-notes-status button');
    eq((await calls('notesOpen')).pop(), 'saved-1', 'Open goes to the saved note');
    await click('#tab-chat');
  });

  // ── panel ───────────────────────────────────────────────────────────────
  await test('Chat | Transcript tabs switch the view', async () => {
    await click('#tab-transcript');
    assert(await visible('#transcript-pane') && !(await visible('#messages')), 'transcript tab');
    await click('#tab-chat');
    assert(await visible('#messages') && !(await visible('#transcript-pane')), 'chat tab');
  });
  await test('action buttons send their mode', async () => {
    for (const mode of ['say', 'assist', 'followup', 'recap']) {
      await click(`.act[data-mode=${mode}]`);
      await js(`window.__ui.handlers['llm:done']({});`); await wait(100);
    }
    eq((await calls('ask')).map((a) => a.mode), ['say', 'assist', 'followup', 'recap'], 'modes sent');
  });
  await test('Use Screen chip toggles and is sent with typed questions', async () => {
    await click('#screen-toggle');
    await js(`$('#input').value = 'what now?';`);
    await click('#send-btn'); await js(`window.__ui.handlers['llm:done']({});`);
    const last = (await calls('ask')).at(-1);
    eq([last.mode, last.useScreen], ['ask', false], 'typed ask without screen');
    await click('#screen-toggle');
  });
  await test('mode pill switches mode and back to General', async () => {
    await click('#mode-btn');
    assert(await visible('#mode-menu'), 'mode menu did not open');
    await click('#mode-menu [data-mode-id="sales-call"]');
    eq(await js(`return $('#mode-label').textContent;`), 'Sales call', 'label after pick');
    await click('#mode-btn'); await click('#mode-menu [data-mode-id="general"]');
    eq(await js(`return $('#mode-label').textContent;`), 'General', 'label after General');
  });
  await test('Smart and Settings (⋯) respond to real clicks', async () => {
    const before = await js(`return $('#smart-toggle').classList.contains('on');`);
    await click('#smart-toggle');
    assert(before !== (await js(`return $('#smart-toggle').classList.contains('on');`)), 'Smart did not toggle');
    await click('#more-btn');
    assert(await visible('#settings-scrim'), '⋯ did not open settings');
  });

  // ── prep tab ────────────────────────────────────────────────────────────
  await test('Prep: context and instructions save per mode, and switch with it', async () => {
    if (await visible('#settings-scrim')) { await click('#s-close'); await wait(200); }
    await click('#tab-prep');
    assert(await visible('#prep-pane'), 'prep pane not shown');
    eq(await js(`return $('#prep-mode-name').textContent;`), 'General', 'mode shown');
    await js(`const n = $('#prep-notes'); n.value = 'Agenda: renewal, 400 seats'; n.dispatchEvent(new Event('input')); const i = $('#prep-instructions'); i.value = 'Keep it short.'; i.dispatchEvent(new Event('input'));`);
    assert(await until(async () => (await calls('settingsSet')).some((p) => p && p.modeContext && p.modeContext.general && p.modeContext.general.notes === 'Agenda: renewal, 400 seats')), 'general context not saved');
    assert(await js(`return $('#prep-filled').classList.contains('show');`), 'the Prep tab does not show that context is set');
    await click('#mode-btn'); await click('#mode-menu [data-mode-id="sales-call"]');
    eq(await js(`return [$('#prep-mode-name').textContent, $('#prep-notes').value];`), ['Sales call', ''], 'sales starts empty');
    assert(/pricing/.test(await js(`return $('#prep-notes').placeholder;`)), 'Prep does not say what to paste for a sales call');
    await click('#mode-btn'); await click('#mode-menu [data-mode-id="general"]');
    eq(await js(`return $('#prep-notes').value;`), 'Agenda: renewal, 400 seats', 'general context back');
  });
  await test('Prep: no control in the pane sits in a drag region', async () => {
    eq((await js(DRAG_AUDIT)).bad, [], 'prep controls swallowed by a drag region');
  });
  await test('Prep: "Prepare me" asks for a brief and shows Chat', async () => {
    await click('#prep-run');
    assert(await until(async () => (await calls('ask')).some((a) => a.mode === 'prep')), 'no prep request');
    assert(await visible('#messages'), 'did not switch to Chat');
    await js(`window.__ui.handlers['llm:done']({});`);
    await click('#more-btn'); // the settings tests start from open Settings
  });

  // ── settings ────────────────────────────────────────────────────────────
  await test('every settings tab opens its pane', async () => {
    const tabs = await js(`return [...document.querySelectorAll('.s-tab')].filter(t => getComputedStyle(t).display !== 'none').map(t => t.dataset.tab);`);
    for (const t of tabs) {
      await click(`.s-tab[data-tab="${t}"]`);
      assert(await visible(`.s-tab-pane[data-pane="${t}"]`), `tab ${t}`);
    }
  });
  await test('no control in any settings pane is squeezed to nothing', async () => {
    const tabs = await js(`return [...document.querySelectorAll('.s-tab')].filter(t => getComputedStyle(t).display !== 'none').map(t => t.dataset.tab);`);
    const squeezed = [];
    for (const t of tabs) {
      await click(`.s-tab[data-tab="${t}"]`);
      squeezed.push(...await js(`return [...document.querySelectorAll('.s-tab-pane[data-pane="${t}"] button, .s-tab-pane[data-pane="${t}"] input:not([type=checkbox]):not([type=range]), .s-tab-pane[data-pane="${t}"] textarea, .s-tab-pane[data-pane="${t}"] select')]
        .filter(e => getComputedStyle(e).display !== 'none' && !e.closest('.hidden') && e.getBoundingClientRect().height < 20)
        .map(e => '${t}: ' + (e.id || e.className || e.tagName) + ' ' + Math.round(e.getBoundingClientRect().height) + 'px');`));
    }
    eq(squeezed, [], 'controls collapsed by flex layout');
  });
  await test('no clickable control sits in a drag region (settings open)', async () => {
    eq((await js(DRAG_AUDIT)).bad, [], 'controls swallowed by a drag region');
    await click('#s-close'); await wait(200);
  });
}

app.whenReady().then(async () => {
  win = new BrowserWindow({
    show: false, width: 700, height: 640, frame: false, transparent: true,
    webPreferences: { preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: false, sandbox: false },
  });
  const errors = [];
  win.webContents.on('console-message', (e) => { if (/Uncaught|TypeError|ReferenceError/.test(e.message || '')) errors.push(e.message); });
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  await wait(1500);
  await run();
  await test('the renderer logged no uncaught errors', async () => eq(errors, [], 'console errors'));

  // The permissions window is a drag region too; its buttons must stay clickable.
  await test('permissions window: every button is clickable, the card still drags', async () => {
    await win.loadFile(path.join(ROOT, 'renderer', 'permissions.html'));
    await wait(600);
    const r = await js(DRAG_AUDIT.replace("const grip = document.querySelector('.tb-grip');", "const grip = document.querySelector('.perm-title');"));
    eq(r.bad, [], 'permission-window controls swallowed by a drag region');
    assert(r.gripDraggable, 'the card must still move the window');
  });

  // ── the notebook window ─────────────────────────────────────────────────
  // Real notebook/session modules behind a stub bridge (stub-notebook-preload.js).
  win = new BrowserWindow({
    show: false, width: 1080, height: 760, transparent: true,
    webPreferences: { preload: path.join(__dirname, 'stub-notebook-preload.js'), contextIsolation: false, sandbox: false },
  });
  const nbErrors = [];
  win.webContents.on('console-message', (e) => { if (/Uncaught|TypeError|ReferenceError/.test(e.message || '')) nbErrors.push(e.message); });
  await win.loadFile(path.join(ROOT, 'renderer', 'notebook.html'));
  await wait(800);
  const nbCalls = (name) => js(`return window.__nb.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.args ?? null);`);
  const setField = (sel, value) => js(`const e = $(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true }));`);
  const notes = () => js(`return window.__nb.notebook.list('');`);

  await test('notebook: opens on the empty view with no notes', async () => {
    assert(await visible('#empty'), 'empty view not shown');
    assert(!(await visible('#editor')), 'editor shown without a note');
  });
  await test('notebook: no clickable control sits in a drag region', async () => {
    const r = await js(DRAG_AUDIT.replace("const grip = document.querySelector('.tb-grip');", "const grip = document.querySelector('.nb-side-bar');"));
    eq(r.bad, [], 'notebook controls swallowed by a drag region');
    assert(r.gripDraggable, 'the title bar area must still drag the window');
  });
  await test('notebook: New note, edit, Save persists it and lists it', async () => {
    await click('#new-btn');
    assert(await visible('#editor'), 'editor not shown');
    eq(await js(`return $('#mode-chip').textContent;`), 'Sales call', 'new note takes the current mode');
    await setField('#title', 'Pricing follow-up');
    await setField('#note-summary', 'They want a pilot.');
    await setField('#note-actionItems', '- Send the pilot terms\n\n');
    eq(await js(`return $('#save').textContent;`), 'Save changes', 'unsaved state');
    await click('#save');
    const list = await notes();
    eq(list.length, 1, 'notes saved'); eq(list[0].title, 'Pricing follow-up', 'title');
    const saved = await js(`return window.__nb.notebook.get(${JSON.stringify(list[0].id)});`);
    eq(saved.actionItems, ['Send the pilot terms'], 'bullets trimmed');
    eq(saved.mode, 'sales-call', 'mode stored');
    assert(await until(() => js(`return document.querySelectorAll('.note-row').length === 1;`)), 'row not listed');
  });
  await test('notebook: Take notes collects live turns into a read-only note; Finish makes it editable', async () => {
    await click('#session-toggle');
    assert(await until(() => js(`return $('#session').dataset.phase === 'recording';`)), 'session not recording');
    assert(await js(`return $('#title').disabled && !$('#live-banner').hidden;`), 'live note should be read-only');
    assert(await js(`return $('#save').disabled && $('#generate').disabled;`), 'save/draft disabled while live');
    await js(`window.__nb.session.append({ channel: 'them', text: 'Budget is approved for Q4.' }); window.__nb.session.append({ channel: 'you', text: 'Great, I will send terms.' });`);
    assert(await until(() => js(`return /Budget is approved/.test($('#note-transcript').value);`)), 'live transcript not shown');
    assert(/characters so far/.test(await js(`return $('#session-detail').textContent;`)), 'no live count');
    await click('#session-finish');
    assert(await until(() => js(`return $('#session').dataset.phase === 'idle' && !$('#title').disabled;`)), 'not editable after finish');
    eq(await js(`return window.__nb.audio;`), [true, false], 'audio acquired once and released');
    assert(/^Sales call · /.test(await js(`return $('#title').value;`)), 'session note titled with the mode');
    assert(/^\[\d\d:\d\d\] Them: Budget/.test(await js(`return $('#note-transcript').value;`)), 'turns are timestamped');
  });
  await test('notebook: Draft on finish drafted the notes, unsaved, for review', async () => {
    assert(await until(async () => (await nbCalls('notesGenerate')).length === 1), 'no draft on finish');
    eq(await js(`return $('#save').textContent;`), 'Save draft', 'draft is unsaved');
  });
  await test('notebook: Draft with AI fills the editor unsaved; Save keeps it', async () => {
    await click('#save');
    await click('#generate');
    assert(await until(async () => (await nbCalls('notesGenerate')).length === 2), 'generate not called');
    eq(await js(`return $('#note-summary').value;`), 'Start in October if legal signs by the 15th.', 'draft summary');
    eq(await js(`return $('#save').textContent;`), 'Save draft', 'draft is unsaved');
    await click('#save');
    const id = await js(`return window.__nb.notebook.list('')[0].id;`);
    eq((await js(`return window.__nb.notebook.get(${JSON.stringify(id)});`)).actionItems, ['Legal to sign · by the 15th'], 'draft saved');
  });
  await test('notebook: Key figures are found in the transcript on save, with the sentence', async () => {
    await js(`$('#transcript-card').open = true;`);
    await setField('#note-transcript', '[10:02] Them: We grew from 40k to $110k MRR since March.\n[10:03] You: Can we get 12,000 seats live by Q4?');
    await click('#save');
    assert(await visible('#figures-card'), 'figures card hidden');
    const rows = await js(`return [...document.querySelectorAll('#figures li')].map(li => li.textContent);`);
    assert(rows.some((r) => /\$110k/.test(r) && /MRR/.test(r)), 'money figure with its sentence: ' + JSON.stringify(rows));
    assert(rows.some((r) => /Q4/.test(r)), 'quarter figure');
  });
  await test('notebook: Draft email fills the email card; Copy and Copy as Markdown go through main', async () => {
    await js(`$('#email-card').scrollIntoView({ block: 'center' });`); await wait(150);
    await click('#email-draft');
    assert(await until(async () => (await nbCalls('notesEmail')).length === 1), 'email not drafted');
    assert(/Subject: Next steps/.test(await js(`return $('#note-email').value;`)), 'email not shown');
    await click('#email-copy');
    assert(await until(async () => (await nbCalls('notesCopy')).some((c) => c.what === 'email')), 'email not copied');
    const id = await js(`return window.__nb.notebook.list('')[0].id;`);
    assert(/Subject: Next steps/.test((await js(`return window.__nb.notebook.get(${JSON.stringify(id)});`)).email), 'email saved before copy');
    await click('#copy-md');
    assert(await until(async () => (await nbCalls('notesCopy')).some((c) => c.what === 'markdown')), 'markdown not copied');
  });
  await test('notebook: search and the Practice filter narrow the list', async () => {
    await setField('#search', 'pricing');
    assert(await until(() => js(`return document.querySelectorAll('.note-row').length === 1;`)), 'search did not filter');
    await setField('#search', '');
    await click('#filter-practice');
    assert(await until(() => js(`return document.querySelectorAll('.note-row').length === 0 && /practice/i.test($('#list').textContent);`)), 'practice filter');
    await click('#filter-all');
    assert(await until(() => js(`return document.querySelectorAll('.note-row').length === 2;`)), 'all filter');
  });
  await test('notebook: Save current call creates a note in the current mode', async () => {
    await click('#import-live');
    assert(await until(async () => (await notes()).length === 3), 'no note from the live call');
    eq(await js(`return $('#mode-chip').textContent;`), 'Sales call', 'mode chip');
    assert(/legal signs/.test(await js(`return $('#note-transcript').value;`)), 'live transcript not imported');
  });
  await test('notebook: Export sends the chosen format; Delete removes the note', async () => {
    await js(`$('#format').value = 'pdf';`);
    await click('#export');
    eq((await nbCalls('notesExport')).pop().format, 'pdf', 'export format');
    await click('#delete');
    assert(await until(async () => (await notes()).length === 2), 'not deleted');
    assert(await visible('#empty'), 'empty view after delete');
  });
  await test('notebook: Esc saves and hides the window', async () => {
    await click('.note-row');
    await setField('#note-followUp', 'Who signs for legal?');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    assert(await until(async () => (await nbCalls('notesHide')).length === 1), 'not hidden');
    const all = await js(`return window.__nb.notebook.list('').map(n => window.__nb.notebook.get(n.id));`);
    assert(all.some((n) => n.followUp.includes('Who signs for legal?')), 'Esc did not save first');
  });
  await test('notebook: logged no uncaught errors', async () => eq(nbErrors, [], 'console errors'));

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : '\n       ' + r.error}`);
    if (!r.ok) failed += 1;
  }
  console.log(`\n# ui tests ${results.length}, pass ${results.length - failed}, fail ${failed}`);
  if (process.env.HALYARD_UI_REPORT) fs.writeFileSync(process.env.HALYARD_UI_REPORT, JSON.stringify(results, null, 1));
  app.exit(failed ? 1 : 0);
});
