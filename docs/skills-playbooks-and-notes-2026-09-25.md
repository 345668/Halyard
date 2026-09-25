# Skill playbooks and notetaker improvements

**Date:** 2026-09-25 · **Branch:** `feat/notetaker-glass` (PR 345668/Halyard#4)
**Builds on:** [skills-and-prompting-2026-09-23](skills-and-prompting-2026-09-23.md),
[notetaker-glass-2026-09-25](notetaker-glass-2026-09-25.md)

---

## 1. Why the skill files need per-action prompts

When a call mode is on, an action's system prompt is **not** the base
prompt. `fileModeDef` (`src/skills.js`) builds it from:

```
skill body + stories + notes + GUARD + one-line TASK
```

The base action's `buildSystem` in `src/prompts.js` is dropped; only its
`build()` (transcript and output contract) and `maxTokens` are inherited.
That means these instructions from `CALL_MODES` never reach the model in a
mode:

- **Assist**: the list of what Assist is for (answer / exact fact / what's on
  screen / unstick the conversation), plus "Lead with the usable part".
- **Follow-up**: "2–4 questions … pin down a number … skip anything already
  answered".
- **Recap**: the bold-header format and the verbatim-figures rule.

What the model gets instead is `TASKS.call.recap`, a single line.

So today, choosing *Sales call* makes Recap and Assist **worse specified**
than *General*. The fix is not to paste every action's instructions into
every request, which would make each request longer and let one action's
format leak into another. Each skill instead gets **action sections**.

### Action sections

A heading of the form `## Action: say` (or `## Action: say, answerThis`)
starts a section that is sent **only** with those actions. Everything else in
the body is shared.

```
# Sales call              ← shared: role, principles, stages
## Principles             ← shared
## Action: say, answerThis  ← only with What should I say? / auto-answer
## Action: assist
## Action: followup
## Action: recap
## Action: prep           ← the Prep tab's brief
## Action: notes          ← the notetaker's AI draft
## Action: email          ← the notetaker's follow-up email draft
```

- The parser splits on `##` headings. An action section runs until the next
  `##` heading.
- An unknown action name is a validation error, like `halyard.modes`.
- A body with no action sections works exactly as before.
- `GUARD` and `TASK` are still appended last. The spoken-only contract,
  answer lengths and no-repeat memory stay in `build()`, so a skill still
  cannot turn them off.

### The four playbooks

Each skill file is rewritten as a playbook with action sections. Content is
organised around how these calls actually run:

| Mode | Structure it teaches | Per-action focus |
|---|---|---|
| Sales call | call stages (open → discovery → demo → objections → close), SPIN-style discovery, MEDDICC qualification, objection handling | say: one question or one answer; followup: the unknown qualification field; recap: MEDDICC fields |
| Investor · Founder | pitch arc, metrics definitions said precisely, hard-question handling (valuation, competition, burn, why now), asking for the next step | say: headline then proof; answerThis: numbers first; prep: likely questions for this investor |
| Investor · VC | stage-appropriate diligence (pre-seed vs Series A), claim → number, founder signal, keeping it warm | say: one sharp question; followup: the decision-changing unknowns; recap: memo format |
| Job interview | question taxonomy (intro, behavioural/PEI, case, motivation, compensation, reverse questions), STAR/CARL, story ledger | say/answerThis: answer shape by question type; followup: questions for the interviewer by round |

`halyard.prepHint` (new, optional) replaces the Prep tab's generic
placeholder with what to paste for that mode. For example, Sales call: "the
account, who's attending and their roles, pricing, known objections,
competitor in play".

---

## 2. Notetaker improvements

Measured gaps in what shipped in PR #4:

1. **Long calls fail.** `generateNotes` refuses more than 60,000 characters
   (`src/note-generation.js`). A 60-minute call at normal pace is roughly
   50–60k characters, so a long interview or a 90-minute diligence call
   cannot be drafted at all.
2. **Figures depend on the model.** Numbers are the most-checked part of call
   notes and the part a model is most likely to round or drop.
   `extractFigures()` (`src/rolling-summary.js:80`) already finds them
   deterministically, but the notetaker does not use it.
3. **The notes stop at notes.** The next thing a user does after a sales or
   investor call is send a follow-up email.
4. **The live transcript has no times**, so "when did they say that" means
   scrolling.
5. **Drafting is a separate step after Finish**, and nearly every user will
   take it.

### Changes

| # | Change | Where |
|---|---|---|
| 1 | **Chunked drafting.** Over 50k characters, the transcript is split at turn boundaries into chunks of up to 45k. Each chunk is drafted with the same prompt, then one merge call writes the summary from the partial summaries. Lists are merged and de-duplicated in code, not by the model. The ceiling rises to the notebook's 1,000,000-character cap. The deadline is per call, and cancellation is kept. | `src/note-generation.js` |
| 2 | **Key figures section**, extracted in code from the transcript with the sentence each figure came from. Shown read-only in the editor, included in exports, recomputed on save. | `src/notebook.js`, `src/note-figures.js` |
| 3 | **Follow-up email draft.** One click drafts an email from the saved notes, shaped by the mode's `## Action: email` section: a sales recap with the next step, a founder's thank-you with the materials promised, a VC's diligence request, an interview thank-you. It is a draft only: shown in an editor card with **Copy**, and never sent. It uses only the notes, not the full transcript. | `src/note-generation.js`, notebook UI |
| 4 | **Timestamps**: live session turns are written as `[14:05] Them: …`. They stay in the transcript the draft is made from, so notes can cite them; the figures extractor reads past them. | `src/notetaker-session.js` |
| 5 | **Draft on Finish** (toggle in the notebook, on by default): finishing a session starts the AI draft, which lands unsaved for review as before. | notebook UI |
| 6 | **Copy as Markdown** next to Export. | notebook UI |

The data model gains `figures: [{ value, context }]` and `email: string`,
validated and bounded like the other fields. Older notes load with both empty.

## Tests

- Skill files: action-section parsing and validation; a section reaches only
  its actions; the shared body reaches all; `prepHint` passes validation.
- Every shipped skill has `say`, `assist`, `followup`, `recap`, `prep`, `notes`
  and `email` sections (a regression guard against another thin skill).
- Chunking: split at turn boundaries; each chunk under the limit; lists merged
  and de-duplicated; one merge call; a timeout in any chunk aborts all of them.
- Figures: money, percentages, multiples, dates and counts found with their
  sentence; no duplicates; bounded.
- Email: uses the notes, not the transcript; includes the mode's email section;
  refuses empty notes.
- UI: Draft on Finish, Copy, the email card and the figures card, with real
  clicks.

## Out of scope

- Sending the email or opening a mail client with it filled in (a
  `mailto:` link could come later; for now the draft is copied).
- Speaker names beyond You and Them.
