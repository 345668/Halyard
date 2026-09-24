// src/store.js — the settings file. Electron's app paths and safeStorage are
// replaced with a temp directory and a reversible fake, so these tests read and
// write a real halyard-data.json.

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-store-'));
const FILE = path.join(dir, 'halyard-data.json');
fs.writeFileSync(FILE, JSON.stringify({
  provider: 'qwen',
  models: { qwen: { fast: 'qwen-flash' } },          // partial: smart must come from defaults
  aiRules: 'x'.repeat(2500),                          // over the cap
  apiKeys: { openai: 'sk-legacy-plaintext' },          // legacy: must move to the encrypted store
}));

const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'keychain',
  encryptString: (s) => Buffer.from('enc:' + s),
  decryptString: (b) => b.toString().replace(/^enc:/, ''),
};
const originalLoad = Module._load;
Module._load = function stubbed(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => dir }, safeStorage };
  return originalLoad.call(this, request, parent, isMain);
};
const store = require('../src/store');
test.after(() => { Module._load = originalLoad; fs.rmSync(dir, { recursive: true, force: true }); });

const onDisk = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));

test('settings from this week have safe defaults', () => {
  const s = store.getSettings();
  assert.deepEqual(s.skills, { interview: false }, 'no skill: plain call intelligence, no personal documents');
  assert.equal(s.autoAnswer, true);
  assert.equal(s.glassDensity, 50);
  assert.equal(s.useScreen, true);
  assert.deepEqual(s.archivedFeatures, { interviewPrep: true });
});

test('a partial saved object is merged over the defaults, not replacing them', () => {
  const s = store.getSettings();
  assert.equal(s.provider, 'qwen');
  assert.deepEqual(s.models.qwen, { fast: 'qwen-flash', smart: 'qwen-plus' });
  assert.equal(s.models.openai.fast, 'gpt-4o-mini', 'other providers keep their defaults');
});

test('AI rules are capped at 2000 characters', () => {
  assert.equal(store.getSettings().aiRules.length, store.MAX_AI_RULES_CHARS);
});

test('legacy plaintext keys move to the encrypted store and are scrubbed from the JSON', () => {
  assert.equal(store.getSettings().apiKeys.openai, 'sk-legacy-plaintext');
  assert.equal(onDisk().apiKeys, undefined, 'no apiKeys block left in halyard-data.json');
  const enc = fs.readFileSync(path.join(dir, 'provider-keys.enc')).toString();
  assert.match(enc, /^enc:/);
});

test('setSettings persists nested changes and never writes keys in the clear', () => {
  store.setSettings({ skills: { interview: true }, glassDensity: 20, apiKeys: { qwen: 'sk-qwen' } });
  const s = store.getSettings();
  assert.equal(s.skills.interview, true);
  assert.equal(s.apiKeys.qwen, 'sk-qwen');
  assert.equal(s.apiKeys.openai, 'sk-legacy-plaintext', 'saving one key keeps the others');
  const disk = onDisk();
  assert.equal(disk.glassDensity, 20);
  assert.equal(disk.skills.interview, true);
  assert.equal(disk.apiKeys, undefined);
  assert.doesNotMatch(fs.readFileSync(FILE, 'utf8'), /sk-qwen|sk-legacy/);
});

test('a custom base URL is validated and trimmed on save', () => {
  store.setSettings({ baseUrl: '  http://127.0.0.1:18789/v1/  ' });
  assert.equal(store.getSettings().baseUrl, 'http://127.0.0.1:18789/v1');
  assert.throws(() => store.setSettings({ baseUrl: 'ftp://example.com' }), /HTTP or HTTPS/);
  assert.equal(store.getSettings().baseUrl, 'http://127.0.0.1:18789/v1', 'a rejected URL leaves the saved one alone');
});
