// Is the other side's audio actually arriving?
//
// Three ways it failed on real calls (2026-09-23/24), none of which a frame
// counter alone reveals:
//   silent  — connected at the right rate, every sample zero (300 s of it)
//   sparse  — audio in 3 of the first 304 frames: not all-zero, still useless
//   stalled — frames simply stop arriving after ~90 s; the track never "ends"
//
// feed() is called per frame with its RMS; check() periodically. Each reports
// at most once per stream through onWarn(kind, seconds, detail).

const DEFAULTS = {
  silentRms: 3,            // below this a frame carries no signal (main.js SILENT_RMS)
  judgeAfterFrames: 80,    // ≈20 s at 3.9 frames/s
  minAudibleShare: 0.05,   // under 5% audible frames = effectively silent
  stallMs: 10000,
  framesPerSec: 3.91,
};

function createStreamWatch(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const now = options.now || Date.now;
  const onWarn = options.onWarn || (() => {});
  let frames = 0, audible = 0, lastFrameAt = 0, warned = false;

  function warn(kind, seconds, detail) {
    if (warned) return false;
    warned = true;
    onWarn(kind, seconds, detail);
    return true;
  }

  return {
    feed(level) {
      frames += 1;
      lastFrameAt = now();
      if (level !== null && level !== undefined && level >= cfg.silentRms) audible += 1;
      if (frames === cfg.judgeAfterFrames && audible / frames < cfg.minAudibleShare) {
        const seconds = Math.round(frames / cfg.framesPerSec);
        warn('silent', seconds, `${audible}/${frames} frames audible (~${seconds}s)`);
      }
    },
    /** Call every couple of seconds while capturing and not paused. */
    check() {
      if (!lastFrameAt) return;
      const idle = now() - lastFrameAt;
      if (idle > cfg.stallMs) warn('stalled', Math.round(idle / 1000), `no frame for ${Math.round(idle / 1000)}s after ${frames} frames`);
    },
    reset() { frames = 0; audible = 0; lastFrameAt = 0; warned = false; },
    get stats() { return { frames, audible, warned }; },
  };
}

module.exports = { createStreamWatch, DEFAULTS };
