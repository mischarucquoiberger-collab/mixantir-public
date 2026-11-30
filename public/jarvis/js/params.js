// URL debug parameters: ?skip=1, ?freeze=<s>, ?state=<name>, ?tier=low|mid|high.
// ?flight=sim|math forces the Blender-simulated or the analytic flight.
// Extra review knobs: ?tm=<tone mapper>, ?assign=random.

export const STATES = ["idle", "listening", "thinking", "speaking"];
export const TIERS = ["low", "mid", "high"];
export const TONE_MAPPERS = ["neutral", "agx", "aces", "spill"];

/** @param {string} search */
export function readParams(search = location.search) {
  const q = new URLSearchParams(search);

  const freezeRaw = q.get("freeze");
  const freezeNum = freezeRaw === null ? NaN : Number(freezeRaw);
  const freeze = Number.isFinite(freezeNum) ? Math.min(Math.max(freezeNum, 0), 6) : null;

  const stateRaw = q.get("state");
  const state = STATES.includes(stateRaw) ? stateRaw : null;

  const tierRaw = q.get("tier");
  const tier = TIERS.includes(tierRaw) ? tierRaw : null;

  const tmRaw = q.get("tm");
  const toneMapper = TONE_MAPPERS.includes(tmRaw) ? tmRaw : "neutral";

  const skipRaw = q.get("skip");
  const skip = (skipRaw !== null && skipRaw !== "0" && skipRaw !== "false") || state !== null;

  return {
    // ?atmos=0 / ?lens=0 switch the halo flow and the depth of field off
    atmos: q.get("atmos") !== "0",
    lens: q.get("lens") !== "0",
    // ?trail=0 keeps the atmosphere but draws its dust without the wind trails
    trail: q.get("trail") !== "0",
    // ?hud=0 switches the instruments off; ?hudtime=HH:MM:SS pins their clock
    hud: q.get("hud") !== "0",
    hudtime: q.get("hudtime"),
    skip,
    freeze,
    state,
    tier,
    toneMapper,
    randomAssign: q.get("assign") === "random",
    flight: ["sim", "math"].includes(q.get("flight")) ? q.get("flight") : null,
    mech: q.get("mech") !== "0",
    clip: readClip(q.get("clip")),
    gimbal: q.get("gimbal") !== "0",
    check: Number(q.get("check")) > 0 ? Math.min(600, Number(q.get("check"))) : null,
    pop: q.get("pop") !== null && Number.isFinite(Number(q.get("pop"))) ? Math.min(1, Math.max(0, Number(q.get("pop")))) : null,
  };
}

/** ?clip=<name>:<u>: one mechanics clip held at parameter u (0..1), or null. */
function readClip(raw) {
  const m = /^(deploy|aperture|jolt|lockX|lockY|lockZ|unfold|idle):([0-9.]+)$/.exec(raw ?? "");
  if (!m) return null;
  const u = Number(m[2]);
  return Number.isFinite(u) ? { name: m[1], u: Math.min(1, Math.max(0, u)) } : null;
}
