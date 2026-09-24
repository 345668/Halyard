# Skills files and prompting for Halyard

*2026-09-23 · design doc before implementation · follows three live test runs the same day*

## Summary

Halyard's behavior is currently hard-coded in [src/prompts.js](../src/prompts.js). A **skill** swaps in a different set of prompts: [src/skills.js](../src/skills.js) has one, *Interview coaching*. This doc proposes moving skills into **skill files**: plain Markdown with a small header, in the same shape as Anthropic's Agent Skills (`SKILL.md`). Then a skill can be written, tuned and tested without touching code, and the interview skill can carry real interview craft instead of a paragraph of rules.

It also records what the test runs showed. Those findings decide what the skill file has to control: answer **length by question type**, **memory across a 45–60 minute interview**, **not repeating itself**, and **no "thought process" output**. Several of the failures were transcription failures, not prompt failures, so §5 lists those separately; no skill file can fix a question that never reached the model.

---

## 1. What the test runs showed (2026-09-23)

| Symptom | Root cause | Fixed where |
|---|---|---|
| Output was a plan ("I should focus on… I'll start by highlighting…") | Vision model (`qwen-vl-plus`) + the request ended in "What should I say next?", which invites advice | Conversational model (`qwen-flash`), and a *spoken-only* instruction as the last thing in every spoken request (`SPOKEN_ONLY`) |
| Answer came back in quotes, like marketing copy | Same | Same |
| Same answer repeated on every press | Model never saw its own earlier suggestions | Last 3 suggestions fed back, with "continue, don't repeat" (`formatPrevious`) |
| Answers far too short ("tell me about yourself" in 10 seconds) | "2–3 short sentences" hard-coded | Length by question type (`INTERVIEW_LENGTH`); interview cap 700 tokens |
| Missed the interviewer's questions entirely | **Meeting-audio channel produced nothing**; in one run macOS stopped the stream mid-call, in another it was live but yielded zero lines (Bluetooth headset in use) | Banner + Reconnect when macOS ends the stream; per-channel audio meter now logged every 30 s. Root cause of the silent channel is still open (§5). |
| Interviewer's words attributed to "You" | Mic heard the speakers after the meeting-audio stream died | Only fixable by keeping meeting audio alive (§5); echo filter works while it is |
| Slow transcription | `large-v3-turbo` on CPU | User choice. `small.en`/`base.en` are the real-time options on this machine |

These fixes are in the working tree now. The rest of this doc is about making the behavior **editable and testable**.

---

## 2. Research: what a good skills file looks like

Anthropic's Agent Skills are the closest established format. The published authoring guidance ([overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview), [best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)) boils down to:

- **A `SKILL.md` with two required frontmatter fields.** `name` is lowercase with hyphens, at most 64 characters. `description` says *what it does and when to use it*, is written in the third person, and is at most 1,024 characters. Everything else is optional.
- **Progressive disclosure.** Only the name and description are always loaded; the body loads when the skill is active; reference files load only when needed. Keep the body under about 500 lines and references one level deep.
- **Concise.** "The model is already smart": only add what it doesn't know. For Halyard that's *your* stories, the target firm's format, and length and delivery rules, not what STAR stands for.
- **Degrees of freedom.** Use strict templates where output must be exact, and heuristics where judgment matters. For Halyard: strict on *output shape* (spoken words only, length), loose on *content*.
- **Concrete examples beat descriptions.** Input/output pairs teach style better than adjectives.
- **Build evaluations first.** Write at least three real scenarios, measure without the skill, then add just enough instruction to pass. Test with every model you plan to use; what works on a large model can need more guidance on a small one (here: `qwen-flash` vs `qwen-plus`).

Interview-craft sources:

- **"Tell me about yourself":** present → past → future, ending on why *this* role. Usually 60–90 seconds, and up to about 2 minutes for senior candidates ([Indeed](https://www.indeed.com/career-advice/interviewing/interview-question-tell-me-about-yourself), [RecastCV](https://recastcv.com/blog/tell-me-about-yourself-answer)).
- **McKinsey Personal Experience Interview (PEI):** a common and demanding format, and a good stress test for the skill.
  - **Format:** one story per round, drilled for 10–15 minutes with 8–12 follow-ups, about a third of each round.
  - **Dimensions:** renamed in 2025 to **Leadership, Connection, Growth, Drive** (formerly Inclusive Leadership, Personal Impact, Courageous Change, Entrepreneurial Drive).
  - **Structure:** SCORE (Situation, Complication, Outcome expectation, Remedial actions, End result), or STAR, with about 80% of the airtime on the actions.
  - Sources: [strategycase](https://strategycase.com/mckinsey-pei/), [IGotAnOffer](https://igotanoffer.com/blogs/mckinsey-case-interview-blog/mckinsey-pei-how-to-impress-your-interviewer), [Leland](https://www.joinleland.com/library/a/mckinsey-pei-questions-what-they-are-and-how-to-answer).

What that means for a live copilot: in a PEI, **the follow-ups are the interview**. The copilot must recognize a drill-down on a story already told and go deeper on *that* story, not start a new one. That's the single biggest behavior the current prompts lack.

---

## 3. Proposed format: Halyard skill files

```
skills/
  interview-coaching/
    SKILL.md            ← frontmatter + the instructions (loaded when the skill is on)
    stories.md          ← optional: your story bank, one heading per story (loaded when the skill is on)
    firms/mckinsey.md   ← optional: firm-specific format (loaded when the JD or transcript names the firm)
    evals/*.json        ← 3+ transcript scenarios with expected behavior
```

`SKILL.md` frontmatter follows Anthropic's two required fields, plus a few Halyard-specific ones that the loader reads, not the model:

```yaml
---
name: interview-coaching
description: Answers as the candidate in a live job interview, using the résumé, job description and story bank. Use when the call is a job interview, including case and personal-experience (PEI) rounds.
halyard:
  modes: [assist, say, followup, recap, ask, answerThis]   # actions this skill takes over
  context: [resume, jobDescription, stories]               # stored fields it may send
  maxTokens: { say: 700, answerThis: 700, assist: 700 }
---
```

Loader design (`src/skills.js`):
- Read `skills/*/SKILL.md` at startup, both bundled and user-added in userData.
- Validate the frontmatter with the same rules as Anthropic's.
- The body replaces the role section of each mode's system prompt. The output contract (`SPOKEN_ONLY`) and the length rules stay in code, so a skill can't accidentally reintroduce "thought process" output.
- The existing `INTERVIEW_MODES` becomes the fallback when no skill file is found, so nothing regresses.

UI: Settings → Style lists the skill files found, one checkbox each, as today, plus "Open skills folder".

---

## 4. Draft interview skill

[skills/interview-coaching/SKILL.md](../skills/interview-coaching/SKILL.md) is loaded and takes over the *Interview coaching* slot. The built-in interview prompts remain the fallback if the file is missing or invalid. What it adds over today's prompts:

1. **A question-type → answer-shape table**, with spoken length in seconds and words: introduction, behavioral/PEI, motivation, case prompt, compensation, "questions for us".
2. **Drill-down handling:** recognize a follow-up on the last story and go deeper on it (why, what exactly *you* did, what you'd do differently, numbers), never switching stories.
3. **A story ledger across the interview:** which story was used for which question. Don't reuse a story for a new question unless asked, and keep the facts of a retold story consistent with the first telling. This is what makes a 45–60 minute interview hang together.
4. **The McKinsey PEI dimensions** mapped to your stories, so the right one is chosen first time.
5. **Delivery rules** for reading aloud: short sentences, a signpost first ("There are two reasons…"), numbers spoken naturally, no lists read as bullets.

---

## 5. Not a prompt problem: keep the other side audible

No skill file helps if the interviewer's question never reaches the model, and in most of today's runs it didn't.

- **Halyard picks the source itself.** `setDisplayMediaRequestHandler` hands Chromium the first screen with `audio: 'loopback'`, with no picker. The only dialog is macOS's one-time permission prompt, which is why "it asked to choose the first time, then never again" is expected. Which window or screen is shared is never the cause.
- **What went wrong.** At 17:53:59 macOS logged "Stream was stopped by the system". Every meeting-audio stream after that was connected at the right rate but pure digital zeros: measured over 300 s, 1,173 frames, peak RMS 0, with the CoreAudio Tap fix active. This fits macOS having withdrawn or paused Halyard's system-audio permission while still listing it as granted. The fix is the user's to make: in Screen & System Audio Recording, turn Halyard off and on again, or remove and re-add it.
- **Signing is part of the problem.** Local builds skip signing (`identity: null`), so macOS sees the stock Electron ad-hoc signature (identifier `Electron`, no sealed resources), and `codesign --verify` rejects the bundle. The permission is keyed to that, and the app may be listed as **Electron** in System Settings. A stable self-signed development certificate would give a valid `com.anker.halyard` signature that keeps its permission across rebuilds.
- **Now surfaced.** After ~20 s of an all-zero stream, a banner offers Reconnect and a button that opens the Screen Recording settings. At launch and at each capture, the log records the permission status and the source.
- **Transcription latency.** Use `small.en` or `base.en` for live use; `large-v3-turbo` is for accuracy tests, not real time on CPU.

## 6. Next steps

| # | Step | Size |
|---|---|---|
| 1 | Next test run with the fixes in this tree. Read the new audio log lines to settle §5 | — |
| 2 | Write 3 eval transcripts from real runs (intro, PEI story + 3 follow-ups, case opener); score today's prompts on `qwen-flash` and `qwen-plus` | S |
| 3 | ~~Skill-file loader + Settings UI (§3), with `INTERVIEW_MODES` as fallback~~ **done**: `src/skill-files.js`, `src/skills.js`, Settings → Style list, *Open skills folder* | M |
| 4 | ~~Load `skills/interview-coaching/SKILL.md`~~ **loaded** (takes over the interview slot); iterate against the evals | S, repeated |
| 5 | Optional **auto-answer**: generate as soon as an interviewer turn ends in a question, so the answer is already there when you look (the "no lag" version). Off by default; costs one request per question | M |
