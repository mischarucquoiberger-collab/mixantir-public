import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * The camera theater (src/ui/cctv/CctvTheater.vue): the large view of the
 * camera panel's own picture. Anything may ask it to open (`ask`): the
 * button on the panel's picture, a double click on the picture, a camera
 * wall tile. The theater publishes whether it is open and the stage element
 * the panel's frame box moves into while it is (CctvPanel.vue's Teleport).
 */
export const useCctvTheaterStore = defineStore('gev-cctv-theater', () => {
  /** True from the opening until the closing fade has ended. */
  const open = shallowRef(false);
  /** The element the frame box is shown in; null while closed. */
  const stage = shallowRef(null);
  /**
   * The last ask: `{id, returnFocus, cameraId}`; `returnFocus` the id of the
   * control the focus goes back to (default: the control that had it);
   * `cameraId`, when given, a camera the theater waits for (a wall tile's,
   * picked a moment before) and opens on, never on another. Null until the
   * first; each ask has a new `id`, so the same ask twice opens twice.
   */
  const request = shallowRef(null);

  let asks = 0;

  /** @param {{returnFocus?: string, cameraId?: string}} [options] */
  function ask({ returnFocus = '', cameraId = '' } = {}) {
    request.value = markRaw({
      id: ++asks,
      returnFocus: String(returnFocus),
      cameraId: String(cameraId),
    });
  }

  /** @param {boolean} on */
  function setOpen(on) {
    open.value = Boolean(on);
  }

  /** @param {?HTMLElement} element */
  function setStage(element) {
    stage.value = element ? markRaw(element) : null;
  }

  return { open, stage, request, ask, setOpen, setStage };
});
