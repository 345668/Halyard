// Bound how long a single utterance may grow before it is released.
//
// Silero decides boundaries by silence, which is correct and, on its own,
// insufficient for a live call. Measured on a real capture: a 134-second
// property tour produced ONE utterance of 100 seconds, because continuous
// narration never pauses long enough to close the segment. Nothing reaches the
// transcriber until the speaker stops, so an answer arrives after the
// conversation rather than during it — the "answers come late, and worse as
// the conversation goes on" complaint, in one number.
//
// A cap does not replace the VAD's judgement. Silero still decides where
// speech starts and ends; this only forces a release when a single run of
// speech has gone on longer than anyone waits for an answer. Every other
// utterance is untouched and still ends on a real silence, which is the
// boundary an ASR model wants.
//
// maxUtteranceMs = 0 disables capping entirely, which is the right setting for
// a notetaker: nothing is listening in real time, and whole uninterrupted
// segments transcribe better than chunks cut mid-clause.
//
// Pure, and deliberately free of any model or DOM dependency: this is the part
// worth benching, and it is benched in scripts/utterance-cap-bench.mjs.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__utteranceChunker = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  const DEFAULTS = {
    sampleRate: 16000,
    // 15 s is chosen against how the app is used, not against the model: it is
    // roughly the longest a person tolerates before an answer stops being
    // useful mid-conversation, and long enough that ordinary speech is never
    // cut — the median utterance in the VAD evaluation was 2.8–4.8 s.
    maxUtteranceMs: 15000,
    // Frames kept before speech is declared. Silero raises onSpeechStart only
    // after the probability crosses its threshold, which is a beat after the
    // word began; without this, capped chunks lose their onsets and the
    // transcriber sees "…orning" for "good morning".
    preRollFrames: 8,
    // Below this a chunk carries no transcribable content and costs a model
    // call to say so.
    minChunkMs: 100,
  };

  function concat(frames, total) {
    const out = new Float32Array(total);
    let offset = 0;
    for (const f of frames) { out.set(f, offset); offset += f.length; }
    return out;
  }

  /**
   * @param {object} [options]
   * @param {number} [options.maxUtteranceMs] 0 disables capping.
   * @returns {{speechStart: Function, frame: Function, speechEnd: Function, reset: Function, readonly pendingMs: number}}
   */
  function createChunker(options = {}) {
    const config = { ...DEFAULTS, ...options };
    const maxSamples = config.maxUtteranceMs > 0
      ? Math.round((config.maxUtteranceMs / 1000) * config.sampleRate)
      : Infinity;
    const minSamples = Math.round((config.minChunkMs / 1000) * config.sampleRate);

    let preRoll = [];       // rolling, kept whether or not speech is running
    let pending = [];       // frames since the last release
    let pendingSamples = 0;
    let speaking = false;
    let released = false;   // whether this run of speech has already been cut

    function remember(frame) {
      preRoll.push(frame);
      if (preRoll.length > config.preRollFrames) preRoll.shift();
    }

    function take() {
      const chunk = concat(pending, pendingSamples);
      pending = [];
      pendingSamples = 0;
      return chunk;
    }

    return {
      speechStart() {
        speaking = true;
        released = false;
        // Seed with the pre-roll so a capped first chunk keeps its onset.
        pending = preRoll.slice();
        pendingSamples = pending.reduce((n, f) => n + f.length, 0);
      },

      /**
       * Every frame the model processes, speech or not.
       * @returns {Float32Array|null} a chunk to release now, or null.
       */
      frame(samples) {
        if (!samples || !samples.length) return null;
        if (!speaking) { remember(samples); return null; }
        pending.push(samples);
        pendingSamples += samples.length;
        if (pendingSamples < maxSamples) return null;
        released = true;
        return take();
      },

      /**
       * @param {Float32Array} [modelAudio] what the VAD itself segmented.
       * @returns {Float32Array|null}
       */
      speechEnd(modelAudio) {
        speaking = false;
        // Never cut: hand back the model's own segment, which carries its
        // padding and is the better input.
        if (!released) {
          pending = [];
          pendingSamples = 0;
          return modelAudio && modelAudio.length ? modelAudio : null;
        }
        // Already cut: the model's audio covers the whole run including what
        // was released, so using it here would transcribe the same speech
        // twice. The tail this kept is the only part not yet sent.
        const tail = pendingSamples >= minSamples ? take() : null;
        pending = [];
        pendingSamples = 0;
        return tail;
      },

      reset() {
        preRoll = [];
        pending = [];
        pendingSamples = 0;
        speaking = false;
        released = false;
      },

      get pendingMs() {
        return Math.round((pendingSamples / config.sampleRate) * 1000);
      },
      get capped() {
        return maxSamples !== Infinity;
      },
    };
  }

  return { createChunker, DEFAULTS };
});
