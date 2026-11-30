import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * The LIVE camera wall and its pill, as their views render them.
 * CameraWallControls connects its commands and publishes the open wall here;
 * the camera patrol (FOLLOW THE SUN) connects its own commands and publishes
 * whether it runs. Every slot stays null until its owner connects, so the
 * views render nothing before the shell wires them.
 */
export const useCameraWallStore = defineStore('gev-camera-wall', () => {
  /** The wall's commands `{open(), close(), pick(cameraId)}`; null until connected. */
  const controls = shallowRef(null);

  /** @param {?object} next The wall's commands, or null to disconnect. */
  function connect(next) {
    controls.value = next ? markRaw(next) : null;
  }

  /**
   * The open wall: `{open, phase: 'loading'|'ready'|'unavailable'|'empty',
   * count, tiles, mode: 'live'|'world', columns?}`; null while it is closed.
   * `mode` 'live' (LIVE ONLY, SPEC 22.5) is the wall of playing video, whose
   * tiles carry their media `element`; 'empty' is a live wall without a
   * camera. Every publish re-renders.
   */
  const view = shallowRef(null);

  /** @param {?object} next The wall as it stands, or null when closed. */
  function publish(next) {
    view.value = next ? markRaw(next) : null;
  }

  /** The patrol's commands `{start(), stop()}`; null until connected. */
  const patrolControls = shallowRef(null);

  /** @param {?object} next The patrol's commands, or null to disconnect. */
  function connectPatrol(next) {
    patrolControls.value = next ? markRaw(next) : null;
  }

  /** The patrol: `{running}`; null until it first publishes. */
  const patrol = shallowRef(null);

  /** @param {?{running: boolean}} next The patrol's state, or null. */
  function publishPatrol(next) {
    patrol.value = next
      ? markRaw({ ...next, running: Boolean(next.running) })
      : null;
  }

  return {
    controls,
    connect,
    view,
    publish,
    patrolControls,
    connectPatrol,
    patrol,
    publishPatrol,
  };
});
