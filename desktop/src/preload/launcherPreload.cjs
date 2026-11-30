// The launcher page's only bridge (T12): window.gevLauncher with
// onState(cb) and action(name). Sandboxed preload, so CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

let latest = null;
const listeners = [];

ipcRenderer.on('gev-desktop:launcher-state', (_event, state) => {
  latest = state;
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // a broken listener must not stop the others
    }
  }
});

contextBridge.exposeInMainWorld('gevLauncher', {
  onState(callback) {
    if (typeof callback !== 'function') return;
    listeners.push(callback);
    if (latest) callback(latest);
    else ipcRenderer.send('gev-desktop:launcher-hello');
  },
  action(name) {
    if (typeof name === 'string')
      ipcRenderer.send('gev-desktop:launcher-action', name);
  },
});
