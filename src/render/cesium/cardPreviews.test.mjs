// The card's turning model must not share Cesium's page-wide environment-map
// backlog with the globe: a command made on one WebGL context and run on
// another prints "framebufferTexture2D: object does not belong to this
// context", "drawElements: no valid shader program in use" and an incomplete
// framebuffer from glClear (owner's log, 2026-12-01 02:44:42 and 02:44:52).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { previewModelOptions } from './cardPreviews.js';

const D = Cesium.DynamicEnvironmentMapManager;

function withSharedBacklog(run) {
  const saved = {
    queue: D._nextFrameCommandQueue.slice(),
    active: D._activeComputeCommandCount,
    max: D._maximumComputeCommandCount,
    cube: Cesium.ContextLimits._maximumCubeMapSize,
  };
  try {
    Cesium.ContextLimits._maximumCubeMapSize = 16384; // Apple GPUs: 14 a frame
    D._activeComputeCommandCount = 0;
    D._nextFrameCommandQueue.length = 0;
    return run();
  } finally {
    D._nextFrameCommandQueue.length = 0;
    D._nextFrameCommandQueue.push(...saved.queue);
    D._activeComputeCommandCount = saved.active;
    D._maximumComputeCommandCount = saved.max;
    Cesium.ContextLimits._maximumCubeMapSize = saved.cube;
  }
}

test('the preview model is made with its dynamic environment map off', () => {
  const options = previewModelOptions({
    gltf: new Uint8Array(4),
    basePath: '/models/',
    customShader: null,
    origin: Cesium.Cartesian3.fromDegrees(0, 0, 0),
  });
  assert.equal(options.environmentMapOptions?.enabled, false);
  assert.equal(options.basePath, '/models/');
});

test("the preview's manager never takes another scene's backlog into its frame", () => {
  const { environmentMapOptions } = previewModelOptions({
    gltf: new Uint8Array(4),
    customShader: null,
    origin: Cesium.Cartesian3.fromDegrees(0, 0, 0),
  });
  withSharedBacklog(() => {
    const manager = new D(environmentMapOptions);
    manager.position = Cesium.Cartesian3.fromDegrees(0, 0, 100);
    // A command another scene left in the page-wide backlog.
    const foreign = { owner: { isDestroyed: () => false }, canceled: false };
    D._nextFrameCommandQueue.push(foreign);
    const frameState = {
      mode: Cesium.SceneMode.SCENE3D,
      context: { halfFloatingPointTexture: true, colorBufferFloat: true },
      commandList: [],
      atmosphere: new Cesium.Atmosphere(),
      time: Cesium.JulianDate.now(),
    };
    try {
      manager.update(frameState);
    } catch {
      // A partial frame state may stop the update later on; only the
      // command list matters here.
    }
    assert.equal(frameState.commandList.includes(foreign), false);
    assert.equal(D._nextFrameCommandQueue.includes(foreign), true);
  });
});
