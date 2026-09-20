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

test('macOS turns off the CoreAudio Tap that returns silent loopback audio', () => {
  // On macOS 14.2+ Chromium defaults system-audio capture to Apple's CoreAudio
  // Tap instead of ScreenCaptureKit. The tap hands back a live audio track
  // that delivers digital silence: measured here as 201 frames of the correct
  // size at the correct rate, peak RMS 0.0, on a capture where the microphone
  // read 2525 mean RMS. Nothing short of looking at the samples tells the two
  // apart, which is why this switch is worth pinning.
  //
  // Comments are stripped first: the explanation beside the switch names the
  // feature, and matching prose would let the test pass on a comment alone.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(main, /appendSwitch\(\s*'disable-features',\s*'MacCatapLoopbackAudioForScreenShare'\s*\)/,
    'without this, macOS system audio is a live track of pure silence');
});
