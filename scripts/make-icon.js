// Regenerate the app icon from build-resources/icon.svg.
//
//   npx electron scripts/make-icon.js
//
// Renders the SVG with Electron's own Chromium (offscreen, transparent), so no
// image tool has to be installed, then builds the macOS .icns with the
// system's `sips` and `iconutil`. Writes build-resources/icon.png (1024 px,
// used for Windows/Linux) and build-resources/icon.icns (macOS).

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const RES = path.join(__dirname, '..', 'build-resources');
const SIZE = 1024;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(RES, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({
    width: SIZE, height: SIZE, show: false, transparent: true, frame: false,
    webPreferences: { offscreen: true },
  });
  // Keep the most recent frame: the first paint arrives before the SVG has
  // rendered and is blank (that is what a first attempt wrote).
  let latest = null;
  win.webContents.on('paint', (_e, _dirty, image) => { latest = image; });
  const html = `<html><body style="margin:0;background:transparent">${svg}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  win.webContents.invalidate();
  await new Promise((r) => setTimeout(r, 1000));
  if (!latest || latest.isEmpty()) throw new Error('nothing was painted');
  const image = latest.resize({ width: SIZE, height: SIZE, quality: 'best' });
  const png = path.join(RES, 'icon.png');
  fs.writeFileSync(png, image.toPNG());

  if (process.platform === 'darwin') {
    const set = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-icon-')) + '/icon.iconset';
    fs.mkdirSync(set);
    for (const s of [16, 32, 128, 256, 512]) {
      execFileSync('sips', ['-z', String(s), String(s), png, '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
      execFileSync('sips', ['-z', String(s * 2), String(s * 2), png, '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(RES, 'icon.icns')]);
  }
  console.log('wrote', png, process.platform === 'darwin' ? 'and icon.icns' : '');
  app.exit(0);
});
