const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The overlay cannot be exercised headlessly, so these check the wiring
// statically: an id typo or a preload method that was never exposed fails here
// instead of at runtime in front of a user mid-call.

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('renderer/index.html');
const script = read('renderer/anker-sync.js');
const preload = read('preload.js');
const css = read('renderer/styles.css');
const mainJs = read('main.js');

test('every element the Anker renderer reaches for exists in the markup', () => {
  const ids = [...script.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map(m => m[1]);
  const direct = [...script.matchAll(/getElementById\('([a-z0-9-]+)'\)/g)].map(m => m[1]);
  const missing = [...new Set([...ids, ...direct])].filter(id => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `ids not in index.html: ${missing.join(', ')}`);
});

test('every window.halyard method the Anker renderer calls is exposed by preload', () => {
  const used = [...new Set([...script.matchAll(/window\.halyard\.([A-Za-z0-9_]+)/g)].map(m => m[1]))];
  const missing = used.filter(name => !new RegExp(`\\b${name}:`).test(preload));
  assert.deepEqual(missing, [], `not exposed in preload.js: ${missing.join(', ')}`);
  assert.ok(used.includes('ankerAsk') && used.includes('ankerLiveAssist'), 'live assist should be wired');
});

test('every preload Anker channel has a handler in main', () => {
  const channels = [...preload.matchAll(/ipcRenderer\.invoke\('(anker:[a-z-]+)'/g)].map(m => m[1]);
  const missing = [...new Set(channels)].filter(c => !mainJs.includes(`'${c}'`));
  assert.deepEqual(missing, [], `no main-process handler: ${missing.join(', ')}`);
});

test('the Ask Anker button can actually be hidden', () => {
  // .hidden is defined per-selector in this stylesheet, not globally, so a
  // class="act hidden" button would otherwise stay visible.
  assert.match(html, /id="anker-ask-btn"[^>]*class=|class="act hidden" id="anker-ask-btn"/);
  assert.ok(/\.act\.hidden\s*\{\s*display:\s*none/.test(css), '.act.hidden must hide the button');
});

test('the renderer adds no inline script, which the CSP forbids', () => {
  assert.match(html, /Content-Security-Policy[^>]*script-src 'self'/);
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .filter(m => m[1].trim());
  assert.deepEqual(inline.map(m => m[1].trim().slice(0, 40)), [], 'inline script would be blocked by the CSP');
  assert.ok(!/ on[a-z]+="/.test(html), 'inline event handlers are blocked by the CSP too');
});

test('live assist is described as opt-in where the user turns it on', () => {
  // The consent wording is the feature, not decoration: it is the only place
  // the user is told the running transcript leaves the machine.
  const pane = html.slice(html.indexOf('id="anker-live-assist"') - 400, html.indexOf('id="anker-live-assist"') + 900);
  assert.match(pane, /running transcript/i);
  assert.match(pane, /Off by default/i);
});

// ---- regressions found by running the app -----------------------------------
// Neither of these is visible from the source alone; both were measured in the
// live renderer over CDP and are pinned here so they cannot come back.

test('the action row wraps, because a fifth action does not fit', () => {
  // Measured: with nowrap the Ask Anker button ran past the panel edge and was
  // clipped mid-word ("Ask An").
  const start = css.indexOf('#action-row {');
  const row = css.slice(start, css.indexOf('}', start));
  assert.match(row, /flex-wrap:\s*wrap/);
  assert.doesNotMatch(row, /flex-wrap:\s*nowrap/);
  // The row wraps; the individual actions still must not break internally.
  assert.match(css, /#action-row \.act[^{]*\{[^}]*white-space:\s*nowrap/);
});

test('the Ask Anker button carries no leading separator', () => {
  // With one, the orphan dot wrapped to a second line even while the button was
  // hidden — pushing every existing user's action row from 32px to 52px.
  // Strip comments first: the explanatory comment above the button is longer
  // than any fixed window, so a naive slice looks past the separator entirely.
  const before = html.slice(0, html.indexOf('id="anker-ask-btn"')).replace(/<!--[\s\S]*?-->/g, '');
  const tags = [...before.matchAll(/<(\/?)([a-z]+)([^>]*)>/g)];
  const lastOpen = [...tags].reverse().find(t => !t[1]);
  assert.ok(lastOpen, 'expected markup before the button');
  assert.doesNotMatch(lastOpen[3] || '', /class="sep"/,
    'the element immediately before Ask Anker must not be a separator — it wraps on its own line');
});

test('Electron IPC wrapper text never reaches the user', () => {
  // The raw message was: Error invoking remote method 'anker:ask': Error: …
  assert.match(script, /Error invoking remote method/);
  const strip = new Function('message', `
    const error = { message };
    ${script.slice(script.indexOf('function clean(error)'), script.indexOf('function render(state)'))}
    return clean(error);
  `);
  assert.equal(strip("Error invoking remote method 'anker:ask': Error: Connect an Anker workspace first."),
    'Connect an Anker workspace first.');
  assert.equal(strip("Error invoking remote method 'anker:live-assist': Turn on live assist."), 'Turn on live assist.');
  assert.equal(strip('Plain failure with no wrapper'), 'Plain failure with no wrapper');
});

// ---- audio capture must start exactly once ----------------------------------
// Measured 2026-09-19: 7.81 PCM frames/sec against an expected 3.91. startMic()
// was called twice per activation and its guard could not stop it, so every
// frame reached the transcriber twice. Both providers doubled every word, and a
// streaming socket fed at 2x real time falls further behind the longer the
// conversation runs.

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('startMic is called once per activation', () => {
  const renderer = stripComments(read('renderer/renderer.js'));
  const calls = [...renderer.matchAll(/(?<!function )\bstartMic\(\)/g)].length;
  // One call site in the capture:state handler. Any more is the bug returning.
  assert.equal(calls, 1, `startMic() is invoked ${calls} times; it must be invoked once`);
});

test('startMic refuses re-entry synchronously, not after an await', () => {
  const renderer = stripComments(read('renderer/renderer.js'));
  const fn = renderer.slice(renderer.indexOf('async function startMic'), renderer.indexOf('function stopMic'));
  const guard = fn.indexOf('micStarting');
  const firstAwait = fn.indexOf('await');
  assert.ok(guard !== -1, 'startMic needs an in-flight marker');
  assert.ok(guard < firstAwait, 'the guard must be set before the first await, or concurrent callers all pass it');
  assert.match(fn, /if \(micStream \|\| micStarting\)/);
});

test('the audio meter stays available to catch this class of regression', () => {
  // Frames-per-second against the expected rate is the only signal that
  // distinguishes doubled audio from a transcription-quality problem.
  const main = read('main.js');
  assert.match(main, /audioMeterReport\(\)/);
  assert.match(main, /framesPerSec/);
  assert.match(main, /expected: \{ framesPerSec: 3\.91/);
});

// ---- Silero VAD wiring ------------------------------------------------------
// The header of src/vad.js claimed this integration for a long time without it
// existing. These assert it is actually wired, on both channels.

test('Silero runs on both channels, each with its own instance', () => {
  const renderer = stripComments(read('renderer/renderer.js'));
  assert.match(renderer, /__sileroVad\?\.start\(micStream\)/, 'the mic channel');
  assert.match(renderer, /__sileroVad\?\.start\(new MediaStream\(tracks\), 'them'\)/, 'the system-audio channel');
  // One VAD across both streams would report one speaker's pauses as the
  // other's.
  assert.match(renderer, /__sileroVad\?\.stop\('you'\)/);
  assert.match(renderer, /__sileroVad\?\.stop\('them'\)/);
});

test('it reuses the streams the app already opened', () => {
  const renderer = stripComments(read('renderer/renderer.js'));
  // A second getUserMedia is what doubled every audio frame before; the VAD
  // must never open its own.
  const vadStarts = [...renderer.matchAll(/__sileroVad\?\.start\(([^)]*)\)/g)].map((m) => m[1]);
  for (const arg of vadStarts) {
    assert.doesNotMatch(arg, /getUserMedia|getDisplayMedia/, 'the VAD must reuse an existing stream');
  }
});

test('assets are local, because the CSP forbids a CDN and the app works offline', () => {
  const vad = read('renderer/silero-vad.js');
  assert.match(vad, /new URL\('vendor\/vad\/', window\.location\.href\)/,
    'onnxruntime resolves its loader with import(); a bare specifier fails');
  assert.match(vad, /baseAssetPath: BASE/);
  assert.match(vad, /onnxWASMBasePath: BASE/);
  assert.doesNotMatch(vad, /https?:\/\/(?!.*localhost)/, 'no remote asset fetches');
});

test('a failed model load falls back instead of breaking the call', () => {
  const vad = read('renderer/silero-vad.js');
  assert.match(vad, /catch \(error\)/);
  assert.match(vad, /falling back to energy VAD/);

  // This used to assert that main stood the energy VAD down on the first
  // utterance to arrive. That was the bug, not the contract: a channel whose
  // speech never pauses produces no utterance, so the fallback ran the whole
  // call. A channel is model-driven when the model attached to it, and the
  // energy path keeps every channel that did not.
  const main = read('main.js');
  assert.match(main, /ipcMain\.on\('vad:attached'/);
  assert.match(main, /sileroChannels\.add\(channel\)/);
  assert.match(main, /ipcMain\.on\('vad:detached'/,
    'a channel that loses the model must return to the energy path, not to nothing');
});

test('a finished utterance bypasses the segmenter that would re-cut it', () => {
  // push() feeds the internal energy-VAD segmenter, which silently dropped
  // every utterance Silero had already segmented.
  assert.match(read('src/local-whisper-transcriber.js'), /pushUtterance\(channel, pcm\) \{\s*\n\s*this\._enqueue\(channel, pcm\);/);
  assert.match(read('main.js'), /localWhisperTranscriber\.pushUtterance/);
});

test('both audio channels are gated on Silero, not just the microphone', () => {
  // system:pcm had no gate at all, so once Silero attached to `them` that
  // audio reached the transcriber twice — once as a model-segmented utterance
  // and once re-segmented by the energy path. It is visible in a real capture
  // as a Them block ending with the sentence the next one opens with.
  const main = read('main.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(main, /sileroOwns\('you'\)/, 'the microphone channel must be gated');
  assert.match(main, /sileroOwns\('them'\)/, 'the system-audio channel must be gated too');
  assert.ok(!/\bsileroActive\b/.test(main),
    'the single process-wide flag cannot express one channel being model-driven and the other not');
});

test('the renderer tells main when a channel gains or loses the model', () => {
  // Inferring it from the first utterance fails exactly when it matters: 133
  // seconds of continuous speech raised no boundary, so the flag never set and
  // the energy VAD ran the whole call with nothing to say so.
  const silero = read('renderer/silero-vad.js');
  const preload = read('preload.js');
  assert.match(silero, /vadAttached\(\{\s*channel\s*\}\)/);
  assert.match(silero, /vadDetached\(\{\s*channel:\s*key\s*\}\)/);
  for (const name of ['vadAttached', 'vadDetached']) {
    assert.ok(new RegExp(`\\b${name}:`).test(preload), `${name} is not exposed by preload`);
  }
});
