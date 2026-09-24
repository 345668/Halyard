// A stand-in for preload.js in the UI tests: the same `window.halyard` API,
// backed by an in-memory settings object, and recording every call so a test
// can assert what a click asked the main process to do.
//
// Everything is on `window.__ui` so tests read one place.

const settings = {
  provider: 'qwen', sttProvider: 'local', smart: false, onboarded: true,
  localWhisper: { modelId: 'base.en', language: 'auto', threads: 0 },
  apiKeys: { qwen: 'x' }, models: { qwen: { fast: 'qwen-flash', smart: 'qwen-plus' } },
  archivedFeatures: { interviewPrep: true }, skills: {}, autoAnswer: true, glassDensity: 50, useScreen: true,
  modeContext: {},
};
const MODES = JSON.parse(process.env.HALYARD_UI_MODES || '[]');

const ui = window.__ui = { calls: [], handlers: {}, settings };
const record = (name, args) => { ui.calls.push({ name, args }); };
const clone = (o) => JSON.parse(JSON.stringify(o));

const api = {
  settingsGet: async () => clone(settings),
  settingsSet: async (patch) => { record('settingsSet', patch); deepAssign(settings, patch); return clone(settings); },
  platformInfo: async () => ({ platform: 'darwin', winBuild: 0 }),
  captureState: async () => ({ active: false }),
  captureToggle: async () => { record('captureToggle'); return true; },
  capturePause: async (v) => { record('capturePause', v); return { active: true, paused: v }; },
  skillsList: async () => ({ skills: MODES, errors: [] }),
  skillsOpenFolder: async () => record('skillsOpenFolder'),
  ask: (p) => record('ask', p),
  clearTranscript: async () => ({ ok: true }),
  quit: () => record('quit'),
  notesOpen: async (id) => { record('notesOpen', id ?? null); return true; },
  notesSessionStatus: async () => ({ active: false, noteId: null, phase: 'idle', characters: 0 }),
  notesSessionToggle: async (on) => { record('notesSessionToggle', on); return on ? { active: true, noteId: 'n1', phase: 'recording', characters: 0 } : { active: false, noteId: 'n1', phase: 'paused', characters: 0 }; },
  notesFromLive: async () => { record('notesFromLive'); return { id: 'saved-1', title: 'Sales call · Sep 25', characters: 120 }; },
  openPane: (u) => record('openPane', u),
  on: (ch, fn) => { ui.handlers[ch] = fn; },
  log: () => {},
  platform: 'darwin',
};
function deepAssign(target, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') deepAssign(target[k], v);
    else target[k] = v;
  }
}
// Anything the tests do not care about resolves quietly, so a new preload
// method never breaks the harness.
window.halyard = new Proxy(api, { get: (t, k) => (k in t ? t[k] : () => Promise.resolve({})) });

// getDisplayMedia needs a user gesture and a picker in the real app; here it
// returns a silent audio stream so Listen can complete.
window.addEventListener('DOMContentLoaded', () => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    record('getDisplayMedia');
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    ctx.createOscillator().connect(dest);
    return dest.stream;
  };
  navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
});
