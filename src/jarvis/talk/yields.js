import { EXCLUSIVE_SURFACE_CLASSES } from '../../exclusiveSurfaces.js';

/**
 * The yields rule (SPEC 27.4.6): whether a key, a key's release or the press
 * that would close the talk belongs to the app, so his gestures leave it
 * alone entirely. True when
 *
 * - a surface of the app owns the screen: a modal dialog (the camera
 *   theater, the camera wall, any open dialog), an exclusive surface
 *   (cockpit, scene playback, recording, clean view), stories, the welcome
 *   view while it is shown, the phone shell;
 * - the event's target is one of the app's own text fields (his line is not
 *   the app's: it lives in the talk's root);
 * - with the talk closed, for every printable key except "/" and the space
 *   bar, so the app's shortcuts (1 to 6, H, O, V, F, D, C, the frame-rate
 *   key) keep working.
 */

/** Body classes under which the app owns the screen. */
export const SCREEN_OWNER_CLASSES = Object.freeze([
  ...EXCLUSIVE_SURFACE_CLASSES,
  'stories-mode',
  'mobile-shell',
]);

/** A modal surface of the app that is open now, or null. */
export function openSurface(doc) {
  const classes = doc?.body?.classList;
  const owner = SCREEN_OWNER_CLASSES.find((name) => classes?.contains?.(name));
  if (owner) return owner;
  let dialog = null;
  try {
    dialog = doc?.querySelector?.('dialog:modal');
  } catch {
    dialog = doc?.querySelector?.('dialog[open]');
  }
  if (dialog) return dialog.id || 'dialog';
  if (doc?.querySelector?.('[aria-modal="true"]:not([hidden])')) return 'modal';
  const welcome = doc?.getElementById?.('first-run-launcher');
  if (welcome && !welcome.hidden) return 'welcome';
  return null;
}

/** An element that takes typed text. */
export function isTextField(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = String(node.type || 'text').toLowerCase();
  return ![
    'button',
    'checkbox',
    'radio',
    'range',
    'color',
    'file',
    'submit',
    'reset',
    'image',
  ].includes(type);
}

/** A key that types a character (no Ctrl, Cmd or Alt held). */
export const printableKey = (event) =>
  typeof event?.key === 'string' &&
  event.key.length === 1 &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey;

/**
 * @param {Event} event A keydown, keyup or pointerdown.
 * @param {{ document: Document, talkRoot?: Element | null, talkOpen: boolean }} context
 * @returns {boolean}
 */
export function hostYields(
  event,
  { document: doc, talkRoot = null, talkOpen },
) {
  if (openSurface(doc)) return true;
  const target = event?.target;
  const inTalk = Boolean(talkRoot && target && talkRoot.contains?.(target));
  if (!inTalk && isTextField(target)) return true;
  if (event?.type === 'pointerdown') return false;
  if (
    !talkOpen &&
    printableKey(event) &&
    event.key !== '/' &&
    event.key !== ' '
  )
    return true;
  return false;
}
