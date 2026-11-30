// The renderer, the single Points draw, and the post chain:
// render -> UnrealBloom -> final (aberration, shock ring, tone map, sRGB, dither).
import * as THREE from "/jarvis/vendor/three/build/three.module.js";
import { EffectComposer } from "/jarvis/vendor/three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "/jarvis/vendor/three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "/jarvis/vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "/jarvis/vendor/three/examples/jsm/postprocessing/ShaderPass.js";
import { grainVertex, grainFragment, finalVertex, finalFragment, flareVertex, flareFragment, MAX_RIPPLES, EQ_BANDS } from "./shaders.js";

export const CAM_Z = 10;
export const FOV = 30;
const TM_MODES = { neutral: 0, agx: 1, aces: 2, spill: 3 };

/**
 * @param {HTMLCanvasElement} canvas
 * @param {THREE.BufferGeometry} geometry
 * @param {{ toneMapper: string, flight: { keys: number, texture: THREE.DataTexture } | null }} opts
 */
export function createScene(canvas, geometry, opts) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  renderer.setClearColor(0x000000, 1);
  renderer.toneMapping = THREE.NoToneMapping; // our final pass tone maps

  const gl = renderer.getContext();
  const pointRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
  const maxPoint = Math.min(256, pointRange ? pointRange[1] : 64);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  camera.position.set(0, 0, CAM_Z);
  camera.lookAt(0, 0, 0);

  const uniforms = {
    uIntroOn: { value: 1 },
    uT: { value: 0 },
    uOrbTime: { value: 0 },
    uClock: { value: 0 },
    uC: { value: new THREE.Vector3() },
    uS: { value: 1 },
    uRot: { value: new THREE.Matrix3() },
    uRotInner: { value: new THREE.Matrix3() },
    uRingAxisA: { value: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)] },
    uRingAxisB: { value: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] },
    uRingAng: { value: new THREE.Vector3() },
    uMorph: { value: 0 },
    uSpreadK: { value: 0.6 },
    uListen: { value: 0 },
    uSpeak: { value: 0 },
    uEnv: { value: 0 },
    uBands: { value: new Float32Array(EQ_BANDS) },
    uThink: { value: 0 },
    uError: { value: 0 },
    uFade: { value: 1 },
    uFlash: { value: 0 },
    uRipple: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, 1, -100)) },
    uRippleAmp: { value: new Float32Array(MAX_RIPPLES) },
    uGrainPx: { value: 2.2 },
    uSpreadPx: { value: 2.2 },
    uHalo: { value: 1 },
    uGlow: { value: 1 },
    uGridGrain: { value: 2.5 },
    uStripe: { value: 3 },
    uDpr: { value: 1 },
    uViewport: { value: new THREE.Vector2(1, 1) },
    uCamZ: { value: CAM_Z },
    uCubeHalf: { value: 0.8 },
    uMaxPoint: { value: maxPoint },
    uBright: { value: 1 },
    uSim: { value: 0 },
    uFlyPx: { value: 3 },
    uProtoGain: { value: 1 },
    uProtoR: { value: 0.6 },
    uKeys: { value: opts.flight ? opts.flight.texture : placeholderTexture() },
    // mechanics (main.js drives them; off until orb_mech.f32 loads)
    uMech: { value: placeholderTexture() },
    uMechOn: { value: 0 },
    uMechAper: { value: new THREE.Vector3() },
    uMechAperHold: { value: -1 },
    uMechRigid: { value: new THREE.Vector4(0, 0, 0, 0) },
    uMechSpin: { value: new THREE.Vector4(0, 0, 0, 0) },
    uMechSpinAxis: { value: new THREE.Vector3(1, 0, 0) },
    uMechPiston: { value: 0 },
    uMechDeploy: { value: new THREE.Vector4(0, 0, 1, 0) },
    uMechUnfold: { value: new THREE.Vector4(0, 0, 0, 0) },
    uGimbalOn: { value: 0 },
    uGimbalQ: { value: [new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, 0, 0, 1)] },
    uGimbalS: { value: new Float32Array([1, 1, 1]) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: grainVertex(opts.flight ? opts.flight.keys : 12),
    fragmentShader: grainFragment,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);

  // Ignition lens flare (Blender compositor render), additive on a camera-facing
  // quad at the orb. It spans 12 x 6 orb radii; hidden until its texture loads.
  const flareMaterial = new THREE.ShaderMaterial({
    uniforms: { tFlare: { value: null }, uI: { value: 0 } },
    vertexShader: flareVertex,
    fragmentShader: flareFragment,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  const flare = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), flareMaterial);
  flare.frustumCulled = false;
  flare.visible = false;
  scene.add(flare);

  const composer = new EffectComposer(renderer); // half-float targets by default
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.4, 0.45, 0.1);
  composer.addPass(bloom);

  const finalPass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uCA: { value: 0.003 },
      uRingC: { value: new THREE.Vector2() },
      uRingR: { value: 0 },
      uRingW: { value: 4 },
      uRingI: { value: 0 },
      uFlash: { value: 0 },
      uPitch: { value: 20 },
      uDpr: { value: 1 },
      uFrame: { value: 0 },
      toneMappingExposure: { value: 1 },
    },
    defines: { TM_MODE: TM_MODES[opts.toneMapper] ?? 0 },
    vertexShader: finalVertex,
    fragmentShader: finalFragment,
  });
  composer.addPass(finalPass);

  const fu = finalPass.uniforms;
  let size = { W: 1, H: 1, dpr: 1 };

  function setSize(W, H, dpr) {
    size = { W, H, dpr };
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    composer.setPixelRatio(dpr);
    composer.setSize(W, H);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    uniforms.uDpr.value = dpr;
    uniforms.uViewport.value.set(Math.round(W * dpr), Math.round(H * dpr));
    fu.uRes.value.set(Math.round(W * dpr), Math.round(H * dpr));
    fu.uDpr.value = dpr;
  }

  /** World units per CSS px on the focal plane (z = 0). */
  const worldPerPx = () => (2 * CAM_Z * Math.tan(THREE.MathUtils.degToRad(FOV / 2))) / size.H;

  let frame = 0;
  function render() {
    fu.uFrame.value = frame++;
    composer.render();
  }

  /** Compile all programs up front so the first visible frame doesn't hitch. */
  function warm() {
    renderer.compile(scene, camera);
    render();
  }

  return {
    renderer, gl, scene, camera, composer, bloom, finalPass, uniforms, material, points, flare,
    setSize, worldPerPx, render, warm, maxPoint,
    get size() { return size; },
  };
}

/** A human-readable name of the GL implementation (the ANGLE backend on Chrome). */
export function glBackendName(gl) {
  let name = gl.getParameter(gl.RENDERER);
  if (!name || /^WebKit/i.test(name)) {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (ext) name = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
  }
  return String(name ?? "unknown");
}

function placeholderTexture() {
  const t = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}
