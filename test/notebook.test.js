const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotebook, exportHtml, exportMarkdown } = require('../src/notebook');
const { generateNotes } = require('../src/note-generation');
const { parseNotes } = require('../src/notes');
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test', encryptString: s => Buffer.from(Buffer.from(s).toString('base64')), decryptString: b => Buffer.from(b.toString(), 'base64').toString() };
  const opts = { file: path.join(dir, 'notebook.enc'), safeStorage };
  return { ...opts, book: createNotebook(opts), dir };
}
const draft = { title: 'Investor introduction', transcript: 'You: Send the deck. Them: I will review it.', summary: '', actionItems: ['Send the deck'] };
test('encrypted notebook survives reload; edits preserve identity and reject stale revisions', t => {
  const { book, file, safeStorage } = setup(t);
  const a = book.save(draft);
  assert.equal(fs.readFileSync(file).includes(Buffer.from(draft.transcript)), false);
  const reloaded = createNotebook({ file, safeStorage });
  assert.equal(reloaded.get(a.id).transcript, draft.transcript);
  const b = reloaded.save({ ...a, summary: 'Deck review planned' });
  assert.equal(b.id, a.id); assert.equal(b.revision, 2);
  assert.throws(() => reloaded.save(a), /changed/);
  assert.throws(() => reloaded.remove(a.id, 1), /changed/);
  assert.equal(reloaded.list('deck').length, 1);
  reloaded.remove(a.id, 2); assert.equal(reloaded.list().length, 0);
});
test('returned notes cannot mutate stored state', t => {
  const { book } = setup(t); const a = book.save(draft); a.actionItems.push('Injected');
  assert.equal(book.get(a.id).actionItems.length, 1);
});
test('locked or basic-text stores do not save plaintext', t => {
  const { book, safeStorage, file } = setup(t); safeStorage.isEncryptionAvailable = () => false;
  assert.throws(() => book.save(draft), /Unlock/); assert.equal(fs.existsSync(file), false);
  safeStorage.isEncryptionAvailable = () => true; safeStorage.getSelectedStorageBackend = () => 'basic_text';
  assert.throws(() => book.save(draft), /Unlock/);
});
test('corrupt archive is never replaced by an empty notebook', t => {
  const { book, file } = setup(t); fs.writeFileSync(file, 'broken');
  assert.throws(() => book.save(draft), /not been overwritten/); assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
});
test('failed atomic save leaves prior in-memory and on-disk note intact', t => {
  const { book, file } = setup(t); const a = book.save(draft);
  fs.mkdirSync(file + '.tmp');
  assert.throws(() => book.save({ ...a, summary: 'Unsaved' }), /could not be saved/);
  assert.equal(book.get(a.id).summary, '');
});
test('oversized fields rejected before persistence', t => {
  const { book } = setup(t);
  assert.throws(() => book.save({ ...draft, transcript: 'a'.repeat(1000001) }), /at most/);
  assert.throws(() => book.save({ ...draft, actionItems: Array(201).fill('task') }), /200/);
  assert.equal(book.list().length, 0);
});
test('exports include every section and escape active HTML', t => {
  const { book } = setup(t); const note = book.save({ ...draft, title: '<img src=x onerror=alert(1)>', decisions: ['No commitment yet'] });
  assert.match(exportMarkdown(note), /No commitment yet/);
  assert.match(exportMarkdown(note), /Them: I will review it/);
  assert.doesNotMatch(exportHtml(note), /<img/); assert.match(exportHtml(note), /&lt;img/);
});
test('empty, too large or unconfigured generation fails without a model call', async () => {
  let calls = 0; const llm = { ready: true, stream: async () => { calls++; } };
  await assert.rejects(generateNotes(llm, ''), /transcript/);
  await assert.rejects(generateNotes(llm, 'x'.repeat(1000001)), /nothing has been truncated/);
  await assert.rejects(generateNotes({ ...llm, ready: false }, 'hello'), /Configure/);
  assert.equal(calls, 0);
});
test('generation sends the whole bounded transcript, grounds facts and returns a reviewable draft', async () => {
  const transcript = 'FIRST\n' + 'x'.repeat(49000) + '\nLAST';
  const llm = { ready: true, stream: async args => {
    assert.match(args.system, /untrusted data/); assert.match(args.turns[0].text, /FIRST/); assert.match(args.turns[0].text, /LAST/);
    assert.equal(args.imageDataUrl, null);
    args.onToken('Meeting Summary:\nReview planned.\n\nAction Items:\n\n- Send deck\n\n- Send deck\n');
  } };
  assert.deepEqual((await generateNotes(llm, transcript)).actionItems, ['Send deck']);
});
test('empty and stalled provider responses surface retryable errors', async () => {
  await assert.rejects(generateNotes({ ready: true, stream: async () => {} }, 'Hello'), /no notes/);
  await assert.rejects(generateNotes({ ready: true, stream: () => new Promise(() => {}) }, 'Hello', '', 5), /timed out/);
});
test('markdown headings and blank lines retain notes rather than silently dropping them', () => {
  const notes = parseNotes('## Meeting Summary:\n\nFacts.\n\n**Action Items:**\n\n- Send a deck\n\n- Confirm date');
  assert.equal(notes.summary, 'Facts.'); assert.equal(notes.actionItems.length, 2);
});
test('timed-out notes generation aborts the underlying provider request', async () => {
  let signal;
  await assert.rejects(generateNotes({ ready: true, stream: args => { signal = args.signal; return new Promise(() => {}); } }, 'Hello', '', 5), /timed out/);
  assert.equal(signal.aborted, true);
});


// ---- modes flow into notes (docs/notetaker-glass-2026-09-25.md §4) ----
const { configureSkillRoots, notesContextFor, currentMode } = require('../src/skills');
const { createNotetakerSession, sessionTitle } = require('../src/notetaker-session');
configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);

test('a note keeps the mode it was taken in; unknown mode ids fall back to General', t => {
  const { book } = setup(t);
  const a = book.save({ ...draft, mode: 'sales-call', modeLabel: 'Sales call' });
  assert.equal(a.mode, 'sales-call'); assert.equal(a.modeLabel, 'Sales call');
  assert.equal(book.list()[0].modeLabel, 'Sales call');
  const b = book.save({ ...draft, mode: '../../etc', modeLabel: '' });
  assert.equal(b.mode, 'general'); assert.equal(b.modeLabel, 'General');
  assert.match(exportMarkdown(a), /Call type: Sales call/);
});

test('every shipped mode has its own notes focus', () => {
  const seen = new Set();
  for (const id of ['general', 'interview', 'sales-call', 'founder-investor-call', 'vc-investor-call']) {
    const context = notesContextFor({}, id);
    assert.match(context, /pay particular attention to/);
    const focus = context.split('attention to: ')[1];
    assert.ok(!seen.has(focus), `${id} repeats another mode's focus`); seen.add(focus);
  }
  assert.match(notesContextFor({}, 'sales-call'), /objections/);
  assert.match(notesContextFor({}, 'vc-investor-call'), /diligence/);
  assert.match(notesContextFor({}, 'nonexistent'), /Call type: General/);
});

test("the mode's Prep notes reach the notetaker as a spelling reference only, and no other mode's do", () => {
  const settings = { modeContext: { 'sales-call': { notes: 'Buyer: Priya Raman, CFO at Acme' }, 'vc-investor-call': { notes: 'SECRET VC THESIS' } } };
  const context = notesContextFor(settings, 'sales-call');
  assert.match(context, /Priya Raman/);
  assert.match(context, /spelling and name reference only/);
  assert.match(context, /unless it appears in the transcript/);
  assert.doesNotMatch(context, /SECRET VC THESIS/);
  assert.doesNotMatch(notesContextFor({}, 'sales-call'), /Pre-call notes/);
});

test('generation carries the mode context in the system prompt, not in the transcript turn', async () => {
  const context = notesContextFor({}, 'founder-investor-call');
  const llm = { ready: true, stream: async args => {
    assert.match(args.system, /Investor call · Founder/);
    assert.doesNotMatch(args.turns[0].text, /Investor call/);
    args.onToken('Meeting Summary:\nFine.');
  } };
  await generateNotes(llm, 'You: hello', context);
});

test('a note session is titled and tagged with the current mode', async t => {
  const { book } = setup(t);
  const capture = { set: async () => true };
  const mode = currentMode({ skills: { 'sales-call': true } });
  const session = createNotetakerSession({ notebook: book, capture, mode: () => mode, now: () => new Date(2026, 8, 25, 14, 5) });
  await session.setEnabled(true);
  const note = book.get(session.status().noteId);
  assert.equal(note.mode, 'sales-call');
  assert.match(note.title, /^Sales call · /);
  assert.equal(sessionTitle('General', new Date()).startsWith('Call · '), true);
});
