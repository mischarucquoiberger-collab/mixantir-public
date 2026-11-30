/**
 * The entry of the Mac app's overlay page (desktop/src/ui/intro.html loads
 * it as one classic file, overlay.js, bundled by esbuild). So: no top-level
 * await, no import.meta; the JSON data is imported with attributes, which
 * esbuild, Vite and Node all accept. See ./overlayRun.js.
 */
import look from '../data/look.json' with { type: 'json' };
import envelope from '../data/envelope.json' with { type: 'json' };
import song from '../data/song.json' with { type: 'json' };
import { runOverlay } from './overlayRun.js';

runOverlay(window, { look, envelope, song });
