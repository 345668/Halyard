// Fold orchestration for the rolling brief.
//
// Extracted from main.js so it can be exercised without Electron. It was
// welded into the main process, which meant the one part of this feature with
// real failure modes — batching, retry after a failed model call, staying off
// the critical path — could not be tested at all.
//
// Everything the fold needs is injected: the model, the clock, the busy check.
// src/rolling-summary.js stays pure and owns the prompt and the size rules;
// this owns when to run and what to do when it goes wrong.

const rollingSummary = require('./rolling-summary');

const SYSTEM = 'You keep a running brief of a live conversation. Return only the brief.';

/**
 * @param {object} deps
 * @param {() => object} deps.createLLM     builds a model client from current settings
 * @param {() => boolean} deps.isBusy       true while the user is waiting on an answer
 * @param {number} deps.delayMs             how long to wait for a lull
 * @param {(fn, ms) => any} [deps.setTimer] injectable for tests
 * @param {(t) => void} [deps.clearTimer]
 * @param {(msg) => void} [deps.onError]
 */
function createBriefFolder(deps) {
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const onError = deps.onError || (() => {});

  let brief = '';
  let pending = [];
  let timer = null;
  let folding = false;

  function schedule() {
    if (timer || !rollingSummary.shouldFold(pending)) return;
    timer = setTimer(() => { timer = null; fold(); }, deps.delayMs);
  }

  async function fold() {
    // Never while the user is waiting on an answer: the whole point of folding
    // in a lull is that a summary must not cost the conversation latency.
    if (folding || deps.isBusy() || !rollingSummary.shouldFold(pending)) return false;
    folding = true;
    const batch = pending;
    pending = [];
    try {
      const llm = deps.createLLM();
      if (!llm || !llm.ready) {
        // Not a failure worth logging every twenty seconds — there may simply
        // be no provider configured yet. Keep the turns for when there is.
        pending = batch.concat(pending);
        return false;
      }
      let out = '';
      await llm.stream({
        system: SYSTEM,
        turns: [{ role: 'user', text: rollingSummary.buildFoldPrompt(brief, batch) }],
        onToken: (t) => { out += t; },
      });
      const next = rollingSummary.applyFold(out);
      // An empty or whitespace-only response leaves the previous brief standing
      // rather than erasing an hour of context because one call came back blank.
      if (next) brief = next;
      return !!next;
    } catch (error) {
      // These turns are already gone from the live window. Returning them to
      // the queue is the difference between a retry and losing that stretch of
      // the conversation permanently.
      pending = batch.concat(pending);
      onError(error && error.message ? error.message : String(error));
      return false;
    } finally {
      folding = false;
      schedule();
    }
  }

  return {
    /** Turns evicted from the live window, to be folded rather than dropped. */
    push(turns) {
      if (!Array.isArray(turns) || !turns.length) return;
      pending.push(...turns);
      schedule();
    },
    /** Run now, ignoring the lull timer. Used at the end of a call. */
    fold,
    getBrief: () => brief,
    /** The prompt block, or '' when there is nothing to say. */
    block: () => rollingSummary.formatBrief(brief),
    pendingCount: () => pending.length,
    reset() {
      brief = '';
      pending = [];
      if (timer) { clearTimer(timer); timer = null; }
    },
  };
}

module.exports = { createBriefFolder, SYSTEM };
