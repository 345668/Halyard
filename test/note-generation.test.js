// Long-call drafting, deterministic figures and the follow-up email draft
// (docs/skills-playbooks-and-notes-2026-09-25.md §2).
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateNotes, generateEmail, splitTranscript, mergeLists, SINGLE_PASS_CHARS, CHUNK_CHARS } = require('../src/note-generation');
const { extractNoteFigures, MAX_FIGURES } = require('../src/note-figures');

const turn = (i) => `[10:${String(i % 60).padStart(2, '0')}] ${i % 2 ? 'Them' : 'You'}: point number ${i} ${'x'.repeat(180)}\n`;
const longCall = (n) => Array.from({ length: n }, (_, i) => turn(i)).join('');

test('a long transcript splits at turn boundaries, every part under the limit, nothing lost', () => {
  const text = longCall(700); // ≈ 140k characters
  const parts = splitTranscript(text);
  assert.ok(parts.length >= 3);
  for (const p of parts) {
    assert.ok(p.length <= CHUNK_CHARS, 'part over the limit');
    assert.match(p, /^\[10:\d\d\] (You|Them): /, 'part does not start on a turn');
  }
  assert.equal(parts.join('\n').replace(/\n+/g, '\n').trim(), text.replace(/\n+/g, '\n').trim(), 'text lost or reordered');
});

test('a single enormous turn is cut on spaces rather than dropped', () => {
  const monologue = 'You: ' + 'word '.repeat(20000);
  const parts = splitTranscript(monologue);
  assert.ok(parts.length >= 3);
  for (const p of parts) assert.ok(p.length <= CHUNK_CHARS);
  assert.equal(parts.join(' ').split(/\s+/).filter((w) => w === 'word').length, 20000);
});

test('lists from parts merge in order without duplicates or "Not recorded"', () => {
  const merged = mergeLists([
    { keyPoints: ['Budget approved', 'Pilot in May'], actionItems: ['Send terms · Anna · Friday'], decisions: ['Not recorded'] },
    { keyPoints: ['budget approved.', 'Security review next'], actionItems: ['Send terms · Anna · Friday'], followUp: ['Who signs?'] },
  ]);
  assert.deepEqual(merged.keyPoints, ['Budget approved', 'Pilot in May', 'Security review next']);
  assert.deepEqual(merged.actionItems, ['Send terms · Anna · Friday']);
  assert.deepEqual(merged.decisions, []);
  assert.deepEqual(merged.followUp, ['Who signs?']);
});

test('a long call is drafted part by part, then one summary call; progress is reported', async () => {
  const text = longCall(700);
  const calls = [];
  const progress = [];
  const llm = { ready: true, stream: async (args) => {
    calls.push(args.turns[0].text);
    if (/consecutive parts/.test(args.turns[0].text)) { args.onToken('One call about a pilot.'); return; }
    const n = /part (\d+) of/.exec(args.turns[0].text)[1];
    args.onToken(`Meeting Summary:\nPart ${n} happened.\nKey Points:\n- Shared point\n- Point from part ${n}\nAction Items:\n- Send terms\n`);
  } };
  const notes = await generateNotes(llm, text, 'Call type: Sales call.', { onProgress: (a, b) => progress.push([a, b]) });
  const parts = splitTranscript(text).length;
  assert.equal(calls.length, parts + 1, 'one call per part plus the summary');
  assert.equal(notes.summary, 'One call about a pilot.');
  assert.deepEqual(notes.actionItems, ['Send terms']);
  assert.equal(notes.keyPoints.filter((k) => k === 'Shared point').length, 1);
  assert.equal(notes.keyPoints.length, parts + 1);
  assert.deepEqual(progress.at(-1), [parts + 1, parts + 1]);
});

test('a short call is one request, as before', async () => {
  let n = 0;
  await generateNotes({ ready: true, stream: async (a) => { n++; a.onToken('Meeting Summary:\nFine.'); } }, 'You: hi', '');
  assert.equal(n, 1);
  assert.ok(SINGLE_PASS_CHARS > 40000);
});

test('a timeout in any part fails the draft and aborts that request', async () => {
  let signal;
  let n = 0;
  const llm = { ready: true, stream: (args) => { n++; if (n === 2) { signal = args.signal; return new Promise(() => {}); } args.onToken('Meeting Summary:\nx'); return Promise.resolve(); } };
  await assert.rejects(generateNotes(llm, longCall(700), '', { timeoutMs: 20 }), /part 2 of \d+ timed out/);
  assert.equal(signal.aborted, true);
});

test('figures: money, percent, multiples, quarters, dates and counts, each with its sentence and speaker', () => {
  const figures = extractNoteFigures(
    '[14:05] Them: We grew from 40k to $110k MRR since March. Churn is about 3%.\n' +
    'You: So roughly 2.5x in six months?\n' +
    'Other participant: Yes. We need 12,000 seats by Q4 2027 and legal signs by the 15th of October.\n' +
    'You: Thanks, talk soon.');
  const values = figures.map((f) => f.value);
  assert.deepEqual(values, ['40k', '$110k', '3%', '2.5x', 'six months', '12,000', 'Q4 2027', '15th of October']);
  const mrr = figures.find((f) => f.value === '$110k');
  assert.equal(mrr.who, 'Them');
  assert.equal(mrr.context, 'We grew from 40k to $110k MRR since March.');
  assert.equal(figures.find((f) => f.value === '2.5x').who, 'You');
  assert.equal(extractNoteFigures('You: Thanks, talk soon.').length, 0);
});

test('figures are bounded and de-duplicated', () => {
  const figures = extractNoteFigures(Array.from({ length: 300 }, (_, i) => `Them: We have ${i + 10}% margin.`).join('\n') + '\nThem: We have 10% margin.');
  assert.equal(figures.length, MAX_FIGURES);
  assert.equal(new Set(figures.map((f) => f.value + f.context)).size, figures.length);
});

test('the email is written from the notes, never the transcript, with the mode guidance', async () => {
  const note = { title: 'Acme pilot', transcript: 'PRIVATE TRANSCRIPT', summary: 'Pilot agreed.', keyPoints: [], decisions: ['Pilot in May'], actionItems: ['Send terms · me · Friday'], followUp: [] };
  let seen;
  const llm = { ready: true, stream: async (args) => { seen = args; args.onToken('Subject: Pilot\n\nHi there'); } };
  const { email } = await generateEmail(llm, note, 'Call type: Sales call.\n\n=== The email to write ===\nA recap.');
  assert.match(email, /^Subject: Pilot/);
  assert.doesNotMatch(seen.turns[0].text, /PRIVATE TRANSCRIPT/);
  assert.match(seen.turns[0].text, /Send terms · me · Friday/);
  assert.match(seen.system, /Sales call/);
  assert.match(seen.system, /never invent/);
  assert.equal(seen.imageDataUrl, null);
  await assert.rejects(generateEmail(llm, { title: 'x', summary: '', keyPoints: [], decisions: [], actionItems: [], followUp: [] }), /notes first/);
});

test('saved notes carry figures recomputed from the transcript and the email; exports include both', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { createNotebook, exportMarkdown } = require('../src/notebook');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-fig-'));
  try {
    const book = createNotebook({ file: path.join(dir, 'n.enc'), safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() } });
    const note = book.save({ title: 'T', transcript: 'Them: Budget is $2m for Q1.', email: 'Subject: Hi', figures: [{ value: 'FORGED', context: 'x' }] });
    assert.deepEqual(note.figures.map((f) => f.value), ['$2m', 'Q1']);
    const md = exportMarkdown(note);
    assert.match(md, /## Key figures[\s\S]*\*\*\$2m\*\* \(Them\): Budget is \$2m for Q1\./);
    assert.match(md, /## Follow-up email draft\nSubject: Hi/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
