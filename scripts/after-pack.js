const path = require('path');
const { Arch } = require('builder-util');
const { prepareWhisperRuntime } = require('./prepare-whisper-runtime');

/** Add the matching native runtime after Electron has assembled each target.
 *
 * Opt-in via HALYARD_BUNDLE_WHISPER=1. Preparing the runtime downloads a pinned
 * release on Windows/Linux and builds whisper.cpp from source with cmake on
 * macOS, so leaving it on by default would make every `npm run pack` and every
 * release build depend on the network and on a local toolchain — including the
 * signed macOS release, which has nothing to do with local transcription.
 * Local whisper is one optional speech-to-text provider among several; the app
 * runs fine without the bundled runtime and simply does not offer it.
 */
/**
 * Where the packaged app will look for the runtime — `process.resourcesPath`.
 *
 * On Windows and Linux that is `<appOutDir>/resources`, which is what this
 * script used unconditionally. On macOS the resources are INSIDE the bundle,
 * at `<appOutDir>/<Product>.app/Contents/Resources`, so the runtime was being
 * written to a sibling directory of the .app: present in dist/, absent from
 * every zip, and invisible to the app. The only symptom was local
 * transcription reporting itself unavailable in a packaged macOS build that
 * had been built specifically to include it.
 */
function resourcesDirectory(context) {
  // electron-builder knows this; ask it before computing it by hand.
  const fromPackager = context.packager.getResourcesDir?.(context.appOutDir);
  if (fromPackager) return fromPackager;
  if (context.packager.platform.nodeName === 'darwin') {
    return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  }
  return path.join(context.appOutDir, 'resources');
}

module.exports = async function afterPack(context) {
  if (!process.env.HALYARD_BUNDLE_WHISPER) {
    console.log('[halyard] Skipping the bundled whisper runtime (set HALYARD_BUNDLE_WHISPER=1 to include it).');
    return;
  }
  const platform = context.packager.platform.nodeName;
  const architecture = typeof context.arch === 'number' ? Arch[context.arch] : context.arch;
  if (!platform || !architecture) throw new Error('electron-builder did not provide a runtime target.');

  const outputDirectory = path.join(resourcesDirectory(context), 'whisper-runtime');
  await prepareWhisperRuntime({ platform, architecture, outputDirectory });
  console.log(`[halyard] bundled the whisper runtime at ${outputDirectory}`);
};

module.exports.resourcesDirectory = resourcesDirectory;
