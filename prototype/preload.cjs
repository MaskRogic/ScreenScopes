const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('scopes', {
  command: (action, value) => ipcRenderer.invoke('command', action, value),
  onState: callback => ipcRenderer.on('state', (_event, state) => callback(state)),
  onFrame: callback => ipcRenderer.on('frame', (_event, frame) => callback(frame)),
  onReferenceSeed: callback => ipcRenderer.on('reference-seed', (_event, reference) => callback(reference)),
  onReferenceGroup: callback => ipcRenderer.on('reference-group', (_event, group) => callback(group)),
  onReferenceGroupReplaced: callback => ipcRenderer.on('reference-group-replaced', () => callback()),
  onReferenceSelection: callback => ipcRenderer.on('reference-selection', (_event, selection) => callback(selection)),
  onShortcut: callback => ipcRenderer.on('shortcut', (_event, action) => callback(action)),
  onOverlay: callback => ipcRenderer.on('overlay', (_event, state) => callback(state)),
  selection: (action, point) => ipcRenderer.send('selection', action, point),
  done: frame => ipcRenderer.send('frame-done', frame),
});
