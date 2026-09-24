// What the utterance cap does to the shapes of speech the app actually meets.
//
//   node scripts/utterance-cap-bench.mjs
//
// This benches the release policy, not the model. Silero's own accuracy is
// measured in docs/vad-evaluation-2026-09-20.md against real speech in real
// rooms; what was never measured is what happens AFTER it decides, and that is
// where the app failed: a 134-second capture of continuous narration produced a
// single 100-second utterance, so nothing reached the transcriber until the
// speaker stopped.
//
// The input here is a speech/silence timeline rather than audio, because the
// policy only ever sees "speech is running" and "speech ended". Timelines are
// taken from measurement where one exists: the conversational one uses the
// utterance durations the VAD evaluation measured on LibriSpeech convolved
// with real room impulse responses (2.8–4.8 s), and the monologue one is the
// property-tour capture that prompted this.
//
// The number that matters is time-to-first-transcript: how long a listener
// waits before any of what is being said can be answered.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createChunker } = require('../renderer/utterance-chunker.js');

const SR = 16000;
const FRAME = 512;                    // Silero v5 scores 512 samples at a time
const FRAME_MS = (FRAME / SR) * 1000; // 32 ms

const frame = () => new Float32Array(FRAME).fill(0.4);

/**
 * Replay one timeline through the policy.
 * @param {number[]} runs lengths in ms of each uninterrupted run of speech
 */
function replay(runs, maxUtteranceMs) {
  const chunker = createChunker({ maxUtteranceMs });
  const chunks = [];
  let clock = 0; // ms of speech elapsed since capture started

  for (const runMs of runs) {
    chunker.speechStart();
    const frames = Math.ceil(runMs / FRAME_MS);
    for (let i = 0; i < frames; i++) {
      clock += FRAME_MS;
      const released = chunker.frame(frame());
      if (released) chunks.push({ ms: (released.length / SR) * 1000, at: clock });
    }
    const whole = new Float32Array(frames * FRAME).fill(0.4);
    const tail = chunker.speechEnd(whole);
    if (tail) chunks.push({ ms: (tail.length / SR) * 1000, at: clock });
  }

  const spoken = runs.reduce((n, ms) => n + Math.ceil(ms / FRAME_MS) * FRAME_MS, 0);
  const released = chunks.reduce((n, c) => n + c.ms, 0);
  return {
    chunks: chunks.length,
    firstAt: chunks.length ? chunks[0].at : Infinity,
    longest: chunks.reduce((m, c) => Math.max(m, c.ms), 0),
    mean: chunks.length ? released / chunks.length : 0,
    // A policy that loses or duplicates audio is worse than a slow one, and it
    // would not otherwise be visible here.
    drift: released - spoken,
  };
}

const TIMELINES = {
  // The capture that prompted this: continuous narration, no pause long
  // enough for the VAD to close the segment.
  'monologue (measured: property tour)': [100000],
  // Ordinary back-and-forth at the durations the VAD evaluation measured.
  'conversation (2.8–4.8 s turns)': [3200, 4785, 2833, 4088, 3168, 3855, 2900, 4400],
  // An interview answer: someone thinking out loud, pausing, continuing.
  'long answer with pauses': [22000, 3000, 31000, 2500, 18000],
  // A pitch: the case where the numbers that matter are said early and the
  // speaker does not stop.
  'uninterrupted pitch': [45000, 60000],
};

const fmt = (ms) => (ms === Infinity ? '—' : `${(ms / 1000).toFixed(1)}s`);
const pad = (s, n) => String(s).padEnd(n);

console.log('\nUtterance release policy — uncapped (today) vs capped at 15 s\n');
console.log(pad('timeline', 38), pad('cap', 7), pad('turns', 7), pad('first at', 10), pad('longest', 9), pad('mean', 8), 'drift');
console.log('-'.repeat(95));

for (const [name, runs] of Object.entries(TIMELINES)) {
  for (const cap of [0, 15000]) {
    const r = replay(runs, cap);
    console.log(
      pad(cap === 0 ? name : '', 38),
      pad(cap === 0 ? 'off' : '15s', 7),
      pad(r.chunks, 7),
      pad(fmt(r.firstAt), 10),
      pad(fmt(r.longest), 9),
      pad(fmt(r.mean), 8),
      r.drift === 0 ? 'none' : `${r.drift.toFixed(1)} ms LOST/DUPLICATED`
    );
  }
}

console.log(`
"first at" is the wait before anything can be answered. It is the whole point:
uncapped, a monologue answers nothing until the speaker stops.

Conversation is unchanged by design — those turns never reach the cap, so they
are released exactly as the model cut them, padding and all. The cap is not a
segmenter and must not behave like one.

drift must read "none" everywhere. The model's onSpeechEnd audio covers the
entire run including anything already released, so a careless implementation
transcribes the same speech twice.
`);
