// Durable, segmented buffer for the in-progress capture.
//
// Three problems this replaces, all of them silent:
//
//  1. The live transcript lived only in a module-level string. Queued captures
//     were encrypted and survived restart, but the conversation you were
//     actually having did not — a crash, a quit or a power loss discarded it.
//
//  2. Past MAX_TRANSCRIPT the old buffer set an overflow flag and then dropped
//     every subsequent line on the floor, while transcription carried on
//     looking healthy. The upload was refused afterwards, so a long call was
//     lost at the point it was least recoverable. Content now rolls into a new
//     segment instead: nothing is discarded, and long conversations upload as
//     consecutive parts.
//
//  3. The capture id rotated only when history was cleared, so a second
//     conversation reused the first one's externalId and collided with it
//     server-side. finish() rotates it at the real boundary.
//
// Persistence mirrors src/anker-sync.js and src/provider-keys.js: Electron
// safeStorage, atomic 0600 write, and no plaintext fallback. Writes are
// throttled because a transcript line can arrive every couple of seconds and
// encrypt+fsync on each one would be wasteful; flush() forces a write at the
// points that matter.
const fs = require('node:fs');
const crypto = require('node:crypto');

function createCaptureBuffer({
  file,
  safeStorage,
  maxChars = 60000,
  flushMs = 2000,
  now = Date.now,
  newId = () => crypto.randomUUID(),
}) {
  let state = null;
  let lastWrite = 0;
  let dirty = false;

  function secure() {
    try {
      return !!safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
    } catch { return false; }
  }

  function blank() {
    return { id: newId(), text: '', segments: [], updatedAt: now() };
  }

  function load() {
    if (state) return state;
    if (!fs.existsSync(file) || !secure()) return (state = blank());
    try {
      const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      if (typeof parsed?.text !== 'string' || !Array.isArray(parsed?.segments)) throw new Error('shape');
      return (state = parsed);
    } catch {
      // A capture we cannot read must not masquerade as "nothing was in
      // progress" — that silently discards the very thing this file exists to
      // protect. Start clean but say so.
      state = blank();
      state.recoveryError = 'A saved capture could not be read and was not recovered.';
      return state;
    }
  }

  function persist(force = false) {
    if (!dirty && !force) return;
    if (!secure()) return; // cannot protect it; keep it in memory only
    if (!force && now() - lastWrite < flushMs) return;
    const temp = `${file}.tmp`;
    const fd = fs.openSync(temp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, safeStorage.encryptString(JSON.stringify(state)));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    lastWrite = now();
    dirty = false;
  }

  return {
    /** True when the OS store can actually protect the file. */
    secure,

    /** Current capture plus any completed segments waiting to be queued. */
    snapshot() {
      const s = load();
      return {
        id: s.id,
        text: s.text,
        segments: s.segments.map(x => ({ id: x.id, text: x.text })),
        characters: s.text.length,
        pendingSegments: s.segments.length,
        recoveryError: s.recoveryError ?? null,
      };
    },

    /**
     * Append one transcript line. Never drops content: when the line would
     * exceed maxChars the current text is sealed as a segment and a fresh one
     * begins. Returns whether a rollover happened so the UI can say so.
     */
    append(line) {
      const s = load();
      let rolled = false;
      if (s.text.length + line.length > maxChars) {
        if (s.text) s.segments.push({ id: s.id, text: s.text });
        s.id = newId();
        s.text = '';
        rolled = true;
      }
      s.text += line;
      s.updatedAt = now();
      dirty = true;
      persist(rolled); // a rollover is a boundary worth writing immediately
      return { rolled, characters: s.text.length, pendingSegments: s.segments.length };
    },

    /** Force a write — call before quitting or when capture stops. */
    flush() { load(); persist(true); },

    /**
     * Mark everything up to here as handed off. Clears text and segments and
     * rotates the id, so the NEXT conversation cannot reuse this externalId.
     */
    finish() {
      state = blank();
      dirty = true;
      persist(true);
      return state.id;
    },

    /** Discard without queueing (the old transcript:clear). */
    clear() { return this.finish(); },
  };
}

module.exports = { createCaptureBuffer };
