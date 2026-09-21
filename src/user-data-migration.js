// Carry a user's data across the rename from "cue" to "Halyard".
//
// app.getPath('userData') is derived from the app's name, so renaming the app
// silently points it at an empty directory. Nothing is deleted — it is worse
// than that, because the app opens looking factory-fresh: no settings, no
// downloaded speech models, and a user with no reason to suspect their data is
// sitting intact one directory over.
//
// Two files are deliberately NOT carried across, and that is the part worth
// understanding. Electron's safeStorage encrypts through a keychain item named
// after the app ("cue Safe Storage"), so a renamed app gets a different key and
// cannot decrypt what the old one wrote. Copying provider-keys.enc would move
// ciphertext that nothing can ever open, and provider-keys.js would report it
// as "could not unlock your saved provider keys" — pointing the user at their
// keychain, when the real cause is the rename. Leaving the files behind and
// saying so plainly is the honest version.
//
// Runs once: the marker is the new settings file existing.

const fs = require('node:fs');
const path = require('node:path');

/** Carried across. Directories are moved whole. */
const MIGRATE = [
  { from: 'cue-data.json', to: 'halyard-data.json' },
  { from: 'whisper-models', to: 'whisper-models', directory: true },
];

/** Left behind, with a reason the user can act on. */
const STRANDED = [
  { file: 'provider-keys.enc', what: 'your provider API keys' },
  { file: 'capture.enc', what: 'the buffered transcript from an interrupted capture' },
];

/**
 * @param {object} options
 * @param {string} options.userDataPath Where the app stores data now.
 * @param {string} [options.legacyName]  The old app name, which is also the old directory name.
 * @param {(message: string) => void} [options.log]
 * @returns {{migrated: string[], stranded: string[], legacyPath: string|null}}
 */
function migrateLegacyUserData({ userDataPath, legacyName = 'cue', log = console.log }) {
  const result = { migrated: [], stranded: [], legacyPath: null };
  if (!userDataPath) return result;

  const legacyPath = path.join(path.dirname(userDataPath), legacyName);
  // Case-insensitive filesystems (the macOS default) would otherwise let the
  // app migrate a directory onto itself.
  if (legacyPath.toLowerCase() === userDataPath.toLowerCase()) return result;
  if (!fs.existsSync(legacyPath)) return result;

  for (const entry of MIGRATE) {
    const source = path.join(legacyPath, entry.from);
    const target = path.join(userDataPath, entry.to);
    // Never overwrite. If the new location already has it, the user has been
    // running under the new name and that copy is the current one.
    if (!fs.existsSync(source) || fs.existsSync(target)) continue;
    try {
      fs.mkdirSync(userDataPath, { recursive: true });
      // rename() is instant within a volume, which matters because
      // whisper-models holds multi-hundred-megabyte model files and a copy
      // would need that space twice over.
      fs.renameSync(source, target);
      result.migrated.push(entry.to);
    } catch (error) {
      if (error.code === 'EXDEV' && entry.directory) {
        try {
          fs.cpSync(source, target, { recursive: true });
          fs.rmSync(source, { recursive: true, force: true });
          result.migrated.push(entry.to);
          continue;
        } catch (copyError) {
          log(`[halyard] could not migrate ${entry.from}: ${copyError.message}`);
          continue;
        }
      }
      // A failed migration must never stop the app from starting. The data is
      // still in the old directory, which is the same position as not trying.
      log(`[halyard] could not migrate ${entry.from}: ${error.message}`);
    }
  }

  for (const entry of STRANDED) {
    if (fs.existsSync(path.join(legacyPath, entry.file))) result.stranded.push(entry.what);
  }

  if (result.migrated.length) {
    log(`[halyard] migrated from the previous app name: ${result.migrated.join(', ')}`);
  }
  if (result.stranded.length) {
    log(
      `[halyard] ${result.stranded.join(' and ')} could not be carried over — the OS keychain item ` +
      `that encrypted them is bound to the old app name. Re-enter your keys in Settings. ` +
      `The old files are still in ${legacyPath} and nothing was deleted.`
    );
  }
  if (result.migrated.length || result.stranded.length) result.legacyPath = legacyPath;
  return result;
}

module.exports = { migrateLegacyUserData, MIGRATE, STRANDED };
