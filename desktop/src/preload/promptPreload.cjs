// The text sheet's only bridge (T12): window.gevPrompt with onInit(cb),
// onError(cb), submit(text) and cancel(). Sandboxed preload, so CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

let init = null;
const initListeners = [];
const errorListeners = [];

const notify = (list, value) => {
  for (const listener of list) {
    try {
      listener(value);
    } catch {
      // a broken listener must not stop the others
    }
  }
};

ipcRenderer.on('gev-desktop:sheet-init', (_event, value) => {
  init = value;
  notify(initListeners, value);
});
ipcRenderer.on('gev-desktop:sheet-error', (_event, message) => {
  notify(errorListeners, String(message ?? ''));
});

contextBridge.exposeInMainWorld('gevPrompt', {
  onInit(callback) {
    if (typeof callback !== 'function') return;
    initListeners.push(callback);
    if (init) callback(init);
  },
  onError(callback) {
    if (typeof callback === 'function') errorListeners.push(callback);
  },
  submit(text) {
    ipcRenderer.send('gev-desktop:sheet-submit', String(text ?? ''));
  },
  cancel() {
    ipcRenderer.send('gev-desktop:sheet-cancel');
  },
});
