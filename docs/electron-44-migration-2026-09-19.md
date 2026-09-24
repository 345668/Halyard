# Electron 33 → 44

**Date:** 2026-09-19 · **Branch:** `chore/electron-44` · Closes finding 1 of
[the upgrade audit](upgrade-audit-2026-09-19.md).

`electron@33.2.1` → `electron@^44.4.3`. Eleven majors, and the only source
change required was none: `package.json` and the lockfile, nothing else.

That is a surprising result for a jump this size, so what follows is the
evidence, not a claim.

## Every breaking change 34–44, against what this app actually uses

Read from Electron's own `docs/breaking-changes.md` and checked one by one.

| Version | Change | Applies here? |
| --- | --- | --- |
| **39** | macOS requires `NSAudioCaptureUsageDescription` for `desktopCapturer` | **Yes — and already satisfied.** `electron-builder.cjs` has set it in `extendInfo` all along. Verified present in the packaged Info.plist. |
| **43** | `NativeImage.toBitmap()` normalizes color space to sRGB | **No.** `main.js:771` only asks whether any byte is non-zero, to tell a real screenshot from a black one. Black is black in any color space, so the predicate is unaffected. |
| **40** | `clipboard` removed from the renderer | No — no renderer clipboard use. |
| **42** | Binary no longer auto-downloads in `postinstall` | Behavioural only; the binary now downloads on first run. Visible in the log as "Downloading Electron binary…". |
| **41** | PDFs render in the same WebContents | No — PDFs are parsed by `pdf-parse` in Node, never displayed. |
| **43** | Workers in subframes need `nodeIntegrationInSubFrames` | No subframes. |
| **43** | Preload only in DevTools extension frames | No DevTools extensions. |
| **38** | macOS 11 support dropped, 12+ required | **Deployment note.** Anyone still on Big Sur cannot run this build. |
| **36** | `app.commandLine` lowercases switches | No `commandLine` use. |
| **34, 35, 37, 44** | Windows menu bar, Linux dialogs, utility processes, `select-client-certificate` | None used. |

## What was verified running, not inferred

Both from source and from a packaged `--dir` build, driven over the remote
debugger:

- **Boots**, renderer loads, **no console errors and no exceptions**.
- `systemPreferences.getMediaAccessStatus` → mic and screen both report
  `granted`.
- `safeStorage` encrypt/decrypt round-trips — the Anker queue unlocks.
- The settings store loads, including the newer `qwenVisionModel` key.
- `globalShortcut.register` — all five registered. The app logs
  `shortcut_unavailable` when one is taken, and nothing logged.
- App-link state, whisper model catalogue, capture state all respond.
- The overlay's layout is unchanged, and the Ask Anker wiring still resolves.
- `electron-builder@26` packages Electron 44 without complaint, and the
  resulting Info.plist carries `NSAudioCaptureUsageDescription`,
  `NSMicrophoneUsageDescription` and `LSUIElement`.

One log line, `Network service crashed or was terminated, restarting service`,
appears at startup. **It is not new** — it is in the Electron 33 logs from
before the upgrade too, so it is pre-existing dev noise rather than a
regression. Worth recording precisely because it is the sort of thing an
upgrade gets blamed for.

Advisories: **5 high → 1**. The Electron advisory is gone. What remains is
`extract-zip`, reached through `electron-builder`, which never ships in the app.

## Not verified, and why

**No live capture was run.** Starting a capture records the microphone, the
screen and system audio, so it is not something to trigger unattended on
someone's machine. Untested by this work, therefore:

- microphone and system-audio capture through `desktopCapturer`
- the streaming STT path and the local whisper runtime
- screenshot capture during an active session

The permission APIs those depend on all answer correctly, and the packaged
plist carries the key that v39 now demands, so the known hazards are cleared.
That is not the same as having heard it transcribe a sentence. **Run one real
call before this reaches anyone.**

## Separately noticed

The stored settings on this machine still carry `models.qwen.fast:
"qwen-vl-plus"` — the default from before the conversational-model change.
Stored settings win over defaults, which is right for a value a user chose, but
this one was never chosen; it was simply the old default. Whether to migrate
old defaults forward is a decision, not a bug, and it is not made here.

## Remaining from the audit

Finding 1 is closed. Finding 2 — no Apple Developer certificate — is untouched
and still blocks distribution entirely: this build is ad-hoc signed, runs
locally, and macOS will refuse it after a download.
