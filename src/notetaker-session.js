// Independent note-session state machine. Failures never escape into Halyard's
// transcript delivery or its AI stream. No model calls or platform uploads here.
// `mode()` names the call mode a new session is taken in ({ id, label }).
function createNotetakerSession({ notebook, capture, publish = () => {}, mode = () => ({ id: 'general', label: 'General' }), now = () => new Date() }) {
  let currentId = null, error = '', pending = '', recovered = false, recording = false;
  let queue = Promise.resolve();
  function recover() {
    if (recovered) return;
    const open = notebook.list().find(n => ['recording', 'paused'].includes(n.sessionState));
    if (open) {
      const note = notebook.get(open.id);
      notebook.save({ ...note, sessionState: 'paused' });
      currentId = note.id;
      error = 'Previous note session recovered and paused. Resume when ready.';
    }
    recovered = true;
  }
  function status() {
    recover();
    const note = currentId ? notebook.get(currentId) : null;
    return { active: recording, noteId: note?.id || null, modeLabel: note?.modeLabel || '', phase: currentId ? (recording ? 'recording' : 'paused') : 'idle', title: note?.title || '', characters: (note?.transcript.length || 0) + pending.length, error };
  }
  function notify() { try { publish(status()); } catch {} }
  function flush() {
    if (!pending || !currentId) return;
    const note = notebook.get(currentId);
    notebook.save({ ...note, transcript: note.transcript + pending }); pending = '';
  }
  function operation(fn) {
    queue = queue.catch(() => {}).then(async () => {
      recover();
      try { const result = await fn(); error = ''; notify(); return result; }
      catch (e) { error = e.message; notify(); throw e; }
    });
    return queue;
  }
  async function pause() {
    // Keep accepting final transcribed turns while the shared engine drains.
    await capture.set('notetaker', false);
    recording = false;
    flush();
    if (currentId) notebook.save({ ...notebook.get(currentId), sessionState: 'paused' });
  }
  return {
    status,
    owns: id => { recover(); return currentId === id; },
    setEnabled: enabled => operation(async () => {
      if (!enabled) { await pause(); return status(); }
      if (status().active) return status();
      flush();
      if (!currentId) {
        const m = mode() || {};
        currentId = notebook.save({ title: sessionTitle(m.label, now()), transcript: '', sessionState: 'paused', workflow: 'meeting', mode: m.id, modeLabel: m.label }).id;
      }
      await capture.set('notetaker', true);
      try { notebook.save({ ...notebook.get(currentId), sessionState: 'recording' }); recording = true; }
      catch (e) { await capture.set('notetaker', false); throw e; }
      return status();
    }),
    finish: () => operation(async () => {
      if (!currentId) throw new Error('Start a note session first.');
      await pause();
      const note = notebook.save({ ...notebook.get(currentId), sessionState: 'ready' });
      currentId = null;
      return note;
    }),
    append(turn) {
      try {
        if (!currentId || !status().active) return;
        // Clock time on each turn, so a note can be checked against the call.
        pending += `[${clock(turn.ts ? new Date(turn.ts) : now())}] ${turn.channel === 'you' ? 'You' : 'Them'}: ${turn.text}\n`;
        flush(); notify();
      } catch (e) {
        recording = false;
        error = 'Note capture paused: ' + e.message + ' Halyard is still available. Retry to save the pending text.';
        // Do not synchronously throw into core capture. Keep pending text in memory.
        capture.set('notetaker', false).catch(() => {});
        try { if (currentId) notebook.save({ ...notebook.get(currentId), sessionState: 'paused' }); } catch {}
        notify();
      }
    }
  };
}
function clock(date) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function sessionTitle(label, date) {
  const when = date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${label && label !== 'General' ? label : 'Call'} · ${when}`;
}

module.exports = { createNotetakerSession, sessionTitle };
