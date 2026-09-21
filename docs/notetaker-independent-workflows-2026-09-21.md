# Independent Anker notetaker and cited technical practice

## Behavior

The overlay now has a separate **AI notetaker** switch and **Open notes** button. Notes open in an independent Electron window, so editing a meeting no longer blocks Halyard's core controls. The notetaker uses a sandboxed, least-privilege preload: no provider-key access, screenshot capture, settings mutations or workspace uploads.

A shared audio pipeline tracks two independent consumers: the core assistant and the notetaker. Either consumer can stop without stopping the other. Core capture startup cancellation remains supported. Notes-only final/interim transcripts are excluded from core assistant context and its separate Anker upload buffer. Notebook generation and practice requests do not touch the core AI busy state, messages or screen.

Note workflow: start → collect finalized transcript turns → pause/resume → finish → review transcript → optionally generate an AI draft → edit/save → export. Live and paused session records are protected against editor overwrite. Finishing creates a stable record; the next start gets a new ID. Interrupted sessions recover paused and never turn the microphone back on automatically. Failed note writes pause note collection and retain the failed turn in memory for retry while the app remains open; if the disk cannot save, that unsaved turn cannot survive a process crash. Core capture continues independently.

The session boundary follows finalized transcription, not raw audio sample timestamps. Review content around pause/resume boundaries. Permission and system-audio behavior still require native desktop testing. Separate sessions remain local; core captures retain the existing explicit Anker upload workflow. No automatic analysis, upload, email or platform mutation was introduced.

## Technical-practice workflow

Eight problem references are bundled unchanged from **Hoanh An, hoanhan101/algo**, commit `46d524ff83ff5fc2f4c6d2a63daa1f7b11a883ae`:

- Two sum — hash maps
- Merge meeting times — intervals
- Linked list cycle — fast/slow pointers
- Valid parentheses — stacks
- Climbing stairs — dynamic programming
- LRU cache — data structures
- Longest substring with k distinct characters — sliding windows
- Balanced binary tree — trees

Repository: https://github.com/hoanhan101/algo

`vendor/algo` contains the unmodified Go reference files, MIT license, copyright/attribution notice and per-file SHA-256 manifest. The notebook verifies integrity when reading a problem and derives canonical links from the pinned commit. No arbitrary renderer-provided URL or file path is fetched or opened.

The user selects a problem, writes an attempt and requests a hint, answer review or reference walkthrough. Only the selected source and attempt are sent to the configured provider; meeting transcripts, organization context and screenshots are excluded. AI feedback is a draft that the user reviews and saves. The problem citation is preserved in the UI and Markdown/text/PDF exports. Changing a worked problem requires a new practice entry, keeping attempts attached to their original source.

This is reference-grounded practice, not model training, fine-tuning or an executable code sandbox. AI feedback does not certify that code is correct or tests passed.

## Validation

- Final suite: **206 tests, 205 passed**. The unchanged `answers Iris over the link` integration test fails with `EPERM` when opening a Unix-domain socket in this environment; it is not disabled.
- Tests cover independent audio leases, queued startup cancellation, core drain delivery, pause/resume/finish identities, restart recovery without capture, disk-error isolation/retry, immutable citations, source integrity, practice privacy and provider timeout/cancellation.
- Renderer tests execute the real scripts in jsdom with a simulated Electron bridge. They cover separate-window workflow, live-editor protection, switch isolation, reviewable practice feedback, persistence and failed-save retention. Native audio permissions, true window focus and pixels are not established by those tests.
- Linux x64 unpacked build succeeded using the already installed Electron distribution:

  `npm run pack -- --linux --x64 --config.electronDist=node_modules/electron/dist`

- Confirmed the packaged build includes the dedicated preload, notebook window, controller modules, source manifest and MIT license.
- Whisper is not bundled without `CUE_BUNDLE_WHISPER=1`. Native OS capture/permission tests, real-provider checks, visual verification and signed/notarized installers remain release gates. No production Anker upload or paid AI call was made.

No database migration is required. The existing encrypted local notebook receives additional backwards-compatible workflow/session fields.
