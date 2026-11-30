const { contextBridge, ipcRenderer } = require('electron');
const ask = (message, defaultValue) =>
  ipcRenderer.sendSync('gev-desktop:prompt', { message, defaultValue });
contextBridge.executeInMainWorld({
  func: (askImpl) => {
    window.prompt = (message, defaultValue) =>
      askImpl(String(message ?? ''), String(defaultValue ?? ''));
  },
  args: [ask],
});

// The launch overlay (SPEC 6 and 10). No global is added to the page: this
// part runs only in the preload's own world and talks through attributes on
// <html>.
// - data-mx-shell is written as soon as <html> exists, before any page
//   script runs: 'overlay', 'page' or 'off' from the window's
//   `--mx-shell=` argument (none: 'off').
// - Each new value of data-mx-boot, and data-mx-veil="up" (as the stage
//   'veil'), is sent to the shell on gev-desktop:boot with this document's
//   token.
// - gev-desktop:reveal 'cover', 'cover-dark' or 'go' sets data-mx-handoff;
//   'gone' sets data-mx-shell to 'gone'.
// - In the launch window ('overlay') a page that never writes data-mx-boot
//   (an older copy of the project, attached) is watched for its
//   #loading-screen getting the class hidden, every 500 ms for at most
//   180 s; that is sent once as the stage 'settled' marked 'probe', so the
//   overlay hands over to a page that does not speak the protocol.
// The rules match src/core/introMessages.js (test/introPreloads.test.js
// holds both to the same table).
const SHELL_FLAG = '--mx-shell=';
const SHELL_VALUES = ['overlay', 'page', 'off'];
const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_STAGES = 64;
const REVEALS = ['cover', 'cover-dark', 'go', 'gone'];
const PROBE_EVERY_MS = 500;
const PROBE_LIMIT_MS = 180_000;

const shellValue = (() => {
  let value = 'off';
  const argv = Array.isArray(process.argv) ? process.argv : [];
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(SHELL_FLAG)) continue;
    const candidate = arg.slice(SHELL_FLAG.length);
    value = SHELL_VALUES.includes(candidate) ? candidate : 'off';
  }
  return value;
})();

// One token per document: it tells the shell an old page's last messages
// from the new page's first ones. The page never sees it.
const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

let html = null;
let sent = 0;
let lastBoot = null;
let veilUp = false;
const pendingReveal = [];

const report = (stage, kind) => {
  if (sent >= MAX_STAGES || !STAGE_PATTERN.test(stage)) return;
  sent += 1;
  try {
    if (kind) ipcRenderer.send('gev-desktop:boot', stage, token, kind);
    else ipcRenderer.send('gev-desktop:boot', stage, token);
  } catch {
    // the shell is gone
  }
};

const takeBoot = (value) => {
  if (value === null || value === lastBoot) return;
  lastBoot = value;
  report(value);
};

const takeVeil = (value) => {
  if (value === 'up') {
    if (!veilUp) report('veil');
    veilUp = true;
  } else {
    veilUp = false;
  }
};

const onRecords = (records) => {
  // Several changes can come in one batch: the new value of each change is
  // the old value of the next one, and the last one's is the current value.
  const boots = records.filter((r) => r.attributeName === 'data-mx-boot');
  for (let i = 0; i < boots.length; i += 1) {
    takeBoot(
      i + 1 < boots.length
        ? boots[i + 1].oldValue
        : html.getAttribute('data-mx-boot'),
    );
  }
  if (records.some((r) => r.attributeName === 'data-mx-veil'))
    takeVeil(html.getAttribute('data-mx-veil'));
};

const applyReveal = (value) => {
  if (value === 'gone') html.setAttribute('data-mx-shell', 'gone');
  else html.setAttribute('data-mx-handoff', value);
};

// The probe for a page that does not speak the protocol (see above).
let probeTimer = null;
let probeStarted = 0;
const probe = () => {
  probeTimer = null;
  if (lastBoot !== null) return; // the page speaks for itself
  let ready = false;
  try {
    ready =
      document
        .getElementById?.('loading-screen')
        ?.classList?.contains('hidden') === true;
  } catch {
    ready = false;
  }
  if (ready) {
    report('settled', 'probe');
    return;
  }
  if (Date.now() - probeStarted < PROBE_LIMIT_MS)
    probeTimer = setTimeout(probe, PROBE_EVERY_MS);
};
const startProbe = () => {
  if (shellValue !== 'overlay' || typeof setTimeout !== 'function') return;
  probeStarted = Date.now();
  probeTimer = setTimeout(probe, PROBE_EVERY_MS);
};

const attach = (root) => {
  html = root;
  html.setAttribute('data-mx-shell', shellValue);
  for (const value of pendingReveal.splice(0)) applyReveal(value);
  takeBoot(html.getAttribute('data-mx-boot'));
  takeVeil(html.getAttribute('data-mx-veil'));
  new MutationObserver(onRecords).observe(html, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['data-mx-boot', 'data-mx-veil'],
  });
  if (probeTimer === null) startProbe();
};

ipcRenderer.on('gev-desktop:reveal', (_event, value) => {
  if (!REVEALS.includes(value)) return;
  if (html) applyReveal(value);
  else pendingReveal.push(value);
});

// The preload runs before the document has its <html>: watch for it. The
// observer's callback runs at the microtask checkpoint the parser makes
// before it runs the first script.
if (document.documentElement) {
  attach(document.documentElement);
} else {
  const finder = new MutationObserver(() => {
    if (!document.documentElement) return;
    finder.disconnect();
    attach(document.documentElement);
  });
  finder.observe(document, { childList: true });
}
