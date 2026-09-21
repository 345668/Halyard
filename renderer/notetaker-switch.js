(() => {
  const api = window.cue, toggle = document.getElementById('notetaker-switch'), label = document.getElementById('notetaker-state');
  let active = false, busy = false;
  function render(status) {
    active = status.active;
    toggle.setAttribute('aria-checked', String(active));
    toggle.querySelector('span').textContent = active ? 'On' : 'Off';
    label.textContent = status.error || (active ? `Notes on · ${status.characters} characters captured` : status.noteId ? 'Notes paused · resume or finish in Open notes' : 'AI notetaker off · Halyard works independently');
  }
  toggle.onclick = async () => {
    if (busy) return;
    busy = true; toggle.disabled = true;
    if (!active) document.dispatchEvent(new Event('notetaker-audio-request'));
    try { render(await api.notesSessionToggle(!active)); }
    catch (e) { label.textContent = e.message.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''); }
    finally { busy = false; toggle.disabled = false; }
  };
  document.getElementById('notebook-btn').onclick = async () => {
    try { await api.notesOpen(); } catch { label.textContent = 'Could not open the notetaker. Try again.'; }
  };
  api.on('notes:session-state', render);
  api.notesSessionStatus().then(render).catch(() => { label.textContent = 'Unlock OS storage to use the notetaker. Halyard remains available.'; });
})();
