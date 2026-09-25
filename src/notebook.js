// A separate, encrypted archive. Capture recovery and the upload queue remain independent.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { extractNoteFigures } = require('./note-figures');
const MAX_TEXT = 1000000;
const SECTIONS = ['keyPoints', 'decisions', 'actionItems', 'followUp'];
function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} must be text of at most ${max.toLocaleString()} characters.`);
  return value.trim();
}
function validateNote(input) {
  const result = { title: text(input.title, 200, 'Title') || 'Untitled meeting', transcript: text(input.transcript, MAX_TEXT, 'Transcript'), summary: text(input.summary || '', 20000, 'Summary') };
  result.workflow = input.workflow === 'technical-practice' ? 'technical-practice' : 'meeting';
  result.sessionState = ['recording', 'paused', 'ready'].includes(input.sessionState) ? input.sessionState : 'ready';
  // The call mode the note was taken in (a skill id, or 'general'); used to
  // shape the AI draft. Free text is not accepted as a mode id.
  result.mode = typeof input.mode === 'string' && /^[a-z0-9-]{1,64}$/.test(input.mode) ? input.mode : 'general';
  result.modeLabel = typeof input.modeLabel === 'string' && input.modeLabel.trim() ? input.modeLabel.trim().slice(0, 80) : 'General';
  result.practiceId = typeof input.practiceId === 'string' ? input.practiceId.slice(0, 100) : '';
  if (result.workflow === 'technical-practice') require('./practice-source').getPractice(result.practiceId);
  result.email = text(input.email || '', 10000, 'Follow-up email');
  result.practiceAttempt = text(input.practiceAttempt || '', 20000, 'Practice attempt');
  result.practiceFeedback = text(input.practiceFeedback || '', 40000, 'Practice feedback');
  for (const key of SECTIONS) {
    const value = input[key] || [];
    if (!Array.isArray(value) || value.length > 200) throw new Error('Use at most 200 entries per notes section.');
    result[key] = value.map(v => text(v, 2000, 'Note')).filter(Boolean);
  }
  return result;
}
function createNotebook({ file, safeStorage, now = Date.now }) {
  let records;
  function secure() {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('Unlock your OS credential store to save or read notes. Your capture has not been cleared.');
  }
  function load() {
    secure();
    if (records) return records;
    if (!fs.existsSync(file)) return (records = []);
    try {
      const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      if (!Array.isArray(parsed) || parsed.some(n => typeof n.id !== 'string' || !n.revision)) throw new Error('shape');
      return (records = parsed);
    } catch { throw new Error('Saved notes could not be unlocked. The archive has not been overwritten.'); }
  }
  function persist(next) {
    secure();
    const temp = `${file}.tmp`;
    try {
      const fd = fs.openSync(temp, 'w', 0o600);
      try { fs.writeFileSync(fd, safeStorage.encryptString(JSON.stringify(next))); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
    } catch (e) { try { fs.unlinkSync(temp); } catch {} throw new Error('Notes could not be saved. Your changes are still in the editor. Check disk space and try again.'); }
    records = next;
  }
  function get(id) {
    const note = load().find(n => n.id === id);
    if (!note) throw new Error('This meeting no longer exists. Refresh your notebook.');
    return structuredClone(note);
  }
  return {
    list(query = '') {
      const q = String(query).slice(0, 200).toLowerCase();
      return load().filter(n => [n.title, n.summary, n.transcript].some(v => v.toLowerCase().includes(q)))
        .slice().sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ id, title, updatedAt, revision, workflow, sessionState, mode, modeLabel }) => ({ id, title, updatedAt, revision, workflow, sessionState, mode: mode || 'general', modeLabel: modeLabel || 'General' }));
    },
    get,
    save(input) {
      const all = load();
      const prior = input.id ? get(input.id) : null;
      if (prior && input.revision !== prior.revision) throw new Error('This meeting changed in another operation. Reopen it before saving.');
      const fields = validateNote(input);
      // Figures always come from the transcript as saved, never from the page,
      // so they cannot drift from what was said.
      fields.figures = extractNoteFigures(fields.transcript);
      const note = { ...prior, ...fields, id: prior?.id || crypto.randomUUID(), createdAt: prior?.createdAt || now(), updatedAt: now(), revision: (prior?.revision || 0) + 1 };
      persist(prior ? all.map(n => n.id === prior.id ? note : n) : [...all, note]);
      return structuredClone(note);
    },
    remove(id, revision) {
      if (get(id).revision !== revision) throw new Error('This meeting changed. Reopen it before deleting.');
      persist(load().filter(n => n.id !== id));
      return { removed: true };
    }
  };
}
function exportMarkdown(note) {
  const lines = [`# ${note.title.replace(/[\r\n]/g, ' ')}`, '', note.workflow === 'technical-practice' ? 'Technical practice' : `Call type: ${note.modeLabel || 'General'}`, '', 'AI-assisted notes — review against the transcript before sharing.', '', '## Summary', note.summary || 'Not added.', ''];
  for (const [key, label] of [['keyPoints','Key points'],['decisions','Decisions'],['actionItems','Action items'],['followUp','Open questions / follow-up']]) {
    lines.push(`## ${label}`, ...(note[key].length ? note[key].map(v => `- ${v}`) : ['Not recorded.']), '');
  }
  const figures = note.figures || [];
  if (figures.length) {
    lines.push('## Key figures', ...figures.map((f) => `- **${f.value}**${f.who ? ` (${f.who})` : ''}: ${f.context}`), '');
  }
  if (note.email) lines.push('## Follow-up email draft', note.email, '');
  if (note.workflow === 'technical-practice') {
    const { getPractice } = require('./practice-source');
    const source = getPractice(note.practiceId);
    lines.push('## Technical practice attempt', note.practiceAttempt || 'Not added.', '', '## AI practice feedback', note.practiceFeedback || 'Not generated.', '', '## Source and citation', source.citation, source.url, 'MIT License · Copyright (c) 2019 Hoanh An · reference material, not model training.', '');
  }
  lines.push('## Transcript', note.transcript || 'No transcript.', '');
  return lines.join('\n');
}
function exportHtml(note) {
  const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{font:12px/1.6 -apple-system,"Helvetica Neue",Arial,sans-serif;color:#1d1d1f;margin:48px}.brand{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6e6e73;margin-bottom:24px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style></head><body><div class="brand">Halyard · Notes</div><pre>' + escape(exportMarkdown(note)) + '</pre></body></html>';
}
module.exports = { createNotebook, validateNote, exportMarkdown, exportHtml, MAX_TEXT };
