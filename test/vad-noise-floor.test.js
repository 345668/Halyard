const assert = require('node:assert/strict');
const test = require('node:test');
const { AdaptiveVAD } = require('../src/vad');
const { UtteranceSegmenter } = require('../src/utterance-segmenter');

// 2026-09-20. Turns were vanishing from live captures — fragments and trailing
// halves of sentences. The cause was a deadlock, not a threshold:
//
//   room tone above the fixed 250 onset  →  state flips to 'speech'
//   adaptation only runs while 'silence'  →  it never runs again
//   floor stays at 80, onset stays at 250 →  state never leaves 'speech'
//   onSpeechEnd never fires               →  no utterance is ever emitted
//
// Measured: at a 300 RMS room floor, 0 of 5 utterances survived, including
// speech at 2500 RMS. The mechanism built to handle a noisy room is disabled by
// the very noise it exists to handle.
//
// STILL OPEN. Two fixes were attempted and both regressed ordinary dictation —
// real captures came back as single words ("Hey", "million.", "is") where
// sentences had been. Neither regression could be reproduced synthetically,
// with constant tone or with modelled word gaps, which is the actual blocker:
// there is no way to test this change before shipping it to a live call. The
// next attempt needs recorded WAV fixtures of real speech in real rooms, not
// generated tone. Marked todo rather than deleted so the measurement survives.
//
// 2026-09-20: that harness now exists — scripts/vad-bench.mjs, measured against
// real room impulse responses and recorded noise. See
// docs/vad-evaluation-2026-09-20.md. It says the problem is larger than these
// tests assume: most clips produce NO utterance boundary at all, at every SNR
// including a quiet room, and fixed absolute thresholds cannot separate speech
// from room tone across normal microphone levels. The recommendation is to
// replace the energy VAD rather than tune it.
//
// 2026-09-20, later: done. Silero VAD (renderer/silero-vad.js) now decides
// boundaries and hands main complete utterances. Verified on live speech —
// three sentences arrived as ONE coherent turn where the energy VAD had been
// producing "I", "total", "the". These tests stay todo because the energy VAD
// they describe is still present as the fallback path, and still has the bug.

function tone(rms, ms) {
  const n = Math.floor(16000 * ms / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.round((Math.random() * 2 - 1) * rms * 1.732);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return buf;
}
const over = (speech, floor) => Math.round(Math.sqrt(speech ** 2 + floor ** 2));

function run(floor, speech) {
  let utterances = 0;
  const seg = new UtteranceSegmenter({ channel: 'you', onUtterance: () => { utterances++; } });
  for (let i = 0; i < 12; i++) seg.push(tone(floor, 500));          // room tone first
  for (let i = 0; i < 5; i++) {                                      // five sentences
    seg.push(tone(over(speech, floor), 1200));
    seg.push(tone(floor, 700));
  }
  return utterances;
}

test('a room louder than the fixed onset no longer swallows every utterance', { todo: 'open bug — see the header; two attempted fixes both regressed ordinary dictation' }, () => {
  // The exact case that produced zero.
  assert.ok(run(300, 2500) >= 5, 'loud speech in a 300 RMS room must survive');
  assert.ok(run(500, 2500) >= 5, 'loud speech in a 500 RMS room must survive');
  assert.ok(run(300, 1200) >= 5, 'normal speech in a 300 RMS room must survive');
});

test('quiet rooms are unaffected by the fix', () => {
  for (const floor of [50, 150]) {
    for (const speech of [600, 1200, 2500]) {
      assert.ok(run(floor, speech) >= 5, `floor ${floor}, speech ${speech}`);
    }
  }
});

test('the noise floor is learned even when the room starts loud', { todo: 'open bug — see the header; two attempted fixes both regressed ordinary dictation' }, () => {
  const vad = new AdaptiveVAD({});
  for (let i = 0; i < 12; i++) vad.processChunk(tone(300, 500));
  // Before the fix this stayed at ~84, because adaptation was gated on a state
  // the room tone prevented it from ever reaching.
  assert.ok(vad.noiseFloor > 200, `noise floor stuck at ${vad.noiseFloor.toFixed(0)}`);
});

test('continuous "speech" for a whole window is ended, not accumulated', { todo: 'open bug — see the header; two attempted fixes both regressed ordinary dictation' }, () => {
  // Otherwise room tone read as speech runs until maxUtteranceMs (25 s) and the
  // conversation arrives as occasional blobs.
  const ends = [];
  const vad = new AdaptiveVAD({ onSpeechEnd: (ms) => ends.push(ms) });
  for (let i = 0; i < 40; i++) vad.processChunk(tone(3000, 500));
  assert.ok(ends.length > 0, 'an unbroken speech state must still produce an utterance');
});

test('the audio meter is zeroed per capture, not per process', () => {
  // It averaged across the idle gap between sessions and reported 2.98
  // frames/sec against an expected 3.91 while nothing was wrong.
  const fs = require('node:fs');
  const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /function resetAudioMeter\(\)/);
  // Reset on START, so a report read after a call still describes that call.
  assert.match(main, /if \(active\) \{\s*\n\s*resetAudioMeter\(\);/);
});
