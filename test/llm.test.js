const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { OPTIONAL_API_KEY_PLACEHOLDER } = require('../src/openai-compatible');

let capturedClientOptions = null;
let capturedCompletionRequest = null;
const originalModuleLoad = Module._load;

Module._load = function loadWithOpenAIStub(request, parent, isMain) {
  if (request === 'openai') {
    return class FakeOpenAI {
      constructor(clientOptions) {
        capturedClientOptions = clientOptions;
        this.chat = {
          completions: {
            create: async (completionRequest) => {
              capturedCompletionRequest = completionRequest;
              return [{ choices: [{ delta: { content: 'ok' } }] }];
            }
          }
        };
      }
    };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { createLLM, formatProviderErrorMessage, isQuotaError, CURRENT_GEMINI_DEFAULT, qwenModelFor, QWEN_VISION_DEFAULT } = require('../src/llm');

test.after(() => {
  Module._load = originalModuleLoad;
});

function createCustomSettings(overrides = {}) {
  return {
    provider: 'custom',
    smart: false,
    baseUrl: 'http://127.0.0.1:18789/v1',
    apiKeys: { custom: 'gateway-token' },
    models: { custom: { fast: 'openclaw/default', smart: 'openclaw/default' } },
    ...overrides
  };
}

test.beforeEach(() => {
  capturedClientOptions = null;
  capturedCompletionRequest = null;
});

test('routes the Custom provider through the configured OpenAI-compatible endpoint', async () => {
  const receivedTokens = [];
  const llm = createLLM(createCustomSettings());

  assert.equal(llm.ready, true);
  assert.equal(llm.model, 'openclaw/default');

  const response = await llm.stream({
    system: 'Be concise.',
    turns: [{ role: 'user', text: 'Hello' }],
    onToken: (token) => receivedTokens.push(token)
  });

  assert.deepEqual(capturedClientOptions, {
    apiKey: 'gateway-token',
    baseURL: 'http://127.0.0.1:18789/v1'
  });
  assert.equal(capturedCompletionRequest.model, 'openclaw/default');
  assert.equal(response, 'ok');
  assert.deepEqual(receivedTokens, ['ok']);
});

test('allows an unauthenticated local Custom endpoint', async () => {
  const llm = createLLM(createCustomSettings({ apiKeys: { custom: '' } }));
  await llm.stream({ system: '', turns: [], onToken: () => {} });

  assert.equal(capturedClientOptions.apiKey, OPTIONAL_API_KEY_PLACEHOLDER);
});

test('does not apply the Custom Base URL to official OpenAI requests', async () => {
  const llm = createLLM({
    provider: 'openai',
    smart: false,
    baseUrl: 'http://127.0.0.1:18789/v1',
    apiKeys: { openai: 'official-openai-key' },
    models: { openai: { fast: 'gpt-4o-mini', smart: 'gpt-4o' } }
  });

  await llm.stream({ system: '', turns: [], onToken: () => {} });

  assert.deepEqual(capturedClientOptions, { apiKey: 'official-openai-key' });
});

test('reports incomplete Custom endpoint settings without making a request', () => {
  const llm = createLLM(createCustomSettings({ baseUrl: '' }));

  assert.equal(llm.ready, false);
  assert.match(llm.configurationError, /Set a Base URL/);
  assert.equal(capturedClientOptions, null);
});

test('requires a model for the Custom provider', () => {
  const llm = createLLM(createCustomSettings({
    models: { custom: { fast: '', smart: '' } }
  }));

  assert.equal(llm.ready, false);
  assert.match(llm.configurationError, /Set a Fast or Smart model/);
});

// ---- MiniMax (PR #22) -----------------------------------------------------
// MiniMax is OpenAI-compatible and region-split, so these assert the regional
// gateway selection rather than any new transport.

function minimaxSettings(overrides) {
  return Object.assign({
    provider: 'minimax',
    smart: true,
    apiKeys: { minimax: 'test-key' },
    models: { minimax: { fast: 'MiniMax-M2.7', smart: 'MiniMax-M3' } }
  }, overrides || {});
}

test('selects the MiniMax model for the active tier and reports readiness', () => {
  const smart = createLLM(minimaxSettings({ smart: true }));
  assert.equal(smart.provider, 'minimax');
  assert.equal(smart.model, 'MiniMax-M3');
  assert.equal(smart.ready, true);

  const fast = createLLM(minimaxSettings({ smart: false }));
  assert.equal(fast.model, 'MiniMax-M2.7');
});

test('routes MiniMax to the global OpenAI-compatible endpoint by default', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'global_en' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimax.io/v1');
  assert.equal(capturedClientOptions.apiKey, 'test-key');
});

test('routes MiniMax to the China endpoint when that region is selected', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'cn_zh' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimaxi.com/v1');
});

test('falls back to the global endpoint for an unknown region', async () => {
  capturedClientOptions = null;
  const llm = createLLM(minimaxSettings({ minimaxRegion: 'unknown' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://api.minimax.io/v1');
});

// ---- Qwen (Alibaba Cloud Model Studio / DashScope) ------------------------
// Qwen is OpenAI-compatible and region-split like MiniMax, so these assert the
// regional compatible-mode gateway rather than any new transport.

function qwenSettings(overrides) {
  return Object.assign({
    provider: 'qwen',
    smart: true,
    apiKeys: { qwen: 'test-key' },
    models: { qwen: { fast: 'qwen-vl-plus', smart: 'qwen-vl-max' } }
  }, overrides || {});
}

test('selects the Qwen model for the active tier and reports readiness', () => {
  const smart = createLLM(qwenSettings({ smart: true }));
  assert.equal(smart.provider, 'qwen');
  assert.equal(smart.model, 'qwen-vl-max');
  assert.equal(smart.ready, true);

  const fast = createLLM(qwenSettings({ smart: false }));
  assert.equal(fast.model, 'qwen-vl-plus');
});

// The defaults are conversational (qwen-flash / qwen-plus) because this is a
// call copilot. A text-only model 400s on image_url, so a request carrying a
// screenshot has to be re-pointed at a vision model or the screen features
// break silently — these cover that swap in both directions.
const IMG = 'data:image/png;base64,iVBORw0KGgo=';

test('defaults Qwen to the conversational models, not the vision ones', () => {
  const settings = { provider: 'qwen', apiKeys: { qwen: 'k' } };
  assert.equal(createLLM(Object.assign({ smart: false }, settings)).model, 'qwen-flash');
  // store.js pulls in electron, so its defaults are asserted from the source
  // rather than by requiring it — the same approach build-config.test.js takes.
  const storeSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'store.js'), 'utf8');
  assert.match(storeSource, /qwen:\s*\{\s*fast:\s*'qwen-flash',\s*smart:\s*'qwen-plus'\s*\}/);
  assert.match(storeSource, /qwenVisionModel:\s*'qwen-vl-max'/);
});

test('sends a screenshot request to a vision model instead of the text default', async () => {
  capturedCompletionRequest = null;
  const llm = createLLM(qwenSettings({ models: { qwen: { fast: 'qwen-flash', smart: 'qwen-plus' } } }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'what is on screen' }], imageDataUrl: IMG, onToken: () => {} });
  assert.equal(capturedCompletionRequest.model, QWEN_VISION_DEFAULT);
});

test('leaves a text-only request on the conversational model', async () => {
  capturedCompletionRequest = null;
  const llm = createLLM(qwenSettings({ models: { qwen: { fast: 'qwen-flash', smart: 'qwen-plus' } } }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedCompletionRequest.model, 'qwen-plus');
});

test('respects a vision model the user chose, and an overridden vision fallback', () => {
  // Already vision-capable: no swap, or the user's explicit choice is ignored.
  assert.equal(qwenModelFor('qwen-vl-plus', IMG), 'qwen-vl-plus');
  assert.equal(qwenModelFor('qwen3-omni-flash', IMG), 'qwen3-omni-flash');
  // Not vision-capable: swapped, honouring a configured override.
  assert.equal(qwenModelFor('qwen-plus', IMG, 'qwen-vl-plus'), 'qwen-vl-plus');
  assert.equal(qwenModelFor('qwen-plus', IMG), QWEN_VISION_DEFAULT);
  // No image: never swapped, whatever the model is.
  assert.equal(qwenModelFor('qwen-plus', null), 'qwen-plus');
  assert.equal(qwenModelFor('qwen-plus', ''), 'qwen-plus');
});

test('routes Qwen to the International compatible-mode endpoint by default', async () => {
  capturedClientOptions = null;
  const llm = createLLM(qwenSettings());
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.equal(capturedClientOptions.apiKey, 'test-key');
});

test('routes Qwen to the China compatible-mode endpoint when that region is selected', async () => {
  capturedClientOptions = null;
  const llm = createLLM(qwenSettings({ qwenRegion: 'cn' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
});

test('falls back to the Qwen International endpoint for an unknown region', async () => {
  capturedClientOptions = null;
  const llm = createLLM(qwenSettings({ qwenRegion: 'unknown' }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken: () => {} });
  assert.equal(capturedClientOptions.baseURL, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
});

// ---- Gemini 404/429 error mapping ------------------------------------------
// Reproduces the exact bug-report clusters: "Error: got status: 404 Not Found.
// {"error":{"message":"exception parsing response","code":404,"status":"Not
// Found"}}" (dead/misspelled model) and 429 quota exhaustion, and asserts they
// come out as actionable in-app messages instead of the raw provider JSON.

function geminiApiError({ status, body }) {
  const err = new Error(`got status: ${status}. ${JSON.stringify(body)}`);
  err.name = 'ApiError';
  err.status = status; // matches @google/genai's ApiError shape
  return err;
}

test('formatProviderErrorMessage: maps a Gemini 404 to an actionable "model unavailable" message', () => {
  const error = geminiApiError({
    status: 404,
    body: { error: { message: 'exception parsing response', code: 404, status: 'Not Found' } }
  });
  const message = formatProviderErrorMessage(error, 'gemini', 'gemini-2.0-flash');
  assert.match(message, /Gemini/);
  assert.match(message, /model "gemini-2\.0-flash"/);
  assert.match(message, /unavailable \(404\)/);
  assert.match(message, /Settings/);
  assert.doesNotMatch(message, /exception parsing response/);
});

test('formatProviderErrorMessage: 404 message still works without a model id', () => {
  const error = geminiApiError({ status: 404, body: { error: { message: 'not found', code: 404 } } });
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /OpenAI model is unavailable \(404\)/);
});

test('formatProviderErrorMessage: maps a Gemini 429 to a free-tier quota message', () => {
  const error = geminiApiError({
    status: 429,
    body: { error: { message: 'You exceeded your current quota', code: 429, status: 'RESOURCE_EXHAUSTED' } }
  });
  const message = formatProviderErrorMessage(error, 'gemini', 'gemini-2.5-flash');
  assert.match(message, /Gemini free-tier quota exhausted \(429/);
  assert.match(message, /billing/);
  assert.doesNotMatch(message, /RESOURCE_EXHAUSTED/);
});

test('formatProviderErrorMessage: surfaces retry-after when the 429 body carries a RetryInfo delay', () => {
  const error = geminiApiError({
    status: 429,
    body: {
      error: {
        message: 'Resource exhausted',
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '38s' }]
      }
    }
  });
  const message = formatProviderErrorMessage(error, 'gemini');
  assert.match(message, /Wait about 38s/);
});

test('formatProviderErrorMessage: 429 without a retry delay falls back to a generic wait hint', () => {
  const error = new Error('429 Too Many Requests');
  error.status = 429;
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /Wait a moment/);
});

test('formatProviderErrorMessage: an OpenAI-style quota 429 (no numeric status) is still recognized', () => {
  // Matches the literal text one of the bug reports pasted in.
  const error = new Error('429 You exceeded your current quota, please check your plan and billing details.');
  const message = formatProviderErrorMessage(error, 'openai');
  assert.match(message, /OpenAI free-tier quota exhausted/);
});

test('formatProviderErrorMessage: an unrecognized error passes its raw message through unchanged', () => {
  const error = new Error('socket hang up');
  assert.equal(formatProviderErrorMessage(error, 'anthropic'), 'socket hang up');
});

test('isQuotaError: agrees with formatProviderErrorMessage on what counts as quota', () => {
  assert.equal(isQuotaError(geminiApiError({ status: 429, body: {} })), true);
  assert.equal(isQuotaError(geminiApiError({ status: 404, body: {} })), false);
  assert.equal(isQuotaError(new Error('insufficient_quota')), true);
});

// ---- Gemini model selection / self-healing migration -----------------------

function geminiSettings(overrides) {
  return Object.assign({
    provider: 'gemini',
    smart: false,
    apiKeys: { gemini: 'test-key' }
  }, overrides || {});
}

test('createLLM: falls back to CURRENT_GEMINI_DEFAULT when no model is configured', () => {
  const llm = createLLM(geminiSettings({ models: {} }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
  assert.equal(llm.ready, true);
});

test('createLLM: a fresh install (store.js DEFAULTS shape) resolves to the current default', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: { fast: 'gemini-2.5-flash', smart: 'gemini-2.5-flash' } }
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: self-heals a settings file saved with the retired gemini-2.0-flash default', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: { fast: 'gemini-2.0-flash', smart: 'gemini-2.0-flash' } }
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: self-heals a legacy gemini-1.5-* model saved before the 2.0-flash migration existed', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: { fast: 'gemini-1.5-flash', smart: 'gemini-1.5-pro' } },
    smart: true
  }));
  assert.equal(llm.model, CURRENT_GEMINI_DEFAULT);
});

test('createLLM: leaves a user-chosen current Gemini model alone', () => {
  const llm = createLLM(geminiSettings({
    models: { gemini: { fast: 'gemini-3.5-flash', smart: 'gemini-3.5-flash' } }
  }));
  assert.equal(llm.model, 'gemini-3.5-flash');
});

test('qwen: thinking is off, and a spoken action caps tokens without raising the limit', async () => {
  const llm = createLLM(qwenSettings({ smart: false, models: { qwen: { fast: 'qwen-flash', smart: 'qwen-plus' } } }));
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], maxTokens: 220, onToken() {} });
  assert.equal(capturedCompletionRequest.enable_thinking, false);
  assert.equal(capturedCompletionRequest.max_tokens, 220);

  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], maxTokens: 99999, onToken() {} });
  assert.equal(capturedCompletionRequest.max_tokens, 700, 'never above the configured limit');

  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], maxTokens: undefined, onToken() {} });
  assert.equal(capturedCompletionRequest.max_tokens, 700, 'undefined keeps the default');
});

test('non-qwen OpenAI-compatible providers are not sent enable_thinking', async () => {
  const llm = createLLM(createCustomSettings());
  await llm.stream({ system: 's', turns: [{ role: 'user', text: 'hi' }], onToken() {} });
  assert.equal('enable_thinking' in capturedCompletionRequest, false);
});
