const { contextBridge, ipcRenderer } = require('electron');
const platform = process.platform;

contextBridge.exposeInMainWorld('cue', {
  platform,
  notesOpen: () => ipcRenderer.invoke('notes:open'),
  notesSessionStatus: () => ipcRenderer.invoke('notes:session-status'),
  notesSessionToggle: enabled => ipcRenderer.invoke('notes:session-toggle', enabled),
  notesList: query => ipcRenderer.invoke('notes:list', query),
  notesGet: id => ipcRenderer.invoke('notes:get', id),
  notesSave: input => ipcRenderer.invoke('notes:save', input),
  notesCapture: () => ipcRenderer.invoke('notes:capture'),
  notesGenerate: input => ipcRenderer.invoke('notes:generate', input),
  notesDelete: input => ipcRenderer.invoke('notes:delete', input),
  notesExport: input => ipcRenderer.invoke('notes:export', input),
  ankerStatus: () => ipcRenderer.invoke('anker:status'),
  ankerConnect: token => ipcRenderer.invoke('anker:connect', token),
  ankerDisconnect: () => ipcRenderer.invoke('anker:disconnect'),
  ankerPreview: () => ipcRenderer.invoke('anker:preview'),
  ankerQueue: input => ipcRenderer.invoke('anker:queue', input),
  ankerUpload: () => ipcRenderer.invoke('anker:upload'),
  ankerRemove: id => ipcRenderer.invoke('anker:remove', id),
  ankerLiveAssist: enabled => ipcRenderer.invoke('anker:live-assist', enabled),
  ankerAsk: question => ipcRenderer.invoke('anker:ask', question),
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  whisperModels: () => ipcRenderer.invoke('whisper:models'),
  whisperModelDownload: (modelId) => ipcRenderer.invoke('whisper:model-download', modelId),
  whisperModelCancel: (modelId) => ipcRenderer.invoke('whisper:model-cancel', modelId),
  whisperModelDelete: (modelId) => ipcRenderer.invoke('whisper:model-delete', modelId),
  whisperModelImport: (modelId) => ipcRenderer.invoke('whisper:model-import', modelId),
  platformInfo: () => ipcRenderer.invoke('platform:info'),
  ask: (payload) => ipcRenderer.send('ask', payload),
  captureToggle: () => ipcRenderer.invoke('capture:toggle').catch((err) => {
    console.error('[cue] captureToggle error', err);
    return false;
  }),
  captureState: () => ipcRenderer.invoke('capture:state'),
  micPcm: (arrayBuffer) => ipcRenderer.send('mic:pcm', arrayBuffer),
  systemPcm: (arrayBuffer) => ipcRenderer.send('system:pcm', arrayBuffer),
  setIgnoreMouse: (v) => ipcRenderer.send('mouse:ignore', v),
  clearTranscript: () => ipcRenderer.invoke('transcript:clear'),
  openPane: (url) => ipcRenderer.send('open-pane', url),
  appLinkState: () => ipcRenderer.invoke('applink:state'),
  appLinkRevoke: (callerId) => ipcRenderer.invoke('applink:revoke', callerId),
  appLinkConsentRespond: (id, allowed) => ipcRenderer.send('applink:consent-response', { id, allowed }),
  pickProfileDocument: () => ipcRenderer.invoke('profile:pickDocument'),
  quit: () => ipcRenderer.send('app:quit'),
  permissionsCheck: () => ipcRenderer.invoke('permissions:check'),
  permissionsRequest: () => ipcRenderer.invoke('permissions:request'),
  permissionsContinue: () => ipcRenderer.send('permissions:continue'),
  log: (msg) => ipcRenderer.send('log', msg),
  on: (channel, cb) => {
    const allowed = ['notes:session-state', 'capture:state', 'llm:start', 'llm:token', 'llm:done', 'llm:error', 'status', 'transcript', 'stt:interim', 'stt:final', 'stt:status', 'vad:state', 'applink:consent-request', 'hide:toggle', 'whisper:download-progress', 'whisper:models-changed'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => cb(data));
  }
});
