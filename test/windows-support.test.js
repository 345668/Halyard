const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const builder = require('../electron-builder.cjs');
const pkg = require('../package.json');

test('defines an explicit Windows x64 package target', () => {
  assert.equal(pkg.scripts['pack:win'], 'electron-builder --win --dir');
  assert.equal(pkg.scripts['dist:win'], 'electron-builder --win');
  assert.deepEqual(builder.win.target, [{ target: 'nsis', arch: ['x64'] }]);
});

test('ships every runtime directory in packaged builds', () => {
  assert.ok(builder.files.includes('main.js'));
  assert.ok(builder.files.includes('preload.js'));
  assert.ok(builder.files.includes('src/**/*'));
  assert.ok(builder.files.includes('renderer/**/*'));
});

test('macOS drives getDisplayMedia through the system picker', () => {
  // electron/electron#52738: with useSystemPicker:false and an app-supplied
  // source, Electron returns a live audio track and never starts the
  // ScreenCaptureKit tap behind it. Frames arrive at the right rate and size
  // with every sample zero — a failure no track check or frame counter can
  // see. Measured: 201 frames on `them`, 201 silent, peak RMS 0.0.
  // Comments stripped: the explanation above the call names the broken value,
  // and matching prose would make this assert the opposite of its intent.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(main, /useSystemPicker:\s*isMac/,
    'macOS system audio is silent unless the system picker drives the capture');
  assert.ok(!/useSystemPicker:\s*false/.test(main),
    'useSystemPicker:false silently disables macOS loopback audio');
});
