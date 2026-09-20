// Silero VAD in the renderer, on the microphone stream we already hold.
//
// src/vad.js has claimed since it was written that "we integrate
// @ricky0123/vad-web (Silero VAD via ONNX)... the gold standard for
// browser-based VAD". It was never built, and every capture ran through the
// hand-tuned energy VAD instead.
//
// docs/vad-evaluation-2026-09-20.md measured that VAD against real speech in
// real rooms: most clips produced NO utterance boundary at all, at every SNR
// including a quiet 20 dB room, and the ones that did produced ~600 ms
// fragments. The cause is structural — onset and offset are absolute RMS
// values (250 and 150), and at 10 dB SNR the room noise alone sits near 285,
// above both. No single absolute pair can separate speech from room tone
// across normal microphone levels.
//
// A trained VAD has no such threshold to get wrong. It also runs here rather
// than in the main process, because the audio is already here and the model is
// 2 MB of WASM rather than a 300 MB native runtime.
//
// Silero decides the boundaries and hands over complete utterances; the main
// process transcribes what it is given. Everything is local — the model is
// vendored, nothing is fetched, and no audio leaves the machine.

(() => {
  // Absolute, not relative. onnxruntime-web resolves its WASM loader with a
  // dynamic import(), and a bare specifier like 'vendor/vad/x.mjs' is not a
  // valid module specifier — it fails with "Failed to resolve module
  // specifier" and takes the whole backend down with it.
  const BASE = new URL('vendor/vad/', window.location.href).href;
  // One model instance per channel. They are independent streams — your
  // microphone and the meeting's audio — and a single VAD fed both would
  // report one speaker's pauses as the other's.
  const instances = new Map();
  let loadError = null;

  /** Float32 [-1,1] to the Int16 PCM the transcribers expect. */
  function toPcm16(float32) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }

  async function start(stream, channel = 'you') {
    if (instances.has(channel)) return true;
    if (loadError) return false; // one failed load is enough; do not retry per channel
    if (!window.vad?.MicVAD) { loadError = 'bundle missing'; return false; }
    try {
      const vad = await window.vad.MicVAD.new({
        model: 'v5',
        // Local only. The CSP is script-src 'self' and the app must work
        // offline; a CDN default would fail both.
        baseAssetPath: BASE,
        onnxWASMBasePath: BASE,
        // Reuse the stream the app already opened. Asking for a second one
        // would prompt again and double the capture graph — the exact bug that
        // was doubling every audio frame.
        getStream: async () => stream,
        startOnLoad: true,
        onSpeechStart: () => {
          window.halyard.vadSpeech({ channel, speaking: true });
        },
        onSpeechEnd: (audio) => {
          // A complete utterance, decided by the model rather than by an
          // energy threshold. Main transcribes it as-is; there is no
          // segmenter left to fragment it.
          window.halyard.vadUtterance({ channel, pcm: toPcm16(audio) });
          window.halyard.vadSpeech({ channel, speaking: false });
        },
        // Fires when a segment was too short to be speech. Reported so a room
        // that constantly misfires is visible rather than silently noisy.
        onVADMisfire: () => window.halyard.vadSpeech({ channel, speaking: false, misfire: true }),
      });
      instances.set(channel, vad);
      halyard.log(`silero VAD active on "${channel}" (v5, local wasm)`);
      return true;
    } catch (error) {
      loadError = error?.message || String(error);
      // Not fatal: main keeps its energy VAD, which is worse but is what the
      // app shipped with. A failed model load must not cost the user the call.
      halyard.log(`silero VAD unavailable on "${channel}", falling back to energy VAD: ` + loadError);
      return false;
    }
  }

  function stop(channel) {
    const targets = channel ? [channel] : [...instances.keys()];
    for (const key of targets) {
      try { instances.get(key)?.pause(); } catch { /* already gone */ }
      instances.delete(key);
    }
  }

  window.__sileroVad = {
    start,
    stop,
    get active() { return instances.size > 0; },
    get channels() { return [...instances.keys()]; },
    get error() { return loadError; },
  };
})();
