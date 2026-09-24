const path = require('path');

const WHISPER_CPP_VERSION = '1.9.1';
const RELEASE_BASE_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/v${WHISPER_CPP_VERSION}`;
// The exact upstream commit that v1.9.1 tags. This, not a hash of the zip, is
// what the macOS source build is pinned to.
//
// It used to pin the SHA-256 of GitHub's auto-generated tag archive
// (/archive/refs/tags/…), and the note here warned that those are not
// byte-stable. They are not: on 2026-09-19 that download hashed to 98a57a88…
// against a pinned e684d836…, and `npm run prepare:whisper` failed with
// "Artifact checksum verification failed" — which reads exactly like a
// compromised download. It was not one. The archive's embedded commit matched
// this SHA, and this SHA matches refs/tags/v1.9.1 upstream.
//
// A check that fails on GitHub's recompression schedule rather than on a
// security event is worse than no check, because the one time it matters
// nobody believes it. Fetching by commit and verifying the commit checks the
// thing that actually has to be true: that we built the source the upstream
// tag points at.
const SOURCE_COMMIT_SHA = 'f049fff95a089aa9969deb009cdd4892b3e74916';
const SOURCE_ARCHIVE_URL = `https://codeload.github.com/ggml-org/whisper.cpp/zip/${SOURCE_COMMIT_SHA}`;

const RUNTIME_TARGETS = Object.freeze({
  'win32-x64': Object.freeze({
    kind: 'archive',
    archiveType: 'zip',
    filename: 'whisper-bin-x64.zip',
    bytes: 7982101,
    sha256: '7d8be46ecd31828e1eb7a2ecdd0d6b314feafd82163038ab6092594b0a063539',
    executable: 'whisper-server.exe'
  }),
  'linux-x64': Object.freeze({
    kind: 'archive',
    archiveType: 'tar.gz',
    filename: 'whisper-bin-ubuntu-x64.tar.gz',
    bytes: 9379235,
    sha256: 'f3bf3b4369a99b54665b0f19b88483b30de27f25963b0414235dea03198515c5',
    executable: 'whisper-server'
  }),
  'linux-arm64': Object.freeze({
    kind: 'archive',
    archiveType: 'tar.gz',
    filename: 'whisper-bin-ubuntu-arm64.tar.gz',
    bytes: 4555819,
    sha256: 'e0b66cd551ff6f2a28fabe3c6e89691eea037bb76833493abb9a71ca788994b3',
    executable: 'whisper-server'
  }),
  'darwin-x64': Object.freeze({
    kind: 'source',
    sourceArchitecture: 'x86_64',
    executable: 'whisper-server'
  }),
  'darwin-arm64': Object.freeze({
    kind: 'source',
    sourceArchitecture: 'arm64',
    executable: 'whisper-server'
  })
});

function getRuntimeTarget(platform = process.platform, architecture = process.arch) {
  const key = `${platform}-${architecture}`;
  const target = RUNTIME_TARGETS[key];
  if (!target) throw new Error(`Local Whisper is not packaged for ${key}.`);
  return {
    ...target,
    key,
    url: target.kind === 'archive' ? `${RELEASE_BASE_URL}/${target.filename}` : SOURCE_ARCHIVE_URL
  };
}

function getRuntimeExecutablePath(runtimeDirectory, platform = process.platform, architecture = process.arch) {
  return path.join(runtimeDirectory, getRuntimeTarget(platform, architecture).executable);
}

module.exports = {
  WHISPER_CPP_VERSION,
  RUNTIME_TARGETS,
  SOURCE_ARCHIVE_URL,
  SOURCE_COMMIT_SHA,
  getRuntimeTarget,
  getRuntimeExecutablePath
};
