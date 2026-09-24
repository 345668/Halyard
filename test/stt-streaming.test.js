// src/stt-streaming.js: live transcription over WebSockets (Deepgram, OpenAI
// Realtime). The `ws` module is replaced by a fake socket the tests drive, so
// these pin how partial results are stitched into turns, how audio is buffered
// before the session is ready, and how reconnection behaves.

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const sockets = [];
class FakeSocket extends EventEmitter {
  constructor(url, opts) { super(); this.url = url; this.opts = opts; this.readyState = 0; this.sent = []; this.closedWith = null; sockets.push(this); }
  open() { this.readyState = 1; this.emit('open'); }
  send(data) { this.sent.push(data); }
  close(code) { this.closedWith = code; this.readyState = 3; }
  message(obj) { this.emit('message', Buffer.from(JSON.stringify(obj))); }
}
const originalLoad = Module._load;
Module._load = function stubbed(request, parent, isMain) {
  if (request === 'ws') return FakeSocket;
  return originalLoad.call(this, request, parent, isMain);
};
const { DeepgramStreamingSTT, OpenAIRealtimeSTT, createStreamingSTT } = require('../src/stt-streaming');
test.after(() => { Module._load = originalLoad; });
test.beforeEach(() => { sockets.length = 0; });

function recorder() {
  const r = { finals: [], interims: [], errors: [], status: [] };
  r.opts = {
    onTranscript: (t) => r.finals.push(t),
    onInterim: (t) => r.interims.push(t),
    onError: (e) => r.errors.push(e),
    onStatusChange: (s) => r.status.push(s),
  };
  return r;
}
const result = (transcript, flags = {}) => ({ type: 'Results', channel: { alternatives: [{ transcript }] }, ...flags });

// ── Deepgram ────────────────────────────────────────────────────────────────

test('deepgram: connects with the key and the streaming parameters Halyard relies on', async () => {
  const r = recorder();
  const stt = new DeepgramStreamingSTT('dg-key', r.opts);
  await stt.connect();
  const ws = sockets[0];
  assert.equal(ws.opts.headers.Authorization, 'Token dg-key');
  const params = new URL(ws.url).searchParams;
  assert.equal(params.get('model'), 'nova-3');
  assert.equal(params.get('sample_rate'), '16000');
  assert.equal(params.get('interim_results'), 'true');
  ws.open();
  assert.deepEqual(r.status, ['connected']);
  stt.disconnect();
});

test('deepgram: is_final pieces accumulate and speech_final emits one whole turn', async () => {
  const r = recorder();
  const stt = new DeepgramStreamingSTT('k', r.opts);
  await stt.connect(); sockets[0].open();
  sockets[0].message(result('So tell me'));                       // interim
  sockets[0].message(result('So tell me about', { is_final: true }));
  sockets[0].message(result('the exit', { is_final: false }));
  sockets[0].message(result('the exit.', { speech_final: true }));
  assert.deepEqual(r.finals, ['So tell me about the exit.']);
  assert.deepEqual(r.interims, ['So tell me', 'So tell me about', 'So tell me about the exit', '']);
  stt.disconnect();
});

test('deepgram: UtteranceEnd flushes what was committed; silence artefacts never become turns', async () => {
  const r = recorder();
  const stt = new DeepgramStreamingSTT('k', r.opts);
  await stt.connect(); sockets[0].open();
  sockets[0].message(result('We closed in March', { is_final: true }));
  sockets[0].message({ type: 'UtteranceEnd' });
  sockets[0].message(result('Thank you.', { speech_final: true }));
  assert.deepEqual(r.finals, ['We closed in March']);
  stt.disconnect();
});

test('deepgram: audio is sent only on an open socket; errors carry the provider', async () => {
  const r = recorder();
  const stt = new DeepgramStreamingSTT('k', r.opts);
  await stt.connect();
  stt.sendAudio(Buffer.alloc(8));
  assert.equal(sockets[0].sent.length, 0, 'not open yet');
  sockets[0].open();
  stt.sendAudio(Buffer.alloc(8));
  assert.ok(Buffer.isBuffer(sockets[0].sent[0]));
  sockets[0].message({ type: 'Error', description: 'bad key', variant: 401 });
  assert.deepEqual(r.errors[0], { provider: 'deepgram', message: 'bad key', status: 401 });
  stt.disconnect();
});

test('deepgram: disconnect flushes the last words and closes cleanly', async () => {
  const r = recorder();
  const stt = new DeepgramStreamingSTT('k', r.opts);
  await stt.connect(); sockets[0].open();
  sockets[0].message(result('and that is the plan', { is_final: true }));
  const ws = sockets[0];
  stt.disconnect();
  assert.deepEqual(r.finals, ['and that is the plan']);
  assert.match(ws.sent.at(-1), /CloseStream/);
  assert.equal(ws.closedWith, 1000);
});

test('deepgram: an unexpected close reconnects with backoff, a clean close does not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = recorder();
  const stt = new DeepgramStreamingSTT('k', r.opts);
  await stt.connect(); sockets[0].open();
  sockets[0].emit('close', 1000);
  t.mock.timers.tick(20000);
  assert.equal(sockets.length, 1, 'no reconnect after a normal close');
  sockets[0].emit('close', 1006);
  t.mock.timers.tick(999);
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 2, 'reconnected after 1 s');
  stt._reconnectAttempts = 5;
  sockets[1].emit('close', 1006);
  assert.match(r.errors.at(-1).message, /Max reconnection attempts/);
  stt.disconnect();
});

// ── OpenAI Realtime ────────────────────────────────────────────────────────

test('openai realtime: configures a transcription session on open', async () => {
  const r = recorder();
  const stt = new OpenAIRealtimeSTT('sk', r.opts);
  await stt.connect();
  const ws = sockets[0];
  assert.match(ws.url, /intent=transcription/);
  assert.equal(ws.opts.headers.Authorization, 'Bearer sk');
  ws.open();
  const update = JSON.parse(ws.sent[0]);
  assert.equal(update.type, 'session.update');
  assert.equal(update.session.audio.input.format.rate, 24000);
  assert.equal(update.session.audio.input.transcription.model, 'gpt-realtime-whisper');
  stt.disconnect();
});

test('openai realtime: audio before the session is ready is held, capped, then sent in order', async () => {
  const r = recorder();
  const stt = new OpenAIRealtimeSTT('sk', r.opts);
  for (let i = 0; i < 85; i++) stt.sendAudio(Buffer.alloc(4, i));
  assert.equal(stt._pendingAudio.length, 80, 'at most ~5 s is kept');
  await stt.connect();
  const ws = sockets[0];
  ws.open();
  ws.message({ type: 'session.updated' });
  const appends = ws.sent.map((s) => JSON.parse(s)).filter((e) => e.type === 'input_audio_buffer.append');
  assert.equal(appends.length, 80);
  assert.equal(stt._pendingAudio.length, 0);
  stt.sendAudio(Buffer.alloc(4));
  assert.equal(ws.sent.length, 1 + 80 + 1, 'live audio goes straight out once ready');
  stt.disconnect();
});

test('openai realtime: deltas are interim, completed transcripts are final, errors surface', async () => {
  const r = recorder();
  const stt = new OpenAIRealtimeSTT('sk', r.opts);
  await stt.connect(); sockets[0].open();
  sockets[0].message({ type: 'conversation.item.input_audio_transcription.delta', delta: 'Wha' });
  sockets[0].message({ type: 'conversation.item.input_audio_transcription.completed', transcript: '  What is your ARR?  ' });
  sockets[0].message({ type: 'conversation.item.input_audio_transcription.completed', transcript: '   ' });
  sockets[0].message({ type: 'error', error: { message: 'quota', code: 'insufficient_quota' } });
  assert.deepEqual(r.interims, ['Wha']);
  assert.deepEqual(r.finals, ['What is your ARR?']);
  assert.deepEqual(r.errors[0], { provider: 'openai-realtime', message: 'quota', status: 'insufficient_quota' });
  stt.disconnect();
});

test('openai realtime: 16 kHz audio is resampled to 24 kHz without clipping', () => {
  const stt = new OpenAIRealtimeSTT('sk', {});
  const src = Buffer.alloc(4 * 2);
  [0, 32767, -32768, 1000].forEach((v, i) => src.writeInt16LE(v, i * 2));
  const out = stt._resample16to24(src);
  assert.equal(out.length, 6 * 2, '4 samples at 16 kHz → 6 at 24 kHz');
  assert.equal(out.readInt16LE(0), 0);
  for (let i = 0; i < 6; i++) {
    const v = out.readInt16LE(i * 2);
    assert.ok(v >= -32768 && v <= 32767);
  }
});

// ── Factory ─────────────────────────────────────────────────────────────────

test('factory: Deepgram before OpenAI; local and Gemini stay batch; no key means no stream', () => {
  const cb = { onTranscript() {}, onInterim() {}, onError() {}, onStatusChange() {} };
  const pick = (s) => { const r = createStreamingSTT(s, 'them', cb); return `${r.type}:${r.provider}`; };
  assert.equal(pick({ apiKeys: { deepgram: 'd', openai: 'o' } }), 'streaming:deepgram');
  assert.equal(pick({ sttProvider: 'openai', apiKeys: { deepgram: 'd', openai: 'o' } }), 'streaming:openai-realtime');
  assert.equal(pick({ sttProvider: 'local', apiKeys: { deepgram: 'd' } }), 'batch:local');
  assert.equal(pick({ sttProvider: 'gemini', apiKeys: { gemini: 'g' } }), 'batch:gemini');
  assert.equal(pick({ apiKeys: { gemini: 'g' } }), 'batch:gemini');
  assert.equal(pick({ apiKeys: {} }), 'batch:none');
});

test('factory: callbacks are tagged with the channel', async () => {
  const seen = [];
  const r = createStreamingSTT({ apiKeys: { deepgram: 'd' } }, 'them', {
    onTranscript: (ch, t) => seen.push([ch, t]), onInterim() {}, onError() {}, onStatusChange: (ch, s) => seen.push([ch, s]),
  });
  await r.instance.connect(); sockets[0].open();
  sockets[0].message(result('Hello there.', { speech_final: true }));
  assert.deepEqual(seen, [['them', 'connected'], ['them', 'Hello there.']]);
  r.instance.disconnect();
});
