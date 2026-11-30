#!/usr/bin/env node
// Headless-Chrome renderer for the artwork generators (frames, previews, SVG checks, icons).
//
// usage: node scripts/intro-artwork/render.mjs <jobs.json>   (common.render() writes the jobs)
// jobs.json: { "roots": { "/tree/": "<results>/public", "/scripts/": "<this folder>", ... },
//              "shots": [ { "url": "/scripts/preview.html?p=0.4", "w": 1920, "h": 1080,
//                           "out": "<abs png>", "dpr": 1, "transparent": false,
//                           "waitFor": "window.__ready === true", "eval": "js run first" },
//                         { "url": "...", "w": 960, "h": 540, "waitFor": "...",
//                           "sequence": [state, ...], "outPattern": "<abs dir>/f%05d.png" } ] }
// A sequence loads the page once and, per state, awaits window.__apply(state) and takes a
// screenshot (used for the motion clips).
// A tiny static server on 127.0.0.1 (random port) serves the roots, so pages can
// fetch() look.json and the textures exactly as the app will. The browser is headless and
// muted, never throttled in the background, and its colours are forced to sRGB so
// screenshots carry the page's own values. Puppeteer is the project's own.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const require = createRequire(path.join(ROOT, 'package.json'));
const puppeteer = require('puppeteer');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.css': 'text/css; charset=utf-8',
};

const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const roots = Object.entries(jobs.roots || {});

function serve(req, res) {
  const url = new URL(req.url, 'http://x');
  const pathname = decodeURIComponent(url.pathname);
  for (const [prefix, dir] of roots) {
    if (!pathname.startsWith(prefix)) continue;
    const file = path.join(dir, pathname.slice(prefix.length));
    if (file !== dir && !file.startsWith(dir + path.sep)) break;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      break;
    }
    if (!stat.isFile()) break;
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const [a, b] = range.replace('bytes=', '').split('-');
      const start = Number(a);
      const end = b ? Number(b) : stat.size - 1;
      res.writeHead(206, {
        'content-type': type,
        'content-range': `bytes ${start}-${end}/${stat.size}`,
        'accept-ranges': 'bytes',
        'content-length': end - start + 1,
      });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': type,
      'content-length': stat.size,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
    return;
  }
  res.writeHead(404);
  res.end('not found');
}

const server = http.createServer(serve);
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--mute-audio',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--force-color-profile=srgb',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-lcd-text',
    '--font-render-hinting=none',
    ...(jobs.args || []),
  ],
});
let failures = 0;
try {
  const page = await browser.newPage();
  page.on('console', (m) => console.log(`[page] ${m.text()}`));
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400)
      console.log(`[http ${r.status()}] ${new URL(r.url()).pathname}`);
  });
  for (const shot of jobs.shots) {
    try {
      await page.setViewport({
        width: shot.w,
        height: shot.h,
        deviceScaleFactor: shot.dpr || 1,
      });
      await page.goto(origin + shot.url, { waitUntil: 'load', timeout: 60000 });
      if (shot.eval) await page.evaluate(shot.eval);
      await page.waitForFunction(shot.waitFor || 'true', { timeout: 60000 });
      if (shot.sequence) {
        fs.mkdirSync(path.dirname(shot.outPattern), { recursive: true });
        for (let i = 0; i < shot.sequence.length; i++) {
          await page.evaluate((st) => window.__apply(st), shot.sequence[i]);
          await page.screenshot({
            path: shot.outPattern.replace('%05d', String(i).padStart(5, '0')),
            captureBeyondViewport: false,
          });
        }
        console.log(
          `sequence ${shot.outPattern}: ${shot.sequence.length} frames`,
        );
        continue;
      }
      if (shot.result) {
        const value = await page.evaluate(shot.result);
        console.log(`result ${shot.out || shot.url}: ${JSON.stringify(value)}`);
      }
      if (shot.out) {
        fs.mkdirSync(path.dirname(shot.out), { recursive: true });
        await page.screenshot({
          path: shot.out,
          omitBackground: !!shot.transparent,
          captureBeyondViewport: false,
        });
        console.log(`wrote ${shot.out}`);
      }
    } catch (error) {
      failures += 1;
      console.log(`FAILED ${shot.out || shot.url}: ${error.message}`);
    }
  }
} finally {
  await browser.close();
  server.close();
}
process.exitCode = failures ? 1 : 0;
