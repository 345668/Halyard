(() => {
  const api = window.cue;
  const $ = id => document.getElementById(id);
  const dialog = $('notebook');
  const fields = ['title', 'summary', 'keyPoints', 'decisions', 'actionItems', 'followUp', 'transcript'];
  const lists = new Set(['keyPoints', 'decisions', 'actionItems', 'followUp']);
  let selected = null, dirty = false, busy = false, quitting = false, closePending = false;
  let session = { active: false, noteId: null }, catalog = [];
  const standalone = document.body.classList.contains('notebook-page');
  const empty = () => ({ title: '', summary: '', transcript: '', keyPoints: [], decisions: [], actionItems: [], followUp: [], workflow: 'meeting', practiceId: catalog[0]?.id || '', practiceAttempt: '', practiceFeedback: '' });
  const message = value => { $('notes-status').textContent = value; };
  function fill(note) {
    selected = note;
    for (const field of fields) $('note-' + field).value = lists.has(field) ? note[field].join('\n') : note[field];
    $('note-workflow').value = note.workflow || 'meeting';
    $('practice-problem').value = note.practiceId || catalog[0]?.id || '';
    $('practice-attempt').value = note.practiceAttempt || '';
    $('practice-feedback').value = note.practiceFeedback || '';
    renderPractice();
    dirty = false;
    $('notes-delete').disabled = !note.id;
    $('notes-save').textContent = 'Save notes';
  }
  function draft() {
    const value = { ...selected };
    for (const field of fields) value[field] = lists.has(field) ? $('note-' + field).value.split('\n').map(v => v.trim()).filter(Boolean) : $('note-' + field).value;
    value.workflow = $('note-workflow').value;
    value.practiceId = value.workflow === 'technical-practice' ? $('practice-problem').value : '';
    value.practiceAttempt = value.workflow === 'technical-practice' ? $('practice-attempt').value : '';
    value.practiceFeedback = value.workflow === 'technical-practice' ? $('practice-feedback').value : '';
    return value;
  }
  async function save() {
    if (selected?.id === session.noteId) { if (dirty) throw new Error('Finish the active session before editing.'); return selected; }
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
      setControlState();
      if (closePending) { closePending = false; void run(close); }
    }
  }
  $('notebook-btn').onclick = () => {
    if (!dialog.open) dialog.showModal();
    if (api.setIgnoreMouse) api.setIgnoreMouse(false);
    run(async () => { if (!selected) fill(empty()); await refresh(); message(dirty ? 'Unsaved changes.' : 'Notes stay on this computer. Uploads are controlled separately in Anker sync.'); });
  };
  async function close() { await save(); if (standalone) await api.notesHide(quitting); else { dialog.close(); $('notebook-btn').focus(); } }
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
  function renderPractice() {
    const practice = $('note-workflow').value === 'technical-practice';
    $('practice-panel').hidden = !practice;
    const reference = catalog.find(p => p.id === $('practice-problem').value);
    $('practice-question').textContent = reference?.problem || 'Select a reference problem.';
    $('practice-citation').textContent = reference ? `${reference.citation} ${reference.url}` : '';
  }
  function setControlState() {
    const live = selected?.id && selected.id === session.noteId;
    if (live) $('notes-form').querySelectorAll('input, textarea, select, button').forEach(el => { el.disabled = true; });
    $('notes-delete').disabled = !selected?.id || live;
    $('session-finish').disabled = !session.noteId;
    $('session-open').disabled = !session.noteId;
    $('session-toggle').setAttribute('aria-checked', String(session.active));
    $('session-toggle').textContent = session.active ? 'Pause notes' : session.noteId ? 'Resume notes' : 'Start note session';
  }
  function renderSession(value) {
    session = value;
    $('session-state').textContent = value.error || (value.active ? `${value.characters} characters captured · ${value.characters ? 'Notes active' : 'Waiting for transcript; check audio permissions in Halyard'}` : value.noteId ? 'Session paused' : 'Notetaker off');
    if (!busy) {
      setControlState();
      if (selected?.id === value.noteId && !dirty) {
        const id = value.noteId;
        api.notesGet(id).then(note => { if (!busy && !dirty && selected?.id === id && session.noteId === id) { selected = note; $('note-transcript').value = note.transcript; } }).catch(() => {});
      }
    }
  }
  $('session-toggle').onclick = () => run(async () => { await save(); renderSession(await api.notesSessionToggle(!session.active)); await refresh(); });
  $('session-finish').onclick = () => run(async () => { await save(); const note = await api.notesSessionFinish(); renderSession(await api.notesSessionStatus()); fill(note); await refresh(); message('Session finished. Review the transcript, then generate an AI draft when ready.'); });
  $('session-open').onclick = () => run(async () => { await save(); fill(await api.notesGet(session.noteId)); await refresh(); message('Live session is read-only. Finish the session to edit or generate notes.'); });
  $('note-workflow').onchange = () => { renderPractice(); dirty = true; };
  $('practice-problem').onchange = () => {
    // Keep attempts tied to their original citation; create another entry to change a worked problem.
    if ($('practice-attempt').value.trim() || $('practice-feedback').value.trim()) {
      $('practice-problem').value = selected?.practiceId || catalog[0]?.id || '';
      message('Create a new practice entry to try another problem; your current attempt is preserved.'); return;
    }
    if (selected) selected.practiceId = $('practice-problem').value;
    dirty = true; renderPractice();
  };
  for (const mode of ['hint', 'review', 'walkthrough']) $('practice-' + mode).onclick = () => run(async () => {
    const note = await save();
    if (!note) throw new Error('Choose a practice problem first.');
    message('Preparing source-grounded practice feedback…');
    const result = await api.notesPractice({ id: note.id, revision: note.revision, mode });
    $('practice-feedback').value = result.feedback; dirty = true;
    message('Practice feedback ready. Review and save it; the source citation is included in exports.');
  });
  $('practice-source').onclick = () => run(() => api.notesOpenSource($('practice-problem').value));
  api.on('notes:session-state', renderSession);
  api.on('notes:close-request', value => { quitting = value?.quit === true; if (busy) { closePending = true; message('Finishing the current operation before saving and closing…'); } else run(close); });
  if (standalone) {
    let savedTheme = 'light'; try { savedTheme = localStorage.getItem('notebook-theme') || 'light'; } catch {}
    document.documentElement.dataset.theme = savedTheme;
    const theme = document.createElement('button'); theme.textContent = 'Switch theme'; theme.setAttribute('aria-label', 'Switch notetaker theme');
    theme.onclick = () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next; try { localStorage.setItem('notebook-theme', next); } catch {} };
    document.querySelector('.notes-head').insertBefore(theme, $('notes-close'));
    dialog.showModal();
    run(async () => {
      catalog = await api.notesCatalog();
      for (const p of catalog) { const option = document.createElement('option'); option.value = p.id; option.textContent = `${p.title} · ${p.topic}`; $('practice-problem').append(option); }
      renderSession(await api.notesSessionStatus()); fill(empty()); await refresh();
      message('Choose a meeting or technical-practice workflow. Halyard remains available in its own window.');
    });
  }
  window.addEventListener('beforeunload', e => { if (dirty || busy) { e.preventDefault(); e.returnValue = ''; } });
})();
