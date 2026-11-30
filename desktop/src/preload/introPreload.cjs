// The launch overlay page's only bridge (SPEC 10): window.mxIntroHost with
// send(name, detail) and onCommand(callback). Sandboxed preload, so
// CommonJS that may require only electron. The shell checks every message
// itself (src/core/introMessages.js); this file only carries them.
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'gev-desktop:intro-event';
const COMMAND_CHANNEL = 'gev-desktop:intro-command';
const MAX_KEPT = 256;

let callback = null;
let flushing = false;
const kept = [];

const deliver = (command) => {
  try {
    callback(command);
  } catch {
    // a broken page handler must not stop the next command
  }
};

const flush = () => {
  flushing = false;
  while (kept.length > 0 && callback) deliver(kept.shift());
};

// Commands that come before the page has a callback are kept and delivered
// in order once it has one.
ipcRenderer.on(COMMAND_CHANNEL, (_event, command) => {
  if (
    !command ||
    typeof command !== 'object' ||
    typeof command.type !== 'string'
  )
    return;
  if (callback && !flushing && kept.length === 0) deliver(command);
  else if (kept.length < MAX_KEPT) kept.push(command);
});

contextBridge.exposeInMainWorld('mxIntroHost', {
  send(name, detail) {
    if (typeof name !== 'string') return;
    let data = null;
    if (detail !== undefined && detail !== null) {
      try {
        data = JSON.parse(JSON.stringify(detail));
      } catch {
        data = null;
      }
    }
    try {
      ipcRenderer.send(EVENT_CHANNEL, name, data);
    } catch {
      // the shell is gone
    }
  },
  onCommand(fn) {
    if (typeof fn !== 'function') return;
    callback = fn;
    if (kept.length > 0 && !flushing) {
      // After the page's current script has finished.
      flushing = true;
      setTimeout(flush, 0);
    }
  },
});
