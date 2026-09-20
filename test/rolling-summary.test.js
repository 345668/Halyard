const assert = require('node:assert/strict');
const test = require('node:test');
const {
  estimateTokens, buildFoldPrompt, shouldFold, applyFold, formatBrief, fitToBudget,
  MAX_BRIEF_CHARS, MIN_TURNS_TO_FOLD,
} = require('../src/rolling-summary');

const turn = (channel, text) => ({ channel, text, ts: Date.now() });
const turns = (n, text = 'a normal length sentence in a conversation') =>
  Array.from({ length: n }, (_, i) => turn(i % 2 ? 'them' : 'you', `${text} ${i}`));

test('the brief is regenerated from the previous brief, never appended to', () => {
  const prompt = buildFoldPrompt('earlier: discussed the Series A', turns(8));
  // Both halves are present and the model is told to rewrite, which is what
  // keeps the result bounded across a long call.
  assert.match(prompt, /Running brief of this conversation so far/);
  assert.match(prompt, /discussed the Series A/);
  assert.match(prompt, /Rewrite the running brief/);
});

test('the fold prompt keeps what an interview turns on', () => {
  const prompt = buildFoldPrompt('', turns(8));
  for (const kind of ['names', 'numbers', 'commitments', 'questions asked and not yet answered']) {
    assert.ok(prompt.includes(kind), `the brief should preserve ${kind}`);
  }
  assert.match(prompt, /There is no brief yet/);
});

test('folding waits until it would save something', () => {
  assert.equal(shouldFold(turns(MIN_TURNS_TO_FOLD - 1)), false);
  assert.equal(shouldFold(turns(MIN_TURNS_TO_FOLD)), true);
  assert.equal(shouldFold([]), false);
  assert.equal(shouldFold(undefined), false);
});

test('a brief is bounded, and is cut on a sentence boundary', () => {
  const long = ('Discussed the raise. ').repeat(400);
  const out = applyFold(long);
  assert.ok(out.length <= MAX_BRIEF_CHARS, `brief is ${out.length} chars`);
  assert.ok(out.endsWith('.'), 'a brief cut mid-clause reads as though the model lost its thread');
  assert.equal(applyFold('   '), '');
  assert.equal(applyFold(undefined), '');
});

test('the brief is labelled as summarised, so it is not quoted as speech', () => {
  assert.equal(formatBrief(''), '');
  const block = formatBrief('they committed to intro us to two LPs');
  assert.match(block, /summarised, not verbatim/);
  assert.match(block, /two LPs/);
});

test('the budget is in tokens, because a turn is not a unit of size', () => {
  const short = [turn('you', 'yes')];
  const long = [turn('you', 'word '.repeat(500))];
  assert.equal(fitToBudget('', short, 1000).turns.length, 1);
  // Same turn count, wildly different cost — which is why turn counts cannot
  // bound a prompt.
  assert.equal(fitToBudget('', long, 100).turns.length, 0);
});

test('a tight budget trims the oldest turns and keeps the brief', () => {
  const fitted = fitToBudget('earlier: they asked about burn rate', turns(60), 200);
  assert.match(fitted.brief, /burn rate/, 'the brief represents the hour that was dropped');
  assert.ok(fitted.turns.length > 0 && fitted.turns.length < 60);
  // Newest survive: the oldest are already represented by the brief.
  assert.equal(fitted.turns[fitted.turns.length - 1].text, turns(60)[59].text);
  assert.ok(fitted.tokens <= 200);
});

test('with no brief it degrades to a plain recent-turns window', () => {
  const fitted = fitToBudget('', turns(10), 10000);
  assert.equal(fitted.brief, '');
  assert.equal(fitted.turns.length, 10);
});

test('token estimates are monotonic and non-zero for real text', () => {
  assert.ok(estimateTokens('a longer piece of text') > estimateTokens('short'));
  assert.equal(estimateTokens(''), 0);
});

// ---- wiring into main.js ----------------------------------------------------
// The fold runs in the Electron main process, which cannot be required
// headlessly, so these assert the wiring rather than execute it.

const fs = require('node:fs');
const path = require('node:path');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

test('evicted turns are folded, not dropped', () => {
  // The splice that used to discard the first hour of a long call now keeps
  // what it removes.
  assert.match(main, /const evicted = transcript\.splice\([^)]*\);\s*\n\s*pendingFold\.push\(\.\.\.evicted\);/);
  assert.match(main, /scheduleFold\(\)/);
});

test('folding stays off the critical path', () => {
  // A summary is never worth adding latency to an answer.
  assert.match(main, /FOLD_DELAY_MS/);
  assert.match(main, /if \(folding \|\| state\.busy \|\| !rollingSummary\.shouldFold\(pendingFold\)\) return;/);
});

test('a failed fold returns the turns rather than losing that stretch', () => {
  const fn = main.slice(main.indexOf('async function foldBrief'), main.indexOf('function resetBrief'));
  assert.match(fn, /pendingFold = batch\.concat\(pendingFold\)/);
  // Twice: once when there is no model available, once on a thrown error.
  assert.equal((fn.match(/batch\.concat\(pendingFold\)/g) || []).length, 2);
});

test('the brief reaches the prompt, ahead of the live window', () => {
  assert.match(main, /const briefBlock = rollingSummary\.formatBrief\(conversationBrief\);/);
  assert.match(main, /if \(briefBlock\) contextBlock = briefBlock \+ '\\n\\n' \+ contextBlock;/);
});

test('the brief is per call, not per process', () => {
  assert.match(main, /resetBrief\(\);/);
  const reset = main.slice(main.indexOf('function resetBrief'));
  assert.match(reset.slice(0, 200), /conversationBrief = '';[\s\S]*pendingFold = \[\]/);
});
