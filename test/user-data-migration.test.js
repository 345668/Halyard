const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { migrateLegacyUserData } = require('../src/user-data-migration');

/** A fresh <appData> containing whatever the old app left behind. */
function scratch(legacyFiles = {}) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-migration-'));
  const legacy = path.join(appData, 'cue');
  fs.mkdirSync(legacy, { recursive: true });
  for (const [name, contents] of Object.entries(legacyFiles)) {
    if (contents === null) {
      fs.mkdirSync(path.join(legacy, name), { recursive: true });
      fs.writeFileSync(path.join(legacy, name, 'base.en.bin'), 'model bytes');
    } else {
      fs.writeFileSync(path.join(legacy, name), contents);
    }
  }
  return { appData, legacy, userData: path.join(appData, 'Halyard') };
}

const quiet = () => {};

test('settings move across the rename, under the new filename', () => {
  const { userData } = scratch({ 'cue-data.json': '{"provider":"qwen"}' });
  const result = migrateLegacyUserData({ userDataPath: userData, log: quiet });

  assert.ok(result.migrated.includes('halyard-data.json'));
  assert.equal(fs.readFileSync(path.join(userData, 'halyard-data.json'), 'utf8'), '{"provider":"qwen"}');
});

test('downloaded speech models come too', () => {
  // These are the expensive thing to lose: hundreds of megabytes the user
  // waited on, in a directory they have no reason to know about.
  const { userData } = scratch({ 'whisper-models': null });
  migrateLegacyUserData({ userDataPath: userData, log: quiet });

  assert.ok(fs.existsSync(path.join(userData, 'whisper-models', 'base.en.bin')));
});

test('the keychain-bound files are reported rather than moved', () => {
  // safeStorage encrypts through a keychain item named after the app, so the
  // renamed app holds a different key. Moving this ciphertext would produce a
  // file nothing can open and an error blaming the user's keychain.
  const { legacy, userData } = scratch({ 'provider-keys.enc': 'ciphertext' });
  const result = migrateLegacyUserData({ userDataPath: userData, log: quiet });

  assert.deepEqual(result.stranded, ['your provider API keys']);
  assert.ok(!fs.existsSync(path.join(userData, 'provider-keys.enc')));
  assert.ok(fs.existsSync(path.join(legacy, 'provider-keys.enc')), 'nothing may be deleted');
});

test('a second run does not overwrite what the new app has since written', () => {
  const { legacy, userData } = scratch({ 'cue-data.json': '{"provider":"old"}' });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'halyard-data.json'), '{"provider":"current"}');
  fs.writeFileSync(path.join(legacy, 'cue-data.json'), '{"provider":"old"}');

  const result = migrateLegacyUserData({ userDataPath: userData, log: quiet });

  assert.deepEqual(result.migrated, []);
  assert.equal(fs.readFileSync(path.join(userData, 'halyard-data.json'), 'utf8'), '{"provider":"current"}');
});

test('a machine that never ran the old app is untouched', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-migration-'));
  const userData = path.join(appData, 'Halyard');

  const result = migrateLegacyUserData({ userDataPath: userData, log: quiet });

  assert.deepEqual(result, { migrated: [], stranded: [], legacyPath: null });
  assert.ok(!fs.existsSync(userData), 'must not create directories it had no reason to');
});

test('a failure to migrate never stops the app from starting', () => {
  const { legacy, userData } = scratch({ 'cue-data.json': '{}' });
  // Make the source unreadable in the way a rename would actually fail.
  fs.chmodSync(legacy, 0o500);
  try {
    assert.doesNotThrow(() => migrateLegacyUserData({ userDataPath: userData, log: quiet }));
  } finally {
    fs.chmodSync(legacy, 0o700);
  }
});
