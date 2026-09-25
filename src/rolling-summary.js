// Rolling conversation brief — what the model still knows about the part of a
// long call that no longer fits.
//
// Two losses stack today. prompts.js shows the model only the last 12–20 turns,
// and main.js caps the transcript array itself at MAX_TRANSCRIPT_TURNS (200,
// "~30–40 minutes"), splicing the oldest away. In a ninety-minute interview the
// first hour is not merely absent from the prompt — it is destroyed at the
// source, so even `recap`, which asks for the whole transcript, silently
// recaps the last half hour.
//
// Turns evicted from that array are folded into a brief instead of dropped. The
// brief is REGENERATED from (previous brief + newly evicted turns), never
// appended to: appending grows without bound and recreates the problem it was
// meant to solve.
//
// Everything here is pure. The model call belongs to the caller, which runs it
// off the critical path — a summary is not worth adding latency to an answer.

/** Rough token estimate. Four characters per token is wrong in the third
 *  decimal and right enough to budget with; the alternative is shipping a
 *  tokenizer per provider. */
function estimateTokens(text) {
  return Math.ceil((text || '').length / 4);
}

/** Brief size ceiling. Large enough to carry an hour of context, small enough
 *  that it never crowds out the verbatim turns it exists to supplement. */
const MAX_BRIEF_CHARS = 2400;

/** Below this, summarising costs a model call to save nothing. */
const MIN_TURNS_TO_FOLD = 6;

const speaker = (turn) => (turn.channel === 'them' ? 'Them' : 'You');

/**
 * The prompt that folds evicted turns into the brief.
 *
 * It is given the previous brief and asked to rewrite it, which is what keeps
 * the result bounded. Asking for continuity rather than completeness matters:
 * an interview brief is useful when it holds names, numbers and commitments,
 * and useless when it holds "the candidate discussed their experience".
 */
function buildFoldPrompt(previousBrief, turns) {
  const lines = turns.map((t) => `${speaker(t)}: ${t.text}`).join('\n');
  const figures = extractFigures(turns);
  return [
    previousBrief
      ? `Running brief of this conversation so far:\n${previousBrief}\n`
      : 'There is no brief yet; this is the start of the conversation.\n',
    `Part of the conversation that is about to fall out of the live window:\n${lines}\n`,
    figures.length
      ? `These figures and quantities were said out loud. Carry every one of them into the brief, exactly as stated, unless a later statement replaces it:\n${figures.map((f) => `- ${f}`).join('\n')}\n`
      : '',
    'Rewrite the running brief so it covers both. Keep it under 250 words.',
    'MUST keep: every name, company, figure, percentage and date; anything either party committed to, agreed, signed or promised — including letters of intent, term sheets, introductions offered and deadlines; and any question that was asked and not answered.',
    'A signed agreement or an offered introduction IS a commitment. Never write that there are no commitments while one appears above.',
    'Drop: pleasantries, filler, and anything a later statement superseded.',
    'Record only what was said. Do not add assessment, do not note what was "unclear" or "needs further discussion", and do not suggest what should happen next.',
    'Output the brief itself as plain dash-prefixed lines. No heading, no preamble, no markdown bold.',
  ].filter(Boolean).join('\n');
}

/**
 * Figures said out loud, pulled out deterministically and handed to the model
 * as must-keeps.
 *
 * A real fold dropped "five LOIs ... around five million" and then asserted
 * there were no commitments — the single most consequential thing in that
 * conversation, lost to the model's own judgement about what mattered. Numbers
 * are cheap to find with a regex and far too expensive to lose, so they do not
 * depend on that judgement any more.
 */
const FIGURE_PATTERNS = [
  /(?:[$€£]\s?\d[\d,.]*(?:\s?(?:k|m|bn|million|billion|thousand))?)/gi,
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d[\d,.]*)\s+(?:million|billion|thousand|percent)\b/gi,
  /\b\d+(?:\.\d+)?\s?%/g,
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+(?:LOIs?|letters? of intent|term sheets?|customers?|accounts?|months?|weeks?|days?|years?)\b/gi,
];

function extractFigures(turns) {
  const seen = new Set();
  for (const t of turns) {
    for (const re of FIGURE_PATTERNS) {
      for (const match of String(t.text || '').matchAll(re)) {
        const value = match[0].trim();
        // Bare small integers with a unit like "one month" are noise on their
        // own; keep enough context to be useful in the brief.
        if (value.length > 2) seen.add(value);
      }
    }
  }
  return [...seen].slice(0, 25);
}

/** Whether there is enough pending material to be worth a model call. */
function shouldFold(pendingTurns) {
  return Array.isArray(pendingTurns) && pendingTurns.length >= MIN_TURNS_TO_FOLD;
}

/**
 * Accept a model-written brief.
 *
 * Truncation is on a sentence boundary where one is available: a brief cut
 * mid-clause reads as though the model lost its thread, and a reader cannot
 * tell the difference between a truncated note and a confused one.
 */
function applyFold(text) {
  // The instruction not to use headings is ignored often enough that it has to
  // be enforced here too: a brief is prepended to a prompt, and markdown
  // headings in the middle of one confuse the structure around them.
  const brief = (text || '')
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*running brief\s*:?\s*$/gim, '')
    .trim();
  if (!brief) return '';
  if (brief.length <= MAX_BRIEF_CHARS) return brief;
  const cut = brief.slice(0, MAX_BRIEF_CHARS);
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '));
  return (lastBreak > MAX_BRIEF_CHARS * 0.6 ? cut.slice(0, lastBreak + 1) : cut).trim();
}

/**
 * The block prepended to a prompt, or '' when there is no brief.
 *
 * Labelled as earlier and summarised on purpose. The model is about to see
 * verbatim turns alongside this, and without the distinction it tends to quote
 * the summary as though someone had said those words.
 */
function formatBrief(brief) {
  const text = (brief || '').trim();
  if (!text) return '';
  return `Earlier in this conversation (summarised, not verbatim):\n${text}`;
}

/**
 * Fit the brief and the recent turns into a token budget.
 *
 * Budgeting in turns cannot bound anything — a turn is three words or three
 * hundred — which is why the existing per-mode turn counts give no guarantee
 * about prompt size. The brief is kept whole and the verbatim window is
 * trimmed from the oldest end, because the brief is already the compressed
 * form of the oldest material; trimming it would discard the hour it
 * represents to save a few hundred tokens.
 */
function fitToBudget(brief, turns, maxTokens) {
  const block = formatBrief(brief);
  const budget = Math.max(0, maxTokens || 0);
  let used = estimateTokens(block);
  const kept = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = estimateTokens(`${speaker(turns[i])}: ${turns[i].text}`) + 1;
    if (used + cost > budget) break;
    used += cost;
    kept.unshift(turns[i]);
  }
  return { brief: block, turns: kept, tokens: used };
}

module.exports = {
  estimateTokens,
  extractFigures,
  FIGURE_PATTERNS,
  buildFoldPrompt,
  shouldFold,
  applyFold,
  formatBrief,
  fitToBudget,
  MAX_BRIEF_CHARS,
  MIN_TURNS_TO_FOLD,
};
