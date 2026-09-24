// The transcribe path of src/stt.js: which provider is tried, what it is sent,
// and what happens when it fails. Provider SDKs are replaced by fakes.

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const behaviour = { openai: 'ok', groq: 'ok', gemini: 'ok' };
const sent = [];
const originalLoad = Module._load;
Module._load = function stubbed(request, parent, isMain) {
  if (request === 'openai') {
    const Fake = class {
      constructor(opts) { this.opts = opts; const self = this; this.audio = { transcriptions: { create: async (req) => {
        const who = String(self.opts.baseURL || '').includes('groq') ? 'groq' : 'openai';
        sent.push({ who, req, opts: self.opts });
        const b = behaviour[who];
        if (b === 'quota') { const e = new Error('Rate limit'); e.status = 429; throw e; }
        if (b === 'fail') { const e = new Error('boom'); e.status = 500; throw e; }
        return { text: b === 'silence' ? ' Thank you. ' : `  from ${who}  ` };
      } } }; }
    };
    Fake.toFile = async (buf, name, opts) => ({ buf, name, opts });
    return Fake;
  }
  if (request === '@google/genai') {
    return { GoogleGenAI: class { constructor(opts) { this.models = { generateContent: async (req) => {
      sent.push({ who: 'gemini', req, opts });
      if (behaviour.gemini === 'fail') throw new Error('gemini down');
      return { text: 'from gemini' };
    } }; } } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { createSTT, buildVocabPrompt } = require('../src/stt');
test.after(() => { Module._load = originalLoad; });
test.beforeEach(() => { sent.length = 0; Object.assign(behaviour, { openai: 'ok', groq: 'ok', gemini: 'ok' }); });

const PCM = Buffer.alloc(16000 * 2); // one second of 16 kHz mono silence
const all = { apiKeys: { openai: 'o', groq: 'g', gemini: 'm' } };

test('auto tries OpenAI first and returns trimmed text with the provider', async () => {
  const stt = createSTT(all);
  assert.deepEqual(stt.providers, ['openai', 'groq', 'gemini']);
  assert.deepEqual(await stt.transcribe(PCM), { text: 'from openai', provider: 'openai' });
  const req = sent[0].req;
  assert.equal(req.model, 'whisper-1');
  assert.equal(req.language, 'en');
  assert.equal(req.temperature, 0);
  assert.equal(req.file.name, 'audio.wav');
  assert.equal(req.file.buf.subarray(0, 4).toString(), 'RIFF', 'PCM is wrapped as WAV');
});

test('a failing provider falls through to the next one in the chain', async () => {
  behaviour.openai = 'fail';
  const res = await createSTT(all).transcribe(PCM);
  assert.deepEqual(res, { text: 'from groq', provider: 'groq' });
  assert.equal(sent[1].opts.baseURL, 'https://api.groq.com/openai/v1');
  assert.equal(sent[1].req.model, 'whisper-large-v3-turbo');
});

test('Gemini gets the audio inline as base64 WAV', async () => {
  const stt = createSTT({ sttProvider: 'gemini', apiKeys: { gemini: 'm' } });
  assert.deepEqual(await stt.transcribe(PCM), { text: 'from gemini', provider: 'gemini' });
  const part = sent[0].req.contents[0].parts[1].inlineData;
  assert.equal(part.mimeType, 'audio/wav');
  assert.equal(Buffer.from(part.data, 'base64').subarray(0, 4).toString(), 'RIFF');
});

test('every provider failing reports the last error instead of text', async () => {
  Object.assign(behaviour, { openai: 'fail', groq: 'fail', gemini: 'fail' });
  const res = await createSTT(all).transcribe(PCM);
  assert.equal(res.text, '');
  assert.equal(res.error.provider, 'gemini');
  assert.equal(sent.length, 3);
});

test('a quota error backs off for 30 seconds instead of hammering the API', async () => {
  behaviour.openai = 'quota';
  const stt = createSTT({ sttProvider: 'openai', apiKeys: { openai: 'o' } });
  const first = await stt.transcribe(PCM);
  assert.equal(first.error.provider, 'openai');
  assert.equal(first.error.status, 429);
  const second = await stt.transcribe(PCM);
  assert.match(second.error.message, /waiting 30s/);
  assert.equal(sent.length, 1, 'no second request inside the back-off window');
});

test('silence artefacts are dropped, and audio under 100 ms is never sent', async () => {
  behaviour.openai = 'silence';
  const stt = createSTT({ sttProvider: 'openai', apiKeys: { openai: 'o' } });
  assert.deepEqual(await stt.transcribe(PCM), { text: '', provider: 'openai' });
  assert.deepEqual(await stt.transcribe(Buffer.alloc(1000)), { text: '' });
  assert.equal(sent.length, 1);
});

test('the résumé and job description reach the recogniser only with the interview skill on', () => {
  const docs = { resumeText: 'Worked at Zalando and Northwind', jobDescription: 'Contoso Capital Partners' };
  const off = buildVocabPrompt({ ...docs });
  assert.doesNotMatch(off, /Zalando|Northwind|Contoso/);
  const on = buildVocabPrompt({ ...docs, skills: { interview: true } });
  assert.match(on, /Zalando/);
  assert.match(on, /Contoso/);
  assert.ok(on.length <= 850, 'the prompt stays under the Whisper limit');
});
