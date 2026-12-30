import * as THREE from 'three';

/**
 * Control points along the continuous sky mega-ramp course (+Z forward).
 * Interpolated using Fritsch-Carlson monotone cubic Hermite splines for
 * smooth, overshoot-free slopes and transitions.
 */
const CONTROL_POINTS = [
  { z: -60,  y: 135 },
  { z: 0,    y: 140 },   // Start line (Stage 1: Orange-Red Intro Ramp)
  { z: 420,  y: 186 },   // Fast rising orange ramp (~6.3 deg)
  { z: 920,  y: 254 },   // Accelerating toward ~400 km/h (~7.7 deg)
  { z: 1220, y: 284 },   // Smooth crest into Stage 2 Highway
  { z: 1400, y: 288 },   // Car-lined gray asphalt straight
  { z: 2050, y: 288 },   // End of flat car-lined highway -> White arch slope
  { z: 2360, y: 318 },   // Ascending under white arches
  { z: 2660, y: 350 },   // Yellow-black hazard frame gate at z=2600
  { z: 2860, y: 405 },   // Transitioning into extreme skyward climb
  { z: 3260, y: 635 },   // ~30 deg ultra-steep climb toward clouds
  { z: 3600, y: 805 },   // High-load climb, speed drops to 240-255 km/h
  { z: 3770, y: 842 },   // Summit crest with parked overlook cars
  { z: 3890, y: 828 },   // Tipping over into scenic ocean plunge
  { z: 4160, y: 615 },   // Steep plunge through blue striped gates (~-38 deg)
  { z: 4440, y: 385 },   // Wide gray plunge straight + APEX orange/blue arch
  { z: 4545, y: 315 },   // Sweeping smoothly into launch bowl
  { z: 4615, y: 294 },   // Bowl transition nadir
  { z: 4680, y: 309 },   // Curving sharply skyward
  { z: 4740, y: 334 }    // Launch lip (+22.5 deg skyward jump at y=334m!)
];

export const COURSE = {
  START_Z: 0,
  LAUNCH_Z: 4740,
  BEACH_START_Z: 4920,
  SHORELINE_Z: 5610,
  FINISH_Z: 5705,
  OCEAN_Y: 0,
  PLUNGE_MARKER_START_Z: 3870,

  // Key landmark Z coordinates
  INTRO_GATE_Z: 980,
  HIGHWAY_START_Z: 1240,
  HIGHWAY_END_Z: 2040,
  WHITE_ARCH_START_Z: 2070,
  WHITE_ARCH_END_Z: 2450,
  YELLOW_GATE_Z: 2600,
  CLIMB_START_Z: 2740,
  SUMMIT_Z: 3770,
  BLUE_GATE_1_Z: 3985,
  BLUE_GATE_2_Z: 4195,
  APEX_GATE_Z: 4445,
  JUMP_RAMP_START_Z: 4565
};

export const STAGES = [
  { id: 1, startZ: -100, endZ: 1240, name: '高速オレンジスロープ', callout: 'STAGE 1 · ORANGE BOOST RAMP' },
  { id: 2, startZ: 1240, endZ: 2720, name: 'ハイウェイ＆アーチ坂', callout: 'STAGE 2 · ARCHWAY HIGHWAY' },
  { id: 3, startZ: 2720, endZ: 3830, name: '天空への超急勾配', callout: 'STAGE 3 · SKYWARD CLIMB' },
  { id: 4, startZ: 3830, endZ: 4565, name: '絶景の超急降下・APEX', callout: 'STAGE 4 · OCEAN PLUNGE' },
  { id: 5, startZ: 4565, endZ: 5250, name: '最終大ジャンプ＆フライト', callout: 'STAGE 5 · SKY FLIGHT!' },
  { id: 6, startZ: 5250, endZ: 9999, name: '白浜着地＆オーシャンゴール', callout: 'STAGE 6 · SPLASHDOWN!' }
];

// Precompute Fritsch-Carlson monotone cubic Hermite tangents
const N = CONTROL_POINTS.length;
const zs = CONTROL_POINTS.map((p) => p.z);
const ys = CONTROL_POINTS.map((p) => p.y);
const tangents = new Float64Array(N);

{
  const deltas = new Float64Array(N - 1);
  const hs = new Float64Array(N - 1);
  for (let i = 0; i < N - 1; i++) {
    hs[i] = zs[i + 1] - zs[i];
    deltas[i] = (ys[i + 1] - ys[i]) / hs[i];
  }
  tangents[0] = deltas[0];
  tangents[N - 1] = deltas[N - 2];
  for (let i = 1; i < N - 1; i++) {
    if (deltas[i - 1] * deltas[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * hs[i] + hs[i - 1];
      const w2 = hs[i] + 2 * hs[i - 1];
      tangents[i] = (w1 + w2) / (w1 / deltas[i - 1] + w2 / deltas[i]);
    }
  }
}

function findSegment(z) {
  let lo = 0;
  let hi = N - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (z < zs[mid]) hi = mid - 1;
    else if (z > zs[mid + 1]) lo = mid + 1;
    else return mid;
  }
  return Math.max(0, Math.min(N - 2, lo));
}

/**
 * Track surface elevation Y at coordinate Z (valid for z <= COURSE.LAUNCH_Z).
 */
export function getTrackY(z) {
  if (z <= zs[0]) return ys[0];
  if (z >= zs[N - 1]) return ys[N - 1];

  const i = findSegment(z);
  const h = zs[i + 1] - zs[i];
  const t = (z - zs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  return h00 * ys[i] + h10 * h * tangents[i] + h01 * ys[i + 1] + h11 * h * tangents[i + 1];
}

/**
 * First derivative dy/dz of the track surface at coordinate Z.
 */
export function getTrackSlope(z) {
  if (z <= zs[0]) return tangents[0];
  if (z >= zs[N - 1]) return tangents[N - 1];

  const i = findSegment(z);
  const h = zs[i + 1] - zs[i];
  const t = (z - zs[i]) / h;
  const t2 = t * t;

  const dh00 = 6 * t2 - 6 * t;
  const dh10 = 3 * t2 - 4 * t + 1;
  const dh01 = -6 * t2 + 6 * t;
  const dh11 = 3 * t2 - 2 * t;

  return (dh00 * ys[i] + dh10 * h * tangents[i] + dh01 * ys[i + 1] + dh11 * h * tangents[i + 1]) / h;
}

/**
 * Track pitch angle in radians (+ uphill, - downhill).
 */
export function getTrackPitchRad(z) {
  return Math.atan(getTrackSlope(z));
}

/**
 * Road half-width in meters at coordinate Z.
 */
export function getTrackHalfWidth(z) {
  // Smooth width transitions between sections
  if (z < 1180) return 10.5;                                    // Wide orange intro ramp (21m)
  if (z < 1260) return THREE.MathUtils.lerp(10.5, 13.0, (z - 1180) / 80);
  if (z < 2040) return 13.0;                                    // Extra-wide car-lined highway (26m)
  if (z < 2140) return THREE.MathUtils.lerp(13.0, 10.5, (z - 2040) / 100);
  if (z < 3700) return 10.5;                                    // Arches + steep skyward climb (21m)
  if (z < 3860) return THREE.MathUtils.lerp(10.5, 12.5, (z - 3700) / 160);
  if (z < 4560) return 12.5;                                    // Wide dramatic plunge & APEX straight (25m)
  if (z < 4640) return THREE.MathUtils.lerp(12.5, 11.0, (z - 4560) / 80);
  return 11.0;                                                  // Final giant jump ramp (22m)
}

/**
 * Safe drivable lateral half-width (respecting parked cars on highway & guardrails).
 */
export function getDrivableHalfWidth(z) {
  if (z >= COURSE.HIGHWAY_START_Z - 10 && z <= COURSE.HIGHWAY_END_Z + 10) {
    return 6.6; // Stay cleanly between rows of colorful parked cars
  }
  if (z >= COURSE.SUMMIT_Z - 70 && z <= COURSE.SUMMIT_Z + 55) {
    return 6.8; // Parked cars at summit sides
  }
  return getTrackHalfWidth(z) - 2.3;
}

/**
 * Ground elevation for the beach & shallow coastal seabed after the mega-ramp.
 */
export function getBeachGroundY(z) {
  if (z < COURSE.BEACH_START_Z) {
    // Lush forested coastal slope leading toward the beach
    const t = Math.max(0, (COURSE.BEACH_START_Z - z) / 600);
    return 3.4 + t * 22;
  }
  if (z <= COURSE.SHORELINE_Z) {
    // Wide gently sloping white sandy beach from y=3.4m down to y=0.0m
    const t = (z - COURSE.BEACH_START_Z) / (COURSE.SHORELINE_Z - COURSE.BEACH_START_Z);
    return THREE.MathUtils.lerp(3.4, 0.0, Math.pow(t, 0.85));
  }
  // Shallow turquoise sea floor gently sloping underwater
  const w = Math.min(1, (z - COURSE.SHORELINE_Z) / 360);
  return -w * 1.8;
}

/**
 * Returns active stage descriptor for a given Z coordinate & airborne/surface state.
 */
export function getStageInfo(z, surface = 'road') {
  if (surface === 'sand' || surface === 'water') {
    return STAGES[5];
  }
  if (surface === 'air') {
    return STAGES[4];
  }
  for (let i = STAGES.length - 1; i >= 0; i--) {
    if (z >= STAGES[i].startZ) return STAGES[i];
  }
  return STAGES[0];
}
