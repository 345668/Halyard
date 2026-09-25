const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../package.json');

// Regression test for the actual incident behind the "Halyard is damaged and
// can't be opened" bug reports: package.json used to carry its own legacy
// "build" field (mac.identity: null, no publish config). electron-builder
// picked that up INSTEAD OF electron-builder.cjs, so every release —
// including the "signed and notarized" v0.2.1/v0.2.2 tags — was actually
// built unsigned and auto-published over the real asset. Fixed in
// 1a86a6c ("remove stale package.json build field so dist uses
// electron-builder.cjs"). If a "build" field ever comes back, it silently
// reintroduces the exact same failure mode.
test('package.json has no "build" field shadowing electron-builder.cjs', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(pkg, 'build'), false);
});

test('dist/pack scripts do not pass an inline --config that could bypass electron-builder.cjs', () => {
  for (const [name, script] of Object.entries(pkg.scripts)) {
    if (!/electron-builder/.test(script)) continue;
    assert.ok(!/--config/.test(script), `${name} script unexpectedly overrides config: ${script}`);
  }
});

test('mac config never auto-publishes and only claims hardened runtime / notarization with a real cert', () => {
  const original = { ...process.env };
  try {
    delete require.cache[require.resolve('../electron-builder.cjs')];
    delete process.env.MAC_SIGN;
    delete process.env.APPLE_ID;
    delete process.env.APPLE_APP_SPECIFIC_PASSWORD;
    delete process.env.APPLE_TEAM_ID;
    const unsigned = require('../electron-builder.cjs');

    // publish:null is what stops electron-builder auto-publishing an
    // ad-hoc build over a real release asset just because GH_TOKEN is set.
    assert.equal(unsigned.publish, null);
    // No cert -> must not claim hardened runtime or notarization (would
    // otherwise fail the build outright, or worse, silently no-op).
    assert.equal(unsigned.mac.identity, null);
    assert.equal(unsigned.mac.hardenedRuntime, false);
    assert.equal(unsigned.mac.notarize, false);

    delete require.cache[require.resolve('../electron-builder.cjs')];
    process.env.MAC_SIGN = '1';
    process.env.APPLE_ID = 'dev@example.com';
    process.env.APPLE_APP_SPECIFIC_PASSWORD = 'app-specific-password';
    process.env.APPLE_TEAM_ID = 'TEAMID1234';
    const signed = require('../electron-builder.cjs');

    assert.equal(signed.publish, null);
    assert.equal(signed.mac.identity, undefined); // let electron-builder discover the keychain identity
    assert.equal(signed.mac.hardenedRuntime, true);
    assert.equal(signed.mac.notarize, true);
  } finally {
    process.env = original;
    delete require.cache[require.resolve('../electron-builder.cjs')];
  }
});

test('mac config ships the zip target with entitlements files that exist on disk', () => {
  delete require.cache[require.resolve('../electron-builder.cjs')];
  const builder = require('../electron-builder.cjs');
  assert.deepEqual(builder.mac.target, [{ target: 'zip', arch: ['x64', 'arm64'] }]);
  const root = path.join(__dirname, '..');
  assert.ok(fs.existsSync(path.join(root, builder.mac.entitlements)));
  assert.ok(fs.existsSync(path.join(root, builder.mac.entitlementsInherit)));
  // The hardened runtime withholds mic input without this entitlement —
  // silently, with no error, which is indistinguishable from a code bug.
  const entitlementsXml = fs.readFileSync(path.join(root, builder.mac.entitlements), 'utf8');
  assert.match(entitlementsXml, /com\.apple\.security\.device\.audio-input/);
});

// The builder used to interpolate ${productName} ("Anker Call Intelligence")
// into artifact filenames, producing names with spaces. Anker's release
// manifest validates filenames with
//   /^[A-Za-z0-9_.-]+\.(exe|zip|AppImage)$/     (lib/calls/releases.ts)
// which rejects spaces outright, so no build could ever be registered for
// download. This resolves the configured pattern the way electron-builder does
// and checks the result against that exact expression.
const ANKER_FILENAME_RE = /^[A-Za-z0-9_.-]+\.(exe|zip|AppImage)$/;

function resolveArtifactName(pattern, { version, os, arch, ext, productName }) {
  return pattern
    .replace(/\$\{productName\}/g, productName)
    .replace(/\$\{version\}/g, version)
    .replace(/\$\{os\}/g, os)
    .replace(/\$\{arch\}/g, arch)
    .replace(/\$\{ext\}/g, ext);
}

test('every built artifact name is accepted by Anker\'s release manifest', () => {
  const config = require('../electron-builder.cjs');
  const version = pkg.version;
  const targets = [
    { os: 'mac', arch: 'arm64', ext: 'zip', pattern: config.mac?.artifactName ?? config.artifactName },
    { os: 'mac', arch: 'x64', ext: 'zip', pattern: config.mac?.artifactName ?? config.artifactName },
    { os: 'win', arch: 'x64', ext: 'exe', pattern: config.win?.artifactName ?? config.artifactName },
    { os: 'linux', arch: 'x64', ext: 'AppImage', pattern: config.linux?.artifactName ?? config.artifactName },
    { os: 'linux', arch: 'arm64', ext: 'AppImage', pattern: config.linux?.artifactName ?? config.artifactName },
  ];
  for (const t of targets) {
    const name = resolveArtifactName(t.pattern, { ...t, version, productName: config.productName });
    assert.ok(!/\s/.test(name), `${t.os}-${t.arch} artifact name contains whitespace: "${name}"`);
    assert.match(name, ANKER_FILENAME_RE, `${t.os}-${t.arch} artifact name rejected by the manifest: "${name}"`);
    assert.ok(name.includes(version), `${t.os}-${t.arch} artifact name is unversioned: "${name}"`);
  }
});

test('productName is the display name and never reaches a filename', () => {
  const config = require('../electron-builder.cjs');
  assert.equal(config.productName, 'Halyard');
  // "Anker Call Intelligence" contained spaces, which is legal in a display
  // name and fatal in an artifact filename. Halyard has none, so that bug
  // cannot recur by accident — but the separation is what this guards, not
  // the absence of spaces in today's name.
  assert.ok(!/\$\{productName\}/.test(config.artifactName),
    'artifactName must not interpolate productName; use the URL-safe slug');
});

test('the bundle identifier matches the one the app link reports', () => {
  // appId is how macOS and Windows recognise the app across upgrades. It was
  // com.cue.overlay, inherited from the upstream clone, and was settled before
  // the first signed release for exactly that reason: changing it afterwards
  // strands every existing install. src/applink.js reports it to an assistant
  // asking what app it is talking to, so a drift between the two would have
  // the app misidentifying itself with no other symptom.
  const config = require('../electron-builder.cjs');
  assert.equal(config.appId, 'com.anker.halyard');
  const applink = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'applink.js'), 'utf8');
  assert.ok(applink.includes(`'${config.appId}'`),
    `src/applink.js does not report appId ${config.appId}`);
});

test('Electron stays on a supported major', () => {
  // Electron backports security fixes to the latest three majors only. 33 sat
  // eight lines outside that window while this app captured the screen, the
  // microphone and system audio. Pinned so a careless install cannot walk it
  // back without someone noticing.
  const declared = require('../package.json').devDependencies.electron;
  const major = Number(/(\d+)/.exec(declared)[1]);
  assert.ok(major >= 44, `electron ${declared} is below the supported window`);
});

test('the bundled whisper runtime lands where the packaged app looks for it', () => {
  // src/whisper-runtime.js resolves the runtime from process.resourcesPath. On
  // macOS that is inside the .app bundle, not beside it — and the afterPack
  // hook wrote it beside it, so a build made specifically to include local
  // transcription shipped without it and reported the runtime unavailable.
  const { resourcesDirectory } = require('../scripts/after-pack.js');

  const mac = resourcesDirectory({
    appOutDir: '/tmp/out/mac-arm64',
    packager: { platform: { nodeName: 'darwin' }, appInfo: { productFilename: 'Halyard' } },
  });
  assert.equal(mac, '/tmp/out/mac-arm64/Halyard.app/Contents/Resources');

  const win = resourcesDirectory({
    appOutDir: '/tmp/out/win-unpacked',
    packager: { platform: { nodeName: 'win32' }, appInfo: { productFilename: 'Halyard' } },
  });
  assert.equal(win, '/tmp/out/win-unpacked/resources');

  // electron-builder's own answer wins when it offers one.
  const asked = resourcesDirectory({
    appOutDir: '/tmp/out/mac-arm64',
    packager: {
      platform: { nodeName: 'darwin' },
      appInfo: { productFilename: 'Halyard' },
      getResourcesDir: (dir) => `${dir}/Halyard.app/Contents/Resources`,
    },
  });
  assert.equal(asked, '/tmp/out/mac-arm64/Halyard.app/Contents/Resources');
});

// The files list is an allowlist; a preload missing from it only fails at
// launch of the packaged app, when that window opens with no bridge.
test('every preload main.js loads is shipped in the packaged app', () => {
  const config = require('../electron-builder.cjs');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const preloads = [...main.matchAll(/preload:\s*path\.join\(__dirname,\s*'([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(preloads.includes('notebook-preload.js'), 'expected the notebook preload to be found');
  for (const file of preloads) assert.ok(config.files.includes(file), `${file} is not in electron-builder files`);
});
