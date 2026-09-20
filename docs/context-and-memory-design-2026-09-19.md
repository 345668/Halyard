# Long conversations, user memory, and fallback — design

**Date:** 2026-09-19 · **Status:** proposal, nothing built

Four requests, in the order they should be built. Three of the four are closer
to finished than they look: the hooks exist and nothing fills them.

**Prerequisite, now met.** Until `34b9504` every audio frame reached the
transcriber twice. None of this was worth designing on top of a feed that
turned *"what is"* into *"what what is is"*, and any context feature built then
would have been measured against corrupted input.

---

## 1. Context for long conversations — **built 2026-09-20**

### What exists

**Correction (2026-09-20).** This section originally described `src/context.js`.
That module is **dead code** — only its own test requires it; `main.js` never
does. The real path is worse than described, and in a way that matters.

Two losses stack:

1. `src/prompts.js` shows the model a per-mode slice — `formatTranscript(ctx.transcript, 14)`
   and friends, 12 to 20 turns.
2. `main.js` caps the transcript array itself:

```js
const MAX_TRANSCRIPT_TURNS = 200; // ~30–40 minutes of conversation at normal pace
transcript.splice(0, transcript.length - MAX_TRANSCRIPT_TURNS);
```

So in a ninety-minute interview the first hour is not merely absent from the
prompt — **it is destroyed at the source**. Even `recap`, which asks for the
whole transcript, silently recaps the last half hour and gives no sign that it
is doing so.

### The problem

Twelve turns is roughly the last two minutes. Everything before it is gone —
the role discussed at the start, the number quoted twenty minutes ago, the
objection already answered. The model cannot refer back to any of it, and it
will happily contradict it.

`recap` and `leetcode` pass `0`, meaning "the whole transcript" — which is only
ever the surviving 200 turns.

### Proposed

A **two-tier window**: recent verbatim plus a rolling summary of what fell out.

```
[ opening ......... 20 min ago ] → summarised once, kept as a compact brief
[ middle .......... 5 min ago  ] → summarised, newer summaries supersede older
[ recent .......... last N turns ] → verbatim, exactly as today
```

- Turns aging out of the verbatim window are folded into a running brief
  rather than dropped.
- The brief is **regenerated, not appended** — appending grows without bound
  and re-introduces the problem it solves.
- Budget by **tokens, not turns**. A turn is anywhere from three words to
  three hundred, so a turn count does not bound anything. This is also why
  `MODE_WINDOW` cannot simply be increased: 40 turns of a dense conversation is
  a different payload from 40 turns of small talk.

Summarising costs a model call. It should happen on a timer during silence, not
on the critical path of an answer — the lag you already felt is the thing to
protect.

## 2. A profile that builds itself

### What exists

**Correction (2026-09-20).** This originally said the injection point already
existed, citing `memory: state.memory || []` in `src/context.js`. That module is
dead code (see §1), so **there is no memory hook in the live prompt path at
all** — `src/prompts.js` and `src/interview-context.js` contain no reference to
memory. This is more work than the original draft implied.

What does exist is the store: `src/meetings.js` persists every meeting as
`{ id, title, startedAt, transcript, summary, actionItems, followUp, notes,
context }`, and its header already says *"returns only the last N summaries for
memory injection, never the full transcript of every meeting."* So the data is
there and was clearly intended for this; the consumer was never built.

The insertion point is now the same one §1 uses — the context block prepended in
`main.js` before `def.buildSystem`.

### Proposed

A **profile cache** derived from stored meetings: durable facts about the user
that recur across conversations — their role, their company, the projects they
cite, the numbers they quote, how they describe themselves.

- Derived from meeting **summaries**, never from raw transcripts. Cheaper,
  and it keeps verbatim conversation out of a long-lived file.
- **Stored encrypted**, like every other persisted artefact here
  (`anker-sync.js`, `capture-buffer.js`, `provider-keys.js` all use
  `safeStorage`). A file describing who someone is deserves at least the
  treatment their API keys get.
- **Inspectable and editable.** The user must be able to see every fact the
  app has inferred about them and delete any of it. A profile that accumulates
  silently is a profile nobody trusts.
- **Facts carry provenance** — which conversation each came from. Without it, a
  wrong inference cannot be traced or corrected, only tolerated.

Injected through the context block, alongside the rolling brief from §1 — so
the two share one mechanism rather than adding a second.

## 3. Conversational onboarding — optional, and it must stay optional

You were explicit that this must not be a requirement, and that constraint
should survive contact with the implementation. Stated plainly:

**The app must be fully usable by someone who never answers a single onboarding
question.** No blocking modal, no "complete your profile" nag, no degraded mode.

The offer happens once, when there is no history to learn from, and declining
is permanent until the user asks. `src/profile-context.js` already treats the
background as *"optional, user-owned"* and caps it at 12,000 characters — the
same discipline applies: onboarding fills the same field the user could have
typed themselves, and nothing more.

Worth noting it is not needed for long: after a few conversations, §2 knows
more than an onboarding questionnaire would have, and from evidence rather than
self-report.

## 4. Cloud → local fallback

### The asymmetry that matters

The app currently tells the user, on local transcription failure:

> *"Local transcription error: … Audio was not sent to a cloud fallback."*

That is a **promise**, and it constrains the design in one direction only:

| Direction | Verdict |
| --- | --- |
| Cloud fails → fall back to **local** | **Safe, do it automatically.** Audio moves toward the machine. Nothing is disclosed that was not already disclosed. |
| Local fails → fall back to **cloud** | **Never automatic.** It would send audio the user deliberately kept local, at the exact moment they are least able to notice. |

So: cloud → local, automatic, with a visible notice that the provider changed
mid-call. Local → cloud stays a manual choice, as it is today.

### Requirements

- The local model must already be **downloaded and warm**, or the fallback adds
  a multi-second stall to a call that is already failing.
- The switch must be **announced**, not silent. "Deepgram dropped; continuing
  on local Whisper" is information the user needs — accuracy and latency
  change, and the transcript will visibly differ.
- **Don't flap.** One failure should not bounce between providers every few
  seconds; once local takes over, it keeps the call.

This is the smallest of the four and the most self-contained. It is a good
first build.

---

## Order

1. **Cloud → local fallback.** Small, self-contained, and it makes every
   subsequent test more reliable.
2. **Two-tier context.** The one that unlocks long interviews, which is the
   stated use case.
3. **Profile cache.** Fills an existing hook from an existing store.
4. **Onboarding.** Last on purpose: after §3, most of what it would ask is
   already known, and asking anyway would be worse than not asking.

## Open questions

1. **Where does summarisation run?** On-device costs latency and a local model;
   through Anker costs a round trip and sends transcript off the machine. The
   privacy story currently says local Whisper keeps audio on the device — a
   summary is not audio, but it is derived from it, and users will not draw
   that distinction for us.
2. **How long does the profile live, and what forgets?** A fact learned in
   March about a job someone has since left is worse than no fact.
3. **Does the profile sync to Anker, or stay on the device?** Syncing makes it
   available to the agent bridge; keeping it local keeps one more thing off the
   network. This is a product decision, not a technical one.
