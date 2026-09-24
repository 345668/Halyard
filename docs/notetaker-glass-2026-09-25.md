# Notetaker on the Liquid Glass UI

**Date:** 2026-09-25 · **Branch:** `feat/notetaker-glass` (from `main` at `90025c0`)
**Replaces:** draft PR 345668/Halyard#2 (`feat/anker-notetaker-ui`), which was
built on the pre–Liquid Glass UI and conflicts with `main` in 13 files.

Earlier designs this builds on: [notetaker-2026-09-21](#what-ports-from-pr-2)
and `docs/notetaker-independent-workflows-2026-09-21.md` on the PR branch, and
[ai-notetaker-implementation.md](ai-notetaker-implementation.md) (the
audio-recording roadmap, still out of scope here).

---

## Why a port and not a merge

PR #2 did two separate things. One is the **notetaker**: an encrypted local
notebook, a note session that shares the audio pipeline with the copilot, and
AI drafts and exports. The other is an **Anker rebrand of the overlay**: silver
logo, `anker.css`, "Organization brief" and "Meeting agenda" in place of résumé
and job description, persona prompts (`src/meeting-context.js`), and a rewrite
of `src/prompts.js` (−196 lines).

`main` has since solved the second problem differently:

| PR #2 | On `main` now |
|---|---|
| `meeting-context.js` personas (founder / VC / LP / general) | Call modes as skill files (`skills/*/SKILL.md`), switched from the mode pill |
| Organization brief / Meeting agenda fields | The Prep tab: pasted context and prompt tweaks per mode (`src/skills.js` `modeContextFor`) |
| `prompts.js` rewrite | `CALL_MODES` with the spoken-only, answer-length and no-repeat rules (`src/prompts.js`) |
| Anker silver theme, Georgia headings | Liquid Glass material and Inter (`renderer/glass.css`) |

So the rebrand is **dropped**, and the notetaker is **ported** onto the new
structure. Merging PR #2 as it stands would undo the call-mode and prompt work.

## What ports from PR #2

These modules have no UI or prompt dependencies. They are copied unchanged,
with their tests:

- `src/notebook.js`: encrypted archive (`safeStorage`), atomic writes,
  revision checks, and a corrupt archive is never replaced by an empty one.
- `src/notetaker-session.js`: start, pause, resume and finish; recovers paused
  after a crash and never turns the microphone on by itself.
- `src/capture-ownership.js`: one audio pipeline with two owners, `core` and
  `notetaker`. Releasing one never stops the other.
- `src/practice-source.js` and `vendor/algo/`: eight pinned, checksummed
  references (Hoanh An, MIT).
- `src/note-generation.js`: whole bounded transcript, 60 s deadline,
  cancellation.
- The `src/notes.js` parser fix: markdown headings and blank lines inside a
  section no longer drop notes, and bullets are de-duplicated.

Not ported: `src/meeting-context.js`, `renderer/anker.css`, `renderer/brand.js`,
the Anker logo, the `prompts.js` rewrite, the window title change, and the
`jsdom` dev dependency. The renderer tests move to the Electron UI harness
(`test/ui/run.js`), which sends real clicks.

---

## Integration points in `main`

### 1. Capture ownership replaces `desiredCaptureState`

Today, `capture:toggle` flips one boolean (`main.js:164`, `main.js:948`). With
two consumers that boolean becomes
`createCaptureOwnership({ setCapturing })`:

- **Listen** (overlay) toggles the `core` owner.
- **Take notes** (overlay menu or notebook window) toggles the `notetaker`
  owner.
- `setCapturing(true)` runs when the first owner arrives, and
  `setCapturing(false)` runs only when the last one leaves.
- The cancel-during-model-startup path (`localWhisperTranscriber.forceStop()`)
  is kept, but only fires when *no* owner still wants audio.

**Pause** (`capture:pause`, `main.js:962`) drops audio in the shared pipeline,
so it pauses both consumers. That is deliberate: there is one microphone, and
"pause" means "stop hearing me". A notes session also has its own
pause/resume, which only releases its lease.

### 2. Transcript routing

Every final turn goes through `pushTranscript` (`main.js:192`), and the order
is fixed:

1. `notetaker.append(turn)` runs first, inside `try`. A notebook failure can
   never break the copilot's transcript path.
2. If `core` is not an owner (notes-only session), the turn stops there. It
   does not enter the copilot's `transcript`, the rolling brief, the Anker sync
   capture or the overlay. Most importantly, **auto-answer cannot fire on a
   call you only asked to take notes on.**

`send()` gates `transcript`, `stt:final` and `stt:interim` the same way.
`capture:state` gains `coreActive` and `notesActive`, so the overlay can tell
"listening for me" from "listening for notes".

### 3. Meeting audio for a session started from the notebook window

Audio capture runs in the overlay's renderer (`startMic`, and
`startSystemAudio` via `getDisplayMedia`, `renderer.js:835`). The overlay
starts system audio from the Listen click because loopback wants a fresh user
gesture.

- **Take notes** in the overlay's brand menu is a click in the overlay, so it
  follows the same path as Listen: start system audio, then acquire the lease.
- **Start** in the notebook window cannot give the overlay a gesture. Main
  sends `notes:audio-request` and the overlay tries `startSystemAudio()`. If
  macOS returns no track, the existing "meeting audio stopped" banner appears
  with **Reconnect**, which is one click in the overlay. The microphone never
  needs a gesture.

### 4. Modes flow into notes

A note records the **mode it was taken in** (`mode`, `modeLabel`: the skill id
and title, or `general`). Generation then uses:

- a **notes focus** per mode, from a new optional skill-file field,
  `halyard.notesFocus` (a one-line string, validated like the other `halyard:`
  fields). The four shipped skills get one each:

  | Mode | Notes focus |
  |---|---|
  | Job interview | questions asked, how each was answered, stories used, what to follow up |
  | Sales call | pain points, objections, pricing and budget, decision process, next steps |
  | Investor · Founder | investor questions and concerns, requested materials, terms, next steps |
  | Investor · VC | metrics stated, terms, risks, diligence items, decision next steps |

- the mode's **Prep notes** (`modeContextFor`) as *spelling and name
  reference only*. The system prompt says facts in the notes must come from the
  transcript. Prep material helps get "Qwen" and a founder's name right, but it
  must not turn into things that were "discussed".

The practice workflow does not use modes. As in PR #2, it sends only the
selected source and the attempt.

### 5. Save the live transcript without stopping

PR #2's "Add stopped capture" refused while listening. The overlay's
Transcript tab gets **Save to Notes**: it snapshots the Anker capture buffer
(`capture.enc`, which holds every segment, not just the last 200 turns) *so
far*, and creates a ready note in the current mode. Listening continues. If
the buffer is empty, it says so rather than saving an empty note.

---

## The notebook window

It is a separate window, so editing notes never blocks the overlay (as in
PR #2), but redesigned in the overlay's language:

- **Material:** macOS `vibrancy: 'under-window'` with a hidden-inset title bar,
  and the same glass tokens as `glass.css` (surface, hairline, specular edge,
  accent). Inter throughout, and light and dark follow the system. Windows and
  Linux get a solid fallback, as the overlay does.
- **Layout:**
  - a sidebar with search, a *New* menu (meeting / practice), All · Meetings ·
    Practice filters, and rows showing title, mode chip and date
  - a session bar pinned on top with Start / Pause / Resume / Finish, a live
    character count and a red dot while collecting
  - the editor as glass cards: Summary, then Key points, Decisions, Action
    items and Follow-up as a 2×2 grid, with the transcript collapsible
  - a footer with Generate draft, Save, Export (md / txt / pdf) and Delete
- **Keyboard:** ⌘S saves, ⌘N starts a new note, ⌘F searches, and Esc saves and
  hides. Every control is reachable by Tab.
- **Content protection is on**, like the overlay: notes are call content, and
  capture invisibility is a hard requirement.
- The **sandboxed preload** exposes only `notes:*` (no provider keys, settings
  or screenshots), and every handler checks the sender frame.

In the overlay:

- **Brand menu:** *Notes* opens the window, and *Take notes* toggles the
  session with a live state line.
- **Toolbar:** while a session collects, a small **● Notes** pill appears next
  to Listen. Clicking it opens the notebook.
- **Transcript tab:** a **Save to Notes** button.

### The indicator and content protection

`ai-notetaker-implementation.md` argues that a *recording* indicator must not
be hidden from screen shares. That argument is about recording **audio**. This
port records no audio: a notes session keeps the same transcript text the
copilot already keeps, locally and encrypted. The pill is therefore inside the
protected overlay, consistent with the rest of Halyard. If audio recording
(that doc's step 1) is ever built, the indicator must move outside content
protection. That decision belongs to that work, not to this one.

---

## Security and privacy summary

- Notebook: `userData/notebook.enc`, OS-encrypted. Nothing is uploaded, and
  Anker sync still uploads only core captures, explicitly.
- AI drafts send the note's transcript, the mode's notes focus and the mode's
  Prep notes to the configured provider, only when the user clicks Generate.
- Exports are plain files chosen by the user, written with mode 0600.
- Notes-only speech never reaches the copilot prompt, auto-answer or sync.

## Tests

- **Unit** (`node --test`):
  - notebook persistence, revision checks and export escaping
  - capture ownership, session lifecycle and recovery
  - practice integrity and privacy, and generation bounds (all ported)
  - new: `notesFocus` parsing and validation, the generation context per mode
    (focus included, Prep notes framed as reference, other modes excluded), and
    the new `mode` fields on notes
- **UI** (`npm run test:ui`, real clicks):
  - overlay: brand-menu Notes and Take notes, the toolbar pill, Save to Notes,
    and the drag-region audit
  - notebook window: loaded with a stub preload; new note, save, search,
    generate (stub), session start, pause and finish, the export call, and the
    same drag-region audit

## Out of scope

- Audio recording, offline re-transcription and word timestamps (steps 1–2 of
  `ai-notetaker-implementation.md`).
- Uploading notes to Anker, CRM attachment and tasks (step 4).
- Anker branding of the overlay, and the persona model from PR #2, which modes
  supersede.
