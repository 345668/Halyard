// The microphone hears the speakers, and the words come back as yours.
//
// Measured on a real capture: with the system audio playing through speakers,
// the `you` channel transcribed the same property tour as `them` — "floating
// steel staircase with open riser design" attributed to the user, who had said
// nothing. Headphones eliminate it completely, which is why this is a filter
// and not a fix.
//
// For a live copilot it is noise. For a notetaker it is corruption: the record
// says a participant said something they did not, and no one reading it later
// can tell.
//
// THE RULE IS DELIBERATELY RELUCTANT. Suppressing a real turn is much worse
// than keeping an echoed one — a missing sentence is invisible, a duplicated
// one is merely untidy — so a turn is dropped only when all of:
//
//   1. a remote turn landed within a short window, AND
//   2. nearly all of its words appear in that remote turn, AND
//   3. it is long enough that the overlap cannot be coincidence.
//
// The third condition is what keeps "yes", "right", "that makes sense" — the
// things a listener actually says while the other person is talking, which are
// trivially contained in any long remote turn.
//
// Nothing is dropped silently: every suppression is counted and reported, so a
// filter that is eating real speech is visible rather than merely felt.

/** Words that carry no identity — they overlap between any two English turns. */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'so', 'of', 'to', 'in', 'on', 'at', 'for',
  'is', 'it', 'this', 'that', 'we', 'you', 'i', 'they', 'he', 'she', 'with', 'as',
  'be', 'are', 'was', 'were', 'have', 'has', 'had', 'do', 'does', 'did', 'not',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function contentWords(tokens) {
  const content = tokens.filter((t) => !STOPWORDS.has(t));
  // An utterance that is nothing but stopwords ("and so it is") has no content
  // to compare; fall back to the raw tokens rather than declaring a match on
  // an empty set.
  return content.length ? content : tokens;
}

/**
 * How much of `candidate` is already present in `reference`, as a multiset.
 *
 * Containment rather than Jaccard: an echo is a degraded, usually shorter copy
 * of the remote turn, so the sets are lopsided by nature and a symmetric
 * measure would score a true echo low simply because the remote turn said
 * more.
 */
function containment(candidate, reference) {
  if (!candidate.length) return 0;
  const pool = new Map();
  for (const word of reference) pool.set(word, (pool.get(word) || 0) + 1);
  let covered = 0;
  for (const word of candidate) {
    const left = pool.get(word) || 0;
    if (left > 0) { pool.set(word, left - 1); covered += 1; }
  }
  return covered / candidate.length;
}

const DEFAULTS = {
  // Bleed arrives while the remote audio is still playing, but the two
  // transcription paths finish at different times. Wide enough to cover that
  // skew, narrow enough that an unrelated turn a minute later cannot match.
  windowMs: 8000,
  // How much of the local turn must already appear in the remote one. High:
  // a partial overlap is a conversation, not an echo.
  similarity: 0.8,
  // Below this, containment means nothing — "yeah exactly" is inside almost
  // any long remote turn.
  minContentWords: 5,
  // Remote turns kept for comparison. Bounded so a long call cannot grow this
  // without limit.
  history: 12,
};

function createEchoFilter(options = {}) {
  const config = { ...DEFAULTS, ...options };
  let remote = [];          // { tokens, ts }
  let suppressed = 0;
  let lastSuppressed = null;

  return {
    /** Record a remote turn, which is what a local echo would be a copy of. */
    noteRemote(text, ts = Date.now()) {
      const tokens = contentWords(tokenize(text));
      if (!tokens.length) return;
      remote.push({ tokens, ts, text });
      if (remote.length > config.history) remote.shift();
    },

    /**
     * Should this local turn be attributed to the user?
     * @returns {{echo: boolean, similarity: number, of: string|null}}
     */
    inspect(text, ts = Date.now()) {
      const tokens = contentWords(tokenize(text));
      const miss = { echo: false, similarity: 0, of: null };
      if (tokens.length < config.minContentWords) return miss;

      let best = miss;
      for (const turn of remote) {
        if (Math.abs(ts - turn.ts) > config.windowMs) continue;
        const score = containment(tokens, turn.tokens);
        if (score > best.similarity) {
          best = { echo: score >= config.similarity, similarity: score, of: turn.text };
        }
      }
      return best;
    },

    /** Convenience for the call site; records the suppression for reporting. */
    isEcho(text, ts = Date.now()) {
      const verdict = this.inspect(text, ts);
      if (verdict.echo) {
        suppressed += 1;
        lastSuppressed = { text, similarity: verdict.similarity, ts };
      }
      return verdict.echo;
    },

    reset() {
      remote = [];
      suppressed = 0;
      lastSuppressed = null;
    },

    /** Visible in the capture report, so a filter eating real speech is seen. */
    get report() {
      return { suppressed, last: lastSuppressed };
    },
  };
}

module.exports = { createEchoFilter, tokenize, containment, DEFAULTS };
