// Halyard Notes — the notebook window (docs/notetaker-glass-2026-09-25.md).
//
// Everything durable happens in main through window.halyard (notebook-preload.js):
// this page holds only the note being edited. Rules carried over from the first
// notetaker (PR #2), because each one fixed a way to lose work:
//   - switching notes, closing and quitting save first; a failed save keeps
//     the editor open with its content;
//   - the live session's note is read-only until the session finishes;
//   - an AI draft is only a draft: it lands in the editor unsaved, for review.
(() => {
  const api = window.halyard;
  const icon = (name, opts) => window.ICONS.icon(name, opts);
  const $ = (id) => document.getElementById(id);
  if (api.platform === 'darwin') document.documentElement.classList.add('vibrant');

  const TEXT_FIELDS = ['summary', 'transcript', 'email'];
  const LIST_FIELDS = ['keyPoints', 'decisions', 'actionItems', 'followUp'];

  let selected = null;   // the note in the editor, or null for the empty view
  let dirty = false;
  let busy = false;
  let quitting = false;
  let closePending = false;
  let filter = 'all';
  let session = { active: false, noteId: null, phase: 'idle', characters: 0 };
  let catalog = [];
  let mode = { id: 'general', label: 'General' };

  $('new-btn').querySelector('.ic').innerHTML = icon('plus', { size: 17 });
  document.querySelector('.nb-search .ic').innerHTML = icon('search', { size: 14 });
  document.querySelector('.nb-mark').innerHTML = icon('notebook-pen', { size: 15 });
  document.querySelector('.nb-empty-mark').innerHTML = icon('notebook-pen', { size: 26 });
  $('generate').querySelector('.ic').innerHTML = icon('sparkles', { size: 14 });
  $('import-live').querySelector('.ic').innerHTML = icon('file-down', { size: 14 });
  $('email-draft').querySelector('.ic').innerHTML = icon('sparkles', { size: 12 });

  // Draft on finish: a per-window preference, so plain browser storage.
  try { $('auto-draft').checked = localStorage.getItem('halyard.notes.autoDraft') !== 'off'; } catch (_) { /* default on */ }
  $('auto-draft').addEventListener('change', () => { try { localStorage.setItem('halyard.notes.autoDraft', $('auto-draft').checked ? 'on' : 'off'); } catch (_) { /* not remembered */ } });

  // ------------------------------------------------------------ messages
  function message(text, kind) {
    $('status').textContent = text || '';
    if (kind === 'error') $('status').dataset.kind = 'error'; else delete $('status').dataset.kind;
  }
  const cleanError = (e) => String((e && e.message) || 'That did not work. Try again.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');

  // ------------------------------------------------------------ editor
  const blank = (workflow = 'meeting') => ({
    title: '', summary: '', transcript: '', email: '', figures: [], keyPoints: [], decisions: [], actionItems: [], followUp: [],
    workflow, mode: mode.id, modeLabel: mode.label,
    practiceId: workflow === 'technical-practice' ? (catalog[0] && catalog[0].id) || '' : '', practiceAttempt: '', practiceFeedback: '',
  });
  const isLive = () => !!(selected && selected.id && selected.id === session.noteId);

  function fill(note) {
    selected = note;
    $('empty').hidden = !!note;
    $('editor').hidden = !note;
    if (note) {
      $('title').value = note.title || '';
      for (const f of TEXT_FIELDS) $('note-' + f).value = note[f] || '';
      for (const f of LIST_FIELDS) $('note-' + f).value = (note[f] || []).join('\n');
      $('workflow').value = note.workflow || 'meeting';
      $('mode-chip').textContent = note.modeLabel || 'General';
      $('practice-problem').value = note.practiceId || (catalog[0] && catalog[0].id) || '';
      $('practice-attempt').value = note.practiceAttempt || '';
      $('practice-feedback').value = note.practiceFeedback || '';
      $('updated').textContent = note.updatedAt ? 'Edited ' + new Date(note.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Not saved yet';
      renderPractice();
      renderTranscriptCount();
      renderFigures(note.figures || []);
    }
    dirty = false;
    renderControls();
  }

  function draft() {
    const value = { ...selected, title: $('title').value, workflow: $('workflow').value };
    for (const f of TEXT_FIELDS) value[f] = $('note-' + f).value;
    for (const f of LIST_FIELDS) value[f] = $('note-' + f).value.split('\n').map((v) => v.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
    const practice = value.workflow === 'technical-practice';
    value.practiceId = practice ? $('practice-problem').value : '';
    value.practiceAttempt = practice ? $('practice-attempt').value : '';
    value.practiceFeedback = practice ? $('practice-feedback').value : '';
    return value;
  }

  function markDirty() {
    if (!selected || isLive()) return;
    dirty = true;
    $('save').textContent = 'Save changes';
    message('Unsaved changes.');
  }

  function renderControls() {
    const has = !!selected;
    const live = isLive();
    for (const el of $('editor').querySelectorAll('input, textarea, select, button')) el.disabled = live;
    $('live-banner').hidden = !live;
    $('save').disabled = !has || live;
    $('generate').disabled = !has || live || $('workflow').value === 'technical-practice';
    $('export').disabled = !has || live || !selected.id;
    $('delete').disabled = !has || live || !selected.id;
    $('format').disabled = !has || live;
    $('copy-md').disabled = !has || live || !selected.id;
    $('email-draft').disabled = !has || live;
    $('email-copy').disabled = !has || live || !$('note-email').value.trim();
    if (!dirty) $('save').textContent = 'Save';
    $('session-finish').disabled = !session.noteId;
  }

  function renderFigures(figures) {
    const list = $('figures');
    list.replaceChildren();
    for (const f of figures) {
      const li = document.createElement('li');
      const value = document.createElement('span');
      value.className = 'value';
      value.textContent = f.value;
      const context = document.createElement('span');
      if (f.who) { const who = document.createElement('span'); who.className = 'who'; who.textContent = f.who; context.append(who); }
      context.append(document.createTextNode(f.context));
      li.append(value, context);
      list.append(li);
    }
    $('figures-card').hidden = !figures.length || $('workflow').value === 'technical-practice';
  }

  function renderTranscriptCount() {
    const text = $('note-transcript').value;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    $('transcript-count').textContent = words ? `${words.toLocaleString()} words` : 'Empty';
  }

  function renderPractice() {
    const practice = $('workflow').value === 'technical-practice';
    $('practice').hidden = !practice;
    $('mode-chip').hidden = practice;
    const reference = catalog.find((p) => p.id === $('practice-problem').value);
    $('practice-question').textContent = reference ? reference.problem : 'Choose a problem.';
    $('practice-citation').textContent = reference ? reference.citation : '';
  }

  // ------------------------------------------------------------ persistence
  async function save() {
    if (!selected) return null;
    if (isLive()) { if (dirty) throw new Error('Finish the live session before editing.'); return selected; }
    if (!dirty) return selected.id ? selected : null;
    const saved = await api.notesSave(draft());
    fill(saved);
    await refresh();
    message('Saved on this Mac, encrypted.');
    return saved;
  }

  async function refresh() {
    const notes = (await api.notesList($('search').value)).filter((n) => filter === 'all' || (n.workflow || 'meeting') === filter);
    const list = $('list');
    list.replaceChildren();
    if (!notes.length) {
      const p = document.createElement('p');
      p.className = 'nb-list-empty';
      p.textContent = $('search').value ? 'No matching notes.' : filter === 'technical-practice' ? 'No practice yet.' : 'Your notes will appear here.';
      list.append(p);
      return;
    }
    for (const note of notes) {
      const row = document.createElement('button');
      row.className = 'note-row';
      row.setAttribute('role', 'listitem');
      row.dataset.id = note.id;
      row.setAttribute('aria-current', String(!!selected && selected.id === note.id));
      const title = document.createElement('strong');
      title.textContent = note.title;
      const when = document.createElement('span');
      when.className = 'when';
      when.textContent = new Date(note.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
      const tag = document.createElement('span');
      tag.className = 'tag';
      if (note.id === session.noteId) {
        const dot = document.createElement('span');
        dot.className = 'live' + (session.phase === 'recording' ? '' : ' paused');
        tag.append(dot);
      }
      tag.append(document.createTextNode(note.workflow === 'technical-practice' ? 'Practice' : note.modeLabel || 'General'));
      row.append(title, when, tag);
      row.addEventListener('click', () => run(() => open(note.id)));
      list.append(row);
    }
  }

  async function open(id) {
    await save();
    fill(await api.notesGet(id));
    await refresh();
    message(isLive() ? 'Live session. Read-only until you finish.' : '');
  }

  async function startNew(workflow) {
    await save();
    fill(blank(workflow));
    await refresh();
    $('title').focus();
    message(workflow === 'technical-practice' ? 'Pick a problem and work through it.' : 'Write notes or paste a transcript. Save when ready.');
  }

  // One operation at a time. A close requested mid-operation runs after it.
  async function run(fn) {
    if (busy) return;
    busy = true;
    document.body.setAttribute('aria-busy', 'true');
    try { await fn(); }
    catch (e) { message(cleanError(e), 'error'); }
    finally {
      busy = false;
      document.body.removeAttribute('aria-busy');
      renderControls();
      if (closePending) { closePending = false; run(close); }
    }
  }

  async function close() {
    await save();
    await api.notesHide(quitting);
  }

  // ------------------------------------------------------------ session
  function renderSession(value) {
    session = value || session;
    const phase = session.phase || 'idle';
    const el = $('session');
    el.dataset.phase = phase;
    if (session.error) el.dataset.error = ''; else delete el.dataset.error;
    const n = session.characters || 0;
    $('session-label').textContent = phase === 'recording' ? `Taking notes${session.modeLabel ? ' · ' + session.modeLabel : ''}` : phase === 'paused' ? 'Notes paused' : 'Notetaker off';
    $('session-detail').textContent = session.error
      || (phase === 'recording' ? (n ? `${n.toLocaleString()} characters so far` : 'Waiting for speech. Check that Halyard can hear the call.')
        : phase === 'paused' ? 'Resume to keep collecting, or finish to edit and draft.'
          : "Collects the call's transcript into a note. Halyard keeps working either way.");
    const toggle = $('session-toggle');
    toggle.setAttribute('aria-checked', String(phase === 'recording'));
    toggle.textContent = phase === 'recording' ? 'Pause' : phase === 'paused' ? 'Resume' : 'Take notes';
    $('empty-take').textContent = toggle.textContent;
    if (!busy) renderControls();
  }

  // Keep the live note's transcript current while it is on screen. Runs as a
  // queued operation, so it cannot race a save or a note switch.
  async function refreshLive() {
    if (!isLive() || dirty) return;
    const note = await api.notesGet(session.noteId);
    if (selected && selected.id === note.id && !dirty) {
      selected = note;
      $('note-transcript').value = note.transcript;
      renderTranscriptCount();
    }
  }

  async function toggleSession() {
    await save();
    const turningOn = !session.active;
    renderSession(await api.notesSessionToggle(turningOn));
    if (turningOn && session.noteId && (!selected || selected.id !== session.noteId)) fill(await api.notesGet(session.noteId));
    await refresh();
    if (turningOn) message('Taking notes. Meeting audio comes through Halyard; if it asks, click Reconnect there.');
  }

  // ------------------------------------------------------------ wiring
  $('new-btn').addEventListener('click', () => run(() => startNew('meeting')));
  $('empty-new').addEventListener('click', () => run(() => startNew('meeting')));
  $('empty-take').addEventListener('click', () => run(toggleSession));
  $('session-toggle').addEventListener('click', () => run(toggleSession));
  $('session-finish').addEventListener('click', () => run(async () => {
    await save();
    const note = await api.notesSessionFinish();
    renderSession(await api.notesSessionStatus());
    fill(note);
    await refresh();
    if ($('auto-draft').checked && note.transcript.trim()) await draftNotes();
    else message('Finished. Review the transcript, then draft notes with AI or write your own.');
  }));
  $('import-live').addEventListener('click', () => run(async () => {
    await save();
    const saved = await api.notesFromLive();
    fill(await api.notesGet(saved.id));
    await refresh();
    message(`Saved the current call (${saved.characters.toLocaleString()} characters). Listening continues.`);
  }));
  $('save').addEventListener('click', () => run(save));
  $('editor').addEventListener('submit', (e) => { e.preventDefault(); run(save); });
  $('editor').addEventListener('input', (e) => {
    if (e.target.id === 'note-transcript') renderTranscriptCount();
    markDirty();
    if (e.target.id === 'note-email') $('email-copy').disabled = !e.target.value.trim();
  });

  async function draftNotes() {
    const note = await save();
    if (!note || !note.transcript || !note.transcript.trim()) throw new Error('Add a transcript first: take notes during a call, save the current call, or paste one.');
    message(`Drafting ${note.modeLabel && note.modeLabel !== 'General' ? note.modeLabel.toLowerCase() + ' ' : ''}notes with your AI provider…`);
    const result = await api.notesGenerate({ id: note.id, revision: note.revision });
    fill({ ...note, ...result });
    dirty = true;
    $('save').textContent = 'Save draft';
    message('Draft ready. Check decisions, figures and owners against the transcript, then save.');
  }
  $('generate').addEventListener('click', () => run(draftNotes));
  api.on('notes:progress', ({ part, parts }) => {
    if (parts > 1) message(part < parts ? `Long call: drafting part ${part} of ${parts - 1}…` : 'Long call: writing the overall summary…');
  });

  $('email-draft').addEventListener('click', () => run(async () => {
    if ($('note-email').value.trim() && !window.confirm('Replace the email draft?')) return;
    const note = await save();
    if (!note) throw new Error('Write or draft the notes first.');
    message('Drafting the follow-up email…');
    const result = await api.notesEmail({ id: note.id, revision: note.revision });
    $('note-email').value = result.email;
    markDirty();
    $('save').textContent = 'Save draft';
    message('Email drafted from your notes. It is never sent: check it, save, then Copy.');
  }));
  $('email-copy').addEventListener('click', () => run(async () => {
    const note = await save();
    await api.notesCopy({ id: note.id, revision: note.revision, what: 'email' });
    message('Email copied. Paste it into your mail app.');
  }));
  $('copy-md').addEventListener('click', () => run(async () => {
    const note = await save();
    if (!note) throw new Error('Write something before copying.');
    await api.notesCopy({ id: note.id, revision: note.revision, what: 'markdown' });
    message('Copied as Markdown, with the transcript.');
  }));

  $('export').addEventListener('click', () => run(async () => {
    const note = await save();
    if (!note) throw new Error('Write something before exporting.');
    const result = await api.notesExport({ id: note.id, revision: note.revision, format: $('format').value });
    message(result.cancelled ? 'Export cancelled.' : 'Exported with the transcript.');
  }));

  $('delete').addEventListener('click', () => run(async () => {
    const result = await api.notesDelete({ id: selected.id, revision: selected.revision });
    if (result.removed) { fill(null); await refresh(); message('Deleted from this Mac.'); }
  }));

  let searchTimer;
  $('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => run(refresh), 200); });
  for (const tab of document.querySelectorAll('.nb-filters button')) {
    tab.addEventListener('click', () => {
      filter = tab.dataset.filter;
      for (const t of document.querySelectorAll('.nb-filters button')) t.setAttribute('aria-selected', String(t === tab));
      run(refresh);
    });
  }

  $('workflow').addEventListener('change', () => {
    if ($('workflow').value === 'technical-practice' && !$('practice-problem').value && catalog[0]) $('practice-problem').value = catalog[0].id;
    renderPractice();
    renderControls();
  });
  $('practice-problem').addEventListener('change', () => {
    // An attempt stays tied to the problem it answers; another problem is another note.
    if ($('practice-attempt').value.trim() || $('practice-feedback').value.trim()) {
      $('practice-problem').value = (selected && selected.practiceId) || (catalog[0] && catalog[0].id) || '';
      message('Start a new practice note to try another problem; this attempt stays with its problem.');
      return;
    }
    renderPractice();
  });
  for (const kind of ['hint', 'review', 'walkthrough']) {
    $('practice-' + kind).addEventListener('click', () => run(async () => {
      const note = await save();
      if (!note) throw new Error('Choose a problem first.');
      message('Asking for feedback on this problem…');
      const result = await api.notesPractice({ id: note.id, revision: note.revision, mode: kind });
      $('practice-feedback').value = result.feedback;
      markDirty();
      message('Feedback ready. Review it and save; the citation goes with every export.');
    }));
  }
  $('practice-source').addEventListener('click', () => run(() => api.notesOpenSource($('practice-problem').value)));

  document.addEventListener('keydown', (e) => {
    const mod = api.platform === 'darwin' ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); run(save); }
    else if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); run(() => startNew('meeting')); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('search').focus(); $('search').select(); }
    else if (e.key === 'Escape') {
      if (document.activeElement === $('search') && $('search').value) { $('search').value = ''; run(refresh); return; }
      e.preventDefault();
      run(close);
    }
  });

  // Session updates arrive with every transcribed turn. One follow-up at a
  // time: if an operation is running, the next update catches up.
  api.on('notes:session-state', (value) => {
    renderSession(value);
    if (!busy) run(async () => { await refreshLive(); await refresh(); });
  });
  api.on('notes:select', (id) => run(() => open(id)));
  api.on('notes:close-request', (value) => {
    quitting = !!(value && value.quit);
    if (busy) { closePending = true; message('Finishing, then saving and closing…'); }
    else run(close);
  });
  window.addEventListener('beforeunload', (e) => { if (dirty || busy) { e.preventDefault(); e.returnValue = ''; } });

  // ------------------------------------------------------------ start
  run(async () => {
    [catalog, mode] = await Promise.all([api.notesCatalog(), api.notesMode()]);
    for (const p of catalog) {
      const option = document.createElement('option');
      option.value = p.id;
      option.textContent = `${p.title} · ${p.topic}`;
      $('practice-problem').append(option);
    }
    renderSession(await api.notesSessionStatus());
    if (session.noteId) fill(await api.notesGet(session.noteId));
    else {
      const [latest] = await api.notesList('');
      fill(latest ? await api.notesGet(latest.id) : null);
    }
    await refresh();
  });
})();
