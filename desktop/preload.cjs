// Loaded only by the toolbar view.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('inkwell', {
  select: tab => ipcRenderer.send('select-tab', tab),
  onState: listener => {
    ipcRenderer.on('state', (_, state) => listener(state));
    ipcRenderer.send('toolbar-ready');
  },
});
