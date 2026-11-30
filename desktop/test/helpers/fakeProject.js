// A throw-away Mixantir checkout with a stub Vite, for the tests.
// Built at run time in the temp folder: never a node_modules folder inside
// DESK/test.
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FAKE_ENGINES = '>=24.14.0 <25 || >=26 <27';

// The opening's end-to-end pages (FAKE_VITE_MODE mx-speak and mx-silent).
// head.js runs first in <head> and records what the app preload had set by
// then; the speaking page walks data-mx-boot through stages and answers the
// shell's handoff (cover -> white and data-mx-veil="up"; go -> the white
// fades); the silent page only hides its #loading-screen after 1.5 s, like
// a page that does not speak the protocol.
export const MX_HEAD_SCRIPT = `window.__mxHead = {
  shell: document.documentElement.getAttribute('data-mx-shell'),
  readyState: document.readyState,
  headChildren: document.head ? document.head.children.length : -1,
  at: Math.round(performance.now()),
};`;

export const MX_SPEAK_SCRIPT = `(() => {
  const html = document.documentElement;
  const now = () => Math.round(performance.now());
  const record = (window.__mxPage = { stages: [], handoff: [], shell: [], veil: null, faded: null, focusAtGo: null, focusAfterGo: null, focusEvents: [] });
  window.addEventListener('focus', () => record.focusEvents.push(now()));
  let white = null;
  const veilUp = () => {
    if (html.getAttribute('data-mx-veil') === 'up') return;
    html.setAttribute('data-mx-veil', 'up');
    record.veil = now();
  };
  const onHandoff = (value) => {
    record.handoff.push([value, now()]);
    if (value === 'cover' || value === 'cover-dark') {
      if (!white) {
        white = document.createElement('div');
        white.id = 'mx-white';
        white.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:99;background:' + (value === 'cover' ? '#fff' : '#000');
        document.body.appendChild(white);
      }
      requestAnimationFrame(() => requestAnimationFrame(veilUp));
      setTimeout(veilUp, 250);
    } else if (value === 'go') {
      // The shell gives the page the keyboard focus right before 'go'.
      record.focusAtGo = document.hasFocus();
      setTimeout(() => { record.focusAfterGo = document.hasFocus(); }, 100);
      html.setAttribute('data-mx-veil', 'down');
      const gone = white;
      white = null;
      if (gone) {
        gone.style.transition = 'opacity 300ms linear';
        gone.style.opacity = '0';
        setTimeout(() => { gone.remove(); record.faded = now(); }, 320);
      }
    }
  };
  new MutationObserver((records) => {
    for (const r of records) {
      const value = html.getAttribute(r.attributeName);
      if (r.attributeName === 'data-mx-handoff') onHandoff(value);
      else record.shell.push([value, now()]);
    }
  }).observe(html, { attributes: true, attributeFilter: ['data-mx-handoff', 'data-mx-shell'] });
  if (html.getAttribute('data-mx-handoff')) onHandoff(html.getAttribute('data-mx-handoff'));
  const stages = ['boot', 'scene', 'ready', 'uncovered', 'settled'];
  let i = 0;
  const next = () => {
    if (i >= stages.length) return;
    html.setAttribute('data-mx-boot', stages[i]);
    record.stages.push([stages[i], now()]);
    if (stages[i] === 'uncovered') document.getElementById('loading-screen')?.classList.add('hidden');
    i += 1;
    setTimeout(next, 150);
  };
  next();
})();`;

export const MX_SILENT_SCRIPT = `setTimeout(() => {
  document.getElementById('loading-screen')?.classList.add('hidden');
  window.__mxSilent = { hiddenAt: Math.round(performance.now()) };
}, 1500);`;

function mxPage(script) {
  return (
    '<!doctype html><html><head><script src="/__mx/head.js"></script>' +
    '<title>Mixantir</title></head><body>' +
    '<div id="loading-screen">loading</div>' +
    '<script src="/__mx/' +
    script +
    '"></script></body></html>'
  );
}

function stubSource(roots) {
  return `// Stub Vite written by desktop/test/helpers/fakeProject.js
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const version = '0.0.0-fake';

const FIXTURE_ROOTS = ${JSON.stringify(roots)};
const PROJECT_ROOT = FIXTURE_ROOTS[0];
const MX_FILES = {
  '/__mx/head.js': ${JSON.stringify(MX_HEAD_SCRIPT)},
  '/__mx/speak.js': ${JSON.stringify(MX_SPEAK_SCRIPT)},
  '/__mx/silent.js': ${JSON.stringify(MX_SILENT_SCRIPT)},
};
const MX_PAGES = {
  'mx-speak': ${JSON.stringify(mxPage('speak.js'))},
  'mx-silent': ${JSON.stringify(mxPage('silent.js'))},
};

function record(inlineConfig) {
  const data = {
    inlineConfig,
    env: {
      GEV_LAUNCHER: process.env.GEV_LAUNCHER ?? null,
      HOST: process.env.HOST ?? null,
      PORT: process.env.PORT ?? null,
    },
    runtime: {
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      cwd: process.cwd(),
      path: process.env.PATH ?? null,
      runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    },
  };
  fs.writeFileSync(
    path.join(PROJECT_ROOT, 'received-config.json'),
    JSON.stringify(data, null, 2),
  );
}

export async function createServer(inlineConfig = {}) {
  const mode = process.env.FAKE_VITE_MODE ?? '';
  record(inlineConfig);
  if (mode === 'throw') throw new Error('fake start failure');
  if (mode === 'throw-secret') {
    throw new Error('fake start failure for ' + process.env.FAKE_PRINT_API_KEY);
  }
  const root = inlineConfig.root ?? process.cwd();
  const port = inlineConfig.server?.port;
  const fsRoots = new Set([...FIXTURE_ROOTS, root]);
  const httpServer = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURI(new URL(req.url, 'http://localhost').pathname);
    } catch {
      pathname = req.url;
    }
    if (mode === 'print-on-request' && pathname === '/__print') {
      // T16 extras.server-log: a line printed long after ready, on request.
      const line = new URL(req.url, 'http://localhost').searchParams.get('line') ?? '';
      console.log(line);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('printed');
      return;
    }
    if (pathname === '/api/setup/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [], setCount: 0, total: 0, store: 'env-file' }));
      return;
    }
    if (pathname.startsWith('/@fs/')) {
      for (const candidate of fsRoots) {
        if (pathname === '/@fs' + candidate + '/package.json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json')));
          return;
        }
      }
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>403</title>');
      return;
    }
    if (Object.hasOwn(MX_FILES, pathname)) {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      res.end(MX_FILES[pathname]);
      return;
    }
    if (Object.hasOwn(MX_PAGES, mode)) {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(MX_PAGES[mode]);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><head><title></title></head><body></body></html>');
  });
  let exitTimer = null;
  return {
    config: { root, cacheDir: inlineConfig.cacheDir ?? path.join(root, 'node_modules', '.vite') },
    httpServer,
    listen() {
      if (mode === 'hang') return new Promise(() => {});
      // mx-speak starts like a real project, a moment after the app: the
      // opening's first frame comes before the server is ready.
      const delay =
        mode === 'slow-listen' ? 600 : mode === 'mx-speak' ? 1500 : 0;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          httpServer.once('error', reject);
          httpServer.listen(port, '127.0.0.1', () => {
            httpServer.off('error', reject);
            if (mode === 'exit-after-ready') {
              exitTimer = setTimeout(() => process.exit(7), 1000);
            }
            if (mode === 'print-secret') {
              const line =
                'fetching https://api.example.com/v1/' +
                process.env.FAKE_PRINT_API_KEY +
                '/data';
              console.log(line);
              console.error(line);
            }
            if (mode === 'print-named') {
              // A value next to a secret-like name, held in a variable whose
              // own name is not secret-like: only the name mask can catch it.
              console.log(
                'GET https://api.example.com/v1?api_key=' +
                  process.env.FAKE_PRINT_PLAIN +
                  '&city=Paris',
              );
            }
            if (mode === 'uncaught-secret') {
              setTimeout(() => {
                throw new Error(
                  'fetch failed for https://api.example.com/v1/' +
                    process.env.FAKE_PRINT_API_KEY +
                    '/data',
                );
              }, 100);
            }
            if (mode === 'reject-secret') {
              setTimeout(() => {
                Promise.reject(
                  new Error(
                    'fetch failed for https://api.example.com/v1/' +
                      process.env.FAKE_PRINT_API_KEY +
                      '/data',
                  ),
                );
              }, 100);
            }
            resolve();
          });
        }, delay);
      });
    },
    printUrls() {
      console.log('  \\u001b[32m➜\\u001b[39m  Local:   http://localhost:' + port + '/');
    },
    close() {
      if (mode === 'slow-close') return new Promise(() => {});
      if (mode === 'slow-listen') {
        return new Promise((resolve) => {
          setTimeout(() => {
            httpServer.close(() => resolve());
            httpServer.closeAllConnections?.();
          }, 1000);
        });
      }
      if (exitTimer) clearTimeout(exitTimer);
      return new Promise((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      });
    },
  };
}
`;
}

/**
 * Builds a throw-away project folder in the temp directory.
 * @param {{ name?: string, withVite?: boolean, withDesktop?: boolean, parent?: string }} [options]
 * @returns {Promise<{ root: string, cleanup: () => Promise<void> }>}
 */
export async function createFakeProject({
  name = 'gods-eye-view',
  withVite = true,
  withDesktop = false,
  parent = os.tmpdir(),
} = {}) {
  const root = await fs.mkdtemp(path.join(parent, 'gev-desktop-test-'));
  await fs.writeFile(
    path.join(root, 'package.json'),
    `${JSON.stringify(
      { name, version: '0.0.0-test', engines: { node: FAKE_ENGINES } },
      null,
      2,
    )}\n`,
  );
  await fs.writeFile(path.join(root, 'vite.config.js'), 'export default {};\n');
  if (withVite) {
    const viteDir = path.join(root, 'node_modules', 'vite');
    await fs.mkdir(path.join(viteDir, 'dist', 'node'), { recursive: true });
    await fs.writeFile(
      path.join(viteDir, 'package.json'),
      `${JSON.stringify(
        {
          name: 'vite',
          type: 'module',
          version: '0.0.0-fake',
          exports: { '.': { import: './dist/node/index.js' } },
        },
        null,
        2,
      )}\n`,
    );
    const roots = [...new Set([root, realpathSync.native(root)])];
    await fs.writeFile(
      path.join(viteDir, 'dist', 'node', 'index.js'),
      stubSource(roots),
    );
  }
  if (withDesktop) await fs.mkdir(path.join(root, 'desktop'));
  return {
    root,
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
}
