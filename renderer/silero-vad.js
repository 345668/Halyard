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

  // How long one run of speech may grow before it is released anyway.
  //
  // Silero ends an utterance on silence, and continuous narration has none. A
  // measured capture of a 134-second property tour produced a SINGLE
  // 100-second utterance: nothing reached the transcriber until the speaker
  // stopped, so nothing could be answered while it mattered.
  //
  // 0 disables the cap, which is the right setting for a notetaker — nothing
  // is waiting on the audio, and whole segments transcribe better than chunks
  // cut mid-clause. See docs/ai-notetaker-implementation.md.
  let maxUtteranceMs = 15000;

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
    const chunker = window.__utteranceChunker.createChunker({ maxUtteranceMs });
    const release = (audio, reason) => {
      if (!audio || !audio.length) return;
      window.halyard.vadUtterance({ channel, pcm: toPcm16(audio), reason });
    };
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
          chunker.speechStart();
          window.halyard.vadSpeech({ channel, speaking: true });
        },
        // Every frame the model scores, speech or not. The chunker keeps a
        // short pre-roll from this so a capped chunk does not lose the word it
        // starts on, and releases a chunk when one run of speech has gone on
        // too long to keep waiting for its silence.
        onFrameProcessed: (_probabilities, frame) => {
          const capped = chunker.frame(frame);
          if (capped) release(capped, 'cap');
        },
        onSpeechEnd: (audio) => {
          // An utterance boundary the model chose. When the run was never
          // capped this is the model's own segment, padding and all — the
          // better input. When it was capped, this is only the tail that has
          // not been sent, because the model's audio covers the whole run and
          // would transcribe the released part a second time.
          release(chunker.speechEnd(audio), 'silence');
          window.halyard.vadSpeech({ channel, speaking: false });
        },
        // Fires when a segment was too short to be speech. Reported so a room
        // that constantly misfires is visible rather than silently noisy.
        onVADMisfire: () => window.halyard.vadSpeech({ channel, speaking: false, misfire: true }),
      });
      instances.set(channel, vad);
      // Tell main the model owns this channel now. Waiting for the first
      // utterance to imply it meant that continuous speech — which raises no
      // boundary at all — left the energy VAD segmenting the whole call.
      window.halyard.vadAttached({ channel });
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
      // Hand the channel back, so a capture that loses the model falls to the
      // energy path rather than to nothing.
      try { window.halyard.vadDetached({ channel: key }); } catch { /* window gone */ }
    }
  }

  window.__sileroVad = {
    start,
    stop,
    /**
     * Change the cap. Takes effect on the next start(), because a chunker
     * belongs to a running instance and swapping it mid-utterance would drop
     * whatever it was holding.
     *
     * Set 0 for uninterrupted segments — the notetaker mode described in
     * docs/ai-notetaker-implementation.md.
     */
    setMaxUtteranceMs(ms) {
      const value = Number(ms);
      if (!Number.isFinite(value) || value < 0) return false;
      maxUtteranceMs = value;
      return true;
    },
    get maxUtteranceMs() { return maxUtteranceMs; },
    get active() { return instances.size > 0; },
    get channels() { return [...instances.keys()]; },
    get error() { return loadError; },
  };
})();
