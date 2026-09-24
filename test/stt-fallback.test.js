const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

// Cloud -> local fallback. The direction is the whole design: audio may move
// toward the machine automatically, never away from it. These read main.js
// because the logic sits in the Electron main process, which cannot be
// required headlessly (it pulls in electron).

const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const fn = main.slice(main.indexOf('async function fallBackToLocal'), main.indexOf('function handleSttError'));

test('the fallback exists and runs one way only', () => {
  assert.ok(fn.length > 0, 'fallBackToLocal must exist');
  // Never the reverse: the app tells users "Audio was not sent to a cloud
  // fallback" when local fails, and that promise has to hold.
  assert.match(main, /Audio was not sent to a cloud fallback/);
  assert.doesNotMatch(main, /fallBackToCloud|fallBackToRemote/);
});

test('it refuses when local is not genuinely ready', () => {
  const ready = main.slice(main.indexOf('async function localFallbackModel'), main.indexOf('async function fallBackToLocal'));
  // A model that still has to be downloaded would stall a call that is already
  // failing, so readiness is checked before anything is announced.
  assert.match(ready, /runtime\.available/);
  assert.match(ready, /verifyInstalledModel/);
  assert.match(ready, /return null/);
  assert.ok(fn.indexOf('localFallbackModel') < fn.indexOf("send('status'"),
    'readiness must be settled before the switch is announced');
});

test('it does not flap, and does not fire when already local', () => {
  assert.match(fn, /if \(localFallbackEngaged \|\| localWhisperTranscriber \|\| !state\.capturing\) return false/);
  assert.match(fn, /sttProvider \|\| 'auto'\) === 'local'\) return false/);
});

test('the switch is announced, and says where the audio goes', () => {
  assert.match(fn, /Continuing on local Whisper/);
  assert.match(fn, /audio stays on this device/);
});

test('a failed fallback releases its latch rather than wedging the call', () => {
  const tail = fn.slice(fn.indexOf('} catch'));
  assert.match(tail, /localFallbackEngaged = false/);
});

test('the latch resets per call, not per process', () => {
  // There are two `state.capturing = false` sites; this one is the teardown,
  // identified by the stopFlushLoop that follows it.
  assert.match(main, /state\.capturing = false;[\s\S]{0,400}?localFallbackEngaged = false;[\s\S]{0,200}?stopFlushLoop\(\);/);
});

test('streaming still prefers the same-provider batch path before going local', () => {
  // A dropped WebSocket does not mean the HTTP path is gone, so the cheap
  // same-key retry stays first.
  const onError = main.slice(main.indexOf('onError: (err) => {'), main.indexOf('onStatusChange: (ch, status)'));
  assert.ok(onError.indexOf('batchFallbackAvailable') < onError.indexOf('fallBackToLocal'));
});

test('the user is only told transcription stopped if local did not take over', () => {
  assert.match(main, /fallBackToLocal\(err\.provider[^)]*\)\.then\(\(took\) => \{\s*if \(took\) return;/);
});
