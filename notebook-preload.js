// The notebook window's bridge. Least privilege: this window cannot capture
// the screen, drive the overlay, read provider keys, change settings or upload
// to Anker. Every channel is also checked against the sender in main.js.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = ['notes:session-state', 'notes:close-request', 'notes:select', 'capture:owners', 'notes:progress'];

contextBridge.exposeInMainWorld('halyard', {
  platform: process.platform,
  notesList: (query) => ipcRenderer.invoke('notes:list', query),
  notesGet: (id) => ipcRenderer.invoke('notes:get', id),
  notesSave: (input) => ipcRenderer.invoke('notes:save', input),
  notesFromLive: () => ipcRenderer.invoke('notes:from-live'),
  notesGenerate: (input) => ipcRenderer.invoke('notes:generate', input),
  notesEmail: (input) => ipcRenderer.invoke('notes:email', input),
  notesCopy: (input) => ipcRenderer.invoke('notes:copy', input),
  notesDelete: (input) => ipcRenderer.invoke('notes:delete', input),
  notesExport: (input) => ipcRenderer.invoke('notes:export', input),
  notesHide: (quitting) => ipcRenderer.invoke('notes:hide', quitting === true),
  notesMode: () => ipcRenderer.invoke('notes:modes'),
  notesCatalog: () => ipcRenderer.invoke('notes:catalog'),
  notesPractice: (input) => ipcRenderer.invoke('notes:practice', input),
  notesOpenSource: (id) => ipcRenderer.invoke('notes:open-source', id),
  notesSessionStatus: () => ipcRenderer.invoke('notes:session-status'),
  notesSessionToggle: (enabled) => ipcRenderer.invoke('notes:session-toggle', enabled === true),
  notesSessionFinish: () => ipcRenderer.invoke('notes:session-finish'),
  on: (channel, callback) => {
    if (!EVENTS.includes(channel)) return;
    ipcRenderer.on(channel, (_e, value) => callback(value));
  },
});
