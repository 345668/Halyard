const test = require('node:test');
const assert = require('node:assert/strict');
const { createLLM, setAnkerProvider } = require('../src/llm');

test('the Anker AI provider is not ready until main.js registers it with a connection, and says what to do', async () => {
  setAnkerProvider(null);
  const none = createLLM({ provider: 'anker' });
  assert.equal(none.ready, false); assert.match(none.configurationError, /Connect your Anker workspace/); await assert.rejects(none.stream({ turns: [] }), /Connect your Anker workspace/);
  setAnkerProvider({ ready: false, stream: async () => 'x' }); assert.equal(createLLM({ provider: 'anker' }).ready, false);
});
test('once registered it streams through the workspace provider with the same arguments as every other provider', async () => {
  const seen = [];
  setAnkerProvider({ ready: true, stream: async (p) => { seen.push(p); p.onToken('Say it.'); return 'Say it.'; } });
  const llm = createLLM({ provider: 'anker' }); assert.equal(llm.ready, true); assert.equal(llm.provider, 'anker'); assert.equal(llm.model, 'Anker AI'); assert.equal(llm.apiKey, '');
  let got = ''; const out = await llm.stream({ system: 'S', turns: [{ role: 'user', text: 'T' }], maxTokens: 320, action: 'say', onToken: (t) => { got += t; } });
  assert.equal(out, 'Say it.'); assert.equal(got, 'Say it.'); assert.equal(seen[0].action, 'say'); assert.equal(seen[0].maxTokens, 320);
  setAnkerProvider(null);
});
test('the other providers are untouched by the registry', () => { setAnkerProvider({ ready: true, stream: async () => '' }); assert.equal(createLLM({ provider: 'openai', apiKeys: {} }).provider, 'openai'); setAnkerProvider(null); });
