const test = require('node:test');
const assert = require('node:assert/strict');
const { createStreamWatch } = require('../src/stream-watch');

function watch() {
  let t = 0;
  const warnings = [];
  const w = createStreamWatch({ now: () => t, onWarn: (kind, seconds) => warnings.push([kind, seconds]) });
  return { w, warnings, advance: (ms) => { t += ms; } };
}

test('an all-zero stream is reported as silent after ~20 s', () => {
  const { w, warnings } = watch();
  for (let i = 0; i < 80; i++) w.feed(0);
  assert.deepEqual(warnings, [['silent', 20]]);
});

test('a stream with audio in only a few frames is also reported (measured: 3 of 304)', () => {
  const { w, warnings } = watch();
  for (let i = 0; i < 80; i++) w.feed(i < 3 ? 3000 : 0);
  assert.equal(warnings[0][0], 'silent');
});

test('a normal stream is not reported', () => {
  const { w, warnings, advance } = watch();
  for (let i = 0; i < 400; i++) { w.feed(i % 3 ? 2500 : 0); advance(256); w.check(); }
  assert.deepEqual(warnings, []);
});

test('frames that stop arriving are reported as stalled after 10 s', () => {
  const { w, warnings, advance } = watch();
  for (let i = 0; i < 100; i++) { w.feed(2500); advance(256); }
  advance(9000); w.check();
  assert.deepEqual(warnings, [], 'not yet');
  advance(2000); w.check();
  assert.equal(warnings[0][0], 'stalled');
});

test('each stream warns once; reset starts a fresh stream', () => {
  const { w, warnings, advance } = watch();
  for (let i = 0; i < 80; i++) w.feed(0);
  advance(60000); w.check();
  assert.equal(warnings.length, 1);
  w.reset();
  for (let i = 0; i < 80; i++) w.feed(0);
  assert.equal(warnings.length, 2);
});

test('nothing is judged before the first frame', () => {
  const { w, warnings, advance } = watch();
  advance(60000); w.check();
  assert.deepEqual(warnings, []);
});
