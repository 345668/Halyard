// The notebook window's bridge for the UI tests. Unlike the overlay's stub it
// runs the REAL notebook, session and capture-ownership modules over a temp
// file, so a click in the page exercises the same persistence and lifecycle
// rules main.js does. Only the edges are faked: encryption, audio, the model
// and native dialogs. Tests reach the internals through window.__nb.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { createNotebook } = require(path.join(ROOT, 'src', 'notebook'));
const { createCaptureOwnership } = require(path.join(ROOT, 'src', 'capture-ownership'));
const { createNotetakerSession } = require(path.join(ROOT, 'src', 'notetaker-session'));
const { catalog } = require(path.join(ROOT, 'src', 'practice-source'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-nb-ui-'));
window.addEventListener('unload', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
const safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test', encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };
const notebook = createNotebook({ file: path.join(dir, 'notebook.enc'), safeStorage });
const handlers = {};
const emit = (channel, value) => { if (handlers[channel]) handlers[channel](value); };
const audio = [];
const capture = createCaptureOwnership({ setCapturing: async (on) => { audio.push(on); return on; } });
const mode = { id: 'sales-call', label: 'Sales call' };
const session = createNotetakerSession({ notebook, capture, publish: (s) => emit('notes:session-state', s), mode: () => mode });

const calls = [];
const record = (name, args) => calls.push({ name, args });
const live = { transcript: 'You: Can we start in October?\nOther participant: Yes, if legal signs by the 15th.\n' };

window.__nb = { calls, notebook, session, capture, audio, live, emit };
window.halyard = {
  platform: 'darwin',
  notesList: async (q) => notebook.list(q),
  notesGet: async (id) => notebook.get(id),
  notesSave: async (input) => { record('notesSave', input); return notebook.save({ ...input, sessionState: 'ready' }); },
  notesFromLive: async () => { record('notesFromLive'); const n = notebook.save({ title: 'Sales call · live', transcript: live.transcript, mode: mode.id, modeLabel: mode.label }); return { id: n.id, title: n.title, characters: live.transcript.length }; },
  notesGenerate: async (input) => { record('notesGenerate', input); return { summary: 'Start in October if legal signs by the 15th.', keyPoints: ['October start'], decisions: [], actionItems: ['Legal to sign · by the 15th'], followUp: [] }; },
  notesEmail: async (input) => { record('notesEmail', input); return { email: 'Subject: Next steps\n\nHi there, thanks for today.' }; },
  notesCopy: async (input) => { record('notesCopy', input); return { copied: true }; },
  notesDelete: async (input) => { record('notesDelete', input); return notebook.remove(input.id, input.revision); },
  notesExport: async (input) => { record('notesExport', input); return { exported: true }; },
  notesHide: async (q) => { record('notesHide', q); return true; },
  notesMode: async () => mode,
  notesCatalog: async () => catalog(),
  notesPractice: async (input) => { record('notesPractice', input); return { feedback: 'Consider duplicates.' }; },
  notesOpenSource: async (id) => record('notesOpenSource', id),
  notesSessionStatus: async () => session.status(),
  notesSessionToggle: async (on) => { record('notesSessionToggle', on); return session.setEnabled(on); },
  notesSessionFinish: async () => { record('notesSessionFinish'); return session.finish(); },
  on: (channel, fn) => { handlers[channel] = fn; },
};
