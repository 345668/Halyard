# AI notetaker for Anker — implementation notes

**Date:** 2026-09-20 · **Status:** design, not built · **Depends on:** the capture
path verified today (see [VAD evaluation](vad-evaluation-2026-09-20.md))

Halyard is a real-time copilot: it answers *while* you are talking, which is
why an utterance that arrives 100 seconds late is a defect. A notetaker is the
opposite product built on the same capture path — nothing is waiting on the
audio, and the only thing that matters is whether the record is complete and
accurate afterwards.

Those two products want opposite things from the same component, which is why
the cap added today is a setting and not a replacement.

---

## What already exists and works

Verified end to end on 2026-09-20, in a packaged build:

| Piece | State |
| --- | --- |
| Microphone capture (`you`) | works; AudioWorklet at 16 kHz mono Int16 |
| System audio (`them`) | works, as of the CoreAudio Tap fix below |
| Speaker separation | two independent channels, labelled `You` / `Them` |
| Silero VAD v5 | runs locally in the renderer, per channel, vendored ONNX |
| Local transcription | whisper.cpp, bundled in the app, `small.en` / `base.en` |
| Rolling brief | folds evicted turns, keeps names, figures and commitments |
| Anker sync | explicit queue-and-upload, per workspace |

**`them` was silent until today, and nothing in the app said so.** Chromium on
macOS 14.2+ defaults system-audio capture to Apple's CoreAudio Tap, which hands
back a live track that delivers digital silence — correct frame rate, correct
frame size, every sample zero. It is disabled in `main.js` with
`disable-features=MacCatapLoopbackAudioForScreenShare`. Any product built on
this capture path inherits that fix and should not re-litigate it.

The lesson generalises: **a frame counter cannot tell a working channel from a
dead one.** The audio meter now reports mean RMS, peak RMS and a count of
frames below a silence floor, per channel. A notetaker must surface the same
thing — a recording that turns out to be an hour of silence is the worst
possible failure for this product, and it is discoverable in the first second.

---

## The one thing to configure differently

```js
window.__sileroVad.setMaxUtteranceMs(0); // notetaker: never cut a segment
```

Default is 15000 ms. The bench (`node scripts/utterance-cap-bench.mjs`):

| timeline | cap | turns | first at | longest | mean |
| --- | --- | --- | --- | --- | --- |
| monologue (measured) | off | 1 | 100.0s | 100.0s | 100.0s |
| | 15s | 7 | 15.0s | 15.0s | 14.3s |
| conversation (2.8–4.8 s turns) | off | 8 | 3.2s | 4.8s | 3.7s |
| | 15s | 8 | 3.2s | 4.8s | 3.7s |
| uninterrupted pitch | off | 2 | 45.0s | 60.0s | 52.5s |
| | 15s | 7 | 15.0s | 15.0s | 15.0s |

For a notetaker, every number in the "first at" column is irrelevant and the
uncapped rows are strictly better: whole segments ending on real silence
transcribe more accurately than chunks cut at an arbitrary 15-second mark,
because an ASR model uses the whole segment as context and a cut mid-clause
costs it the words either side of the seam.

---

## What a notetaker needs that Halyard does not have

### 1. The audio has to survive the session

Halyard writes no audio to disk, on purpose — it is a live copilot and the
recording is a liability it does not need. A notetaker inverts that, and it is
the largest single change.

- Write 16 kHz mono Int16 per channel to a WAV under the user's data directory,
  streamed rather than buffered: an hour is ~115 MB per channel, which must not
  sit in memory.
- Two files, not one mix. Speaker separation is the feature; mixing destroys it
  irreversibly and no diarisation afterwards recovers what two clean channels
  already had.
- **This is a consent surface, not a storage decision.** Recording a call
  changes what the app is, legally and socially, and in several jurisdictions
  two-party consent is required. The recording indicator must be unmissable and
  the app must not start recording because a window opened. See "Consent"
  below — do not treat it as a settings checkbox.

### 2. Transcription runs after, not during

The live path transcribes each utterance as it arrives, which is what makes it
feel instant and what caps its accuracy: `small.en` on a 4-second turn with no
surrounding context. A notetaker can do better on the same machine.

- Transcribe the saved file end to end when the call ends, with a larger model
  (`medium.en`, or `large-v3-turbo` on capable hardware) and full-file context.
- Keep the live transcript as the draft the user sees during the call, and
  replace it with the offline pass when that completes. Never silently discard
  the live one — if the offline pass fails, the draft is the record.
- Word-level timestamps come free from whisper.cpp here and are what make the
  notes clickable back to the audio. The live path cannot produce them
  reliably; the offline pass can.

### 3. Structure, not a wall of text

The rolling brief (`src/rolling-summary.js`) already solves the hard part —
bounded summarisation that keeps figures and commitments — and its prompt was
written against a real failure where a fold dropped "five LOIs worth around
five million" and then asserted there were no commitments. Reuse it, do not
rewrite it. Add on top:

- **Decisions** — what was agreed, by whom.
- **Actions** — with an owner and a date, the two fields that make an action
  item usable. An action without an owner is a note.
- **Open questions** — asked and not answered. This is the highest-value output
  and the one a human notetaker most often misses.
- **Figures** — `extractFigures()` already pulls these deterministically with a
  regex, precisely so they do not depend on the model's judgement about what
  mattered. Surface them as a table with their surrounding sentence.

Every item carries a timestamp into the recording. A note nobody can verify
against the audio is a note nobody trusts.

### 4. It has to land where the work is

A notetaker that ends at "here are your notes" has done the boring 80%. Anker
already has the surfaces:

- Push the summary and actions to the workspace through the existing sync path
  (`src/anker-sync.js`, queue-and-upload with explicit consent).
- Attach to the CRM record for the person on the call, so the next conversation
  opens with the last one.
- Actions become Anker tasks with their owner and date intact.
- The agent bridge (`docs/call-agent-bridge-design-2026-09-19.md` in the Anker
  repo) defines Observe / Propose / Never tiers. Notetaker output is
  **Propose**: it drafts the follow-up email, it does not send it. The approval
  gate holds.

---

## Consent

This section is not optional and should not be summarised away.

- **Ask before the first recording, per call, not once in onboarding.** A
  blanket permission granted in setup is not consent to record a specific
  conversation.
- **Show it while it records.** A visible, persistent indicator, and
  deliberately *not* hidden from screen shares — the content-protection flag
  that keeps the copilot panel out of a capture must not apply to the recording
  indicator. Hiding the fact of recording is the one thing this product must
  never do.
- **Say what is kept and for how long,** in the UI, in a sentence. Audio,
  transcript and notes have different lifetimes and users assume the shortest.
- **Deleting a session deletes the audio.** Immediately, not on a sweep.
- Jurisdictions differ on one-party versus two-party consent. The app should
  state plainly that the user is responsible, the way the README already does
  for screen-share invisibility, rather than implying it has handled it.

---

## Suggested build order

Each step ends somewhere shippable, and each is verifiable on its own.

1. **Recording + indicator + consent prompt.** No transcription changes. Ship
   when a call produces two WAVs, the indicator is impossible to miss, and
   deleting the session removes the files.
2. **Offline transcription pass** with a larger model and word timestamps,
   replacing the live draft when it completes. Ship when a 60-minute recording
   transcribes without exhausting memory and the transcript is clickable.
3. **Structured notes** — decisions, actions, open questions, figures — built
   on the existing brief. Ship when actions carry owners and dates.
4. **Anker delivery** — workspace, CRM, tasks — through the existing sync and
   the Propose tier. Ship when a follow-up email arrives as a draft.

## Things that will bite

Recorded now so they are not rediscovered.

- **Memory on long calls.** `MAX_TRANSCRIPT_TURNS` caps the live transcript at
  200 turns and splices the oldest away; a notetaker must persist those turns
  before they are evicted, or the record silently starts mid-conversation. The
  rolling brief exists because that eviction was destroying the first hour.
- **Disk.** Two channels at 16 kHz mono Int16 is ~230 MB/hour. Check free space
  before starting, not when the write fails.
- **A clean shutdown is not guaranteed.** `capture.enc` exists because captures
  get interrupted. Recordings must be recoverable from a crash — write
  incrementally and finalise the WAV header on close, so a truncated file is
  still playable.
- **Acoustic bleed.** Without headphones the microphone hears the speakers:
  measured today, the `you` channel transcribed the same property tour as
  `them`. Deduplicate against the `them` transcript before attributing words to
  the user, or the notes will quote the user saying what the other party said.
- **The keychain is bound to the app name.** Anything encrypted with
  `safeStorage` is unreadable if the app is ever renamed again — which is why
  `provider-keys.enc` did not survive the rename to Halyard. Recordings should
  not be encrypted with it unless losing them on a rename is acceptable.
