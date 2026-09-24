// Voice Activity Detection (VAD) — Adaptive energy-based VAD with speech state machine.
// This is a lightweight VAD that runs in the main process on the PCM buffers.
// It provides much better segmentation than a simple RMS gate by tracking
// speech onset, continuation, and offset with hysteresis.
//
// For the renderer side, we integrate @ricky0123/vad-web (Silero VAD via ONNX)
// which is the gold standard for browser-based VAD. This file handles the
// server/main-process side.

class AdaptiveVAD {
  constructor(options = {}) {
    // Configurable thresholds
    this.sampleRate = options.sampleRate || 16000;
    this.frameDurationMs = options.frameDurationMs || 30; // 30ms frames
    this.frameSize = Math.floor(this.sampleRate * this.frameDurationMs / 1000);

    // Thresholds are RATIOS of the measured noise floor, not absolute RMS.
    //
    // They used to be absolute — 250 onset, 150 offset — and
    // docs/vad-evaluation-2026-09-20.md measured what that costs against real
    // speech in real rooms: at 10 dB SNR the room noise alone sits near 285,
    // above both, so the VAD entered speech on room tone and never left. Most
    // clips produced no utterance boundary at all. Speech level varies from
    // 900 to 3500 RMS across normal microphone placements and rooms vary
    // further, so no single absolute pair can separate them.
    //
    // Values chosen by sweeping against the corpus, not by intuition: this row
    // gave one utterance per clip at 20 dB and 0.7-0.8 below it, with ~6 s mean
    // duration — against the absolute thresholds' 0.3-0.8 at 575-2100 ms.
    this.onsetRatio = options.onsetRatio || 3.0;
    this.offsetRatio = options.offsetRatio || 1.6;
    this.silenceFrames = options.silenceFrames || 10;      // ~300ms of silence ends a turn
    this.minSpeechFrames = options.minSpeechFrames || 4;   // minimum frames to count as speech (~120ms)

    // Noise floor by minimum statistics (Martin, IEEE TSAP 2001), tracked
    // regardless of the state machine. Adapting only during 'silence'
    // deadlocks: room tone above the onset flips the state on the first frame,
    // adaptation never runs again, and the floor stays wrong forever. The
    // minimum of a window longer than a breath is the room, because people
    // pause.
    this.noiseFloor = 80;
    this.energyWindow = options.energyWindow || 150;       // ~4.5 s
    this.energies = [];
    this.floorMin = options.floorMin || 15;
    // Retained for callers that still pass them; unused by the ratio logic.
    this.noiseAdaptRate = 0.02;
    this.noiseMaxAdapt = 400;

    // State machine
    this.state = 'silence'; // 'silence' | 'speech' | 'trailing'
    this.speechFrameCount = 0;
    this.silenceFrameCount = 0;
    this.totalSpeechFrames = 0;

    // Callbacks
    this.onSpeechStart = options.onSpeechStart || (() => {});
    this.onSpeechEnd = options.onSpeechEnd || (() => {});
    this.onVADState = options.onVADState || (() => {});
  }

  // Process a chunk of Int16 PCM audio
  processChunk(pcmBuffer) {
    const samples = pcmBuffer.length / 2;
    let offset = 0;

    while (offset + this.frameSize * 2 <= pcmBuffer.length) {
      const frame = pcmBuffer.slice(offset, offset + this.frameSize * 2);
      const energy = this._computeRMS(frame);
      this._processFrame(energy);
      offset += this.frameSize * 2;
    }
  }

  _computeRMS(frame) {
    let sum = 0;
    const n = frame.length / 2;
    for (let i = 0; i < frame.length; i += 2) {
      const s = frame.readInt16LE(i);
      sum += s * s;
    }
    return Math.sqrt(sum / n);
  }

  _processFrame(energy) {
    this.energies.push(energy);
    if (this.energies.length > this.energyWindow) this.energies.shift();
    let min = Infinity;
    for (const e of this.energies) if (e < min) min = e;
    // Smoothed toward the window minimum so one quiet frame cannot yank the
    // estimate down, and one loud room cannot pin it up.
    this.noiseFloor = this.noiseFloor * 0.9 + Math.max(this.floorMin, min) * 0.1;

    const dynamicOnset = this.noiseFloor * this.onsetRatio;
    const dynamicOffset = this.noiseFloor * this.offsetRatio;

    const isSpeech = energy > dynamicOnset;
    const isSilence = energy < dynamicOffset;

    switch (this.state) {
      case 'silence':
        if (isSpeech) {
          this.speechFrameCount = 1;
          this.state = 'speech';
          this.onSpeechStart();
          this.onVADState('speech');
        }
        break;

      case 'speech':
        if (isSpeech) {
          this.speechFrameCount++;
          this.totalSpeechFrames++;
        } else if (isSilence) {
          this.silenceFrameCount = 1;
          this.state = 'trailing';
        }
        break;

      case 'trailing':
        if (isSpeech) {
          // Speech resumed — reset silence counter
          this.silenceFrameCount = 0;
          this.speechFrameCount++;
          this.state = 'speech';
        } else {
          this.silenceFrameCount++;
          if (this.silenceFrameCount >= this.silenceFrames) {
            // Confirmed end of speech
            const wasSpeech = this.speechFrameCount >= this.minSpeechFrames;
            if (wasSpeech) {
              this.onSpeechEnd(this.speechFrameCount * this.frameDurationMs);
            }
            this.state = 'silence';
            this.speechFrameCount = 0;
            this.silenceFrameCount = 0;
            this.onVADState('silence');
          }
        }
        break;
    }
  }

  // Get current state info
  getState() {
    return {
      state: this.state,
      isSpeaking: this.state !== 'silence',
      noiseFloor: Math.round(this.noiseFloor),
      speechDurationMs: this.speechFrameCount * this.frameDurationMs
    };
  }

  reset() {
    this.state = 'silence';
    this.speechFrameCount = 0;
    this.silenceFrameCount = 0;
    this.totalSpeechFrames = 0;
    this.noiseFloor = 80;
  }
}

// Ring buffer for keeping pre-speech audio (so we don't lose the first word)
class AudioRingBuffer {
  constructor(durationMs, sampleRate = 16000) {
    this.capacity = Math.floor(sampleRate * 2 * durationMs / 1000); // bytes
    this.buffer = Buffer.alloc(this.capacity);
    this.writePos = 0;
    this.filled = false;
  }

  write(pcm) {
    if (pcm.length >= this.capacity) {
      pcm.copy(this.buffer, 0, pcm.length - this.capacity);
      this.writePos = 0;
      this.filled = true;
      return;
    }
    const space = this.capacity - this.writePos;
    if (pcm.length <= space) {
      pcm.copy(this.buffer, this.writePos);
      this.writePos += pcm.length;
    } else {
      pcm.copy(this.buffer, this.writePos, 0, space);
      pcm.copy(this.buffer, 0, space);
      this.writePos = pcm.length - space;
      this.filled = true;
    }
  }

  // Get all buffered audio in order
  read() {
    if (!this.filled) return this.buffer.slice(0, this.writePos);
    return Buffer.concat([
      this.buffer.slice(this.writePos),
      this.buffer.slice(0, this.writePos)
    ]);
  }

  clear() {
    this.writePos = 0;
    this.filled = false;
  }
}

module.exports = { AdaptiveVAD, AudioRingBuffer };
