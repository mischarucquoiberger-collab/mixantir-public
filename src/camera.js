import { toRadians } from './geo/index.js';
import { cameraOf } from './render/rendererOf.js';
import { START_STATE } from './startState.js';

/**
 * The view the renderer starts from: the whole planet, looking straight
 * down, over north-east Africa (the owner's start of 2026-11-30, held in
 * startState.js with the switch that brings back Cesium's default view).
 */
export const START_VIEW = START_STATE.view;

/**
 * Put the camera at a start view without a flight. A host may pass a city
 * (`{ lon, lat, height, heading?, pitch? }`, angles in degrees) instead of
 * the planet.
 */
export function applyStartView(viewer, view = START_VIEW) {
  const { lon, lat, height, heading = 0, pitch = -90 } = view;
  cameraOf(viewer).setView({
    destination: { lon, lat, height },
    orientation: {
      heading: toRadians(heading),
      pitch: toRadians(pitch),
      roll: 0,
    },
  });
}
