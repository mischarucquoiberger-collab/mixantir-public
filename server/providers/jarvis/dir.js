import path from 'node:path';
import { defaultSourceRoot } from '../common/source-root.js';

/**
 * Jarvis's folder under the repository: .gev-cache/jarvis/. It lives in this
 * small module of its own, apart from jarvis.js, because the chat providers
 * (openai.js, gemini.js) need only this folder for their counts; importing it
 * from jarvis.js would pull the whole Jarvis service (its clips, voice and
 * vendors) into their module graph. jarvis.js exports both names again, so
 * its own importers are unchanged. The folder is worked out from the shared
 * repository root (common/source-root.js), not from this file's own place,
 * so it stays the same although this file sits one folder deeper.
 */
export const JARVIS_CACHE_DIR = path.join(
  defaultSourceRoot,
  '.gev-cache',
  'jarvis',
);
/**
 * The folder Jarvis's files go to when a caller names none: JARVIS_CACHE_DIR,
 * or null (everything in memory) while the process runs under the unit tests'
 * guard (MIXANTIR_NO_SPEND=1, set by scripts/run-unit-tests.mjs). A test that
 * installs a real plugin then never counts in the ledgers the owner's own
 * server reads, never keeps clips in his folder and leaves nothing behind.
 * It reads the process's own environment, not a route's, because the guard
 * belongs to the process.
 */
export function defaultJarvisDir(environment = process.env) {
  return environment?.MIXANTIR_NO_SPEND === '1' ? null : JARVIS_CACHE_DIR;
}
