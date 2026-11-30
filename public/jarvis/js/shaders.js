// GLSL for the grains and the final pass. three.js compiles ShaderMaterial as
// GLSL ES 3.00 and prepends `position`, `normal`, `viewMatrix`, `projectionMatrix`.
//
// Every grain position is a pure function of the uniforms (time included), so any
// moment of the intro can be rendered exactly by setting uT.
import { PIXELS_PER_ROW } from "./flight.js";

export const MAX_RIPPLES = 6;
export const EQ_BANDS = 12;

/** Timeline constants shared by the shader and the CPU-side curves. */
export const T_IMPLODE = 4.1;
export const T_IGNITE = 4.3;
export const T_END = 5.0;
export const PROTO_SCALE = 0.24;  // the proto-orb is a spinning miniature of the orb
export const KNOT_SCALE = 0.055;  // the implosion squeezes it to this
export const PROTO_SPIN = 4.0;    // rad/s about the view axis

const common = /* glsl */ `
const vec3 PRIM_R = vec3(1.00, 0.10, 0.14);
const vec3 PRIM_G = vec3(0.10, 1.00, 0.24);
const vec3 PRIM_B = vec3(0.14, 0.20, 1.00);
const float PI = 3.141592653589793;
const float TAU = 6.283185307179586;
`;

/** The vertex shader, specialised for the number of flight keys. */
export const grainVertex = (KEYS = 12) => /* glsl */ `
${common}
#define MAX_RIPPLES ${MAX_RIPPLES}
#define EQ_BANDS ${EQ_BANDS}
#define KEYS ${KEYS}
#define KEYS_PER_ROW ${PIXELS_PER_ROW}
const float T_IMPLODE = ${T_IMPLODE.toFixed(3)};
const float T_IGNITE = ${T_IGNITE.toFixed(3)};
const float PROTO_SCALE = ${PROTO_SCALE.toFixed(4)};
const float KNOT_SCALE = ${KNOT_SCALE.toFixed(4)};
const float PROTO_B = 0.085;
const float PROTO_SPIN = ${PROTO_SPIN.toFixed(3)};

// position = posA (resting orb), normal = outward direction in form A
attribute vec3 aPosB;     // thinking form
attribute vec4 aMeta;     // layer, seedA, seedB, aux (seeds in 0..1)
attribute vec4 aStart;    // grid start (world xy), cell hash, release time (<0: born in the proto-orb)
attribute vec4 aFlight;   // arrival time, pixel hash, spiral twist, unused

uniform float uIntroOn;
uniform float uT;
uniform float uOrbTime;
uniform float uClock;
uniform vec3 uC;          // orb centre (world)
uniform float uS;         // orb scale (world units per unit radius)
uniform mat3 uRot;        // overall orb orientation
uniform mat3 uRotInner;   // inner shell counter-rotation (applied before uRot)
uniform vec3 uRingAxisA[3];
uniform vec3 uRingAxisB[3];
uniform vec3 uRingAng;
uniform float uMorph;
uniform float uSpreadK;
uniform float uListen;
uniform float uSpeak;
uniform float uEnv;
uniform float uBands[EQ_BANDS];
uniform float uThink;
uniform float uError;
uniform float uFade;
uniform float uFlash;
uniform vec4 uRipple[MAX_RIPPLES];      // local direction xyz, start clock
uniform float uRippleAmp[MAX_RIPPLES];
uniform float uGrainPx;   // orb grain edge, CSS px at the focal plane
uniform float uGlow;      // shell glow from ripples and the voice (1 on a large orb)
uniform float uHalo;      // halo dust light and triad spread (1 on a large orb)
uniform float uSpreadPx;  // triad spread unit, CSS px (the grain edge on a large orb)
uniform float uGridGrain; // opening grid grain edge, CSS px
uniform float uStripe;    // opening grid stripe pitch, CSS px
uniform float uDpr;
uniform vec2 uViewport;   // device px
uniform float uCamZ;
uniform float uCubeHalf;
// ---- mechanics (orb_mech.f32, contract 4.2): the shell's 216 panels as rigid parts
uniform sampler2D uMech;      // 216 x rows: centres (rows 0, 1) and the clips' keys
uniform float uMechOn;        // 1: panels play their clips (pistons in place of the swell)
uniform vec3 uMechAper;       // aperture: row, keys, gain (0: off)
uniform float uMechAperHold;  // >= 0: every panel held at this opening (?clip=aperture:u)
uniform vec4 uMechRigid;      // one whole-shell rigid clip at one u: row, keys, u, on (the jolt; held clips)
uniform vec4 uMechSpin;       // tumblers: row, keys, u, weight
uniform vec3 uMechSpinAxis;
uniform float uMechPiston;    // a panel's travel at a full band (speaking)
uniform vec4 uMechDeploy;     // the arrival: row, keys, seconds, on
uniform vec4 uMechUnfold;     // the box opens (space B, about the cube centre): row, keys, u, on
// ---- gimbal (orb.json gimbal): each ring's rotation and radius factor after its own spin
uniform float uGimbalOn;
uniform vec4 uGimbalQ[3];
uniform float uGimbalS[3];

int mechPanel(vec3 q, float face) {
  vec3 c = q / uCubeHalf;
  vec2 fuv = face < 1.5 ? c.zy : (face < 3.5 ? c.xz : c.xy);
  vec2 ij = clamp(floor((fuv * 0.5 + 0.5) * 60.0), 0.0, 59.0);
  return int(face + 0.5) * 36 + int(ij.y / 10.0) * 6 + int(ij.x / 10.0);
}
vec3 mechQRot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
// A rigid clip at u for one panel: rotation (unit quaternion) and (t, s).
void mechRigid(int panel, vec2 rk, float u, out vec4 q, out vec4 ts) {
  float x = clamp(u, 0.0, 1.0) * (rk.y - 1.0);
  float k = min(floor(x), rk.y - 2.0);
  float f = x - k;
  int r = int(rk.x + 0.5) + 2 * int(k);
  vec4 q0 = texelFetch(uMech, ivec2(panel, r), 0);
  vec4 t0 = texelFetch(uMech, ivec2(panel, r + 1), 0);
  vec4 q1 = texelFetch(uMech, ivec2(panel, r + 2), 0);
  vec4 t1 = texelFetch(uMech, ivec2(panel, r + 3), 0);
  if (dot(q0, q1) < 0.0) q1 = -q1;
  q = normalize(mix(q0, q1, f));
  ts = mix(t0, t1, f);
}
float mechSpinAngle(int panel, vec4 sp) {
  float x = clamp(sp.z, 0.0, 1.0) * (sp.y - 1.0);
  float k = min(floor(x), sp.y - 2.0);
  int r = int(sp.x + 0.5) + int(k);
  return mix(texelFetch(uMech, ivec2(panel, r), 0).x, texelFetch(uMech, ivec2(panel, r + 1), 0).x, x - k);
}
uniform float uMaxPoint;
uniform float uBright;
uniform float uSim;           // 1: play the Blender-simulated flight
uniform float uFlyPx;         // smallest edge of a pixel in flight, CSS px
uniform float uProtoGain;     // dims proto-orb grains as it fills up (CPU, from arrivals)
uniform float uProtoR;        // flight.json timing.protoRadius (entry radius, orb units)
uniform sampler2D uKeys;      // flight keys: (rho, theta, z) per texel, KEYS texels per pixel
// ---- patmos: the atmosphere (atmos.js) and the lens (lens.js); compiled only when on
#ifdef ATMOS
attribute float aHalo;        // rank among the halo records (layer 4), -1 for the others
uniform sampler2D uAtmos;     // closed loops: (x, y, z) per texel, ATMOS_KEYS texels per halo pixel
uniform float uAtmosRate;     // loops per second of orb time
uniform float uAtmosTurn;     // the whole cloud's turn about Y, rad per second of orb time
vec3 atmosKey(int h, int k) {
  k = k - ATMOS_KEYS * int(floor(float(k) / float(ATMOS_KEYS)));   // wrap: the loop is closed
  return texelFetch(uAtmos, ivec2((h % ATMOS_PER_ROW) * ATMOS_KEYS + k, h / ATMOS_PER_ROW), 0).xyz;
}
/** Uniform Catmull-Rom through the loop's keys, wrapping round, at phase fract(ot * rate). */
#define TRAIL_BLUR 0.15   // the share of the lens blur a streak keeps across it
#define TRAIL_E 0.65      // light over the swept area: (still / swept)^TRAIL_E: fast currents read brighter than calm zones
#define TRAIL_GAIN 0.6    // with TRAIL_E 0.65: the cloud's total light equals the trail-less one (measured, linear)
uniform vec4 uAtmosTrail;     // x: the trail as a share of the loop, y: its length cap (device px), z: its gain (0: no trails)
vec3 gTrail = vec3(0.0);      // a halo grain's own flow over the trail (orb local, the turn applied); set by orbLocal
float gTrailOn = 0.0;
vec3 atmosAtPhase(int h, float ph) {
  float u = ph * float(ATMOS_KEYS);
  int i = int(floor(u));
  float f = u - float(i);
  vec3 P0 = atmosKey(h, i - 1), P1 = atmosKey(h, i), P2 = atmosKey(h, i + 1), P3 = atmosKey(h, i + 2);
  return 0.5 * (2.0 * P1 + (-P0 + P2) * f + (2.0 * P0 - 5.0 * P1 + 4.0 * P2 - P3) * f * f
              + (-P0 + 3.0 * P1 - 3.0 * P2 + P3) * f * f * f);
}
vec3 atmosAt(int h, float ot) { return atmosAtPhase(h, fract(ot * uAtmosRate)); }
#endif
#ifdef LENS
uniform vec3 uLens;           // radiusPx * K (CSS px), cameraDistance, focusDistance (orb units)
#endif
// ---- end patmos

varying vec3 vColor;
varying vec4 vStreak;     // dir.xy (screen, y up), half length, half width (device px)
varying float vSize;

float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }

vec3 rotAxis(vec3 p, vec3 k, float a) {
  float c = cos(a), s = sin(a);
  return p * c + cross(k, p) * s + k * dot(k, p) * (1.0 - c);
}
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }

// ---------------------------------------------------------------------------
// The live orb: local position (unit shell radius) and brightness.
// ---------------------------------------------------------------------------
vec3 orbLocal(out float b, out float gk) {
  vec3 a = position;
  vec3 q = aPosB;
  vec3 n = normal;
  float layer = aMeta.x;
  float sA = aMeta.y, sB = aMeta.z, aux = aMeta.w;
  float ot = uOrbTime;
  b = 0.0; gk = 1.0;

  // Per-pixel morph stagger: the crystallisation sweeps down from the top pole.
  float stag = clamp(0.5 - 0.5 * a.y / max(length(a), 1e-3), 0.0, 1.0) * 0.75 + sB * 0.25;
  float m = smoothstep(0.0, 1.0, clamp((uMorph - stag * 0.55) / 0.45, 0.0, 1.0));

  vec3 nv = uRot * n; // view-space normal (camera looks down -Z)

  if (layer < 0.5) {
    // core: a luminous, slowly wrinkling knot that flares with the voice
    float w = sin(n.x * 7.0 + ot * 0.9) * sin(n.y * 6.0 - ot * 0.7) * sin(n.z * 8.0 + ot * 0.55);
    float flare = 1.0 + uEnv * uSpeak * 0.45;
    a *= (1.0 + 0.10 * w + 0.03 * sin(ot * 1.3)) * flare;
    q *= 1.0 + uEnv * uSpeak * 0.25;
    b = 0.075 * (1.0 + 0.35 * w) * (1.0 + uEnv * uSpeak * 2.2);
    gk = 0.85;
  } else if (layer < 1.5) {
    // shell: the spherical display
    float disp = 0.012 * sin(ot * 1.1);                 // breathing
    float glow = 0.0;
    for (int i = 0; i < MAX_RIPPLES; i++) {
      float amp = uRippleAmp[i];
      if (amp <= 0.0) continue;
      float age = uClock - uRipple[i].w;
      if (age < 0.0 || age > 3.0) continue;
      float d = acos(clamp(dot(n, uRipple[i].xyz), -1.0, 1.0)); // geodesic distance
      float x = d - age * 1.5;
      float wave = sin(x * 16.0) * exp(-x * x * 22.0) * exp(-age * 1.6) * amp;
      disp += wave * 0.09;
      glow += abs(wave) * 1.6;
    }
    // speaking: latitude bands pulse outward like an equaliser
    float lat = asin(clamp(n.y, -1.0, 1.0));
    int band = int(clamp((lat / PI + 0.5) * float(EQ_BANDS), 0.0, float(EQ_BANDS) - 0.01));
    float lvl = uBands[band] * uSpeak;
    disp += lvl * 0.2;
    glow += lvl * 1.6;
    // mechanics: this pixel's panel, its clips' rotations (the normal turns with
    // the panel, so facing, limb and the listening light follow it)
    int mPanel = 0;
    vec3 mC = vec3(0.0);
    vec4 mQa = vec4(0.0, 0.0, 0.0, 1.0), mTa = vec4(0.0, 0.0, 0.0, 1.0);
    vec4 mQr = vec4(0.0, 0.0, 0.0, 1.0), mTr = vec4(0.0, 0.0, 0.0, 1.0);
    float mPiston = 0.0;
    float mPress = 0.0;   // the listening press, given back when the petals take over
    // at rest no clip plays and no texel is fetched: only a clip with weight runs
    bool mActive = uMechOn > 0.5 && (uMechRigid.w > 0.5 || uMechSpin.w > 0.0005 || uSpeak > 0.0005 || uMechUnfold.w > 0.5
      || (uMechAper.z > 0.0 && (uListen > 0.0005 || uMechAperHold >= 0.0)));
    if (mActive) {
      mPanel = mechPanel(q, aux);
      mC = texelFetch(uMech, ivec2(mPanel, 0), 0).xyz;
      if (uMechAper.z > 0.0) {
        float mFront = smoothstep(-0.25, 0.8, (uRot * mC).z);
        float amount = uMechAperHold >= 0.0 ? uMechAperHold
          : clamp(uListen * (0.1 + 0.25 * mFront) + 0.75 * uListen * uEnv * mFront, 0.0, 1.0) * uMechAper.z;
        if (amount > 0.0005) mechRigid(mPanel, uMechAper.xy, amount, mQa, mTa);
      }
      if (uMechRigid.w > 0.5) mechRigid(mPanel, uMechRigid.xy, uMechRigid.z, mQr, mTr);
      vec3 nm = mechQRot(mQr, mechQRot(mQa, n));
      nv = uRot * nm;
      float mLat = asin(clamp(mC.y, -1.0, 1.0));
      int mBand = int(clamp((mLat / PI + 0.5) * float(EQ_BANDS), 0.0, float(EQ_BANDS) - 0.01));
      // each panel pumps on its own phase, so neighbours part and the pistons read
      mPiston = uBands[mBand] * uSpeak * uMechPiston * (0.35 + 0.65 * abs(sin(uClock * 9.0 + float(mPanel) * 2.399)));
    }
    // listening: the person's voice arrives at the face turned to them. Rings
    // run in toward the front pole, the front is pressed in and lights with the
    // level, and the bands go round the view axis (a dial facing the person),
    // where speaking pulses the orb's own latitudes outward.
    float hear = uListen * uEnv;
    if (uListen > 0.001) {
      float front = smoothstep(-0.05, 0.85, nv.z);
      float th = acos(clamp(nv.z, -1.0, 1.0));
      float inward = 0.5 + 0.5 * sin(th * 10.0 + uClock * 8.0);
      float az = atan(nv.y, nv.x);
      int sector = int(clamp((az / TAU + 0.5) * float(EQ_BANDS), 0.0, float(EQ_BANDS) - 0.01));
      float dial = uBands[sector] * uListen * smoothstep(0.15, 0.75, th);
      disp -= (hear * 0.07 * inward + dial * 0.05) * front;
      mPress = (hear * 0.07 * inward + dial * 0.05) * front;
      glow += (hear * 1.5 * inward * inward + dial * 1.2) * front;
    }

    // Pixel addressing from the cube form: face, then the face's own (u, v).
    vec3 c = q / uCubeHalf;
    vec2 fuv = aux < 1.5 ? c.zy : (aux < 3.5 ? c.xz : c.xy);
    vec2 ij = floor((fuv * 0.5 + 0.5) * 60.0);
    // soft luminance patterns travelling over the matrix
    float pl = sin(n.x * 3.1 + ot * 0.62) + sin(n.y * 4.3 - ot * 0.47) + sin((n.x + n.z) * 3.7 + ot * 0.35);
    pl = pl / 6.0 + 0.5;
    float pattern = 0.22 + 1.7 * pl * pl * pl;
    // a sparse refresh shimmer, per addressed pixel
    float tw = hash11(ij.x * 61.0 + ij.y * 7.0 + aux * 3727.0 + floor(ot * 3.0) * 17.0);
    pattern += step(0.985, tw) * 1.4;
    // thinking: scan bands sweep each cube face
    float scan = fract(uClock * 0.5 + aux * 0.17) * 2.8 - 1.4;
    float scanB = exp(-pow((fuv.y - scan) * 7.0, 2.0));
    pattern += uThink * (scanB * 1.8 + 0.25 * step(0.5, fract((ij.x + ij.y) * 0.5)));

    // facing: back hemisphere dims, the limb piles up
    float facing = smoothstep(-0.3, 0.25, nv.z);
    float limb = pow(1.0 - abs(nv.z), 3.0);
    b = 0.2 * pattern * mix(0.18, 1.0, facing) * (1.0 + 1.1 * limb);
    b += uListen * smoothstep(0.35, 1.0, nv.z) * (0.35 + 0.5 * hear);
    b += glow * 0.35 * facing * uGlow;
    a = n * (1.0 + disp);
    q *= 1.0 + disp * 0.6;
    if (mActive) {
      // pistons in place of the smooth swell, petals in place of the press
      float dm = disp - lvl * 0.2 + mPress;
      a = n * (1.0 + dm);
      q = aPosB * (1.0 + dm * 0.6);
      a = mC + mTa.xyz + mTa.w * mechQRot(mQa, a - mC);   // aperture (petals)
      a = mC + mTr.xyz + mTr.w * mechQRot(mQr, a - mC);   // jolt, or a held clip
      a += mC * mPiston;                                  // pistons
      if (uMechSpin.w > 0.0005) q = rotAxis(q, uMechSpinAxis, uMechSpin.w * mechSpinAngle(mPanel, uMechSpin));
      if (uMechUnfold.w > 0.5) {
        // the box opens on its hinges; the morph then wraps the open faces into the sphere
        vec3 mCB = texelFetch(uMech, ivec2(mPanel, 1), 0).xyz;
        vec4 mQu, mTu;
        mechRigid(mPanel, uMechUnfold.xy, uMechUnfold.z, mQu, mTu);
        q = mCB + mTu.xyz + mTu.w * mechQRot(mQu, q - mCB);
      }
    }
  } else if (layer < 2.5) {
    // inner shell, counter-rotating behind the matrix
    a = uRotInner * a;
    q = uRotInner * q;
    b = 0.07 * (0.8 + 0.4 * sA);
    gk = 0.8;
  } else if (layer < 3.5) {
    // rings: each spins about its own axis, posA about normalA and posB about normalB
    int k = int(aux + 0.5);
    float ang = k == 0 ? uRingAng.x : (k == 1 ? uRingAng.y : uRingAng.z);
    vec3 axA = k == 0 ? uRingAxisA[0] : (k == 1 ? uRingAxisA[1] : uRingAxisA[2]);
    vec3 axB = k == 0 ? uRingAxisB[0] : (k == 1 ? uRingAxisB[1] : uRingAxisB[2]);
    a = rotAxis(a, axA, ang);
    q = rotAxis(q, axB, ang);
    // listening: the rings draw in toward the shell with the level (speaking
    // swells outward instead), so the two read apart even on a small orb
    if (uGimbalOn > 0.5) {
      // the gimbal: gyro, wobble and the lock toward the viewer, then the lock's radius
      vec4 gq = k == 0 ? uGimbalQ[0] : (k == 1 ? uGimbalQ[1] : uGimbalQ[2]);
      float gs = k == 0 ? uGimbalS[0] : (k == 1 ? uGimbalS[1] : uGimbalS[2]);
      a = gs * mechQRot(gq, a);
      q = gs * mechQRot(gq, q);
    } else {
    float pull = 1.0 - (uMechOn > 0.5 ? 0.04 : 0.16) * uListen * uEnv;
    a *= pull;
    q *= pull;
    }
    float flick = 0.75 + 0.25 * sin(ot * 2.0 + sA * TAU);
    b = 0.12 * flick;
    gk = 0.62;
  } else {
#ifdef ATMOS
    // halo: the dust rides the baked flow (its closed loop), the cloud turns as
    // one body, and speaking breathes it outward a little with the level
    int hh = int(aHalo + 0.5);
    float turn = ot * uAtmosTurn;
    float breath = 1.0 + ATMOS_BREATH * uSpeak * uEnv;
    vec3 pNow = atmosAt(hh, ot);
    a = rotY(pNow, turn) * breath;
    if (uAtmosTrail.z > 0.0) {
      // the wind: where the grain was a trail earlier on its own loop, through the same
      // turn and breath (so the turn draws no streak); the lattice and thinking still it
      vec3 pPrev = atmosAtPhase(hh, fract(ot * uAtmosRate - uAtmosTrail.x));
      gTrail = rotY(pNow - pPrev, turn) * breath * (1.0 - m) * mix(1.0, 0.4, uThink);
      gTrailOn = 1.0;
    }
#else
    // halo: sparse dust on slow, Kepler-ish orbits (outer is slower)
    float r = length(a);
    float w = 0.20 * pow(max(r, 0.5), -1.5) * (0.8 + 0.4 * sA);
    a = rotY(a, ot * w);
    a.y += 0.04 * sin(ot * 0.4 + sB * TAU);
#endif
    float tw = 0.5 + 0.5 * sin(ot * (0.6 + sB) + sA * TAU);
    b = 0.11 * (0.5 + tw) * mix(1.0, 0.4, uThink) * uHalo;
    gk = 0.75;
  }
  return mix(a, q, m);
}

// ---------------------------------------------------------------------------
// The intro. All motion is around the orb centre uC, in the view plane.
// ---------------------------------------------------------------------------
struct Grain { vec3 pos; float b; float g; float spread; float snap; float trail; };

float powerOn(float t, float h) {
  float d = 0.03 + 0.42 * h;                 // per-cell switch-on delay
  if (t < d) return 0.0;
  float age = t - d;
  if (age < 0.10) {                          // flicker for a moment, then hold
    float r = hash11(floor(t * 60.0) * 1.37 + h * 911.0);
    return step(0.45, r) * 0.75;
  }
  return mix(0.75, 1.0, smoothstep(0.10, 0.30, age));
}

// Curl of a cheap scalar potential: divergence-free 2D turbulence.
vec2 curl2(vec2 p, float t) {
  float ax = 1.3, ay = 1.1, bx = 1.7, by = 2.1;
  // psi = sin(ax x + .7t) cos(ay y - .5t) + .5 sin(bx x + by y + .9t)
  float s1 = sin(ax * p.x + 0.7 * t), c1 = cos(ax * p.x + 0.7 * t);
  float s2 = sin(ay * p.y - 0.5 * t), c2 = cos(ay * p.y - 0.5 * t);
  float c3 = cos(bx * p.x + by * p.y + 0.9 * t);
  float dpdx = ax * c1 * c2 + 0.5 * bx * c3;
  float dpdy = -ay * s1 * s2 + 0.5 * by * c3;
  return vec2(dpdy, -dpdx);
}

// Damped spring step response with a small overshoot (about 8%).
float spring(float s) {
  if (s <= 0.0) return 0.0;
  const float w = 15.0, z = 0.62;
  float wd = w * sqrt(1.0 - z * z);
  return 1.0 - exp(-z * w * s) * (cos(wd * s) + (z * w / wd) * sin(wd * s));
}

float protoScaleAt(float t) {
  float k = smoothstep(T_IMPLODE, T_IGNITE, t);
  return mix(PROTO_SCALE, KNOT_SCALE, k);
}

// Extra spin during the implosion (conservation of angular momentum, roughly).
float protoSpinAt(float t) {
  float k = clamp((t - T_IMPLODE) / (T_IGNITE - T_IMPLODE), 0.0, 1.0);
  return PROTO_SPIN * t + 9.0 * k * k * k;
}

float wrapPi(float a) { return a - TAU * floor((a + PI) / TAU); }

// ---- the simulated flight: uniform Catmull-Rom (tension 0.5) through the keys,
// in cylindrical (rho, theta, z), with linearly extrapolated end neighbours.
vec3 simKey(int p, int k) {
  int x = (p % KEYS_PER_ROW) * KEYS + clamp(k, 0, KEYS - 1);
  return texelFetch(uKeys, ivec2(x, p / KEYS_PER_ROW), 0).xyz;
}
vec3 simKeyX(int p, int k) {
  if (k < 0) return 2.0 * simKey(p, 0) - simKey(p, 1);
  if (k > KEYS - 1) return 2.0 * simKey(p, KEYS - 1) - simKey(p, KEYS - 2);
  return simKey(p, k);
}
vec3 simCyl(int p, float tau) {
  float u = tau * float(KEYS - 1);
  int i = min(int(floor(u)), KEYS - 2);
  float f = u - float(i);
  vec3 P0 = simKeyX(p, i - 1), P1 = simKey(p, i), P2 = simKey(p, i + 1), P3 = simKeyX(p, i + 2);
  return 0.5 * (2.0 * P1 + (-P0 + P2) * f + (2.0 * P0 - 5.0 * P1 + 4.0 * P2 - P3) * f * f
              + (-P0 + 3.0 * P1 - 3.0 * P2 + P3) * f * f * f);
}
vec3 cylToXYZ(vec3 c) { return vec3(c.x * cos(c.y), c.x * sin(c.y), c.z); }

const float FLY_B = 0.36;

/** The look of a pixel in flight, shared by the math and the simulated paths:
 *  a white square (its three grains kept together) with a red and a blue fringe. */
void flightLook(inout Grain o, float t, float rel, float u, float liveG) {
  float lift = smoothstep(0.0, 0.12, u);                     // off the glass
  float near = smoothstep(0.82, 1.0, u);                     // nearing the proto-orb
  float glint = 1.0 + 1.2 * exp(-(t - rel) * 12.0);
  float g = mix(mix(uGridGrain, max(uFlyPx, liveG), lift), liveG * 0.9, near);
  o.g = g;
  o.spread = mix(uStripe, 0.8 * g, lift);
  o.b = FLY_B * glint;
}

/** Proto-orb grain brightness: dimmer as it fills, glittering, soft at the rim. */
float protoLook(float t, float ph, float rimN) {
  float glitter = 0.55 + 0.9 * hash11(floor(t * 22.0) * 7.31 + ph * 517.0);
  float rim = 1.0 - 0.75 * smoothstep(0.45, 1.0, rimN);
  float imp = smoothstep(T_IMPLODE, T_IGNITE, t);
  return PROTO_B * uProtoGain * glitter * rim * (1.0 + 0.8 * imp);
}

/**
 * Where the grain sits at intro time t.
 * T is the live orb position (world), liveB / liveG its live brightness and size.
 */
Grain introGrain(float t, vec3 T, float liveB, float liveG, float liveSpread) {
  Grain o;
  o.snap = 0.0;
  o.trail = 1.0; // streak length allowance (proto grains keep short trails)
  vec2 S = aStart.xy;
  float cellHash = aStart.z;
  float rel = aStart.w;
  float arr = aFlight.x;
  float ph = aFlight.y;
  float twist = aFlight.z;
  bool born = rel < 0.0; // more pixels than grid cells: these appear inside the proto-orb

  vec3 D = T - uC;                       // offset of the final position from the centre
  float rT = length(D.xy);
  float aT = atan(D.y, D.x);

  // The proto-orb is a spinning miniature of the orb. Each grain's angle is its
  // spiral end angle plus spin, with a per-grain correction that ramps in so that
  // at ignition it lines up exactly with its final angle (pure radial burst).
  float protoGrain = liveG * 0.8;

  if (!born && t < rel) {
    // ---- the lit pixel field
    float drift = 0.86 + 0.14 * sin(S.x * 0.9 + t * 1.2) * sin(S.y * 1.1 - t * 0.8);
    o.pos = vec3(S, 0.0);
    o.b = 1.3 * powerOn(t, cellHash) * drift;
    o.g = uGridGrain;
    o.spread = uStripe;
    o.snap = 1.0; // the field sits exactly on the device pixel grid
    return o;
  }

  // spiral geometry (shared by the flight and the proto phase)
  vec2 d0 = S - uC.xy;
  float R0 = max(length(d0), 1e-3);
  float th0 = atan(d0.y, d0.x);
  const float cSoft = 0.18; // softens the log spiral near the centre
  float rArr = protoScaleAt(arr) * rT;
  float Ltot = log((R0 + cSoft) / (rArr + cSoft));
  float thEnd = th0 + twist * Ltot;

  if (t < T_IGNITE && uSim > 0.5 && aFlight.w > 0.5) {
    int p = gl_VertexID / 3;
    float omega = aFlight.z;
    if (t < arr) {
      // ---- simulated flight, retargeted: leave from the real grid cell and
      // converge onto the simulated path over the first half of the flight
      float tau = clamp((t - rel) / max(arr - rel, 1e-3), 0.0, 1.0);
      vec3 loc = cylToXYZ(simCyl(p, tau));
      vec3 k0 = cylToXYZ(simKey(p, 0));
      vec2 d = S - (uC.xy + uS * k0.xy);
      o.pos = uC + uS * loc;
      o.pos.xy += d * (1.0 - smoothstep(0.0, 0.5, tau));
      flightLook(o, t, rel, tau, liveG);
      return o;
    }
    // ---- proto-orb: keep spinning at the simulated omega, drifting inward a little
    // so the entry radius doesn't read as a hard ring; during the implosion blend
    // onto the same miniature-orb position the math flight uses, so the burst at
    // ignition stays radial.
    vec3 last = simKey(p, KEYS - 1);
    float settle = smoothstep(0.0, 0.6, t - arr);
    // the bake ends each pixel at 0.3 x its orb target, so the proto-orb already has
    // the orb's structure; only a slight settle inward for a hotter middle
    float rr = uS * last.x * mix(1.0, 0.85, settle);
    float phi = last.y + omega * (t - arr);
    vec3 simPos = vec3(uC.xy + rr * vec2(cos(phi), sin(phi)), uC.z + uS * last.z * (1.0 - 0.5 * settle));
    float s = protoScaleAt(t);
    vec3 knotPos = uC + s * D;
    float w = smoothstep(T_IMPLODE - 0.05, T_IGNITE, t);
    o.pos = mix(simPos, knotPos, w);
    float rimN = mix(rr / max(uS * uProtoR, 1e-3), rT / 2.6, w);
    o.b = protoLook(t, ph, rimN);
    o.trail = 0.2;
    o.g = protoGrain;
    o.spread = liveSpread;
    return o;
  }

  if (t < T_IGNITE) {
    if (!born && t < arr) {
      // ---- flight: a face-on vortex
      float u = clamp((t - rel) / max(arr - rel, 1e-3), 0.0, 1.0);
      // a quick lift off the glass, then the radius shrinks slowly, then fast
      float E = 0.28 * (1.0 - exp(-6.0 * u)) + 0.72 * u * u * u;
      float r = mix(R0, rArr, E);
      float th = th0 + twist * log((R0 + cSoft) / (r + cSoft)); // log spiral: faster as it tightens
      vec2 xy = uC.xy + r * vec2(cos(th), sin(th));
      float env = sin(PI * u);
      xy += curl2(xy * 0.9 + ph * 7.0, t) * (0.10 * uS) * env * env;     // turbulence, zero at both ends
      float swell = uS * (0.25 + 0.9 * ph) * pow(env, 1.4);               // toward the camera and back
      float z = mix(0.0, protoScaleAt(arr) * D.z, E) + swell;
      o.pos = vec3(xy, z);
      flightLook(o, t, rel, u, liveG);
      return o;
    }
    // ---- the proto-orb
    float t0 = born ? arr : arr;
    float corr = wrapPi(aT - thEnd - (protoSpinAt(T_IGNITE) - protoSpinAt(t0)));
    float ramp = clamp((t - t0) / max(T_IGNITE - t0, 1e-3), 0.0, 1.0);
    float phi = thEnd + (protoSpinAt(t) - protoSpinAt(t0)) + corr * ramp;
    if (born) phi = aT + (protoSpinAt(t) - protoSpinAt(T_IGNITE)); // rigid: born aligned
    float s = protoScaleAt(t);
    o.pos = vec3(uC.xy + s * rT * vec2(cos(phi), sin(phi)), uC.z + s * D.z);
    float imp = smoothstep(T_IMPLODE, T_IGNITE, t);
    float fadeIn = born ? smoothstep(arr, arr + 0.3, t) : 1.0;
    o.b = protoLook(t, ph, rT / 2.6) * fadeIn;
    o.trail = 0.2;
    o.g = protoGrain;
    o.spread = liveSpread;
    return o;
  }

  // ---- ignition: the knot springs out to the orb with a small overshoot
  float delay = 0.035 * aMeta.x / 4.0 + 0.03 * ph; // core first, halo last
  float sp = spring(t - T_IGNITE - delay);
  float k = mix(KNOT_SCALE, 1.0, sp);
  // the overshoot may not push anything past the 1.75-radius footprint (viewport fit)
  float radN = length(D) / max(uS, 1e-4);
  k = min(k, max(1.0, 1.75 / max(radN, 1e-3)));
  o.pos = uC + D * k;
  float settle = smoothstep(0.0, 0.3, t - T_IGNITE - delay);
  o.b = mix(PROTO_B * uProtoGain * 1.8, liveB, settle);
  o.g = mix(protoGrain, liveG, settle);
  o.spread = liveSpread;
  // ---- ignition, mechanics: the shell's panels deploy from the knot (the deploy
  // clip on the live local position); brightness and grain settle per panel
  if (uMechDeploy.w > 0.5 && aMeta.x > 0.5 && aMeta.x < 1.5) {
    int mPanel = mechPanel(aPosB, aMeta.w);
    vec3 mC = texelFetch(uMech, ivec2(mPanel, 0), 0).xyz;
    vec4 mQ, mT;
    mechRigid(mPanel, uMechDeploy.xy, (t - T_IGNITE) / uMechDeploy.z, mQ, mT);
    vec3 loc = transpose(uRot) * (D / max(uS, 1e-4));
    loc = mC + mT.xyz + mT.w * mechQRot(mQ, loc - mC);
    o.pos = uC + uS * (uRot * loc);
    float mSettle = smoothstep(0.25, 1.0, clamp((mT.w - KNOT_SCALE) / (1.0 - KNOT_SCALE), 0.0, 1.0));
    o.b = mix(PROTO_B * uProtoGain * 1.8, liveB, mSettle);
    o.g = mix(protoGrain, liveG, mSettle);
  }
  return o;
}

vec3 projectPx(vec3 world, out float persp, out vec4 clip) {
  vec4 mv = viewMatrix * vec4(world, 1.0);
  clip = projectionMatrix * mv;
  persp = uCamZ / max(-mv.z, 0.05);
  vec2 ndc = clip.xy / clip.w;
  return vec3((ndc * 0.5 + 0.5) * uViewport, clip.w);
}

void main() {
  int ch = gl_VertexID % 3;
  float chf = float(ch);

  float liveB, gk;
  vec3 local = orbLocal(liveB, gk);
  liveB *= uBright; // fewer screen pixels per orb: dim so overlaps don't blow out
  vec3 T = uC + uS * (uRot * local);
  float liveG = uGrainPx * gk;
  // the halo dust's triads close up with uHalo (1 on a large orb): isolated specks stay white
  float liveSpread = uSpreadK * uSpreadPx * (aMeta.x > 3.5 ? uHalo : 1.0);

  vec3 world; float b; float g; float spreadPx;
  vec2 velPx = vec2(0.0);
  float persp; vec4 clip;
  float snap = 0.0;
  float trail = 1.0;

  if (uIntroOn > 0.5) {
    // channel time offset: red leads, blue lags, only while the grain is in flight
    float rel = aStart.w;
    // only while it flies (zero on the field and once it joins the proto-orb)
    float w = clamp((uT - abs(rel)) / 0.25, 0.0, 1.0) * (1.0 - smoothstep(aFlight.x - 0.15, aFlight.x, uT));
    float tc = uT + (1.0 - chf) * 0.0035 * w; // a fringe on fast pixels, not three clouds
    Grain gr = introGrain(tc, T, liveB, liveG, liveSpread);
    world = gr.pos; b = gr.b; g = gr.g; spreadPx = gr.spread; snap = gr.snap; trail = gr.trail;
    // streak: evaluate the path a moment earlier and stretch along screen velocity
    if (uT > 0.5 && uT < 4.9) {
      Grain prev = introGrain(tc - 1.0 / 90.0, T, liveB, liveG, liveSpread);
      float pp; vec4 pc;
      vec3 a = projectPx(world, persp, clip);
      vec3 bpx = projectPx(prev.pos, pp, pc);
      velPx = a.xy - bpx.xy;
    }
    b += uFlash * 0.25;
  } else {
    world = T; b = liveB; g = liveG; spreadPx = liveSpread;
  }

  vec3 spx = projectPx(world, persp, clip);
#ifdef ATMOS
  // the halo's wind trails (live only): screen velocity from the grain's own flow
  bool sweep = false;
  if (uIntroOn < 0.5 && gTrailOn > 0.5) {
    float pp2; vec4 pc2;
    vec3 prevPx = projectPx(world - uS * (uRot * gTrail), pp2, pc2);
    velPx = (spx.xy - prevPx.xy) * uAtmosTrail.z * smoothstep(5.0, 6.0, uOrbTime); // in softly after the arrival
    sweep = true;
  }
#endif
  float sizeDev = g * uDpr * persp;
#ifdef ATMOS
  float sizeSharp = sizeDev; // before the lens: a streak keeps only part of its blur across it
#endif
#ifdef LENS
  // depth of field (lens.js): the grain's square grows to sqrt(grain^2 + coc^2) and
  // its light spreads over it. The opening field (snap) is never blurred; the blur
  // comes in over 0.3 s as a pixel lifts off the glass.
  // uLens.x is 0 on the small orb (lens.js lensGain): then nothing here runs.
  float drawn0 = -1.0;
  if (uLens.x > 0.0) {
    float lensIn = uIntroOn > 0.5 ? clamp((uT - abs(aStart.w)) / 0.3, 0.0, 1.0) * (1.0 - snap) : 1.0;
    float lensZ = (world.z - uC.z) / max(uS, 1e-4);          // depth, orb units, toward the viewer
    float lensD = max(uLens.y - lensZ, 0.5);
    float cocDev = uLens.x * abs(lensD - uLens.z) / lensD * lensIn * uDpr;
    float side0 = max(1.0, floor(sizeDev + 0.5));
    drawn0 = side0 * side0 * (sizeDev < 1.0 ? sizeDev * sizeDev : 1.0); // the sharp grain's light
    if (cocDev > 0.0) sizeDev = min(sqrt(sizeDev * sizeDev + cocDev * cocDev), max(side0, floor(uMaxPoint / 3.0)));
  }
#endif
  float spreadDev = spreadPx * uDpr * persp;

  // sub-pixel stripes: R left, G centre, B right, in screen space
  vec2 offPx = vec2((chf - 1.0) * spreadDev, 0.0);

  float len = length(velPx);
  float side = max(1.0, floor(sizeDev + 0.5));
  float pointSize = side;
  vStreak = vec4(0.0);
#ifdef ATMOS
  if (sweep && len > 0.05) {
    // a long exposure of the square: the square swept along its path (at len 0 exactly the
    // still square, so nothing pops); its light spread over the swept area; the triad turns
    // across the motion as it lengthens, as in the flight
    vec2 dir = velPx / len;
    len = min(len, min(uAtmosTrail.y, uMaxPoint - side - 2.0));
    float k = smoothstep(0.0, 3.0, len);
    // across the streak only TRAIL_BLUR of the lens blur, so the far and near dust draws
    // thin soft dashes, not smudges; the light follows (energy below uses this side)
    side = max(1.0, floor(mix(sizeDev, sizeSharp, k * (1.0 - TRAIL_BLUR)) + 0.5));
    len = min(len, min(uAtmosTrail.y, uMaxPoint - side - 2.0));
    pointSize = min(ceil(max(abs(dir.x), abs(dir.y)) * len + side) + 1.0, uMaxPoint);
    vStreak = vec4(dir, len * 0.5, -side * 0.5);
    offPx = mix(offPx, vec2(-dir.y, dir.x) * (chf - 1.0) * spreadDev * 0.35, k);
    offPx -= dir * len * 0.5;
    b *= mix(1.0, TRAIL_GAIN, k) * pow(side * side / (side * side + len * side * (abs(dir.x) + abs(dir.y))), TRAIL_E);
  } else
#endif
  if (len > 1.5) {
    vec2 dir = velPx / len;
    len = min(len, min(uMaxPoint - side * 2.0, side * (1.0 + 8.0 * trail)));
    // bounding square of the rotated (len + side) x side rectangle
    float ext = max(abs(dir.x) * (len + side) + abs(dir.y) * side, abs(dir.y) * (len + side) + abs(dir.x) * side);
    pointSize = min(ceil(ext) + 1.0, uMaxPoint);
    vStreak = vec4(dir, len * 0.5 + side * 0.5, side * 0.5);
    // keep the pixel's three grains together while it streaks: the sub-pixel split
    // turns across the motion and tightens, so a streak is white with thin fringes
    offPx = vec2(-dir.y, dir.x) * (chf - 1.0) * spreadDev * 0.35;
    offPx -= dir * len * 0.5;                    // centre the sprite between then and now
    b *= mix(1.0, side / (len + side), 0.45);    // spread the energy along the streak, a little
  }

  if (snap > 0.5 && vStreak.z == 0.0) {
    // crisp squares: integer stripe spacing, and the square's edge on a pixel boundary
    offPx.x = (chf - 1.0) * floor(spreadDev + 0.5);
    vec2 p = spx.xy + offPx;
    vec2 ps = floor(p - side * 0.5 + 0.5) + side * 0.5;
    offPx += ps - p;
  }

  // sub-device-pixel grains: draw one pixel at reduced energy
  float energy = sizeDev < 1.0 ? sizeDev * sizeDev : 1.0;
#ifdef LENS
  if (drawn0 >= 0.0) energy = drawn0 / (side * side); // the same light over the whole-pixel square (1 when unblurred)
#endif

  clip.xy += offPx / uViewport * 2.0 * clip.w;
  gl_Position = clip;
  gl_PointSize = pointSize;
  vSize = pointSize;

  vec3 prim = ch == 0 ? PRIM_R : (ch == 1 ? PRIM_G : PRIM_B);
  // error: a red-channel-only flicker
  float redOnly = ch == 0 ? 1.0 + uError * 1.2 * step(0.4, hash11(floor(uClock * 24.0))) : 1.0 - uError;
  vColor = prim * b * energy * redOnly * uFade;
}
`;

export const grainFragment = /* glsl */ `
varying vec3 vColor;
varying vec4 vStreak;
varying float vSize;

void main() {
  if (vStreak.w < 0.0) {
    // a swept square (the halo's wind): inside if some t in [-L/2, L/2] puts the square on it
    vec2 p = (gl_PointCoord - 0.5) * vSize;
    p.y = -p.y;
    float hs = -vStreak.w, hl = vStreak.z;
    float t0 = -hl, t1 = hl;
    if (abs(vStreak.x) > 1e-4) { float a = (p.x - hs) / vStreak.x, c = (p.x + hs) / vStreak.x; t0 = max(t0, min(a, c)); t1 = min(t1, max(a, c)); }
    else if (abs(p.x) > hs) discard;
    if (abs(vStreak.y) > 1e-4) { float a = (p.y - hs) / vStreak.y, c = (p.y + hs) / vStreak.y; t0 = max(t0, min(a, c)); t1 = min(t1, max(a, c)); }
    else if (abs(p.y) > hs) discard;
    if (t0 > t1) discard;
    float head = hl > 0.0 ? clamp((0.5 * (t0 + t1) + hl) / (2.0 * hl), 0.0, 1.0) : 1.0;
    // brighter toward now, the mean kept at 1 (0.3 + 0.7 h^2 averages 0.5333)
    float fade = mix(1.0, (0.3 + 0.7 * head * head) / 0.5333, smoothstep(0.0, 3.0, 2.0 * hl));
    gl_FragColor = vec4(vColor * fade, 1.0);
    return;
  }
  if (vStreak.z > 0.0) {
    vec2 p = (gl_PointCoord - 0.5) * vSize;
    p.y = -p.y; // point coords run down, screen runs up
    float along = dot(p, vStreak.xy);
    float across = dot(p, vec2(-vStreak.y, vStreak.x));
    if (abs(across) > vStreak.w || abs(along) > vStreak.z) discard;
    float head = clamp((along + vStreak.z) / (2.0 * vStreak.z), 0.0, 1.0);
    gl_FragColor = vec4(vColor * (0.3 + 0.7 * head * head), 1.0);
    return;
  }
  gl_FragColor = vec4(vColor, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Final pass: radial chromatic aberration, the shock ring and flash re-lighting
// the screen's own sub-pixels, tone mapping, sRGB, dither.
// ---------------------------------------------------------------------------
export const finalVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

export const finalFragment = /* glsl */ `
${common}
// three prepends colorspace_pars_fragment (sRGBTransferOETF) itself
#include <tonemapping_pars_fragment>
uniform sampler2D tDiffuse;
uniform vec2 uRes;        // device px
uniform float uCA;
uniform vec2 uRingC;      // device px
uniform float uRingR;     // device px
uniform float uRingW;
uniform float uRingI;
uniform float uFlash;
uniform float uPitch;     // LCD pitch, device px
uniform float uDpr;
uniform float uFrame;
varying vec2 vUv;

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

vec3 lcd(vec2 frag) {
  vec2 f = fract(frag / uPitch);
  float inY = step(0.05, f.y) * step(f.y, 0.95);
  float sx = (f.x - 0.05) / 0.9 * 3.0;
  float fx = fract(sx);
  float inX = step(0.0, sx) * step(sx, 3.0) * step(0.07, fx) * step(fx, 0.93);
  vec3 prim = sx < 1.0 ? PRIM_R : (sx < 2.0 ? PRIM_G : PRIM_B);
  return prim * inX * inY;
}

vec3 spillToneMapping(vec3 c) {
  // hue-preserving shoulder, then the excess bleeds toward white
  c *= toneMappingExposure;
  float peak = max(c.r, max(c.g, c.b));
  if (peak <= 0.8) return c;
  float np = 0.8 + 0.2 * (1.0 - exp(-(peak - 0.8) / 0.2));
  float sp = clamp((peak - 1.0) / 3.0, 0.0, 1.0);
  return mix(c / peak * np, vec3(np), sp);
}

void main() {
  vec2 d = vUv - 0.5;
  vec2 da = vec2(d.x * uRes.x / uRes.y, d.y);
  float r2 = dot(da, da);
  vec2 off = d * uCA * (0.15 + r2 * 2.2);  // grows toward the edges
  vec3 col;
  col.r = texture2D(tDiffuse, vUv + off).r;
  col.g = texture2D(tDiffuse, vUv).g;
  col.b = texture2D(tDiffuse, vUv - off).b;

  if (uRingI > 0.0 || uFlash > 0.0) {
    vec2 frag = gl_FragCoord.xy;
    float dist = length(frag - uRingC);
    float fr = 2.5 * uDpr;
    vec3 ring = vec3(
      exp(-pow((dist - uRingR - fr) / uRingW, 2.0)),
      exp(-pow((dist - uRingR) / uRingW, 2.0)),
      exp(-pow((dist - uRingR + fr) / uRingW, 2.0)));
    vec3 m = lcd(frag);
    float flash = uFlash * exp(-dist / (uRes.y * 0.35));
    col += m * (ring * uRingI * 2.2 + flash * 0.55);
    col += ring * uRingI * 0.12;
  }

  #if TM_MODE == 1
    col = AgXToneMapping(col);
  #elif TM_MODE == 2
    col = ACESFilmicToneMapping(col);
  #elif TM_MODE == 3
    col = clamp(spillToneMapping(col), 0.0, 1.0);
  #else
    col = NeutralToneMapping(col);
  #endif
  col = sRGBTransferOETF(vec4(col, 1.0)).rgb;
  // triangular dither, one 8-bit step, against banding in the bloom
  vec2 fc = gl_FragCoord.xy + fract(uFrame * 0.618) * 97.0;
  col += (hash12(fc) + hash12(fc + 19.19) - 1.0) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Lens flare quad: the Blender render, added on top, scaled with the orb.
// ---------------------------------------------------------------------------
export const flareVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

export const flareFragment = /* glsl */ `
uniform sampler2D tFlare;
uniform float uI;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(tFlare, vUv).rgb * uI, 1.0); }
`;
