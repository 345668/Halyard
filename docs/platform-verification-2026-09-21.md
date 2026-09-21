# What is verified, on what, and what is only reasoned about

**Date:** 2026-09-21 · Halyard 0.2.2, Electron 44.4.3

Written because "it works" had been standing on a macOS measurement and a
plausible argument about the other two platforms, and the difference was not
recorded anywhere a reader could see it.

## The table

| | macOS 15.6 arm64 | Windows | Linux |
| --- | --- | --- | --- |
| Screen capture | **measured** | not run | not run |
| Microphone (`you`) | **measured** — 2573 mean RMS, 9898 peak | not run | not run |
| System audio (`them`) | **measured** — 2364 mean RMS, real transcript | not run | n/a — Chromium has no loopback |
| Silero VAD | **measured** on both channels | not run | not run |
| Local whisper, packaged | **measured** — runtime bundled, 9 transcriptions | not run | not run |
| Content protection | not run | not run | n/a |

Everything in the "not run" column is untested **since the Electron 33 → 44
upgrade**, which is the honest statement. It is not known-broken; it is
unknown, and it has been unknown for a while.

## Windows

`them` takes an entirely different route: `request.audio = true` in the display
media handler, which is WASAPI loopback. It never touches ScreenCaptureKit or
Apple's CoreAudio Tap, so **the macOS silence bug and its fix do not apply to
Windows in either direction** — the fix cannot have broken it, and it cannot
have been suffering from the same cause.

What is genuinely uncertain on Windows:

- Whether Electron 44's Chromium still serves `audio: true` the same way. This
  is the most likely place for a silent regression, and it would present
  exactly as macOS did: a track that yields nothing.
- `setContentProtection` / `WDA_EXCLUDEFROMCAPTURE` on builds below 19041,
  where it degrades to a black box rather than true exclusion.
- The NSIS per-user install, untouched since the rename changed `appId`,
  `productName` and the artifact name.

**The audio meter is now the tool for the first of those.** `mean RMS`, `peak
RMS` and `silentFrames` per channel turn "is it working" into one reading. A
Windows tester does not need to know anything about this codebase: start a
capture, play speech, read `them.peakRms`. Zero means the track is empty
whatever the frame counters say.

## Linux

Chromium implements system-audio loopback on macOS and Windows only. `them`
cannot work, and the honest thing is to say so rather than to imply a fix is
pending.

Two bugs here were found by reading, and are fixed:

1. Linux fell into the macOS branch of the display media handler and was sent
   `audio: 'loopback'` — a value Chromium cannot serve there. Harmless, and
   misleading to anyone debugging it.
2. When no track appeared, the failure message told the user **meeting audio
   needs macOS 14.4+**. On Linux. The message is now per platform.

Screen capture, microphone and everything downstream should work on Linux; the
AppImage targets exist and have not been run.

## How to verify a platform in five minutes

1. Build: `HALYARD_BUNDLE_WHISPER=1 npx electron-builder --dir`
2. Launch with `--remote-debugging-port=9222`
3. Start a capture, play something with speech for ~30 seconds, stop
4. Read `window.halyard.captureState()`

What to look for, in order — each rules out a different failure:

| Reading | Means |
| --- | --- |
| `frames` ≈ 3.9/sec, `bytes/frame` = 8192 | audio is arriving at all |
| `peakRms` well above 0 | the frames contain sound, not silence |
| `silentFrames` ≪ `frames` | it is sound, not an empty stream |
| `utterances` ≥ 1 with `meanUtteranceMs` in the thousands | the VAD is segmenting |
| transcript lines labelled `Them` | the whole path works |

A frame count alone proves nothing. That is the lesson of 2026-09-20, where
`them` reported 201 correctly sized frames at the correct rate with every
sample zero, and every check short of looking at the samples called it working.

## Not covered

- Windows and Linux CI. Everything above is a human running a build.
- Windows 10 below 19041, where content protection degrades.
- Intel macs. The x64 target builds; nobody has run it.
