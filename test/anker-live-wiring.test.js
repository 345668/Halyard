// Halyard on Anker spans main.js, preload.js, llm.js, anker-sync.js and the renderer. A mismatch fails only at run time in a window the UI tests stub, so it is checked here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const main = read('main.js'), preload = read('preload.js'), html = read('renderer/index.html'), renderer = read('renderer/anker-sync.js');

test('every Anker live channel the overlay invokes has a handler in main.js', () => {
  const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('(anker:live-[a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(invoked.sort(), ['anker:live-assist', 'anker:live-state', 'anker:live-sync']);
  for (const c of invoked) assert.ok(main.includes(`'${c}':`), `${c} has no handler`);
  assert.ok(preload.includes("onAnkerLiveState") && main.includes("send('anker:live-state'"));
});
test('the copilot path feeds the live sync inside a try, ends it when listening stops, and the provider is registered at start-up', () => {
  assert.match(main, /try \{ ankerLive\?\.push\(turn\); \} catch/);
  assert.match(main, /void endLiveCall\(\);/);
  assert.match(main, /setAnkerProvider\(ankerLive\.provider\)/);
  assert.match(main, /action: mode,/);                                           // the provider learns which action asked
  assert.match(main, /ankerLive\?\.isActive\(\)\) void ankerLive\.putNotes/);
});
test('the settings page offers Anker AI and a live sync switch with its own consent text, off by default', () => {
  assert.match(html, /data-provider="anker">Anker AI/); assert.match(html, /id="anker-live-sync" type="checkbox"(?! checked)/);
  assert.match(html, /Off by default\. Only the words are sent/); assert.ok(renderer.includes("ankerLiveSync"));
});
test('connection details and the live-sync flag stay in the encrypted store and never reach the renderer', () => {
  const { createAnkerSync } = require('../src/anker-sync');
  const key = crypto.randomBytes(32);
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => { const iv = crypto.randomBytes(16); const c = crypto.createCipheriv('aes-256-cbc', key, iv); return Buffer.concat([iv, c.update(s), c.final()]); }, decryptString: (b) => { const c = crypto.createDecipheriv('aes-256-cbc', key, b.subarray(0, 16)); return Buffer.concat([c.update(b.subarray(16)), c.final()]).toString(); } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anker-live-')); const file = path.join(dir, 's.enc');
  try {
    const sync = createAnkerSync({ file, safeStorage });
    assert.equal(sync.connectionInfo(), null); assert.deepEqual(sync.flags(), { liveSync: false, liveAssist: false });
    assert.equal(sync.status().liveSync, false);
    const state = sync.setLiveSync(true); assert.equal(state.liveSync, true); assert.equal(sync.flags().liveSync, true);
    assert.ok(!JSON.stringify(sync.status()).includes('anker_call_'));
    assert.equal(createAnkerSync({ file, safeStorage }).flags().liveSync, true);   // survives a restart
    assert.equal(sync.setLiveSync(false).liveSync, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
