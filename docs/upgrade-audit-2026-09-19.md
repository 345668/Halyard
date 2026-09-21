# Call Intelligence desktop — upgrade and distribution audit

**Date:** 2026-09-19 · **Commit audited:** `7858186` on `feat/anker-private-sync` · **App version:** 0.2.2

Scope: what has to be true before this app can be handed to someone on a private
download page and simply installed and run.

Verified, not assumed: the test suite was run (151 pass), `npm audit` was run
against the lockfile, the live release endpoints and production environment were
inspected, and the packaged-build config was read against Anker's manifest
validator.

---

## Summary

The app is in better shape internally than it is as a *distributable product*.
Security posture in the renderer is sound, the tests are green, and Anker already
has a complete private download pipeline waiting for artifacts.

Nothing can be downloaded and run today, and three of the blockers cannot be
cleared by writing code.

| # | Finding | Severity | Blocked on |
| --- | --- | --- | --- |
| 1 | ~~Electron 33 is 11 majors behind and receives no security patches~~ | ~~**Critical**~~ | **Fixed 2026-09-19** |
| 2 | No code signing certificate — macOS will refuse to open the app | **Critical** | Apple Developer account |
| 3 | No release has ever been published; the download page has nothing to serve | **High** | 1 + 2 |
| 4 | No auto-update mechanism of any kind | **High** | Engineering |
| 5 | The app still calls itself "Halyard" and asks for your resume | **High** | Engineering |
| 6 | Windows builds are unsigned — SmartScreen will warn every user | Medium | Code-signing certificate |
| 7 | ~~`@xmldom/xmldom` high-severity advisories in the dependency tree~~ | ~~Medium~~ | **Fixed 2026-09-19** |
| 8 | The in-app "source" link points at the archived repository | Low | Engineering |

---

## 1. Electron 33 is out of support — **Critical**

`package.json` pins `electron@33.2.1`. The current stable line is **44.4.3**.

Electron backports security fixes only to the latest three majors. 33 is eight
lines outside that window, so it has received **no Chromium or Node security
patches for a considerable time** — and every Chromium patch that lands in a
supported line is a public description of a bug that is still open in 33.

This matters more here than for a typical desktop app. This one captures the
screen, the microphone and system audio, and holds API keys for Anthropic,
OpenAI and Google. It is the highest-value process on the user's machine.

**Fixed on 2026-09-19** — see
[electron-44-migration-2026-09-19.md](electron-44-migration-2026-09-19.md).

I expected real breakage around `session`/permission handlers, `desktopCapturer`
and the overlay window. There was none: the only change required was the version
itself. The one breaking change that does apply (v39 requiring
`NSAudioCaptureUsageDescription` on macOS) was already satisfied, because
`electron-builder.cjs` had set that key all along.

Live capture and the STT path remain untested — running them records the
microphone and screen — so one real call is still owed before release.

## 2. No code signing — **Critical, and not a code problem**

`electron-builder.cjs` is already written correctly for this: `MAC_SIGN=1` plus
`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` produces a signed,
hardened-runtime, notarized, stapled build. Without them it falls back to
`identity: null`.

The fallback is fine for running a build you made yourself. **It cannot be
distributed.** macOS quarantines anything downloaded from a browser, and an
ad-hoc-signed app fails Gatekeeper on first launch — and since macOS 15 the old
right-click → Open escape hatch no longer clears it. The user sees a dialog
saying the app is damaged and should be moved to the Bin. There is no
instruction you can put on the download page that honestly works around this.

**Needs from you:** an Apple Developer Program membership ($99/yr), a
*Developer ID Application* certificate, and an app-specific password. Until
those exist, a macOS download page cannot deliver a working install, and I would
not publish one.

## 3. Nothing is published — **High**

Anker's side is already built and is better than I expected:

- `lib/calls/releases.ts` validates a manifest — platform, semver, blob path,
  filename charset, SHA-256, byte size, and an explicit `approved: true` that
  the comment says is set only after notarization and review.
- `/api/calls/download` is sign-in gated, streams from a **private** blob store,
  re-checks the byte size before streaming, and returns the checksum in a header.
- The dashboard already renders whatever the manifest lists.

But `ANKER_CALL_RELEASES` and `ANKER_CALL_BLOB_TOKEN` are **not set in
production**, so `callReleases()` returns `[]` and the page correctly says
installers are not yet published. The pipeline has never carried an artifact.

Anker's `scripts/publish-call-release.mjs` (added with this audit) closes the
remaining gap: it hashes and uploads built artifacts and prints the exact
manifest JSON to set as the environment variable. It refuses an unsigned macOS
artifact outright, so finding 2 cannot be published past by accident.

## 4. No auto-update — **High**

There is no `electron-updater`, no `autoUpdater` usage anywhere in `main.js`, and
`publish: null` in the build config. Once a build is installed it is frozen
forever.

For an app with findings 1 and 7 in it, that is the difference between "we
patched it" and "we emailed everyone and hoped". It also means every future fix
requires each user to return to the download page, uninstall and reinstall.

**Work:** `electron-updater` pointed at a generic feed. The download endpoint's
auth model does not fit an updater (it needs an unauthenticated, cacheable feed
per channel), so this needs either a signed-URL feed or a separate token — worth
designing before building.

## 5. It is still "Halyard" — **High**

The installer says *Anker Call Intelligence*, and then the app opens a window
titled **Halyard**, with a quit button reading *Quit Halyard*, and settings panes asking
the user to paste their **resume** and the **job description for the role you're
interviewing for**.

Counted in the current tree:

| Area | "Halyard" | "interview" |
| --- | --- | --- |
| `renderer/` | 130 | 15 |
| `src/` | 37 | 31 |
| `README.md` | 50 | 2 |
| `main.js` | 11 | 3 |

The identifiers are the same story: package `name: "Halyard"`, `author: "Halyard"`,
`appId: "com.anker.halyard"`.

Two decisions are tangled here and should be separated. Renaming strings is
mechanical. Deciding whether the **interview-assistant feature set** (resume
parsing, job descriptions, questions to ask the interviewer) belongs in a
product you hand to investors and founders is a product call — that is upstream
Cluely behaviour, not Anker behaviour, and it is a different proposition to
"capture a call and sync the transcript".

Note `appId` is what macOS and Windows use for identity across upgrades. Change
it **before** the first signed release, never after; changing it later makes the
new version a different app and strands the old install.

## 6. Windows builds are unsigned — Medium

`win.target: nsis`, with no `certificateFile`/`signtoolOptions`. An unsigned
NSIS installer triggers SmartScreen's "Windows protected your PC" screen; the
user has to click *More info* → *Run anyway*. It installs, unlike macOS, but it
is exactly the interaction that teaches people to ignore that warning.

An OV certificate warns until reputation accrues; an EV certificate clears
SmartScreen immediately.

## 7. Vulnerable transitive dependency — Medium

`npm audit --omit=dev` reports one **high** advisory: `@xmldom/xmldom <= 0.8.14`,
ten advisories including injection bypasses and several quadratic-complexity
denial-of-service paths. It arrives through the document-parsing chain
(`mammoth` / `pdf-parse`), which processes **user-supplied files** — the exact
path where a malicious document matters.

**Fixed on 2026-09-19.** `npm audit fix` took `@xmldom/xmldom` to 0.8.15,
`fast-uri` to 3.1.8 and `js-yaml` to 4.3.2 — lockfile only, `package.json`
untouched. 172 tests pass and the app boots.

With dev dependencies included the count was 5 high, not 1: the other two are
`electron` itself and `extract-zip`, and **both are finding 1 wearing a
different hat** — npm will only clear them by installing Electron 44, which is
the major upgrade that needs its own project. `npm audit fix --force` would do
it silently as a side effect of a security chore, which is exactly the wrong
way to cross eleven majors. 2 high remain, deliberately.

## 8. Stale source link — Low

`components/calls/call-intelligence.tsx` links to
`github.com/345668/Call-Intelligence/tree/feat/anker-private-sync`. That
repository was archived; the app now lives at `345668/anker-call-intelligence`.
Anyone following the link from the dashboard lands in the wrong place.

---

## What is actually good

Worth recording so a future pass does not "fix" it:

- `contextIsolation: true`, `nodeIntegration: false`, and a real CSP on the
  renderer (`default-src 'self'`, no remote script). That is the right shape.
- 151 tests pass, including a build-config test that pins the artifact filename
  to Anker's manifest regex — the kind of test that stops a whole release class
  of bug.
- Provider keys are held in the OS credential store, not plaintext settings.
- The download endpoint verifies size before streaming and publishes a checksum.
- `asar: false` is unusual but is a GPL-friendly choice; see below.

## Licence obligation

The app is **GPL-3.0-or-later**. Distributing binaries — including privately, to
a limited audience — obliges you to offer the corresponding source of *that
build* to each recipient. The download page should carry a source link next to
the installer (finding 8 makes the current one wrong). This is cheap to satisfy
and awkward to retrofit after the fact.

---

## Suggested order

1. **Get the Apple Developer account moving.** It gates everything on macOS and
   involves a waiting period you cannot compress. Start it before any code work.
2. **`npm audit fix`** — small, isolated, tests cover it.
3. **Decide the product question in finding 5**, then do the rename in one pass,
   fixing `appId` at the same time, *before* the first signed build.
4. **Upgrade Electron to 44** as its own project.
5. **First signed release** through Anker's `scripts/publish-call-release.mjs`.
6. **Auto-update** once there is a release cadence to update from.

Steps 2, 3 and 5 are reachable now. Step 1 is on you, and step 5 waits for it.
