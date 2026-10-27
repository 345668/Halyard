const { app, BrowserWindow, ipcMain, globalShortcut, screen, session, desktopCapturer, shell, dialog, systemPreferences, safeStorage, clipboard } = require('electron');
const { randomUUID } = require('node:crypto');

// Before anything resolves a path. app.getPath('userData') is derived from the
// app's name, and this used to be set inside whenReady() — long after
// src/store.js had already computed where to read settings from, so a dev run
// stored data under the package name while the menu bar said something else.
// Setting it here makes the two agree, in a dev run and a packaged build alike,
// and gives the migration below a stable destination.
app.setName('Halyard');

// Log to ~/Library/Logs/Halyard (macOS) as well as stdout. Launched from Finder
// or the Dock, stdout goes nowhere, and every capture problem found so far was
// found in the log. Rotated at 5 MB. Nothing written here contains speech:
// transcript lines are only ever logged as counts.
(function logToFile() {
  try {
    const fsLog = require('fs');
    const pathLog = require('path');
    const dir = app.getPath('logs');
    fsLog.mkdirSync(dir, { recursive: true });
    const file = pathLog.join(dir, 'halyard.log');
    try { if (fsLog.statSync(file).size > 5 * 1024 * 1024) fsLog.renameSync(file, file + '.1'); } catch { /* no log yet */ }
    const out = fsLog.createWriteStream(file, { flags: 'a', mode: 0o600 });
    out.on('error', () => {}); // a full disk must not take the app down
    const stamp = () => new Date().toISOString();
    for (const level of ['log', 'warn', 'error']) {
      const original = console[level].bind(console);
      console[level] = (...args) => {
        original(...args);
        try { out.write(`${stamp()} ${args.map((a) => (typeof a === 'string' ? a : require('util').inspect(a))).join(' ')}\n`); } catch { /* ignore */ }
      };
    }
    // Chromium's own errors (e.g. "Stream was stopped by the system" from the
    // macOS audio loopback) go to a sibling file.
    app.commandLine.appendSwitch('enable-logging', 'file');
    app.commandLine.appendSwitch('log-file', pathLog.join(dir, 'chromium.log'));
    console.log(`[halyard] starting ${app.getVersion()} (${process.platform} ${process.arch})`);
  } catch { /* logging is a convenience; never block startup */ }
})();
const { migrateLegacyUserData } = require('./src/user-data-migration');
migrateLegacyUserData({ userDataPath: app.getPath('userData') });

const { createAnkerSync, MAX_TRANSCRIPT } = require('./src/anker-sync');
const { createCaptureBuffer } = require('./src/capture-buffer');
const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('./src/store');
const { captureScreenshot } = require('./src/screen');
const { createSTT, looksLikeHallucination } = require('./src/stt');
const { parseDocumentFile } = require('./src/resume');
const { createLLM, setAnkerProvider } = require('./src/llm');
const { createAnkerLive } = require('./src/anker-live');
const { resolveAction, configureSkillRoots, reloadSkills, currentMode, notesContextFor, emailContextFor } = require('./src/skills');
// Notetaker: docs/notetaker-glass-2026-09-25.md.
const { createNotebook, exportMarkdown, exportHtml } = require('./src/notebook');
const { generateNotes, generateEmail } = require('./src/note-generation');
const { createCaptureOwnership } = require('./src/capture-ownership');
const { createNotetakerSession } = require('./src/notetaker-session');
const { catalog: practiceCatalog, getPractice, generatePractice } = require('./src/practice-source');
const { rms16 } = require('./src/wav');
const { createEchoFilter } = require('./src/echo-filter');
const { createRepeatFilter } = require('./src/repeat-filter');
const { createStreamWatch } = require('./src/stream-watch');
const { createStreamingSTT } = require('./src/stt-streaming');
const { AdaptiveVAD, AudioRingBuffer } = require('./src/vad');
const rollingSummary = require('./src/rolling-summary');
const { createBriefFolder } = require('./src/brief-folder');
const { startAppLink, stopAppLink, recordEvent, appLinkConsentState, revokeAppLinkCaller } = require('./src/applink');

// macOS system-audio loopback (the "them" channel via getDisplayMedia) does not
// start on Electron 31–38 unless these Chromium features are enabled; without
// them getDisplayMedia rejects with "Error starting capture" and meeting audio
// silently never works. Electron 39+ wires this up itself, where this is a
// harmless no-op. Must run before app is ready.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');
  // And on macOS 14.2+ it needs one feature switched OFF.
  //
  // Chromium changed the default there from ScreenCaptureKit to Apple's
  // CoreAudio Tap ("Catap"). The tap yields a live audio track that delivers
  // digital silence: measured here as 201 frames of 8192 bytes at the correct
  // rate, peak RMS 0.0, on a capture where the microphone channel read a
  // healthy 2525 mean RMS. Nothing in the track, the worklet or the frame
  // counters distinguishes it from a working channel — see the audio meter's
  // silentFrames, which exists because of this.
  //
  // Electron documents the switch for exactly this. Turning the tap off falls
  // back to the ScreenCaptureKit path, which is the one that works.
  app.commandLine.appendSwitch('disable-features', 'MacCatapLoopbackAudioForScreenShare');
}
const { WhisperModelManager } = require('./src/whisper-model-manager');
const { requireWhisperModel } = require('./src/whisper-model-catalog');
const { locateWhisperRuntime } = require('./src/whisper-runtime');
const { LocalWhisperTranscriber } = require('./src/local-whisper-transcriber');

let win = null;
// Which global shortcuts Halyard actually holds. `globalShortcut.register` returns
// false when another application already owns the combination, and nothing used
// to look at that — so the only symptom was a key that did nothing. Iris reads
// this and can say which key is taken instead of guessing from a screenshot.
const shortcutState = { assist: false, say: false, leetcode: false, quit: false };
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';

// -------- Windows version helpers --------
// WDA_EXCLUDEFROMCAPTURE (setContentProtection) requires Windows 10 build 19041+.
// os.release() returns the NT kernel version e.g. "10.0.19041" or "10.0.22000" (Win11).
function getWindowsBuild() {
  if (!isWindows) return 0;
  const parts = os.release().split('.').map(Number);
  return parts[2] || 0; // third segment is the build number
}
const WIN_BUILD = getWindowsBuild();
const WIN_SUPPORTS_CONTENT_PROTECTION = !isWindows || WIN_BUILD >= 19041;

let permWin = null;

// -------- capture / transcript state --------
// paused: capture stays open (streams, permissions, the call's context) but no
// audio is transcribed — the toolbar's pause button. Cleared when capture stops.
const state = { capturing: false, paused: false, busy: false, transcribing: { you: false, them: false } };
let sttDisabled = false; // set when the key can't reach any speech model (stops retry spam)
const buffers = { you: [], them: [] };
const transcript = []; // { channel, text, ts } — capped at MAX_TRANSCRIPT_TURNS
let ankerSync = null;
let ankerLive = null;
// The live capture is durable and segmented — see src/capture-buffer.js. It
// replaces the in-memory ankerTranscript/ankerOverflow pair, which lost the
// conversation on a crash and silently discarded everything past 60k chars.
let ankerCapture = null;
// Overridable so the rolling brief can be exercised without holding a
// 35-minute conversation to evict 200 turns. Bounded on both sides: a cap of 0
// would discard every turn, and an unbounded one defeats the eviction the
// brief exists to compensate for.
function envInt(name, fallback, min, max) {
  const raw = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(raw) && raw >= min && raw <= max ? raw : fallback;
}
const MAX_TRANSCRIPT_TURNS = envInt('HALYARD_MAX_TRANSCRIPT_TURNS', 200, 4, 5000); // ~30–40 minutes at normal pace
const FOLD_DELAY_MS = envInt('HALYARD_FOLD_DELAY_MS', 20000, 1000, 600000); // fold during a lull, not between a question and its answer
const FLUSH_MS = 900;
const STREAM_INACTIVITY_MS = 25000; // abort a stalled LLM stream so state.busy can't wedge forever
const MIN_BYTES = Math.floor(16000 * 2 * 0.12); // ~0.12s
const RMS_GATE = 180;
// Speaker bleed onto the microphone channel. On by default because the record
// being wrong is worse than it being untidy; HALYARD_ECHO_FILTER=0 turns it off
// for anyone who would rather keep every word and judge for themselves.
const echoFilter = createEchoFilter();
const echoEnabled = process.env.HALYARD_ECHO_FILTER !== '0';
// The same speech transcribed twice on one channel. See src/repeat-filter.js;
// HALYARD_REPEAT_FILTER=0 turns it off.
const repeatFilter = createRepeatFilter();
const repeatEnabled = process.env.HALYARD_REPEAT_FILTER !== '0';
// The echo filter only catches bleed that arrives AFTER the remote turn it
// copies. The two channels are transcribed independently, and the microphone's
// copy can finish first — measured on 2026-09-23, "floating steel staircase…"
// landed on `you` one turn before the `them` original, so both were kept. While
// the other party is (or was just) speaking, a `you` turn is therefore held
// briefly so the remote turn has a chance to arrive and be compared. Outside
// that, `you` turns are published immediately: the hold costs latency only in
// exactly the moments bleed can happen.
const ECHO_HOLD_MS = 6000;          // longest a local turn waits for its remote original
const REMOTE_ACTIVE_MS = 8000;      // "the other party was just speaking"
let lastRemoteActivity = 0;
const heldLocal = [];               // { turn, timer }
let flushTimer = null;
let whisperModelManager = null;
let localWhisperTranscriber = null;
let activeWhisperModelId = null;
// One audio pipeline, two consumers: the copilot ('core', the Listen button)
// and the notetaker. Audio starts with the first owner and stops with the
// last; releasing one never stops the other.
const captureOwners = createCaptureOwnership({ setCapturing, publish: (owners) => publishOwners(owners) });
let notebook = null;
let notetaker = null;
let notebookWindow = null;
let notebookQuitReady = false;
let noteAiBusy = false;
let captureTransition = Promise.resolve(false);

// -------- streaming STT state --------
let streamingSTT = { you: null, them: null }; // streaming STT instances per channel
let streamingMode = false; // true when using WebSocket streaming STT
const vad = {
  you: new AdaptiveVAD({
    onsetThreshold: 220,
    offsetThreshold: 130,
    silenceFrames: 18,       // ~540ms silence before end
    onSpeechStart: () => send('vad:state', { channel: 'you', speaking: true }),
    onSpeechEnd: (dur) => send('vad:state', { channel: 'you', speaking: false, durationMs: dur })
  }),
  them: new AdaptiveVAD({
    onsetThreshold: 200,
    offsetThreshold: 120,
    silenceFrames: 20,       // ~600ms for remote audio (more forgiving)
    onSpeechStart: () => { noteRemoteActivity(); send('vad:state', { channel: 'them', speaking: true }); },
    onSpeechEnd: (dur) => { noteRemoteActivity(); send('vad:state', { channel: 'them', speaking: false, durationMs: dur }); }
  })
};
// Pre-speech ring buffers (300ms) so we never clip the start of a word
const ringBuffers = {
  you: new AudioRingBuffer(300, 16000),
  them: new AudioRingBuffer(300, 16000)
};

function pushTranscript(turn) {
  // The notetaker first, and inside try: a notebook failure must never break
  // the copilot's transcript path.
  try { notetaker?.append(turn); } catch { /* the session records its own error */ }
  // A notes-only session stops here. Its speech never reaches the copilot's
  // context, the rolling brief, Anker sync or auto-answer.
  if (!captureOwners.accepts('core')) return false;
  const line = `${turn.channel === 'you' ? 'You' : 'Other participant'}: ${turn.text}\n`;
  // Never drops: a line that would exceed the cap starts a new segment.
  const appended = ankerCapture?.append(line);
  if (appended?.rolled) {
    send('anker:segmented', { pendingSegments: appended.pendingSegments });
  }
  // Live sync to a Halyard session in the connected workspace: off unless the person turned it on, and it can never break the copilot.
  try { ankerLive?.push(turn); } catch { /* reported as state */ }
  transcript.push(turn);
  if (transcript.length > MAX_TRANSCRIPT_TURNS) {
    // Evicted turns used to be discarded outright, so in a ninety-minute
    // interview the first hour was destroyed at the source - not merely absent
    // from the prompt. `recap`, which asks for the whole transcript, silently
    // recapped the last half hour. They are held for folding into the brief
    // instead.
    briefFolder.push(transcript.splice(0, transcript.length - MAX_TRANSCRIPT_TURNS));
  }
}

// -------- rolling conversation brief --------
// Orchestration lives in src/brief-folder.js so it can be exercised without
// Electron; this only supplies the model, the busy check and the timing.
const briefFolder = createBriefFolder({
  createLLM: () => createLLM(store.getSettings()),
  isBusy: () => state.busy,
  delayMs: FOLD_DELAY_MS,
  onError: (message) => console.log('[brief] fold failed', message),
});

const CORE_ONLY_CHANNELS = new Set(['transcript', 'stt:final', 'stt:interim']);
function send(channel, data) {
  if (CORE_ONLY_CHANNELS.has(channel) && !captureOwners.accepts('core')) return;
  if (channel === 'capture:state') {
    const owners = captureOwners.snapshot();
    data = { ...data, coreActive: owners.core, notesActive: owners.notetaker };
  }
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}
function publishOwners(owners) {
  const value = { core: owners.core, notetaker: owners.notetaker, active: owners.active };
  for (const w of [win, notebookWindow]) if (w && !w.isDestroyed()) w.webContents.send('capture:owners', value);
}

function getWhisperRuntime() {
  return locateWhisperRuntime({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    platform: process.platform,
    architecture: process.arch,
    environment: process.env
  });
}

// Every transcript line goes through here, whichever path produced it. The
// batch path (flushChannel) used to push straight into the transcript and so
// skipped the hallucination, echo and repeat filters entirely.
function publishTranscript(channel, text) {
  if (!text || !text.trim()) return;
  // Local Whisper reached this without a hallucination filter, while both
  // cloud paths had one (src/stt.js for batch, src/stt-streaming.js for
  // streaming). whisper.cpp emits "you", "Thank you." and similar on near
  // silence, and a real capture produced five "you" lines that went into the
  // durable buffer — and would have been uploaded to Anker as part of a call
  // transcript.
  if (looksLikeHallucination(text)) return;
  const turn = { channel, text: text.trim(), ts: Date.now() };
  if (repeatEnabled && repeatFilter.isRepeat(channel, turn.text, turn.ts)) {
    // Counted and reported like the echo filter: never silent.
    console.log(`[halyard] suppressed a repeat on "${channel}" (${wordCount(turn.text)} words)`);
    return;
  }
  // Without headphones the microphone hears the speakers, and the other
  // party's words arrive on the user's channel. Harmless noise for a copilot,
  // corruption for a record: it says someone said something they did not.
  if (channel === 'them') {
    noteRemoteActivity();
    echoFilter.noteRemote(turn.text, turn.ts);
    commitTurn(turn);
    recheckHeldLocal();
    return;
  }
  if (echoEnabled && echoFilter.isEcho(turn.text, turn.ts)) {
    // Logged, counted and surfaced in the capture report — never silent. A
    // filter that is eating real speech has to be visible.
    console.log(`[halyard] suppressed an echo of the other party on "you" (${wordCount(turn.text)} words)`);
    return;
  }
  if (echoEnabled && turn.ts - lastRemoteActivity < REMOTE_ACTIVE_MS) {
    holdLocal(turn);
    return;
  }
  commitTurn(turn);
}

// Counts, never content: the log is a plain file on disk and the transcript
// itself is encrypted, so what was said stays out of it.
function wordCount(text) { return String(text || '').split(/\s+/).filter(Boolean).length; }

function commitTurn(turn) {
  if (pushTranscript(turn) === false) return;
  send('transcript', turn);
  send('stt:final', { channel: turn.channel, text: turn.text });
}

function noteRemoteActivity() { lastRemoteActivity = Date.now(); }

function holdLocal(turn) {
  const entry = { turn, timer: null };
  entry.timer = setTimeout(() => releaseLocal(entry), ECHO_HOLD_MS);
  heldLocal.push(entry);
}

/** Final verdict on a held local turn: dropped as an echo, or published. */
function releaseLocal(entry) {
  const i = heldLocal.indexOf(entry);
  if (i < 0) return;
  heldLocal.splice(i, 1);
  clearTimeout(entry.timer);
  if (echoEnabled && echoFilter.isEcho(entry.turn.text, entry.turn.ts)) {
    console.log(`[halyard] suppressed an echo of the other party on "you" (arrived first, ${wordCount(entry.turn.text)} words)`);
    return;
  }
  commitTurn(entry.turn);
}

/**
 * A remote turn just arrived: settle every held local turn now. An echo of it
 * is dropped; anything else is published immediately rather than waiting out
 * ECHO_HOLD_MS, because the remote turn it was waiting for has come.
 */
function recheckHeldLocal() {
  for (const entry of heldLocal.slice()) releaseLocal(entry);
}

/** Publish (or drop) everything still held. Called when capture stops. */
function flushHeldLocal() {
  for (const entry of heldLocal.slice()) releaseLocal(entry);
}

async function startLocalWhisper(settings) {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const localSettings = settings.localWhisper || {};
  const model = requireWhisperModel(localSettings.modelId || 'base.en');
  const runtime = getWhisperRuntime();
  if (!runtime.available) throw new Error(runtime.message);
  activeWhisperModelId = model.id;
  let transcriber = null;
  try {
    const modelPath = await whisperModelManager.verifyInstalledModel(model.id).catch((error) => {
      if (error.code === 'ENOENT') {
        throw new Error(`Download the ${model.id} model in Settings → Audio before listening.`);
      }
      throw error;
    });

    transcriber = new LocalWhisperTranscriber({
      sessionOptions: {
        executablePath: runtime.executablePath,
        runtimeDirectory: runtime.runtimeDirectory,
        modelPath,
        language: model.englishOnly ? 'en' : (localSettings.language || 'auto'),
        threads: Number(localSettings.threads) || 0,
        tinydiarize: model.tinydiarize
      },
      onTranscript: publishTranscript,
      onSpeechState: (channel, speaking, durationMs) => {
        if (channel === 'them') noteRemoteActivity();
        send('vad:state', { channel, speaking, durationMs });
      },
      onStatus: (status) => send('stt:status', { provider: 'local', ...status }),
      onError: (error) => {
        sttDisabled = true;
        console.log('[local-whisper] error', error && error.message);
        send('stt:status', { provider: 'local', status: 'error' });
        send('status', { message: `Local transcription error: ${error.message}. Audio was not sent to a cloud fallback.` });
      }
    });

    localWhisperTranscriber = transcriber;
    await transcriber.start();
  } catch (error) {
    if (localWhisperTranscriber === transcriber) localWhisperTranscriber = null;
    activeWhisperModelId = null;
    if (transcriber) await transcriber.forceStop().catch(() => {});
    throw error;
  }
}

async function getWhisperOverview() {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const runtime = getWhisperRuntime();
  const models = await whisperModelManager.listModels();
  return {
    runtime: {
      available: runtime.available,
      version: runtime.version,
      target: runtime.target,
      message: runtime.message || null
    },
    models
  };
}

// -------- window --------
function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 700, H = 600;

  const savedSettings = store.getSettings();
  let startX = Math.round(workArea.x + (workArea.width - W) / 2);
  let startY = workArea.y + 6;

  if (savedSettings.windowX !== null && savedSettings.windowY !== null) {
    const clampedX = Math.max(workArea.x - W + 100, Math.min(savedSettings.windowX, workArea.x + workArea.width - 100));
    const clampedY = Math.max(workArea.y, Math.min(savedSettings.windowY, workArea.y + workArea.height - 40));
    startX = clampedX;
    startY = clampedY;
  }

  const winOptions = {
    width: W,
    height: H,
    x: startX,
    y: startY,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  };

  // Fix 1: On Windows, set type:'toolbar' which sets WS_EX_TOOLWINDOW.
  // This removes the window from Alt+Tab AND the taskbar entirely.
  // On macOS, this is not needed (dock hiding + Mission Control handle it).
  if (isWindows) {
    winOptions.type = 'toolbar';
  }

  win = new BrowserWindow(winOptions);

  // Fix 2: Only call setContentProtection if the OS supports it.
  // On Windows, WDA_EXCLUDEFROMCAPTURE requires build 19041+ (Windows 10 May 2020 Update).
  // On older builds we skip it silently to avoid a no-op and send a warning to the renderer.
  const shouldProtect = !process.env.HALYARD_NO_PROTECT;
  if (shouldProtect) {
    if (WIN_SUPPORTS_CONTENT_PROTECTION) {
      win.setContentProtection(true);
    } else {
      // Will notify the renderer after it loads
      console.log(`[halyard] Windows build ${WIN_BUILD} < 19041 — setContentProtection not supported. Window may appear in screen shares.`);
    }
  }

  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (isMac && typeof win.setHiddenInMissionControl === 'function') win.setHiddenInMissionControl(true);

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  let moveSaveTimer = null;
  win.on('moved', () => {
    clearTimeout(moveSaveTimer);
    moveSaveTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) {
        const [x, y] = win.getPosition();
        store.setSettings({ windowX: x, windowY: y });
      }
    }, 500);
  });

  win.setTitle('Microsoft Edge Update'); // set before load

  win.webContents.on('did-finish-load', () => {
    win.showInactive();
    win.setTitle('Microsoft Edge Update');
    // Warn about missing content protection on old Windows builds
    if (isWindows && shouldProtect && !WIN_SUPPORTS_CONTENT_PROTECTION) {
      send('status', {
        message: `Heads up: your Windows version (build ${WIN_BUILD}) does not support screen-share hiding. Upgrade to Windows 10 build 19041+ or Windows 11 to enable invisibility in screen shares.`
      });
    }
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    console.log('[halyard] renderer gone', JSON.stringify(d));
    recordEvent({ level: 'fatal', event: 'renderer_gone', code: d && d.reason, msg: 'renderer process ended: ' + JSON.stringify(d), frame: 'BrowserWindow' });
  });
}

// -------- STT flushing (batch mode fallback) --------
async function flushChannel(channel) {
  if (state.transcribing[channel]) return;
  const chunks = buffers[channel];
  if (!chunks.length) return;
  const pcm = Buffer.concat(chunks);
  buffers[channel] = [];
  if (pcm.length < MIN_BYTES) return;
  if (rms16(pcm) < RMS_GATE) return; // silence gate

  state.transcribing[channel] = true;
  try {
    const settings = store.getSettings();
    const stt = createSTT(settings);
    if (!stt.available) {
      // The reason comes from createSTT, which knows which provider was
      // chosen. Telling a local-only install to add a cloud key was both wrong
      // and the opposite of what that install is for.
      if (!sttDisabled) { sttDisabled = true; send('status', { message: stt.unavailableReason }); }
      return;
    }
    const res = await stt.transcribe(pcm);
    if (res.error) {
      handleSttError(res.error, settings);
      return;
    }
    if (res.text && res.text.trim() && res.text.trim().length > 1 && !/^[?!.,;:\-…]+$/.test(res.text.trim())) {
      publishTranscript(channel, res.text);
    }
  } catch (e) {
    console.log('[stt] error', e && e.message);
    recordEvent({ level: 'error', event: 'stt_failed', msg: e && e.message ? e.message : String(e), frame: 'flushChannel', context: { channel } });
  } finally {
    state.transcribing[channel] = false;
  }
}

// -------- cloud -> local fallback --------
//
// One direction only. Cloud failing to local moves audio TOWARD the machine, so
// it discloses nothing that was not already disclosed and can be automatic.
// Local failing to cloud must never be automatic: it would send audio the user
// deliberately kept on the device, at the moment they are least able to notice.
// That promise is already made in startLocalWhisper's error message, and this
// must not quietly break it.
let localFallbackEngaged = false;

/** The installed model to fall back to, or null. Checked BEFORE announcing a
 *  switch: a fallback to a model that has to be downloaded would stall a call
 *  that is already failing, which is worse than stopping cleanly. */
async function localFallbackModel(settings) {
  if (!whisperModelManager) return null;
  const runtime = getWhisperRuntime();
  if (!runtime.available) return null;
  const modelId = (settings.localWhisper && settings.localWhisper.modelId) || 'base.en';
  try {
    await whisperModelManager.verifyInstalledModel(modelId);
    return modelId;
  } catch {
    return null;
  }
}

/**
 * Switch a failing cloud provider to local Whisper for the rest of the call.
 * Returns whether it took. Deliberately one-shot: a provider that fails once
 * tends to fail again, and bouncing between engines mid-conversation produces
 * a transcript that reads as if two people wrote it.
 */
async function fallBackToLocal(provider, reason) {
  if (localFallbackEngaged || localWhisperTranscriber || !state.capturing) return false;
  const settings = store.getSettings();
  if ((settings.sttProvider || 'auto') === 'local') return false; // already there
  const modelId = await localFallbackModel(settings);
  if (!modelId) return false;

  localFallbackEngaged = true;
  try {
    stopStreamingSTT();
    stopFlushLoop();
    await startLocalWhisper(settings);
    sttDisabled = false;
    // Announced, never silent: accuracy and latency change, and the transcript
    // will visibly differ from what came before it.
    send('status', { message: `${provider} transcription failed (${reason}). Continuing on local Whisper (${modelId}) for the rest of this call — audio stays on this device.` });
    recordEvent({ level: 'warn', event: 'stt_fell_back_to_local', msg: reason, frame: 'fallBackToLocal', context: { provider, modelId } });
    return true;
  } catch (error) {
    // It did not take; let the caller report the original failure rather than
    // leaving the user believing local picked it up.
    localFallbackEngaged = false;
    console.log('[stt] local fallback failed', error && error.message);
    return false;
  }
}

function handleSttError(err, settings) {
  console.log('[stt] error', err.provider, err.status, err.code, err.message);
  // Recorded before the early return, because the second and hundredth
  // occurrence still tell you the state Halyard is stuck in.
  recordEvent({
    level: 'error',
    event: 'stt_rejected',
    code: err.code || (err.status ? 'http_' + err.status : null),
    msg: err.message,
    frame: 'handleSttError',
    context: { provider: err.provider, status: err.status || null, alreadyDisabled: sttDisabled },
  });
  if (sttDisabled) return;
  const isQuota = err.status === 429 || err.code === 'RESOURCE_EXHAUSTED' || (err.message && err.message.includes('Quota exceeded'));
  const noAccess = err.status === 403 || err.status === 401 || err.code === 'model_not_found' || isQuota;
  sttDisabled = true; // stop hammering the API every few seconds
  // Try local before telling the user transcription is off: a working local
  // model makes this a provider switch rather than a dead call.
  fallBackToLocal(err.provider, err.message || 'provider error').then((took) => {
    if (took) return;
    if (noAccess) {
      send('status', { message: `Transcription off: your ${err.provider} key was rejected or hit a quota limit. Update your key in Settings to resume.` });
    } else {
      send('status', { message: 'Transcription error (' + err.provider + '): ' + err.message });
    }
  });
}

function startFlushLoop() {
  if (flushTimer) return;
  flushTimer = setInterval(() => { flushChannel('you'); flushChannel('them'); }, FLUSH_MS);
}
function stopFlushLoop() { if (flushTimer) { clearInterval(flushTimer); flushTimer = null; } }

// -------- streaming STT setup --------
function initStreamingSTT() {
  const settings = store.getSettings();
  streamingMode = false;

  ['you', 'them'].forEach((channel) => {
    const sttInstance = createStreamingSTT(settings, channel, {
      onTranscript: (ch, text) => {
        const turn = { channel: ch, text, ts: Date.now() };
        if (pushTranscript(turn) === false) return;
        send('transcript', turn);
        send('stt:final', { channel: ch, text });
      },
      onInterim: (ch, text) => {
        send('stt:interim', { channel: ch, text });
      },
      onError: (err) => {
        console.log('[streaming-stt] error', err.provider, err.message);
        const batchFallbackAvailable = createSTT(settings).available;
        stopStreamingSTT(); // close WebSockets and clear keep-alive intervals
        if (batchFallbackAvailable) {
          // Same provider, same key — a dropped socket does not mean the HTTP
          // path is gone, so this stays the first choice.
          send('status', { message: `Streaming transcription (${err.provider}) error: ${err.message}. Falling back to batch mode.` });
          startFlushLoop();
        } else {
          fallBackToLocal(err.provider, err.message || 'stream error').then((took) => {
            if (took || sttDisabled) return;
            sttDisabled = true;
            send('status', { message: `Transcription stopped (${err.provider}): ${err.message}. No batch or local fallback is available.` });
          });
        }
        streamingMode = false;
      },
      onStatusChange: (ch, status) => {
        send('stt:status', { channel: ch, status });
        if (status === 'connected') {
          console.log(`[streaming-stt] ${ch} channel connected`);
        }
      }
    });

    if (sttInstance.type === 'streaming' && sttInstance.instance) {
      streamingMode = true;
      streamingSTT[channel] = sttInstance.instance;
      sttInstance.instance.connect();
    }
  });

  return streamingMode;
}

function stopStreamingSTT() {
  ['you', 'them'].forEach((channel) => {
    if (streamingSTT[channel]) {
      streamingSTT[channel].disconnect();
      streamingSTT[channel] = null;
    }
  });
  streamingMode = false;
}

// -------- audio routing (streaming or batch) --------
function routeAudio(channel, pcmBuffer) {
  const buf = Buffer.from(pcmBuffer);

  if (localWhisperTranscriber) {
    localWhisperTranscriber.push(channel, buf);
    return;
  }

  // Always run through VAD for speech state detection
  vad[channel].processChunk(buf);

  // Keep pre-speech buffer
  ringBuffers[channel].write(buf);

  if (streamingMode && streamingSTT[channel]) {
    // Streaming mode: send raw PCM directly to the WebSocket
    streamingSTT[channel].sendAudio(pcmBuffer);
  } else {
    // Batch mode: accumulate in buffers for periodic flush
    buffers[channel].push(buf);
  }
}

// -------- capture toggle --------
// Mic + system audio are both captured in the RENDERER (getUserMedia for the mic,
// getDisplayMedia loopback for system audio) so they run inside Halyard's own process
// and use Halyard's own Screen-Recording grant — no separate helper binary to authorize.
async function setCapturing(active) {
  if (active === state.capturing) return state.capturing;

  if (active) {
    resetAudioMeter();
    startMeterLog();
    recentSuggestions.length = 0; // a new call starts with nothing suggested
    resetThemStream();
    sttDisabled = false; // reset on re-enable
    const settings = store.getSettings();
    if ((settings.sttProvider || 'auto') === 'local') {
      try {
        await startLocalWhisper(settings);
        state.capturing = true;
        console.log('[halyard] capture started, mode: local');
        send('capture:state', { active: true, streaming: false, mode: 'local' });
        return true;
      } catch (error) {
        state.capturing = false;
        if (error.code === 'STARTUP_CANCELLED') {
          send('stt:status', { provider: 'local', status: 'off' });
          send('capture:state', { active: false, streaming: false, mode: 'local' });
          return false;
        }
        send('stt:status', { provider: 'local', status: 'error' });
        send('status', { message: `Local transcription could not start: ${error.message} No audio was sent to a cloud provider.` });
        send('capture:state', { active: false, streaming: false, mode: 'local' });
        return false;
      }
    }

    state.capturing = true;
    // Try streaming first, fall back to batch
    const streaming = initStreamingSTT();
    if (!streaming) {
      startFlushLoop();
    }
    console.log('[halyard] capture started, mode:', streaming ? 'streaming' : 'batch');
    send('capture:state', { active: true, streaming: streamingMode, mode: streaming ? 'streaming' : 'batch' });
    return true;
  }

  // Before the filters reset below: a held turn still needs its echo verdict.
  flushHeldLocal();
  state.capturing = false;
  state.paused = false;
  resetThemStream();
  stopMeterLog(); // logs the final per-channel summary
  // The one-shot fallback is per call, not per process: the next conversation
  // starts on the user's chosen provider again, rather than silently inheriting
  // local because an earlier call had a bad minute.
  localFallbackEngaged = false;
  sileroChannels.clear();
  echoFilter.reset();
  briefFolder.reset();
  stopFlushLoop();
  stopStreamingSTT();
  repeatFilter.reset();
  lastRemoteActivity = 0;
  buffers.you = []; buffers.them = [];
  vad.you.reset(); vad.them.reset();
  ringBuffers.you.clear(); ringBuffers.them.clear();
  const stoppingLocalTranscriber = localWhisperTranscriber;
  localWhisperTranscriber = null;
  // Stopping is a natural boundary — get the capture on disk now.
  try { ankerCapture?.flush(); } catch { /* keep stopping regardless */ }
  send('capture:state', { active: false, streaming: false, mode: stoppingLocalTranscriber ? 'local' : 'off' });
  // Stopping listening ends the live call: whatever is left is sent, and Anker writes it up (call record, notes, analysis).
  void endLiveCall();
  if (stoppingLocalTranscriber) {
    send('stt:status', { provider: 'local', status: 'stopping' });
    try {
      await stoppingLocalTranscriber.stop();
    } catch (error) {
      console.log('[local-whisper] stop error', error && error.message);
    } finally {
      activeWhisperModelId = null;
    }
  }
  return false;
}

// -------- what Halyard already suggested --------
// Fed back into the next spoken request so a second press continues rather
// than repeating (src/prompts.js formatPrevious). Per call: cleared when a
// capture starts. Clipped, because only the gist is needed to avoid a repeat.
const SPOKEN_MODES = new Set(['say', 'answerThis', 'assist']);
const MAX_REMEMBERED_SUGGESTIONS = 3;
const recentSuggestions = [];
function rememberSuggestion(mode, text) {
  if (!SPOKEN_MODES.has(mode) || typeof text !== 'string' || !text.trim()) return;
  recentSuggestions.push({ mode, text: text.trim().slice(0, 700) });
  while (recentSuggestions.length > MAX_REMEMBERED_SUGGESTIONS) recentSuggestions.shift();
}

// -------- per-channel audio log --------
// The meter answered "was the other side silent, or just never segmented?"
// only to someone holding a DevTools console. Two 2026-09-23 test runs lost
// the Them channel and the log could not say which; now it can.
const METER_LOG_MS = 30000;
let meterLogTimer = null;
function logMeter(label) {
  const r = audioMeterReport();
  const brief = (c) => `frames/s ${c.framesPerSec} meanRms ${c.meanRms} peakRms ${c.peakRms} silent ${c.silentFrames}/${c.frames} utterances ${c.utterances}`;
  console.log(`[halyard] audio ${label} ${r.seconds}s | you: ${brief(r.you)} | them: ${brief(r.them)} | echo dropped ${echoFilter.report.suppressed} | repeats dropped ${repeatFilter.report.suppressed}`);
}
function startMeterLog() {
  stopMeterLog(true);
  meterLogTimer = setInterval(() => logMeter('running'), METER_LOG_MS);
}
function stopMeterLog(silent = false) {
  if (meterLogTimer) { clearInterval(meterLogTimer); meterLogTimer = null; }
  if (!silent && audioMeter.startedAt) logMeter('final');
}

// -------- feature runner --------
function currentTimeLine(now = new Date()) {
  const date = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  return `Current date and time: ${date}, ${time}.`;
}

async function runFeature(mode, userText, opts = {}) {
  if (state.busy) return;
  // Call intelligence by default; a skill (src/skills.js) may take over the
  // prompts and add its own context. Resolved once so the answer's prompt,
  // context and category pill all come from the same place.
  const action = resolveAction(store.getSettings(), mode, transcript);
  const def = action.def;
  if (!def) return;
  state.busy = true;
  let streamSettled = false; // drop stray tokens from a stream we've already abandoned
  try {
    const settings = store.getSettings();
    const llm = createLLM(settings);
    const userBubble = def.userBubble !== null
      ? def.userBubble
      : (mode === 'ask' ? userText : mode === 'answerThis' ? `"${(userText || '').slice(0, 60)}${userText && userText.length > 60 ? '…' : ''}"` : null);
    send('llm:start', { userBubble, small: !!def.small, category: action.category });

    if (!llm.ready) {
      const message = llm.configurationError || ('Complete the ' + settings.provider + ' provider settings. Model: ' + (llm.model || 'unset') + '.');
      send('llm:error', { message });
      return;
    }

    let imageDataUrl = null;
    // A typed question attaches a screenshot only while the composer's "Use
    // Screen" chip is on. Assist and the coding solver are screen-based by
    // definition and always attach one.
    const wantsScreen = def.needsScreen && !(mode === 'ask' && opts.useScreen === false);
    if (wantsScreen) {
      try {
        imageDataUrl = await captureScreenshot();
        if (!imageDataUrl) throw new Error('No screen source was available.');
      }
      catch (e) {
        recordEvent({ level: 'error', event: 'screen_capture_failed', msg: e && e.message ? e.message : String(e), frame: 'captureScreenshot', context: { mode } });
        const message = process.platform === 'darwin'
          ? 'Screen capture needs permission — grant Screen Recording to Halyard in System Settings.'
          : process.platform === 'win32'
            ? 'Screen capture failed. Make sure Halyard is not blocked by Windows privacy or security software, then try again.'
            : 'Screen capture failed. Check your desktop capture permissions, then try again.';
        send('status', { message });
      }
    }

    const settingsForPrompt = store.getSettings();
    // Only a skill adds personal context. Plain call intelligence sends none of
    // the stored résumé, job description or stories.
    let contextBlock = action.context || '';
    // The Prep tab's pasted context for this mode, ahead of the skill context.
    if (action.modeContext) contextBlock = action.modeContext + (contextBlock ? '\n\n' + contextBlock : '');
    // The brief carries the part of the call that no longer fits in the live
    // window. Labelled as summarised so the model does not quote it as speech.
    const briefBlock = briefFolder.block();
    if (briefBlock) contextBlock = briefBlock + (contextBlock ? '\n\n' + contextBlock : '');
    // "What day is it?" was answered with "I don't have access to real-time
    // data". The model cannot know the date; the machine can.
    if (mode !== 'leetcode') contextBlock = currentTimeLine() + (contextBlock ? '\n\n' + contextBlock : '');
    // The mode's own instructions (Prep tab) join the user's global AI rules.
    const rules = [settingsForPrompt.aiRules || '', action.instructions || ''].filter((r) => r.trim()).join('\n');
    const system = def.buildSystem ? def.buildSystem(contextBlock, rules) : (def.system || '');
    const built = def.build({ transcript, userText: userText || '', previous: recentSuggestions.map((x) => x.text) });

    // Watchdog: a provider that stalls mid-stream would otherwise hang the await forever,
    // leaving state.busy = true and wedging every later question until an app restart.
    let watchdog = null;
    let rearm = () => {};
    const stalled = new Promise((_res, reject) => {
      rearm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => reject(new Error('the model stopped responding (timed out). Please try again.')), STREAM_INACTIVITY_MS);
      };
      rearm();
    });
    // Declared out here: it is read after the try below. Declared inside, it
    // was out of scope there, and "full is not defined" replaced every answer
    // the moment it finished streaming (2026-09-23).
    let full = '';
    try {
      full = await Promise.race([
        llm.stream({
          system,
          turns: [{ role: 'user', text: built }],
          imageDataUrl,
          maxTokens: def.maxTokens,
          action: mode,
          onToken: (t) => { if (streamSettled) return; rearm(); send('llm:token', { text: t }); }
        }),
        stalled
      ]);
    } finally {
      streamSettled = true;
      clearTimeout(watchdog);
    }
    rememberSuggestion(mode, full);
    send('llm:done', {});
  } catch (e) {
    recordEvent({ level: 'error', event: 'llm_failed', msg: e && e.message ? e.message : String(e), frame: 'runFeature', context: { mode, provider: store.getSettings().provider } });
    send('llm:error', { message: e && e.message ? e.message : String(e) });
  } finally {
    streamSettled = true;
    state.busy = false;
  }
}

// -------- skills --------
// Shipped skill files first, then the user's own folder, which wins on a name
// clash so a shipped skill can be customised by copying it there.
function userSkillsDir() { return path.join(app.getPath('userData'), 'skills'); }
function loadSkills() {
  const result = configureSkillRoots([
    { dir: path.join(__dirname, 'skills'), source: 'app' },
    { dir: userSkillsDir(), source: 'user' },
  ]);
  for (const error of result.errors) console.log('[halyard] skill not loaded:', error);
  console.log('[halyard] skills:', result.skills.map((s) => `${s.id} (${s.source})`).join(', '));
  return result;
}
loadSkills();

// -------- IPC --------
// Re-read on every list, so an edited SKILL.md takes effect the next time
// Settings opens — no restart.
ipcMain.handle('skills:list', () => reloadSkills());
ipcMain.handle('skills:open-folder', async () => {
  const dir = userSkillsDir();
  fs.mkdirSync(dir, { recursive: true });
  const error = await shell.openPath(dir);
  return { dir, error: error || null };
});
ipcMain.handle('settings:get', () => store.getSettings());
ipcMain.handle('settings:set', (_e, patch) => { sttDisabled = false; return store.setSettings(patch); });
// Listen toggles the copilot's lease on the shared pipeline. Resolves to
// whether the copilot is listening, not whether audio is on: a notes session
// can keep audio running after Listen stops.
ipcMain.handle('capture:toggle', () => {
  captureTransition = captureOwners.toggle('core').then((owners) => owners.core);
  // Stopping while the local model is still starting cancels the start — but
  // only when no other owner still wants audio.
  if (!captureOwners.requested().active && !state.capturing && localWhisperTranscriber) {
    localWhisperTranscriber.forceStop().catch(() => {});
  }
  return captureTransition;
});
// Pause keeps the capture open and drops audio until resumed. The segmenters
// are flushed on pause so a half-heard sentence is not glued to whatever is
// said after resuming.
ipcMain.handle('capture:pause', (_e, paused) => {
  if (!state.capturing) return { active: false, paused: false };
  state.paused = !!paused;
  if (state.paused) {
    for (const channel of ['you', 'them']) {
      try { localWhisperTranscriber?.flushChannel?.(channel); } catch { /* keep pausing */ }
      buffers[channel] = [];
    }
  }
  console.log(`[halyard] capture ${state.paused ? 'paused' : 'resumed'}`);
  return { active: true, paused: state.paused };
});
ipcMain.handle('capture:state', () => ({
  active: state.capturing,
  coreActive: captureOwners.snapshot().core,
  notesActive: captureOwners.snapshot().notetaker,
  paused: state.paused,
  audio: audioMeterReport(),
  // Turns dropped as speaker bleed. Reported rather than merely logged: a
  // filter that removes speech has to be answerable for how much, and a count
  // climbing on a call where the user is wearing headphones is the signal that
  // it is taking real turns.
  echo: { enabled: echoEnabled, held: heldLocal.length, ...echoFilter.report },
  repeats: { enabled: repeatEnabled, ...repeatFilter.report },
  // The brief is otherwise invisible from outside the main process, which made
  // it impossible to see whether a fold had ever produced anything. The UI will
  // want this too — a user should be able to see what the assistant still
  // remembers from earlier in a long call.
  brief: { text: briefFolder.getBrief(), pending: briefFolder.pendingCount() },
}));
ipcMain.handle('whisper:models', () => getWhisperOverview());
ipcMain.handle('whisper:model-download', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const result = await whisperModelManager.download(modelId, (progress) => send('whisper:download-progress', progress));
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('whisper:model-cancel', (_event, modelId) => {
  if (!whisperModelManager) return false;
  return whisperModelManager.cancelDownload(modelId);
});
ipcMain.handle('whisper:model-delete', async (_event, modelId) => {
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('Stop listening before deleting the active model.');
  }
  const result = await whisperModelManager.deleteModel(modelId);
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('whisper:model-import', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('Stop listening before replacing the active model.');
  }
  const selection = await dialog.showOpenDialog(win, {
    title: `Import ggml-${modelId}.bin`,
    properties: ['openFile'],
    filters: [{ name: 'whisper.cpp model', extensions: ['bin'] }]
  });
  if (selection.canceled || !selection.filePaths[0]) return { cancelled: true };
  const result = await whisperModelManager.importModel(modelId, selection.filePaths[0]);
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('platform:info', () => ({
  platform: process.platform,
  winBuild: WIN_BUILD,
  winSupportsContentProtection: WIN_SUPPORTS_CONTENT_PROTECTION
}));
ipcMain.handle('transcript:clear', () => {
  transcript.splice(0, transcript.length);
  ankerCapture?.clear();
  return { ok: true };
});
async function endLiveCall() {
  if (!ankerLive) return;
  const done = await ankerLive.end();
  if (done) send('status', { message: done.callId ? `Your call is saved in Anker${done.analysis ? ' and analysed' : ''}${done.proposals ? `; ${done.proposals} suggested change${done.proposals > 1 ? 's are' : ' is'} waiting for you there` : ''}.` : 'Anker could not make a call record. Use the manual upload to keep it.' });
}
// Only the local overlay may invoke the upload bridge. Never accept a renderer URL/token destination.
function requireAnkerSender(event) {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Anker sync is only available in the local app.');
  if (!ankerSync) throw new Error('Anker sync is not ready.');
}
for (const [channel, handler] of Object.entries({
  'anker:status': () => ankerSync.status(),
  'anker:connect': token => ankerSync.connect(token),
  'anker:disconnect': () => ankerSync.disconnect(),
  'anker:live-assist': enabled => ankerSync.setLiveAssist(enabled === true),
  // Live sync of the call to Halyard on Anker (its own consent, off by default). Turning it off ends the call being synced.
  'anker:live-sync': async enabled => { const state = ankerSync.setLiveSync(enabled === true); if (enabled !== true) await endLiveCall(); return { ...state, live: ankerLive ? ankerLive.state() : null }; },
  'anker:live-state': () => (ankerLive ? ankerLive.state() : null),
  // Ask Anker about the call in progress. Read-only upstream: the server
  // narrows the agent to tools that cannot write. The window is the tail of the
  // live transcript, capped well below the server's limit so a long call does
  // not make a round trip that will only be rejected.
  'anker:ask': async question => {
    const snap = ankerCapture?.snapshot();
    const tail = (snap?.text || '').slice(-4000);
    return ankerSync.ask({ question, window: tail });
  },
  'anker:preview': () => {
    const snap = ankerCapture.snapshot();
    return {
      transcript: snap.text,
      segments: snap.segments,
      pendingSegments: snap.pendingSegments,
      characters: snap.characters,
      recoveryError: snap.recoveryError,
      // Retained for older renderers; overflow is no longer a failure state.
      overflow: false,
    };
  },
  'anker:queue': async input => {
    await captureTransition.catch(() => {});
    if (state.capturing || state.transcribing.you || state.transcribing.them) throw new Error('Stop listening and wait for transcription before queueing this capture.');
    ankerCapture.flush();
    const snap = ankerCapture.snapshot();
    const parts = [...snap.segments, { id: snap.id, text: snap.text }].filter(p => p.text.trim());
    if (!parts.length) throw new Error('There is nothing captured to queue yet.');
    // A long conversation queues as consecutive parts rather than being
    // refused outright, which is what the old 60,000-character cap did.
    let queued = null;
    for (const [i, part] of parts.entries()) {
      const title = parts.length > 1 ? `${input?.title ?? 'Capture'} (part ${i + 1} of ${parts.length})` : input?.title;
      queued = await ankerSync.enqueue({ title, consent: input?.consent, transcript: part.text, externalId: part.id });
    }
    // Rotate only after every part is safely queued, so a failure part-way
    // leaves the capture intact and retryable.
    ankerCapture.finish();
    return queued;
  },
  'anker:upload': () => ankerSync.upload(),
  'anker:remove': id => ankerSync.remove(id),
})) ipcMain.handle(channel, (event, input) => { requireAnkerSender(event); return handler(input); });

// -------- notetaker --------
// docs/notetaker-glass-2026-09-25.md. The main process owns the notebook, the
// provider calls and every file path; the notebook window's preload exposes
// only these channels (notebook-preload.js).
function requireNotesSender(event, { overlay = true } = {}) {
  const allowed = [notebookWindow, overlay ? win : null];
  const owner = allowed.find((w) => w && !w.isDestroyed() && event.sender === w.webContents && event.senderFrame === w.webContents.mainFrame);
  if (!owner) throw new Error('Notes are only available in Halyard.');
  if (!notebook || !notetaker) throw new Error('Notes are not ready yet.');
}
function publishNoteSession(status) {
  for (const w of [win, notebookWindow]) if (w && !w.isDestroyed()) w.webContents.send('notes:session-state', status);
}
function openNotebookWindow(selectId) {
  if (notebookWindow && !notebookWindow.isDestroyed()) {
    if (isMac && app.dock) app.dock.show();
    notebookWindow.show();
    notebookWindow.focus();
    if (selectId) notebookWindow.webContents.send('notes:select', selectId);
    return;
  }
  notebookWindow = new BrowserWindow({
    width: 1080, height: 760, minWidth: 720, minHeight: 520,
    title: 'Halyard Notes', show: false,
    // The same material as the overlay: macOS vibrancy behind glass cards.
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 }, vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000' }
      : { backgroundColor: '#f2f2f5' }),
    webPreferences: { preload: path.join(__dirname, 'notebook-preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  // Notes are call content: kept out of screenshots and shares like the overlay.
  if (!process.env.HALYARD_NO_PROTECT && WIN_SUPPORTS_CONTENT_PROTECTION) notebookWindow.setContentProtection(true);
  notebookWindow.loadFile(path.join(__dirname, 'renderer', 'notebook.html'));
  notebookWindow.once('ready-to-show', () => {
    // Halyard runs without a Dock icon; while the notebook is open it is an
    // ordinary window and should be reachable with ⌘-Tab.
    if (isMac && app.dock) app.dock.show();
    notebookWindow.show();
    if (selectId) notebookWindow.webContents.send('notes:select', selectId);
  });
  // Closing asks the page to save first; it calls notes:hide when done.
  notebookWindow.on('close', (event) => {
    if (notebookQuitReady) return;
    event.preventDefault();
    notebookWindow.webContents.send('notes:close-request', { quit: false });
  });
  notebookWindow.on('closed', () => { notebookWindow = null; });
  notebookWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  notebookWindow.webContents.on('will-navigate', (event) => event.preventDefault());
}
function hideNotebookWindow() {
  notebookWindow?.hide();
  if (isMac && app.dock) app.dock.hide();
}
function noteForAi(input) {
  if (noteAiBusy) throw new Error('An AI request for your notes is already running.');
  const note = notebook.get(input?.id);
  if (notetaker.owns(note.id)) throw new Error('Finish the live session before generating.');
  if (note.revision !== input.revision) throw new Error('Save the latest changes first.');
  return note;
}
for (const [channel, handler, options] of [
  ['notes:list', (query) => notebook.list(query)],
  ['notes:get', (id) => notebook.get(id)],
  ['notes:save', (input) => {
    if (input?.id && notetaker.owns(input.id)) throw new Error('Finish the live session before editing its notes.');
    // The session controller owns the lifecycle, never the page.
    const saved = notebook.save({ ...input, sessionState: 'ready' });
    // The person's own notes join the live call in the workspace, as their version, when a call is being synced.
    try { if (ankerLive?.isActive()) void ankerLive.putNotes(saved); } catch { /* sync problems are reported as state */ }
    return saved;
  }],
  ['notes:catalog', () => practiceCatalog()],
  ['notes:modes', () => currentMode(store.getSettings())],
  ['notes:session-status', () => notetaker.status()],
  ['notes:session-toggle', async (enabled) => {
    // Loopback audio lives in the overlay; ask it to (re)connect. From the
    // overlay's own menu this is a no-op, it already started it on the click.
    if (enabled === true) send('notes:audio-request', {});
    return notetaker.setEnabled(enabled === true);
  }],
  ['notes:session-finish', () => notetaker.finish()],
  ['notes:open', (selectId) => { openNotebookWindow(typeof selectId === 'string' ? selectId : null); return true; }],
  ['notes:hide', (quitting) => {
    if (quitting === true) { notebookQuitReady = true; notebookWindow?.destroy(); app.quit(); return true; }
    hideNotebookWindow();
    return true;
  }, { overlay: false }],
  // Save the current call's transcript as a note without stopping listening.
  // Reads the capture buffer, which holds the whole call rather than the last
  // 200 turns the copilot keeps in memory.
  ['notes:from-live', () => {
    ankerCapture.flush();
    const snap = ankerCapture.snapshot();
    if (snap.recoveryError) throw new Error(snap.recoveryError);
    const text = [...snap.segments.map((p) => p.text), snap.text].join('');
    if (!text.trim()) throw new Error('Nothing has been transcribed yet. Listen to a call first.');
    const mode = currentMode(store.getSettings());
    const note = notebook.save({ title: `${mode.id === 'general' ? 'Call' : mode.label} · ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`, transcript: text, workflow: 'meeting', mode: mode.id, modeLabel: mode.label });
    return { id: note.id, title: note.title, characters: text.length };
  }],
  ['notes:generate', async (input) => {
    const note = noteForAi(input);
    noteAiBusy = true;
    try {
      const settings = store.getSettings();
      // Long calls are drafted in parts; the page shows which one.
      const onProgress = (part, parts) => { if (notebookWindow && !notebookWindow.isDestroyed()) notebookWindow.webContents.send('notes:progress', { part, parts }); };
      return await generateNotes(createLLM(settings), note.transcript, notesContextFor(settings, note.mode), { onProgress });
    } finally { noteAiBusy = false; }
  }, { overlay: false }],
  ['notes:email', async (input) => {
    const note = noteForAi(input);
    noteAiBusy = true;
    try { return await generateEmail(createLLM(store.getSettings()), note, emailContextFor(note.mode)); }
    finally { noteAiBusy = false; }
  }, { overlay: false }],
  // Copy goes through main: the page's own clipboard access depends on focus.
  ['notes:copy', (input) => {
    const note = notebook.get(input?.id);
    if (note.revision !== input.revision) throw new Error('Save the latest changes before copying.');
    const text = input.what === 'email' ? note.email : exportMarkdown(note);
    if (!text || !text.trim()) throw new Error('There is nothing to copy yet.');
    clipboard.writeText(text);
    return { copied: true };
  }, { overlay: false }],
  ['notes:practice', async (input) => {
    const note = noteForAi(input);
    if (note.workflow !== 'technical-practice') throw new Error('Choose the practice workflow first.');
    noteAiBusy = true;
    try { return await generatePractice(createLLM(store.getSettings()), { id: note.practiceId, attempt: note.practiceAttempt, mode: input.mode }); }
    finally { noteAiBusy = false; }
  }, { overlay: false }],
  ['notes:open-source', (id) => shell.openExternal(getPractice(id).url), { overlay: false }],
  ['notes:delete', async (input) => {
    const note = notebook.get(input?.id);
    if (notetaker.owns(note.id)) throw new Error('Finish the live session before deleting it.');
    const result = await dialog.showMessageBox(notebookWindow || win, { type: 'question', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0, message: `Delete “${note.title}”?`, detail: 'This removes the note from this computer. Captures and anything already sent to Anker are unchanged.' });
    return result.response === 1 ? notebook.remove(note.id, input.revision) : { removed: false };
  }, { overlay: false }],
  ['notes:export', async (input) => {
    const note = notebook.get(input?.id);
    if (notetaker.owns(note.id)) throw new Error('Finish the live session before exporting.');
    if (note.revision !== input.revision) throw new Error('Save the latest changes before exporting.');
    if (!['md', 'txt', 'pdf'].includes(input.format)) throw new Error('Choose Markdown, text or PDF.');
    const result = await dialog.showSaveDialog(notebookWindow || win, { defaultPath: `${note.title.replace(/[^\w ·-]/g, '').slice(0, 80) || 'notes'}.${input.format}`, filters: [{ name: 'Notes', extensions: [input.format] }] });
    if (result.canceled || !result.filePath) return { cancelled: true };
    let data = exportMarkdown(note);
    if (input.format === 'pdf') {
      const printWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, javascript: false } });
      try {
        await printWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(exportHtml(note)));
        data = await printWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      } finally { printWindow.destroy(); }
    }
    fs.writeFileSync(result.filePath, data, { mode: 0o600 });
    return { exported: true };
  }, { overlay: false }],
]) ipcMain.handle(channel, (event, input) => { requireNotesSender(event, options); return handler(input); });
ipcMain.on('ask', (_e, payload) => runFeature(payload.mode, payload.text, { useScreen: payload.useScreen }));
// Audio-path counters. The renderer cannot be instrumented from outside —
// window.halyard is a frozen contextBridge object — so the only honest place to
// measure what actually arrives is here, at the receiving end.
const blankChannel = () => ({
  frames: 0, bytes: 0, rmsSum: 0, rmsFrames: 0, peak: 0, silentFrames: 0,
  utterances: 0, utteranceMs: 0,
});
const audioMeter = { you: blankChannel(), them: blankChannel(), startedAt: 0 };

/** A frame whose RMS is below this carries no signal a VAD could use. Digital
 *  silence is 0; a live but quiet room still reads in the tens. */
const SILENT_RMS = 3;

function meterAudio(channel, arrayBuffer) {
  if (!audioMeter.startedAt) audioMeter.startedAt = Date.now();
  const m = audioMeter[channel];
  m.frames += 1;
  m.bytes += (arrayBuffer && arrayBuffer.byteLength) || 0;
  // Frames arriving is not the same as audio arriving, and the difference is
  // invisible in a frame count. macOS loopback fails this exact way: the track
  // is live, frames flow at the right rate and size, and every sample is zero.
  // Counting frames alone would report that as a working channel.
  if (arrayBuffer && arrayBuffer.byteLength) {
    try {
      const level = rms16(Buffer.from(arrayBuffer));
      m.rmsSum += level;
      m.rmsFrames += 1;
      if (level > m.peak) m.peak = level;
      if (level < SILENT_RMS) m.silentFrames += 1;
      return level;
    } catch { /* a malformed frame must not take the capture down */ }
  }
  return null;
}

// A meeting-audio stream that is connected, at the right frame rate, and
// carries nothing but digital zeros. Measured 2026-09-23: 300 s, 1,173 frames,
// peak RMS 0 — the other side never reached Halyard, and nothing said so. The
// user is told once per stream, after ~20 s with not one audible frame.
//
// Two more shapes, measured the same week: a stream with audio in 3 of its
// first 304 frames (not "all zero", so the first check never fired), and a
// stream that simply stopped delivering frames after ~90 s without ending.
// So: warn when under 5% of the first ~20 s is audible, and warn when no
// frame has arrived for 10 s while capturing.
// The logic lives in src/stream-watch.js (unit-tested); main only wires it.
const themWatch = createStreamWatch({
  silentRms: SILENT_RMS,
  onWarn: (kind, seconds, detail) => {
    if (!state.capturing || state.paused) return;
    console.log(`[halyard] meeting audio ${kind}: ${detail}`);
    send('sysaudio:silent', { seconds, kind });
  },
});
let themStallTimer = null;
function resetThemStream() {
  themWatch.reset();
  clearInterval(themStallTimer); themStallTimer = null;
}
function watchThemSilence(level) {
  themWatch.feed(level);
  if (!themStallTimer) themStallTimer = setInterval(() => { if (state.capturing && !state.paused) themWatch.check(); }, 2000);
}
/**
 * A segment Silero released, counted apart from capture frames.
 *
 * These used to go through meterAudio() under the same channel, which mixed
 * two different things into one counter: a 54-second capture reported 182
 * "frames" on `you` averaging 15.5 KB against an expected 8 KB, because some of
 * them were utterances. It did accidentally reveal that `them` released none —
 * its byte count was an exact multiple of the frame size — but that is a
 * deduction no one should have to make from a counter that is supposed to
 * answer the question directly.
 */
function meterUtterance(channel, byteLength) {
  const m = audioMeter[channel];
  if (!m) return;
  m.utterances += 1;
  m.utteranceMs += Math.round(byteLength / 32); // 16 kHz mono Int16: 32 bytes per ms
}
/** Zeroed when capture starts, or the rate is averaged over the idle minutes
 *  between sessions and reads as a regression that is not there — it showed
 *  2.98 frames/sec against an expected 3.91 while the audio path was fine. */
function resetAudioMeter() {
  audioMeter.you = blankChannel();
  audioMeter.them = blankChannel();
  audioMeter.startedAt = 0;
}
function audioMeterReport() {
  const seconds = audioMeter.startedAt ? (Date.now() - audioMeter.startedAt) / 1000 : 0;
  const per = (n) => (seconds ? Number((n / seconds).toFixed(2)) : 0);
  const describe = (m) => ({
    frames: m.frames,
    bytes: m.bytes,
    framesPerSec: per(m.frames),
    meanRms: m.rmsFrames ? Number((m.rmsSum / m.rmsFrames).toFixed(1)) : 0,
    peakRms: Number(m.peak.toFixed(1)),
    // The one number that separates "nothing was captured" from "nothing was
    // said": all frames silent means the stream is connected and empty.
    silentFrames: m.silentFrames,
    utterances: m.utterances,
    meanUtteranceMs: m.utterances ? Math.round(m.utteranceMs / m.utterances) : 0,
  });
  return {
    seconds: Number(seconds.toFixed(1)),
    you: describe(audioMeter.you),
    them: describe(audioMeter.them),
    // 16 kHz mono Int16 in 4096-sample frames: 3.91 frames/sec, 8192 bytes each.
    expected: { framesPerSec: 3.91, frameBytes: 8192, silentRms: SILENT_RMS }
  };
}

// Which channels Silero is deciding boundaries for.
//
// This was a single boolean set by the first utterance to arrive, and both
// halves of that were wrong.
//
// Per process rather than per channel: `system:pcm` had no gate at all, so
// once Silero attached to `them` its audio went to the transcriber twice —
// once as a model-segmented utterance and once re-segmented by the energy
// path. The duplication is visible in a real capture, where a Them block ends
// with the sentence the next block opens with.
//
// Set on the first utterance rather than on attachment: when speech never
// pauses, Silero raises no boundary, so the flag never set and the energy VAD
// ran the whole call. Measured: 133 seconds of continuous audio on `you`,
// silentFrames 0, zero Silero utterances, five transcriptions — all from the
// fallback, with nothing to say the better VAD had stood by unused.
//
// Attachment is the honest signal: the renderer says when a model is running
// on a channel, and only that channel stops using the energy path. Cleared per
// capture so a session that loses the model does not stay degraded for the
// rest of the process.
const sileroChannels = new Set();

/** True when the model owns this channel's boundaries and the energy path must
 *  not also segment it. Streaming providers are exempt: they want continuous
 *  audio rather than segments. */
function sileroOwns(channel) {
  return sileroChannels.has(channel) && !streamingMode;
}

ipcMain.on('vad:attached', (_e, payload) => {
  const channel = payload?.channel === 'them' ? 'them' : 'you';
  if (sileroChannels.has(channel)) return;
  sileroChannels.add(channel);
  handOverToSilero(channel);
  if (channel === 'them') resetThemStream(); // a (re)connected meeting-audio stream
  console.log(`[halyard] Silero VAD is driving segmentation on "${channel}"; energy VAD stood down`);
});

/**
 * Close out whatever the energy path was holding when the model took over.
 *
 * The model loads asynchronously, so speech that starts before it is ready is
 * collected by local Whisper's energy segmenter. Once Silero attaches that
 * segmenter receives nothing more, and the energy VAD rarely closes an
 * utterance on its own, so the partial utterance sat there until capture
 * stopped — and was transcribed then, as a late block that duplicated turns
 * the transcript already had. Releasing it now sends only the audio from
 * before the handover, while it is still current.
 */
function handOverToSilero(channel) {
  try { localWhisperTranscriber?.flushChannel?.(channel); } catch { /* never block the handover */ }
  vad[channel].reset();
  ringBuffers[channel].clear();
}

ipcMain.on('vad:detached', (_e, payload) => {
  const channel = payload?.channel === 'them' ? 'them' : 'you';
  if (sileroChannels.delete(channel)) {
    console.log(`[halyard] Silero VAD released "${channel}"; energy VAD is segmenting again`);
  }
});

ipcMain.on('vad:speech', (_e, payload) => {
  if (!state.capturing) return;
  const channel = payload?.channel === 'them' ? 'them' : 'you';
  if (channel === 'them') noteRemoteActivity();
  send('vad:state', { channel, speaking: payload?.speaking === true });
});

// A complete utterance, already segmented by the model. It goes straight to
// transcription: there is no energy threshold left to fragment it, and no
// segmenter to hold it until a silence that may never register.
ipcMain.on('vad:utterance', async (_e, payload) => {
  if (!state.capturing || state.paused || !payload?.pcm) return;
  const channel = payload.channel === 'them' ? 'them' : 'you';
  const pcm = Buffer.from(payload.pcm);
  if (pcm.length < 3200) return; // under ~100 ms is not a turn
  // Belt and braces: an utterance can only come from an attached model, so if
  // the attach signal was somehow missed this channel still stops being
  // double-segmented.
  if (!sileroChannels.has(channel)) {
    sileroChannels.add(channel);
    handOverToSilero(channel);
    console.log(`[halyard] Silero VAD is driving segmentation on "${channel}" (inferred from an utterance)`);
  }
  meterUtterance(channel, pcm.length);
  if (channel === 'them') noteRemoteActivity();
  try {
    if (localWhisperTranscriber) {
      localWhisperTranscriber.pushUtterance
        ? localWhisperTranscriber.pushUtterance(channel, pcm)
        : localWhisperTranscriber.push(channel, pcm);
      return;
    }
    if (streamingMode && streamingSTT[channel]) { streamingSTT[channel].sendAudio(payload.pcm); return; }
    const settings = store.getSettings();
    const stt = createSTT(settings);
    if (!stt.available) {
      if (!sttDisabled) { sttDisabled = true; send('status', { message: stt.unavailableReason }); }
      return;
    }
    const result = await stt.transcribe(pcm);
    if (result.error) { handleSttError(result.error, settings); return; }
    if (result.text && result.text.trim()) publishTranscript(channel, result.text);
  } catch (error) {
    console.log('[halyard] utterance transcription failed', error && error.message);
  }
});

ipcMain.on('mic:pcm', (_e, arrayBuffer) => {
  if (!state.capturing || state.paused) return;
  meterAudio('you', arrayBuffer);
  // Once Silero is driving, the raw stream is only needed by the streaming
  // providers, which want continuous audio rather than segments.
  if (sileroOwns('you')) return;
  routeAudio('you', arrayBuffer);
});
ipcMain.on('system:pcm', (_e, arrayBuffer) => {
  if (!state.capturing || state.paused) return;
  watchThemSilence(meterAudio('them', arrayBuffer));
  // Same gate as the microphone. Without it this channel was segmented twice.
  if (sileroOwns('them')) return;
  routeAudio('them', arrayBuffer);
});
ipcMain.on('mouse:ignore', (_e, v) => { if (win) win.setIgnoreMouseEvents(!!v, { forward: true }); });
ipcMain.on('open-pane', (_e, url) => { shell.openExternal(url).catch(() => {}); });
ipcMain.on('app:quit', () => app.quit());
ipcMain.on('log', (_e, msg) => console.log('[renderer]', msg));
// -------- resume / job-description file import --------
// The dialog runs in MAIN and is filtered to pdf/docx; the renderer never supplies a path.
// The parsed text is RETURNED to the renderer, which drops it into the existing
// #resume-text / #job-description textareas so settings keep a single source of truth.
async function pickAndParseDocument() {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Resume / Job description', extensions: ['pdf', 'docx'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  const text = await parseDocumentFile(filePath);
  return { fileName: path.basename(filePath), text };
}
ipcMain.handle('profile:pickDocument', async () => {
  try {
    const picked = await pickAndParseDocument();
    if (!picked) return { canceled: true };
    return { canceled: false, fileName: picked.fileName, text: picked.text };
  } catch (e) {
    return { canceled: false, error: (e && e.message) || String(e) };
  }
});
ipcMain.handle('applink:state', () => appLinkConsentState());
ipcMain.handle('applink:revoke', (_e, callerId) => revokeAppLinkCaller(callerId));

// -------- permissions IPC --------
ipcMain.handle('permissions:check', () => getPermissionStatus());
ipcMain.handle('permissions:request', () => requestPermissions());
ipcMain.on('permissions:continue', async () => {
  const status = await getPermissionStatus();
  if (status.mic === 'granted' && status.screen === 'granted') {
    if (permWin) { permWin.close(); permWin = null; }
    launchApp();
  }
});

// -------- shortcuts --------
function registerShortcuts() {
  shortcutState.assist = globalShortcut.register('CommandOrControl+Return', () => runFeature('assist', ''));
  shortcutState.say = globalShortcut.register('CommandOrControl+Shift+Return', () => runFeature('say', ''));
  // ⌘⇧H, not ⌘H: a global ⌘H took macOS's own "Hide app" away from every
  // application for as long as Halyard ran (changed 2026-09-24).
  shortcutState.leetcode = globalShortcut.register('CommandOrControl+Shift+H', () => runFeature('leetcode', ''));
  shortcutState.hide = globalShortcut.register('CommandOrControl+Shift+/', () => send('hide:toggle', {}));
  shortcutState.quit = globalShortcut.register('CommandOrControl+Shift+X', () => app.quit());
  for (const [name, wasRegistered] of Object.entries(shortcutState)) {
    if (!wasRegistered) {
      recordEvent({ level: 'warn', event: 'shortcut_unavailable', msg: 'another application holds the ' + name + ' shortcut', frame: 'registerShortcuts', context: { shortcut: name } });
    }
  }
}

// -------- permissions --------
// systemPreferences.getMediaAccessStatus('screen') is unreliable: it can return
// 'not-determined' or 'denied' even after the user has granted Screen Recording,
// especially in dev mode (unsigned / no proper app bundle).  As a fallback we
// actually attempt a capture and inspect the thumbnail — if it contains any
// non-zero pixel data, macOS is giving us real screen content, i.e. granted.
async function verifyScreenAccess() {
  const sysStatus = systemPreferences.getMediaAccessStatus('screen');
  if (sysStatus === 'granted') return 'granted';

  // Fallback: try an actual capture and check the thumbnail for real pixels.
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 16, height: 16 },
    });
    if (sources.length > 0) {
      const bmp = sources[0].thumbnail.toBitmap();
      // toBitmap() returns raw RGBA bytes; any non-zero byte means real content
      if (bmp && bmp.some(byte => byte !== 0)) return 'granted';
    }
  } catch (_) {}

  return sysStatus;  // return the original system status if fallback didn't help
}

async function getPermissionStatus() {
  if (process.platform !== 'darwin') return { mic: 'granted', screen: 'granted' };
  return {
    mic: systemPreferences.getMediaAccessStatus('microphone'),
    screen: await verifyScreenAccess(),
  };
}

async function requestPermissions() {
  if (process.platform !== 'darwin') return true;

  // Trigger the macOS microphone permission dialog (first-use only)
  const micStatus = systemPreferences.getMediaAccessStatus('microphone');
  if (micStatus !== 'granted') {
    await systemPreferences.askForMediaAccess('microphone');
  }

  // Trigger the macOS screen-recording permission dialog (first-use only).
  // There is no askForMediaAccess('screen'), but attempting to enumerate
  // sources via desktopCapturer will cause macOS to prompt the user.
  const screenStatus = await verifyScreenAccess();
  if (screenStatus !== 'granted') {
    try { await desktopCapturer.getSources({ types: ['screen'] }); } catch (_) {}
  }

  const status = await getPermissionStatus();
  return status.mic === 'granted' && status.screen === 'granted';
}

function createPermissionsWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 500, H = 540;
  permWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(workArea.x + (workArea.width - W) / 2),
    y: Math.round(workArea.y + (workArea.height - H) / 2),
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    skipTaskbar: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    }
  });
  permWin.loadFile(path.join(__dirname, 'renderer', 'permissions.html'));
  permWin.webContents.on('did-finish-load', () => permWin.show());
}

// -------- launch (called after permissions are confirmed) --------
function launchApp() {
  notebook = createNotebook({ file: path.join(app.getPath('userData'), 'notebook.enc'), safeStorage });
  notetaker = createNotetakerSession({ notebook, capture: captureOwners, publish: publishNoteSession, mode: () => currentMode(store.getSettings()) });
  ankerSync = createAnkerSync({ file: path.join(app.getPath('userData'), 'anker-sync.enc'), safeStorage });
  ankerLive = createAnkerLive({
    connection: () => ankerSync.connectionInfo(), flags: () => ankerSync.flags(), getMode: () => (currentMode(store.getSettings()) || {}).id || 'general',
    onState: (live) => send('anker:live-state', live),
  });
  setAnkerProvider(ankerLive.provider);
  ankerCapture = createCaptureBuffer({ file: path.join(app.getPath('userData'), 'capture.enc'), safeStorage, maxChars: MAX_TRANSCRIPT });
  if (isMac && app.dock) app.dock.hide();

  whisperModelManager = new WhisperModelManager({ userDataPath: app.getPath('userData') });

  const allowMedia = (permission) => permission === 'media' || permission === 'microphone' || permission === 'audioCapture' || permission === 'display-capture' || permission === 'screen';
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowMedia(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowMedia(permission));

  // System-audio loopback for getDisplayMedia: hand back a screen source with 'loopback'
  // audio so the renderer can capture what's playing (Zoom/Meet) using Halyard's own grant.
  // The app supplies the source itself rather than using the macOS system
  // picker. Both were measured on this machine:
  //
  //   useSystemPicker: false  ->  audio track present, every sample zero
  //   useSystemPicker: true   ->  no audio track at all ("no loopback track")
  //
  // The system picker is therefore not the missing piece it looked like, and
  // it costs the user a dialog on every capture. The silence has a different
  // cause — Chromium's CoreAudio Tap default on macOS 14.2+ — and is disabled
  // by a command-line switch at the top of this file.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      if (!sources.length) { console.log('[halyard] screen share: no screen source available'); return callback(); }
      const request = { video: sources[0] };
      // Logged so a silent meeting-audio channel can be told apart from a
      // permission problem: the source, and what macOS says about access now.
      console.log(`[halyard] screen share: "${sources[0].name}" (${sources.length} screen(s)), audio ${isMac ? 'loopback' : isWindows ? 'on' : 'off'}; screen access ${isMac ? systemPreferences.getMediaAccessStatus('screen') : 'n/a'}`);
      // One branch per platform, because 'loopback' is not a portable value.
      // Linux used to fall into the macOS branch and receive it: Chromium has
      // no loopback implementation there, so the request was meaningless and
      // the user was then told their macOS was too old.
      if (isWindows) request.audio = true;          // WASAPI loopback
      else if (isMac) request.audio = 'loopback';   // ScreenCaptureKit
      // Linux: no audio requested. Asking for something Chromium cannot
      // provide gains nothing and obscures why the track never appears.
      callback(request);
    }).catch(() => callback());
  }, { useSystemPicker: false });

  // Started before the shortcuts so their registration failures are recorded.
  startAppLink({
    snapshot: () => ({
      state,
      transcript,
      settings: store.getSettings(),
      sttDisabled,
      shortcuts: { ...shortcutState },
      windowAlive: !!(win && !win.isDestroyed()),
    }),
    setCapturing,
    // Looked up rather than captured: the window is recreated on 'activate',
    // so a reference taken at startup goes stale.
    getWindow: () => win,
  });

  createWindow();
  registerShortcuts();
}

// -------- lifecycle --------
app.whenReady().then(async () => {
  // setName now runs at the top of this file, before userData is resolved.
  if (isWindows) {
    process.title = 'Halyard';
  }

  if (isMac) {
    const allGranted = await requestPermissions();
    const status = await getPermissionStatus();
    console.log(`[halyard] permissions at launch: microphone ${status.mic}, screen ${status.screen} (system says ${systemPreferences.getMediaAccessStatus('screen')})`);
    if (!allGranted) {
      // Show the permissions gate — the dock stays visible so the user can find the app
      createPermissionsWindow();
      app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createPermissionsWindow(); });
      return;
    }
  }

  launchApp();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// An open notebook saves before the app quits. The page answers with
// notes:hide(true); if it cannot within a few seconds, quit anyway rather than
// leave Halyard unquittable.
app.on('before-quit', (event) => {
  if (notebookQuitReady || !notebookWindow || notebookWindow.isDestroyed() || !notebookWindow.isVisible()) return;
  event.preventDefault();
  notebookWindow.webContents.send('notes:close-request', { quit: true });
  setTimeout(() => { if (!notebookQuitReady) { notebookQuitReady = true; notebookWindow?.destroy(); app.quit(); } }, 4000);
});

app.on('will-quit', () => {
  // Write the tail of an in-progress capture before we go. Throttled writes
  // mean the last couple of seconds may not be on disk yet, and quitting is
  // exactly when that matters.
  try { ankerCapture?.flush(); } catch { /* never block the quit */ }
  globalShortcut.unregisterAll();
  // Best effort, deliberately not blocking the quit: the library also removes
  // the instance file from a `process.on('exit')` handler, and a file left
  // behind is harmless anyway because readers check whether the PID is alive.
  // Delaying shutdown to tidy a directory would be the wrong trade.
  stopAppLink();
  if (whisperModelManager?.activeDownload) {
    whisperModelManager.cancelDownload(whisperModelManager.activeDownload.modelId);
  }
  if (localWhisperTranscriber) localWhisperTranscriber.forceStop().catch(() => {});
});
// One handler, not two: an unconditional app.quit() registered alongside this
// one fired first and made the permissions-window guard below dead code.
app.on('window-all-closed', (e) => {
  // Don't quit while the permissions window is open — the user may be in System Settings
  if (permWin) { e.preventDefault(); return; }
  app.quit();
});
