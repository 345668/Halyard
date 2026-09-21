# Halyard — Anker meeting intelligence

Anker’s desktop meeting companion for founders, fund managers and limited partners. A compact overlay captures conversations; the notebook turns transcripts into editable, reviewable meeting records.

## What is included

- Anker silver branding, light and deep-blue dark themes, accessible notebook dialog and reduced-motion support.
- Separate microphone and system-audio transcription. Choose a cloud speech provider or installed local Whisper; local mode never silently falls back to the cloud.
- **Organization brief** and **Meeting agenda**, plus evidence, counterparty context, objectives, discussion terms and open questions. Meeting perspective personalizes suggestions; it does not grant platform permissions.
- An encrypted local **Notebook** with capture import, pasted transcripts, search, editable summaries, decisions, action items and follow-up questions.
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

## Record, review and keep a meeting

1. Configure your speech provider and chat provider under Settings. Obtain participant permission before recording.
2. Add the organization brief and agenda under **Meeting context**. Older reference documents are carried over once; review their contents. Clearing them stays cleared. Legacy interview-preparation fields are not used in meeting prompts.
3. Start listening with the recording control. Stop and wait for transcription to finish.
4. Open **Notebook → Add stopped capture**. This copies the full segmented capture into an encrypted notebook record; it does not clear the original capture. Alternatively, create a meeting and paste a transcript under **Source transcript**.
5. Name the meeting. Choose **Generate AI draft** if wanted, review/edit the result, then **Save notes**. Manual notes do not require an AI key.
6. Export as Markdown, text or PDF. Exports include the transcript and are ordinary unencrypted files at the location you choose.
7. To upload the original transcript, use **Settings → Anker sync** and explicitly review, queue and upload it. Notebook edits and AI notes are currently local; they are not synchronized to Anker. See [connection and recovery](docs/anker-sync.md).

Closing the notebook or switching meetings saves edited notes first. A failed save leaves the editor open. AI generation is limited to 60,000 transcript characters, with a bounded response and timeout; larger transcripts remain available for manual review and export without silent truncation. Notebook records support up to 1,000,000 transcript characters.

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

See [implementation and verification](docs/notetaker-2026-09-21.md) for tested behavior and remaining release checks.

## Credits and license

Based on the open-source **cue** desktop copilot. The original work credits `pickle-com/glass` and `sohzm/cheating-daddy`. Lucide icons are MIT-licensed; local transcription uses MIT-licensed [whisper.cpp](https://github.com/ggml-org/whisper.cpp).

**[GPL-3.0-or-later](LICENSE)**. Retain the license and provide corresponding source with distributed builds.
