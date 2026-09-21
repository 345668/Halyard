# Halyard — Anker meeting intelligence

Anker’s desktop meeting companion for founders, fund managers and limited partners. A compact overlay captures conversations; the notebook turns transcripts into editable, reviewable meeting records.

## What is included

- Anker silver branding, light and deep-blue dark themes, accessible notebook dialog and reduced-motion support.
- Separate microphone and system-audio transcription. Choose a cloud speech provider or installed local Whisper; local mode never silently falls back to the cloud.
- **Organization brief** and **Meeting agenda**, plus evidence, counterparty context, objectives, discussion terms and open questions. Meeting perspective personalizes suggestions; it does not grant platform permissions.
- A separate **AI notetaker** window with its own on/off switch, pause/resume/finish lifecycle and an encrypted local **Notebook** with capture import, pasted transcripts, search, editable summaries, decisions, action items and follow-up questions.
- Explicit AI draft generation through your configured provider. No screenshot is sent for notebook generation. Generated notes require review; decisions, metrics, owners and deadlines must be checked against the transcript.
- **Markdown, plain text and PDF export**, including the source transcript.
- Existing opt-in Anker device pairing, manual transcript upload queue and read-only live assistance.

## Run from source

Requires Node.js 22.12 or later.

```sh
git clone --branch feat/anker-notetaker-ui https://github.com/345668/Halyard.git
cd Halyard
npm ci
npm start
```

The app retains its existing packaged identity and data locations for compatibility with installed copies. The interface identifies it as Halyard, Anker’s notetaker.

For local transcription, prepare the runtime and download a model under **Settings → Audio**:

```sh
npm run prepare:whisper
```

## Separate notetaker workflow

1. Configure speech and chat providers in Halyard Settings. Obtain participant permission before recording.
2. Use the **AI notetaker** switch in Halyard, or **Open notes → Start note session**. A separate note session acquires the shared audio input; it does not toggle the core assistant's controls.
3. Keep using Halyard's screen assistance, coding help, conversation tools and Anker connection. **Open notes** opens a separate window, not a blocking overlay modal.
4. **Pause notes** stops note collection. It does not stop Halyard if the assistant still needs audio. **Resume notes** continues the same meeting. **Finish & review** saves the transcript and closes the session; the next start creates a new meeting.
5. Use **View active transcript** to inspect the session. Live/paused session records are read-only until finished, preventing an editor from overwriting newly captured turns.
6. After finishing, review the transcript, choose **Generate AI draft**, edit the summary/actions and save. AI is never invoked automatically by starting capture.
7. Export Markdown, plain text or PDF. Source transcript is included. Notebook entries remain local; no automatic platform upload or outreach occurs.

Halyard and the notetaker share one audio pipeline. The pipeline stops only after both consumers release it. Notes-only speech is not added to Halyard's assistant context or its separate upload capture. Paused sessions recover after a restart with the microphone **off**. Missing speech-provider settings fail startup; disk errors pause note collection without throwing into the core transcript path. Notes collect finalized transcript turns, so review content around pause/resume boundaries.

You can also use **New meeting** to paste a transcript or write notes manually. **Add stopped capture** copies an existing core Halyard capture without clearing it. The existing **Settings → Anker sync** workflow uploads reviewed core captures; separate notetaker sessions and edited notes are local and can be exported. See [connection and recovery](docs/anker-sync.md).

Closing the notebook or switching meetings saves edited notes first. A failed save leaves the editor open. AI generation is limited to 60,000 transcript characters, with a bounded response and timeout; larger transcripts remain available for manual review and export without silent truncation. Notebook records support up to 1,000,000 transcript characters.

## Technical interview practice and citations

Select **Technical interview practice** in the notetaker's workflow selector. Choose one of eight reference problems covering hash maps, intervals, linked lists, stacks, dynamic programming, LRU caches, sliding windows and trees. Write an approach or code, then choose:

- **Give a hint** for incremental help without the complete solution.
- **Review my attempt** for reasoning, edge cases and complexity feedback.
- **Explain reference** for a guided walkthrough.

Practice sends only your attempt and the selected reference to the configured provider. It does not send the meeting transcript, organization brief or screenshot. It does not execute code, certify correctness or train/fine-tune a model. Feedback is a reviewable draft stored with the entry after you save.

Source: **Hoanh An, [hoanhan101/algo](https://github.com/hoanhan101/algo)**, pinned at commit `46d524ff83ff5fc2f4c6d2a63daa1f7b11a883ae`. The eight unmodified Go reference files, MIT license, copyright notice and checksum manifest are included in `vendor/algo`. Per-problem canonical source links appear in the notebook and in Markdown/text/PDF exports. Original upstream resources remain credited in the bundled notice.

## Storage and privacy

- Notebook, capture recovery, Anker device tokens/upload queues and provider API keys use Electron safeStorage. Notebook operations refuse insecure Linux `basic_text` or locked storage; no plaintext fallback is used.
- Meeting context and non-secret preferences are stored locally as plaintext in the existing settings file. They accompany requests to the configured chat provider. Do not add information you do not intend to share with that provider.
- Cloud transcription sends audio to the selected speech provider. Local Whisper keeps audio on the device. Capture permission and screen-share protection vary by OS; exclusion from screen shares is best-effort, not guaranteed.
- Anker uploads require explicit review. Live assistance is a separate opt-in and sends a bounded transcript window when requested. Switching the meeting perspective does not change the paired workspace or persona authorization.
- Deleting notebook notes does not delete the independent capture, upload queue, exported files or Anker records.

## Development and packaging

```sh
npm test
npm run pack -- --linux --x64
npm run dist:mac
npm run dist:win
npm run dist:linux
```

Set `CUE_BUNDLE_WHISPER=1` to include the pinned Whisper runtime in a packaged build. Without it, local transcription requires runtime preparation separately. Production installers require the relevant signing/notarization credentials and native OS verification; packaging alone does not establish capture or permission compatibility.

See [independent workflows and verification](docs/notetaker-independent-workflows-2026-09-21.md) for tested behavior and remaining release checks.

## Credits and license

Based on the open-source **cue** desktop copilot. The original work credits `pickle-com/glass` and `sohzm/cheating-daddy`. Lucide icons are MIT-licensed; local transcription uses MIT-licensed [whisper.cpp](https://github.com/ggml-org/whisper.cpp).

**[GPL-3.0-or-later](LICENSE)**. Retain the license and provide corresponding source with distributed builds.
