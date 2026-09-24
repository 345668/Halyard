const assert = require('node:assert/strict');
const test = require('node:test');
const { createSTT, looksLikeHallucination } = require('../src/stt');
const { createStreamingSTT } = require('../src/stt-streaming');

const callbacks = {
  onTranscript() {},
  onInterim() {},
  onError() {},
  onStatusChange() {}
};

test('explicit local mode never constructs a cloud fallback', () => {
  const settings = {
    sttProvider: 'local',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key', deepgram: 'deepgram-key' }
  };
  assert.equal(createSTT(settings).available, false);
  assert.deepEqual(createStreamingSTT(settings, 'you', callbacks), {
    type: 'batch',
    provider: 'local',
    instance: null
  });
});

test('explicit cloud selection does not cross-fallback to another provider', () => {
  const openai = createSTT({
    sttProvider: 'openai',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key' }
  });
  const gemini = createSTT({
    sttProvider: 'gemini',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key' }
  });
  assert.deepEqual(openai.providers, ['openai']);
  assert.deepEqual(gemini.providers, ['gemini']);
});

// ---- what an unavailable chain actually means -------------------------------
// createSTT builds a chain of CLOUD providers. Local Whisper runs elsewhere, so
// an empty chain has more than one cause and they need different advice.

test('a local-only install is not told to buy a cloud key', () => {
  const stt = createSTT({ sttProvider: 'local', apiKeys: { qwen: 'k' } });
  assert.equal(stt.available, false);
  assert.equal(stt.selectedProvider, 'local');
  assert.match(stt.unavailableReason, /Local Whisper is selected but is not running/);
  assert.doesNotMatch(stt.unavailableReason, /Add an OpenAI/);
  // And it says where the audio went, because "no transcription" invites the
  // question of whether it was sent somewhere.
  assert.match(stt.unavailableReason, /no audio was sent anywhere/i);
});

test('a chosen cloud provider with no key names that provider', () => {
  const stt = createSTT({ sttProvider: 'gemini', apiKeys: {} });
  assert.equal(stt.available, false);
  assert.match(stt.unavailableReason, /^gemini is selected/);
});

test('auto with no keys keeps the original advice', () => {
  const stt = createSTT({ sttProvider: 'auto', apiKeys: {} });
  assert.equal(stt.available, false);
  assert.match(stt.unavailableReason, /No transcription key set/);
});

test('a working chain has no reason to report', () => {
  const stt = createSTT({ sttProvider: 'auto', apiKeys: { openai: 'k' } });
  assert.equal(stt.available, true);
  assert.equal(stt.unavailableReason, null);
});

test('the local path filters the artefacts both cloud paths already filtered', () => {
  // A real capture on 2026-09-19 put five "you" lines into the durable buffer:
  // whisper.cpp's classic output on near-silence. src/stt.js filtered it for
  // batch and src/stt-streaming.js for streaming; publishTranscript, which is
  // what local Whisper calls, did not.
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('function publishTranscript'), main.indexOf('async function startLocalWhisper'));
  assert.match(fn, /looksLikeHallucination\(text\)/, 'publishTranscript must drop hallucinated segments');
  // The artefacts actually observed.
  for (const t of ['you', 'You', 'Thank you.']) assert.equal(looksLikeHallucination(t), true);
  // And real speech from that same capture survives.
  for (const t of ['Check my mic 1 1 2 2 3 3.', "So with what's 1 1 plus 1 1"]) {
    assert.equal(looksLikeHallucination(t), false);
  }
});

// ---- artefacts that reached a real transcript -------------------------------
// 2026-09-20, from a live capture: the filter was exact-match only, so runs of
// artefacts in one turn slipped past, and ♪ is not Emoji_Presentation so music
// notes were never covered at all. These then folded into the rolling brief as
// though they were conversation.

test('runs of artefacts in a single turn are caught', () => {
  // This exact string reached a transcript.
  assert.equal(looksLikeHallucination('Thank you for watching. Thanks for watching. Bye!'), true);
  assert.equal(looksLikeHallucination('Thanks. Bye.'), true);
  assert.equal(looksLikeHallucination('you'), true);
  assert.equal(looksLikeHallucination('Thanks.'), true);
});

test('musical notes are caught', () => {
  for (const t of ['♪♪', '♪♪♪', '♪ ♫ ♪', '♬']) {
    assert.equal(looksLikeHallucination(t), true, `${t} reached a transcript`);
  }
});

test('real speech containing the same words survives', () => {
  // The filter must not eat a turn because it opens with "Thanks" — this is the
  // failure mode that would silently delete conversation.
  for (const t of [
    'Thanks for the intro to Sarah.',
    'Thanks, and we signed five LOIs worth five million.',
    'Okay, so our burn is 90,000 a month.',
    'You mentioned the cap table.',
    'Bye for now, but send the deck first.',
  ]) {
    assert.equal(looksLikeHallucination(t), false, `real speech was filtered: ${t}`);
  }
});
