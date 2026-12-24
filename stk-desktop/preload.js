const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stkDesktop', {
  getOpenedFile: () => ipcRenderer.invoke('get-opened-file')
});
