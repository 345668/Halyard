// The four providers llm.test.js did not reach: Anthropic, Gemini, Ollama and
// Azure. Each SDK (or fetch, for Ollama) is replaced by a fake that records
// what Halyard sent and streams back canned tokens, so these tests pin the
// request shape — system prompt, image, token cap — and the streaming.

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const IMAGE = 'data:image/png;base64,AAAA';
const calls = {};
async function* stream(items) { for (const item of items) yield item; }

const originalLoad = Module._load;
Module._load = function stubbed(request, parent, isMain) {
  if (request === '@anthropic-ai/sdk') {
    return class FakeAnthropic {
      constructor(opts) { calls.anthropicClient = opts; this.messages = { create: async (req) => {
        calls.anthropic = req;
        return stream([
          { type: 'message_start' },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } },
          { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{}' } },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } },
        ]);
      } }; }
    };
  }
  if (request === '@google/genai') {
    return { GoogleGenAI: class { constructor(opts) { calls.geminiClient = opts; this.models = { generateContentStream: async (req) => {
      calls.gemini = req;
      return stream([{ text: 'Gem' }, {}, { text: 'ini' }]);
    } }; } } };
  }
  if (request === 'openai') {
    const Plain = class { constructor(opts) { calls.openaiClient = opts; this.chat = { completions: { create: async (req) => {
      calls.openai = req;
      return stream([{ choices: [{ delta: { content: 'Az' } }] }, { choices: [{ delta: {} }] }, { choices: [{ delta: { content: 'ure' } }] }]);
    } } }; } };
    Plain.AzureOpenAI = class extends Plain { constructor(opts) { super(opts); calls.azureOpenAI = opts; } };
    return Plain;
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { createLLM } = require('../src/llm');
test.after(() => { Module._load = originalLoad; });
test.beforeEach(() => { for (const k of Object.keys(calls)) delete calls[k]; });

function settings(provider, extra = {}) {
  return { provider, smart: false, apiKeys: { [provider]: 'key-' + provider }, models: {}, ...extra };
}
async function run(llm, { image = null, maxTokens } = {}) {
  const tokens = [];
  const full = await llm.stream({
    system: 'SYSTEM', maxTokens, imageDataUrl: image,
    turns: [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: 'last' }],
    onToken: (t) => tokens.push(t),
  });
  return { full, tokens };
}

test('anthropic: system prompt separate, image on the last user turn, only text deltas streamed', async () => {
  const llm = createLLM(settings('anthropic'));
  assert.equal(llm.model, 'claude-3-5-haiku-latest');
  const { full, tokens } = await run(llm, { image: IMAGE, maxTokens: 220 });
  assert.equal(full, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
  assert.equal(calls.anthropicClient.apiKey, 'key-anthropic');
  assert.equal(calls.anthropic.system, 'SYSTEM');
  assert.equal(calls.anthropic.max_tokens, 220);
  assert.equal(calls.anthropic.stream, true);
  assert.deepEqual(calls.anthropic.messages[0], { role: 'user', content: 'first' });
  const last = calls.anthropic.messages[2];
  assert.equal(last.content[0].type, 'image');
  assert.deepEqual(last.content[0].source, { type: 'base64', media_type: 'image/png', data: 'AAAA' });
  assert.deepEqual(last.content[1], { type: 'text', text: 'last' });
});

test('gemini: assistant turns become "model", image as inlineData, system as systemInstruction', async () => {
  const { full, tokens } = await run(createLLM(settings('gemini')), { image: IMAGE });
  assert.equal(full, 'Gemini');
  assert.deepEqual(tokens, ['Gem', 'ini']);
  assert.deepEqual(calls.gemini.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.deepEqual(calls.gemini.contents[2].parts[1], { inlineData: { mimeType: 'image/png', data: 'AAAA' } });
  assert.equal(calls.gemini.config.systemInstruction, 'SYSTEM');
  assert.equal(calls.gemini.config.maxOutputTokens, 700);
});

test('ollama: NDJSON stream split across chunks is reassembled, including a final line without newline', async () => {
  const realFetch = global.fetch;
  const enc = new TextEncoder();
  let sent = null;
  global.fetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return { ok: true, body: stream([
      enc.encode('{"message":{"content":"Ol"}}\n{"mess'),
      enc.encode('age":{"content":"la"}}\nnot json\n'),
      enc.encode('{"message":{"content":"ma"}}'),
    ]) };
  };
  try {
    const llm = createLLM(settings('ollama', { apiKeys: { ollama: 'http://127.0.0.1:11434/' } }));
    const { full, tokens } = await run(llm, { image: IMAGE, maxTokens: 220 });
    assert.equal(full, 'Ollama');
    assert.equal(sent.body.options.num_predict, 220, 'the spoken-answer cap reaches Ollama');
    assert.deepEqual(tokens, ['Ol', 'la', 'ma']);
    assert.equal(sent.url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(sent.body.messages[0].role, 'system');
    assert.deepEqual(sent.body.messages[3].images, ['AAAA']);
  } finally { global.fetch = realFetch; }
});

test('ollama: an unreachable server and an HTTP error both explain themselves', async () => {
  const realFetch = global.fetch;
  try {
    global.fetch = async () => { throw new Error('ECONNREFUSED'); };
    // For Ollama the "key" field holds the server URL; empty means the default.
    const local = () => createLLM(settings('ollama', { apiKeys: { ollama: '' } }));
    await assert.rejects(run(local()), /Is Ollama running at http:\/\/localhost:11434/);
    global.fetch = async () => ({ ok: false, status: 404, statusText: 'Not Found' });
    await assert.rejects(run(local()), /404/);
  } finally { global.fetch = realFetch; }
});

test('azure: Azure OpenAI endpoints use the AzureOpenAI client with max_completion_tokens', async () => {
  const llm = createLLM(settings('azure', { azureEndpoint: 'https://acme.openai.azure.com/openai/' }));
  const { full } = await run(llm, { maxTokens: 300 });
  assert.equal(full, 'Azure');
  assert.equal(calls.azureOpenAI.endpoint, 'https://acme.openai.azure.com');
  assert.equal(calls.openai.max_completion_tokens, 300);
});

test('azure: Foundry endpoints get /openai/v1 and an api-key header instead of a bearer token', async () => {
  const llm = createLLM(settings('azure', { azureEndpoint: 'https://acme.cognitiveservices.azure.com' }));
  await run(llm, { image: IMAGE });
  assert.equal(calls.openaiClient.baseURL, 'https://acme.cognitiveservices.azure.com/openai/v1');
  assert.equal(calls.azureOpenAI, undefined);
  const realFetch = global.fetch;
  let headers = null;
  global.fetch = async (_url, init) => { headers = init.headers; return { ok: true }; };
  try { await calls.openaiClient.fetch('https://x', { headers: { Authorization: 'Bearer nope' } }); }
  finally { global.fetch = realFetch; }
  assert.equal(headers.get('api-key'), 'key-azure');
  assert.equal(headers.get('authorization'), null);
  // [system, user, assistant, user+image]
  assert.equal(calls.openai.messages[3].content[1].image_url.url, IMAGE);
});

test('azure: a missing endpoint is a settings problem, not a crash', async () => {
  const llm = createLLM(settings('azure'));
  assert.equal(llm.ready, false);
  assert.match(llm.configurationError, /endpoint/i);
});
