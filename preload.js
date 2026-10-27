const { contextBridge, ipcRenderer } = require('electron');
const platform = process.platform;

contextBridge.exposeInMainWorld('halyard', {
  platform,
  ankerStatus: () => ipcRenderer.invoke('anker:status'),
  ankerConnect: token => ipcRenderer.invoke('anker:connect', token),
  ankerDisconnect: () => ipcRenderer.invoke('anker:disconnect'),
  ankerPreview: () => ipcRenderer.invoke('anker:preview'),
  ankerQueue: input => ipcRenderer.invoke('anker:queue', input),
  ankerUpload: () => ipcRenderer.invoke('anker:upload'),
  ankerRemove: id => ipcRenderer.invoke('anker:remove', id),
  ankerLiveAssist: enabled => ipcRenderer.invoke('anker:live-assist', enabled),
  ankerAsk: question => ipcRenderer.invoke('anker:ask', question),
  ankerLiveSync: enabled => ipcRenderer.invoke('anker:live-sync', enabled),
  ankerLiveState: () => ipcRenderer.invoke('anker:live-state'),
  onAnkerLiveState: cb => ipcRenderer.on('anker:live-state', (_e, s) => cb(s)),
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  skillsList: () => ipcRenderer.invoke('skills:list'),
  skillsOpenFolder: () => ipcRenderer.invoke('skills:open-folder'),
  whisperModels: () => ipcRenderer.invoke('whisper:models'),
  whisperModelDownload: (modelId) => ipcRenderer.invoke('whisper:model-download', modelId),
  whisperModelCancel: (modelId) => ipcRenderer.invoke('whisper:model-cancel', modelId),
  whisperModelDelete: (modelId) => ipcRenderer.invoke('whisper:model-delete', modelId),
  whisperModelImport: (modelId) => ipcRenderer.invoke('whisper:model-import', modelId),
  platformInfo: () => ipcRenderer.invoke('platform:info'),
  ask: (payload) => ipcRenderer.send('ask', payload),
  captureToggle: () => ipcRenderer.invoke('capture:toggle').catch((err) => {
    console.error('[halyard] captureToggle error', err);
    return false;
  }),
  captureState: () => ipcRenderer.invoke('capture:state'),
  capturePause: (paused) => ipcRenderer.invoke('capture:pause', paused),
  micPcm: (arrayBuffer) => ipcRenderer.send('mic:pcm', arrayBuffer),
  systemPcm: (arrayBuffer) => ipcRenderer.send('system:pcm', arrayBuffer),
  // Silero decides utterance boundaries in the renderer; main receives whole
  // utterances rather than a stream it has to segment itself.
  vadUtterance: (payload) => ipcRenderer.send('vad:utterance', payload),
  vadSpeech: (payload) => ipcRenderer.send('vad:speech', payload),
  // Which channels the model owns. Main uses these to stand the energy VAD
  // down per channel, rather than inferring it from the first utterance — a
  // signal that never arrives when speech does not pause.
  vadAttached: (payload) => ipcRenderer.send('vad:attached', payload),
  vadDetached: (payload) => ipcRenderer.send('vad:detached', payload),
  setIgnoreMouse: (v) => ipcRenderer.send('mouse:ignore', v),
  clearTranscript: () => ipcRenderer.invoke('transcript:clear'),
  openPane: (url) => ipcRenderer.send('open-pane', url),
  appLinkState: () => ipcRenderer.invoke('applink:state'),
  appLinkRevoke: (callerId) => ipcRenderer.invoke('applink:revoke', callerId),
  appLinkConsentRespond: (id, allowed) => ipcRenderer.send('applink:consent-response', { id, allowed }),
  pickProfileDocument: () => ipcRenderer.invoke('profile:pickDocument'),
  // Notetaker (docs/notetaker-glass-2026-09-25.md): the overlay can open the
  // notebook, run a session and save the current call; editing happens in the
  // notebook window, which has its own narrower preload.
  notesOpen: (selectId) => ipcRenderer.invoke('notes:open', selectId),
  notesSessionStatus: () => ipcRenderer.invoke('notes:session-status'),
  notesSessionToggle: (enabled) => ipcRenderer.invoke('notes:session-toggle', enabled === true),
  notesFromLive: () => ipcRenderer.invoke('notes:from-live'),
  quit: () => ipcRenderer.send('app:quit'),
  permissionsCheck: () => ipcRenderer.invoke('permissions:check'),
  permissionsRequest: () => ipcRenderer.invoke('permissions:request'),
  permissionsContinue: () => ipcRenderer.send('permissions:continue'),
  log: (msg) => ipcRenderer.send('log', msg),
  on: (channel, cb) => {
    const allowed = ['capture:state', 'llm:start', 'llm:token', 'llm:done', 'llm:error', 'status', 'transcript', 'stt:interim', 'stt:final', 'stt:status', 'vad:state', 'applink:consent-request', 'hide:toggle', 'whisper:download-progress', 'whisper:models-changed', 'sysaudio:silent', 'capture:owners', 'notes:session-state', 'notes:audio-request'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => cb(data));
  }
});
