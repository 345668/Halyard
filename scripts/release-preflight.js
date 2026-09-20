#!/usr/bin/env node
// Everything that has to be true before a macOS release can be distributed.
//
// An ad-hoc build runs fine on the machine that made it, which is exactly why
// this is worth checking deliberately: the failure appears only after someone
// downloads it, as "the app is damaged and can't be opened", with no hint that
// signing was the cause. Since macOS 15 the right-click → Open escape hatch no
// longer clears it either.
//
//   node scripts/release-preflight.js
//
// Reports what is present, what is missing, and the exact command to run once
// it passes. Changes nothing.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const results = [];
const ok = (name, detail) => results.push({ state: 'ok', name, detail });
const bad = (name, detail, fix) => results.push({ state: 'missing', name, detail, fix });
const warn = (name, detail, fix) => results.push({ state: 'warn', name, detail, fix });

function run(cmd, args) {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
}

// ── 1. The certificate ──────────────────────────────────────────────────────
// "Developer ID Application" specifically. A "Mac Developer" or "Apple
// Development" certificate signs for local use and is REJECTED for
// distribution, which is a confusing failure to hit late.
const identities = run('security', ['find-identity', '-v', '-p', 'codesigning']) || '';
const devIdLines = identities.split('\n').filter((l) => l.includes('Developer ID Application'));
if (devIdLines.length) {
  ok('Developer ID Application certificate', devIdLines[0].trim().replace(/^\d+\)\s*/, ''));
} else {
  const other = identities.split('\n').filter((l) => /Apple Development|Mac Developer/.test(l));
  bad('Developer ID Application certificate',
    other.length
      ? `found ${other.length} signing identity/identities, but none is a Developer ID Application — those sign for local use only and are refused for distribution`
      : 'no code-signing identities in the keychain',
    'Apple Developer Program membership ($99/yr), then Certificates → + → Developer ID Application, download and double-click the .cer');
}

// ── 2. Notarisation credentials ─────────────────────────────────────────────
for (const [name, hint] of [
  ['APPLE_ID', 'the Apple ID email on the developer account'],
  ['APPLE_APP_SPECIFIC_PASSWORD', 'appleid.apple.com → Sign-In and Security → App-Specific Passwords'],
  ['APPLE_TEAM_ID', 'developer.apple.com → Membership → Team ID'],
]) {
  if (process.env[name]) ok(name, 'set'); else bad(name, 'not set', hint);
}

const notary = run('xcrun', ['--find', 'notarytool']);
if (notary) ok('notarytool', notary.trim()); else bad('notarytool', 'not found', 'install Xcode command line tools: xcode-select --install');

// Credentials that exist but do not work fail after the build, which wastes
// the slowest step. Ask Apple now.
if (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID && notary) {
  const history = run('xcrun', ['notarytool', 'history',
    '--apple-id', process.env.APPLE_ID,
    '--password', process.env.APPLE_APP_SPECIFIC_PASSWORD,
    '--team-id', process.env.APPLE_TEAM_ID]);
  if (history) ok('notarytool credentials', 'accepted by Apple');
  else bad('notarytool credentials', 'Apple rejected them', 'check the app-specific password and team id; the Apple ID must be the one on the developer account');
}

// ── 3. Build configuration ──────────────────────────────────────────────────
const entitlements = path.join(ROOT, 'build-resources', 'entitlements.mac.plist');
if (fs.existsSync(entitlements)) {
  const xml = fs.readFileSync(entitlements, 'utf8');
  const needed = ['com.apple.security.device.audio-input'];
  const missing = needed.filter((k) => !xml.includes(k));
  if (missing.length) warn('entitlements', `missing ${missing.join(', ')}`, 'the hardened runtime blocks microphone access without it');
  else ok('entitlements', 'present, with audio-input');
} else {
  bad('entitlements', 'build-resources/entitlements.mac.plist not found', 'notarisation requires the hardened runtime, which requires entitlements');
}

// ── 4. Identity that cannot change later ────────────────────────────────────
// appId is how macOS and Windows recognise an app across upgrades. Changing it
// after a release makes the new version a DIFFERENT app: the old one is left
// installed, and nothing migrates.
const appId = (fs.readFileSync(path.join(ROOT, 'electron-builder.cjs'), 'utf8').match(/appId:\s*"([^"]+)"/) || [])[1];
if (appId && appId.startsWith('com.Halyard')) {
  warn('appId', `still "${appId}" while productName is "Anker Call Intelligence"`,
    'settle this BEFORE the first signed release — changing it afterwards strands every install');
} else if (appId) {
  ok('appId', appId);
}

// ── report ──────────────────────────────────────────────────────────────────
const pad = (s) => s.padEnd(34);
console.log('\nmacOS release preflight\n');
for (const r of results) {
  const mark = r.state === 'ok' ? '  ok  ' : r.state === 'warn' ? ' warn ' : ' MISS ';
  console.log(`${mark} ${pad(r.name)} ${r.detail}`);
  if (r.fix) console.log(`${' '.repeat(7)}${pad('')} → ${r.fix}`);
}

const blocking = results.filter((r) => r.state === 'missing');
const warnings = results.filter((r) => r.state === 'warn');
console.log('');
if (blocking.length) {
  console.log(`${blocking.length} blocking item(s). A build made now is ad-hoc signed: it runs here and macOS refuses it after a download.`);
  process.exitCode = 1;
} else {
  console.log('Ready to sign and notarise:\n');
  console.log('  MAC_SIGN=1 npx electron-builder --mac zip\n');
  console.log('Then publish with:\n');
  console.log('  node <anker>/scripts/publish-call-release.mjs dist/*.zip\n');
  console.log('which re-checks the signature with spctl and refuses an unsigned artifact.');
}
if (warnings.length) console.log(`${warnings.length} warning(s) above are not blocking, but the appId one cannot be undone after release.`);
