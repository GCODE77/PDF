const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
  getInitialFile: () => ipcRenderer.invoke('initial-file'),
  openDefaultApps: () => ipcRenderer.invoke('open-default-apps'),
  installUpdate: url => ipcRenderer.invoke('install-update', url),
  cancelUpdate: () => ipcRenderer.invoke('cancel-update'),
  onUpdateProgress: cb => ipcRenderer.on('update-progress', (_e, p) => cb(p)),
  onDownloadDone: cb => ipcRenderer.on('download-done', (_e, d) => cb(d)),
  openPath: p => ipcRenderer.invoke('open-path', p),
  showInFolder: p => ipcRenderer.invoke('show-in-folder', p),
  openInNewWindow: (name, bytes, dirty, token, locked) => ipcRenderer.invoke('open-in-new-window', { name, bytes, dirty, token, locked }),
  cancelNewWindow: token => ipcRenderer.invoke('cancel-new-window', String(token || '')),
  listPrinters: () => ipcRenderer.invoke('list-printers'),
  printPages: job => ipcRenderer.invoke('print-pages', job),
  cancelPrint: () => ipcRenderer.invoke('cancel-print'),
  onOpenFile: cb => ipcRenderer.on('open-file', (_e, f) => cb(f)),
});
