// Least-privilege bridge: this window cannot capture screens, control Halyard,
// retrieve provider keys, change settings, or upload to a workspace.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cue', {
  notesList: query => ipcRenderer.invoke('notes:list', query),
  notesGet: id => ipcRenderer.invoke('notes:get', id),
  notesSave: input => ipcRenderer.invoke('notes:save', input),
  notesCapture: () => ipcRenderer.invoke('notes:capture'),
  notesGenerate: input => ipcRenderer.invoke('notes:generate', input),
  notesDelete: input => ipcRenderer.invoke('notes:delete', input),
  notesExport: input => ipcRenderer.invoke('notes:export', input),
  notesHide: quitting => ipcRenderer.invoke('notes:hide', quitting === true),
  notesCatalog: () => ipcRenderer.invoke('notes:catalog'),
  notesPractice: input => ipcRenderer.invoke('notes:practice', input),
  notesOpenSource: id => ipcRenderer.invoke('notes:open-source', id),
  notesSessionStatus: () => ipcRenderer.invoke('notes:session-status'),
  notesSessionToggle: enabled => ipcRenderer.invoke('notes:session-toggle', enabled),
  notesSessionFinish: () => ipcRenderer.invoke('notes:session-finish'),
  on: (channel, callback) => {
    if (!['notes:session-state', 'notes:close-request'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, value) => callback(value));
  }
});
