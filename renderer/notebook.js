(() => {
  const api = window.cue;
  const $ = id => document.getElementById(id);
  const dialog = $('notebook');
  const fields = ['title', 'summary', 'keyPoints', 'decisions', 'actionItems', 'followUp', 'transcript'];
  const lists = new Set(['keyPoints', 'decisions', 'actionItems', 'followUp']);
  let selected = null, dirty = false, busy = false;
  const empty = () => ({ title: '', summary: '', transcript: '', keyPoints: [], decisions: [], actionItems: [], followUp: [] });
  const message = value => { $('notes-status').textContent = value; };
  function fill(note) {
    selected = note;
    for (const field of fields) $('note-' + field).value = lists.has(field) ? note[field].join('\n') : note[field];
    dirty = false;
    $('notes-delete').disabled = !note.id;
    $('notes-save').textContent = 'Save notes';
  }
  function draft() {
    const value = { ...selected };
    for (const field of fields) value[field] = lists.has(field) ? $('note-' + field).value.split('\n').map(v => v.trim()).filter(Boolean) : $('note-' + field).value;
    return value;
  }
  async function save() {
    if (!dirty && selected?.id) return selected;
    if (!dirty && !selected?.id) return null;
    const saved = await api.notesSave(draft());
    fill(saved);
    await refresh();
    message('Saved on this computer · encrypted.');
    return saved;
  }
  async function refresh() {
    const notes = await api.notesList($('notes-search').value);
    $('notes-list').replaceChildren();
    if (!notes.length) {
      const p = document.createElement('p');
      p.className = 'notes-empty'; p.textContent = $('notes-search').value ? 'No matching meetings.' : 'Your saved meetings will appear here.';
      $('notes-list').append(p);
    }
    for (const note of notes) {
      const button = document.createElement('button');
      button.className = 'note-row'; button.setAttribute('aria-current', String(selected?.id === note.id));
      const title = document.createElement('strong'); title.textContent = note.title;
      const date = document.createElement('span'); date.textContent = new Date(note.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      button.append(title, date);
      button.onclick = () => run(async () => { await save(); fill(await api.notesGet(note.id)); await refresh(); message('Saved on this computer · encrypted.'); });
      $('notes-list').append(button);
    }
  }
  async function run(fn) {
    if (busy) return;
    busy = true; dialog.setAttribute('aria-busy', 'true');
    const controls = [...dialog.querySelectorAll('button, input, textarea, select')];
    controls.forEach(el => { el.disabled = true; });
    try { await fn(); }
    catch (e) { message((e.message || 'Could not complete this action. Try again.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')); }
    finally {
      busy = false; dialog.removeAttribute('aria-busy');
      dialog.querySelectorAll('button, input, textarea, select').forEach(el => { el.disabled = false; });
      $('notes-delete').disabled = !selected?.id;
    }
  }
  $('notebook-btn').onclick = () => {
    dialog.showModal(); window.cue.setIgnoreMouse(false);
    run(async () => { if (!selected) fill(empty()); await refresh(); message(dirty ? 'Unsaved changes.' : 'Notes stay on this computer. Uploads are controlled separately in Anker sync.'); });
  };
  async function close() { await save(); dialog.close(); $('notebook-btn').focus(); }
  $('notes-close').onclick = () => run(close);
  dialog.addEventListener('cancel', e => { e.preventDefault(); if (!busy) run(close); });
  $('notes-new').onclick = () => run(async () => { await save(); fill(empty()); await refresh(); message('Paste a transcript or write notes. Save when ready.'); });
  $('notes-capture').onclick = () => run(async () => {
    await save();
    const capture = await api.notesCapture();
    fill({ ...empty(), title: 'Meeting · ' + new Date().toLocaleDateString(), transcript: capture.transcript });
    dirty = true;
    await save();
    message('Capture copied to your notebook. The original remains available in Anker sync.');
  });
  $('notes-form').addEventListener('input', () => { dirty = true; $('notes-save').textContent = 'Save changes'; message('Unsaved changes.'); });
  $('notes-form').onsubmit = e => { e.preventDefault(); run(save); };
  $('notes-generate').onclick = () => run(async () => {
    const note = await save();
    if (!note?.transcript?.trim()) throw new Error('Add or capture a transcript first.');
    message('Generating notes with your configured AI provider…');
    const result = await api.notesGenerate({ id: note.id, revision: note.revision });
    fill({ ...note, ...result }); dirty = true;
    $('notes-save').textContent = 'Save reviewed notes';
    message('AI draft ready. Review decisions, figures and action owners, then save.');
  });
  $('notes-export').onclick = () => run(async () => {
    const note = await save();
    if (!note) throw new Error('Add some notes before exporting.');
    const result = await api.notesExport({ id: note.id, revision: note.revision, format: $('notes-format').value });
    message(result.cancelled ? 'Export cancelled.' : 'Notes and transcript exported.');
  });
  $('notes-delete').onclick = () => run(async () => {
    const result = await api.notesDelete({ id: selected.id, revision: selected.revision });
    if (result.removed) { fill(empty()); await refresh(); message('Local notes deleted.'); }
  });
  let searchTimer;
  $('notes-search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => run(refresh), 250); };
  window.addEventListener('beforeunload', e => { if (dirty || busy) { e.preventDefault(); e.returnValue = ''; } });
})();
