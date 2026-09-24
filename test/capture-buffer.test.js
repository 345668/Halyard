const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createCaptureBuffer } = require('../src/capture-buffer');

// Test cipher only: production uses Electron safeStorage and rejects basic_text.
const key = crypto.randomBytes(32);
const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'keychain',
  encryptString: s => {
    const iv = crypto.randomBytes(16);
    const c = crypto.createCipheriv('aes-256-cbc', key, iv);
    return Buffer.concat([iv, c.update(s), c.final()]);
  },
  decryptString: b => {
    const c = crypto.createDecipheriv('aes-256-cbc', key, b.subarray(0, 16));
    return Buffer.concat([c.update(b.subarray(16)), c.final()]).toString();
  },
};

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-')), 'capture.enc');
let seq = 0;
const opts = extra => ({ file: extra.file, safeStorage, newId: () => `id-${++seq}`, flushMs: 0, ...extra });

test('an in-progress capture survives a restart', () => {
  const file = tmp();
  const a = createCaptureBuffer(opts({ file }));
  a.append('You: first line\n');
  a.append('Other participant: second line\n');
  a.flush();

  // Fresh instance, as after a crash or quit.
  const b = createCaptureBuffer(opts({ file }));
  assert.equal(b.snapshot().text, 'You: first line\nOther participant: second line\n');
});

test('the saved capture is not readable as plaintext', () => {
  const file = tmp();
  const buf = createCaptureBuffer(opts({ file }));
  buf.append('You: the acquisition price is confidential\n');
  buf.flush();
  assert.ok(!fs.readFileSync(file).toString('utf8').includes('acquisition price'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

// The regression that mattered: the old buffer set an overflow flag and then
// silently dropped every later line while transcription carried on.
test('content past the cap rolls into a new segment instead of being discarded', () => {
  const file = tmp();
  const buf = createCaptureBuffer(opts({ file, maxChars: 40 }));
  const before = buf.append('You: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'); // 35 chars
  assert.equal(before.rolled, false);
  const after = buf.append('You: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'); // would exceed 40
  assert.equal(after.rolled, true, 'should roll rather than drop');

  const snap = buf.snapshot();
  assert.equal(snap.pendingSegments, 1);
  assert.match(snap.segments[0].text, /aaaa/, 'the earlier part is kept as a segment');
  assert.match(snap.text, /bbbb/, 'the later part continues in the new segment');
  assert.notEqual(snap.segments[0].id, snap.id, 'each segment gets its own id');
});

test('no transcript content is lost across many rollovers', () => {
  const file = tmp();
  const buf = createCaptureBuffer(opts({ file, maxChars: 30 }));
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}\n`);
  for (const l of lines) buf.append(l);
  const snap = buf.snapshot();
  const everything = snap.segments.map(s => s.text).join('') + snap.text;
  assert.equal(everything, lines.join(''), 'every appended line must still be present');
});

// The second half of the finding: the id rotated only on clear, so a second
// conversation reused the first one's externalId.
test('finishing rotates the capture id so the next conversation cannot collide', () => {
  const file = tmp();
  const buf = createCaptureBuffer(opts({ file }));
  buf.append('You: first conversation\n');
  const firstId = buf.snapshot().id;

  const nextId = buf.finish();
  assert.notEqual(nextId, firstId);

  buf.append('You: second conversation\n');
  const snap = buf.snapshot();
  assert.equal(snap.id, nextId);
  assert.equal(snap.text, 'You: second conversation\n', 'the finished capture does not bleed into the next');
  assert.equal(snap.pendingSegments, 0);
});

test('finishing is durable — a restart does not resurrect the handed-off capture', () => {
  const file = tmp();
  const a = createCaptureBuffer(opts({ file }));
  a.append('You: queued already\n');
  a.finish();
  const b = createCaptureBuffer(opts({ file }));
  assert.equal(b.snapshot().text, '');
});

test('an unreadable capture file reports rather than pretending nothing was recorded', () => {
  const file = tmp();
  createCaptureBuffer(opts({ file })).append('You: something\n');
  createCaptureBuffer(opts({ file })).flush();
  fs.writeFileSync(file, Buffer.from('not a valid encrypted payload'));
  const snap = createCaptureBuffer(opts({ file })).snapshot();
  assert.match(snap.recoveryError ?? '', /could not be read/);
});

test('without a usable OS store nothing is written to disk', () => {
  const file = tmp();
  const buf = createCaptureBuffer(opts({ file, safeStorage: { ...safeStorage, getSelectedStorageBackend: () => 'basic_text' } }));
  buf.append('You: sensitive\n');
  buf.flush();
  assert.equal(fs.existsSync(file), false, 'never fall back to plaintext on disk');
  assert.equal(buf.snapshot().text, 'You: sensitive\n', 'but the session still works in memory');
});
