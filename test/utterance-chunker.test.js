const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createChunker, DEFAULTS } = require('../renderer/utterance-chunker.js');

const SR = 16000;
const FRAME = 512;                       // what Silero v5 scores at a time
const frameMs = (FRAME / SR) * 1000;     // 32 ms
const framesFor = (ms) => Math.ceil(ms / frameMs);

/** A frame whose every sample is `value`, so released audio can be traced. */
function frame(value = 0.5) {
  return new Float32Array(FRAME).fill(value);
}

/** Run a speech run of `ms`, returning every chunk released along the way. */
function speak(chunker, ms, { end = true } = {}) {
  const released = [];
  const count = framesFor(ms);
  chunker.speechStart();
  for (let i = 0; i < count; i++) {
    const chunk = chunker.frame(frame());
    if (chunk) released.push(chunk);
  }
  if (end) {
    // What the model hands back: the whole run, including its own padding.
    const whole = new Float32Array(count * FRAME).fill(0.5);
    const tail = chunker.speechEnd(whole);
    if (tail) released.push(tail);
  }
  return released;
}

const durations = (chunks) => chunks.map((c) => Math.round((c.length / SR) * 1000));

test('an ordinary utterance is passed through untouched', () => {
  // The cap must not be a segmenter. A 4-second turn is what Silero is good
  // at, and it should arrive exactly as the model cut it — padding included.
  const chunker = createChunker();
  const released = speak(chunker, 4000);

  assert.equal(released.length, 1);
  assert.equal(released[0].length, framesFor(4000) * FRAME,
    'the model’s own segment should be released, not a rebuilt one');
});

test('a 100-second monologue is released as turns instead of one blob', () => {
  // The measured failure: a property tour produced a single 100-second
  // utterance, none of which reached the transcriber until the speaker
  // stopped.
  const chunker = createChunker({ maxUtteranceMs: 15000 });
  const released = speak(chunker, 100000);

  assert.ok(released.length >= 6, `expected ≥6 turns, got ${released.length}`);
  for (const ms of durations(released).slice(0, -1)) {
    assert.ok(ms <= 15100, `a chunk ran to ${ms} ms, above the cap`);
  }
});

test('no audio is lost and none is sent twice', () => {
  // The trap in capping: the model's onSpeechEnd audio covers the WHOLE run,
  // including everything already released. Using it as-is would transcribe
  // the same speech a second time.
  const chunker = createChunker({ maxUtteranceMs: 15000, preRollFrames: 0 });
  const spokenFrames = framesFor(45000);
  const released = speak(chunker, 45000);

  const total = released.reduce((n, c) => n + c.length, 0);
  assert.equal(total, spokenFrames * FRAME,
    'released audio must equal spoken audio exactly — no gap, no overlap');
});

test('a capped chunk keeps the word it starts on', () => {
  // Silero raises onSpeechStart a beat after the word begins. Without the
  // pre-roll the transcriber receives "…orning" for "good morning".
  const chunker = createChunker({ maxUtteranceMs: 15000, preRollFrames: 8 });
  chunker.frame(frame(0.1)); // pre-speech frames, remembered while idle
  chunker.frame(frame(0.1));
  chunker.speechStart();
  const first = speakOneChunk(chunker, 16000);

  assert.ok(first, 'the cap should have released a chunk');
  // Float32 rounds 0.1; the value only has to identify which frame this came
  // from, and 0.1 against 0.5 is unambiguous at any precision.
  assert.ok(Math.abs(first[0] - 0.1) < 1e-6,
    `the chunk should open with the remembered pre-roll, got ${first[0]}`);

  function speakOneChunk(c, ms) {
    for (let i = 0; i < framesFor(ms); i++) {
      const chunk = c.frame(frame(0.5));
      if (chunk) return chunk;
    }
    return null;
  }
});

test('maxUtteranceMs 0 never cuts — the notetaker setting', () => {
  // A notetaker has nothing waiting on the audio, and whole segments
  // transcribe better than chunks cut mid-clause.
  const chunker = createChunker({ maxUtteranceMs: 0 });
  const released = speak(chunker, 100000);

  assert.equal(released.length, 1);
  assert.equal(chunker.capped, false);
  assert.equal(durations(released)[0], 100000);
});

test('a tail too short to carry words is dropped rather than transcribed', () => {
  const chunker = createChunker({ maxUtteranceMs: 15000, minChunkMs: 100, preRollFrames: 0 });
  const released = speak(chunker, 15000 + 30); // one frame past the cap

  assert.equal(released.length, 1, 'the ~30 ms tail should not become a turn');
});

test('a run that never reaches the cap still ends on the model’s boundary', () => {
  const chunker = createChunker({ maxUtteranceMs: 15000 });
  const first = speak(chunker, 3000);
  const second = speak(chunker, 2500);

  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
});

test('reset clears everything a stopped capture was holding', () => {
  const chunker = createChunker();
  chunker.speechStart();
  chunker.frame(frame());
  chunker.reset();

  assert.equal(chunker.pendingMs, 0);
  assert.equal(chunker.speechEnd(null), null);
});

test('the default cap is well under the delay that made this necessary', () => {
  assert.ok(DEFAULTS.maxUtteranceMs > 0 && DEFAULTS.maxUtteranceMs <= 20000,
    'a cap above ~20 s does not solve the problem it exists for');
});
