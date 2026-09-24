// The same speech, transcribed twice, on the same channel.
//
// Measured on a real capture (2026-09-23, local Whisper small.en): a 71-word
// "Other participant" turn appeared a second time, word for word, three turns
// later — together with the two turns that had followed it, as one long block.
// Whisper is deterministic, so identical text means identical audio: the same
// stretch of speech had reached the transcriber through two segmentation paths.
// Another pair differed only in formatting ("21 million dollars" / "$21
// million"), the same audio cut at slightly different boundaries.
//
// The paths that did it are fixed at the source in main.js. This is the net
// under them, because a second copy of a turn is exactly the kind of thing
// that makes a transcript read like an echo chamber instead of a conversation.
//
// LIKE THE ECHO FILTER, IT IS DELIBERATELY RELUCTANT. People do repeat
// themselves — "What is 1 plus 1? … Again, what is 1 plus 1?" is in the same
// capture, and it is real. So a turn is dropped only when:
//
//   1. it is long (a repeated short question is a person, not a pipeline), AND
//   2. nearly all of its word TRIGRAMS already occurred on the same channel
//      within the window.
//
// Trigrams rather than a bag of words: a re-transcription preserves word
// order, while a new sentence on the same topic shares vocabulary but almost
// no three-word runs. Compared against the recent turns joined together,
// because the measured duplicate spanned three original turns.

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[$€£]/g, ' ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function trigrams(tokens) {
  const out = [];
  for (let i = 0; i + 2 < tokens.length; i++) out.push(tokens[i] + ' ' + tokens[i + 1] + ' ' + tokens[i + 2]);
  return out;
}

/** Share of `candidate`'s trigrams present anywhere in `reference`'s. */
function trigramContainment(candidateTokens, referenceTokens) {
  const grams = trigrams(candidateTokens);
  if (!grams.length) return 0;
  const pool = new Set(trigrams(referenceTokens));
  let hit = 0;
  for (const g of grams) if (pool.has(g)) hit += 1;
  return hit / grams.length;
}

const DEFAULTS = {
  // Long enough to reach back over a turn that is re-emitted when capture
  // stops, which is where the measured duplicate landed.
  windowMs: 120000,
  // Share of the turn's trigrams that must already have been said. A
  // re-segmented copy scores ~0.8–1.0; a new sentence on the same topic ~0.1.
  similarity: 0.7,
  // Tokens, not content words. Below this, a repeat is a person repeating.
  minTokens: 10,
  // Recent turns kept per channel.
  history: 16,
};

function createRepeatFilter(options = {}) {
  const config = { ...DEFAULTS, ...options };
  const recent = { you: [], them: [] };
  let suppressed = 0;
  let last = null;

  function prune(list, ts) {
    while (list.length && (ts - list[0].ts > config.windowMs || list.length > config.history)) list.shift();
  }

  return {
    /** @returns {{repeat: boolean, similarity: number}} without recording anything. */
    inspect(channel, text, ts = Date.now()) {
      const tokens = tokenize(text);
      const list = recent[channel] || [];
      prune(list, ts);
      if (tokens.length < config.minTokens || !list.length) return { repeat: false, similarity: 0 };
      const reference = list.flatMap((t) => t.tokens);
      const similarity = trigramContainment(tokens, reference);
      return { repeat: similarity >= config.similarity, similarity };
    },

    /**
     * Check a turn and, when it is new, remember it for later checks.
     * A repeat is counted and NOT remembered, so it cannot vouch for a third copy.
     */
    isRepeat(channel, text, ts = Date.now()) {
      const verdict = this.inspect(channel, text, ts);
      if (verdict.repeat) {
        suppressed += 1;
        last = { channel, text, similarity: verdict.similarity, ts };
        return true;
      }
      if (!recent[channel]) recent[channel] = [];
      recent[channel].push({ tokens: tokenize(text), ts });
      prune(recent[channel], ts);
      return false;
    },

    reset() {
      recent.you = [];
      recent.them = [];
      suppressed = 0;
      last = null;
    },

    get report() {
      return { suppressed, last };
    },
  };
}

module.exports = { createRepeatFilter, tokenize, trigramContainment, DEFAULTS };
