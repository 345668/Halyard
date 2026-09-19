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

test('every window.cue method the Anker renderer calls is exposed by preload', () => {
  const used = [...new Set([...script.matchAll(/window\.cue\.([A-Za-z0-9_]+)/g)].map(m => m[1]))];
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
