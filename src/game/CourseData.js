import * as THREE from 'three';

/**
 * Analytical C2-smooth slope profile for the 9.55 km hyper-speed sky mega-ramp.
 * Defining slope(z) directly eliminates cubic-spline overshoot/wiggles so
 * road curvature kappa(z) is mathematically exact for 1,000+ km/h real Earth gravity!
 */
function smoothstep01(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function smootherstep01(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export const COURSE = {
  START_Z: 0,
  LAUNCH_Z: 9550,
  BEACH_START_Z: 9900,
  SHORELINE_Z: 11380,     // 1,480m scenic white beach bay: 400-800 km/h lands on beach; 950-1,060 km/h reaches turquoise/offshore sea!
  FINISH_Z: 11780,
  OCEAN_Y: 0,
  PLUNGE_MARKER_START_Z: 7200,

  // Key landmark Z coordinates
  INTRO_GATE_Z: 1850,
  HIGHWAY_START_Z: 2450,
  HIGHWAY_END_Z: 3920,
  WHITE_ARCH_START_Z: 4000,
  WHITE_ARCH_END_Z: 4760,
  YELLOW_GATE_Z: 4980,
  CLIMB_START_Z: 5250,
  SUMMIT_Z: 7100,
  BLUE_GATE_1_Z: 7520,
  BLUE_GATE_2_Z: 7920,
  APEX_GATE_Z: 8740,
  JUMP_RAMP_START_Z: 9020
};

export const STAGES = [
  { id: 1, startZ: -150, endZ: 2450, name: '高速オレンジスロープ', callout: 'STAGE 1 · HYPER BOOST RAMP' },
  { id: 2, startZ: 2450, endZ: 5220, name: 'ハイウェイ＆アーチ坂', callout: 'STAGE 2 · ARCHWAY HIGHWAY' },
  { id: 3, startZ: 5220, endZ: 7180, name: '天空への超急勾配', callout: 'STAGE 3 · STRATOSPHERE CLIMB' },
  { id: 4, startZ: 7180, endZ: 9020, name: '絶景の超急降下・APEX', callout: 'STAGE 4 · 1000 KM/H PLUNGE' },
  { id: 5, startZ: 9020, endZ: 10000, name: '最終大ジャンプ＆フライト', callout: 'STAGE 5 · BALLISTIC SKY FLIGHT!' },
  { id: 6, startZ: 10000, endZ: 99999, name: '白浜着地＆オーシャンゴール', callout: 'STAGE 6 · SPLASHDOWN!' }
];

/**
 * Exact C2-smooth analytical track slope dy/dz.
 * Zero unintended convex kinks anywhere; intentional high-speed drop-off crest at z=7100..7420!
 */
export function getTrackSlope(z) {
  if (z <= 2000) {
    // Stage 1: Wide orange boost ramp (+5.4 deg)
    return 0.095;
  }
  if (z <= 2550) {
    // Smooth broad crest onto Stage 2 car-lined highway (vLift > 1,400 km/h)
    return lerp(0.095, 0.0, smootherstep01((z - 2000) / 550));
  }
  if (z <= 3900) {
    // Stage 2A: Flat car-lined asphalt highway
    return 0.0;
  }
  if (z <= 4950) {
    // Stage 2B: White arch slope -> Yellow/Black hazard gate (strictly concave upward)
    return lerp(0.0, 0.16, smootherstep01((z - 3900) / 1050));
  }
  if (z <= 5550) {
    // Stage 3 entry: Smooth concave curve upward into steep +24.7 deg skyward climb
    return lerp(0.16, 0.46, smootherstep01((z - 4950) / 600));
  }
  if (z <= 7100) {
    // Broad 1,550m rounding up to horizontal 0-deg summit at z=7100 (|k_max| ~ 3.9e-4 -> vLift > 1,080 km/h!)
    return lerp(0.46, 0.0, smoothstep01((z - 5550) / 1550));
  }
  if (z <= 7400) {
    // INTENTIONAL SUMMIT DROP-OFF CREST!
    // Drops 0 -> -0.22 over 300m (vLift ~ 680 km/h):
    // MAX speed (~870 km/h) launches horizontally for an epic leap onto the blue plunge;
    // braking below ~620 km/h keeps tires 100% planted down the blue descent gates!
    return lerp(0.0, -0.22, smoothstep01((z - 7100) / 300));
  }
  if (z <= 8280) {
    // Stage 4: Smoothly steepening from -12.4 deg -> -27.5 deg (rockets past 1,030-1,070 km/h!)
    return lerp(-0.22, -0.52, smootherstep01((z - 7400) / 880));
  }
  if (z <= 8860) {
    // Peak hyper-speed -27.5 deg plunge straight through APEX arch (1,020-1,070 km/h!)
    return -0.52;
  }
  if (z <= 9550) {
    // Stage 5: Sweeping strictly concave compression bowl (-27.5 deg -> +10.5 deg launch lip, ~4G compression!)
    return lerp(-0.52, 0.185, smootherstep01((z - 8860) / 690));
  }
  return 0.185;
}

// Pre-integrate exact elevation table at 1m resolution from z = -120 .. 9560
const Z_MIN = -120;
const Z_MAX = 9560;
const TABLE_LEN = Z_MAX - Z_MIN + 1;
const yTable = new Float64Array(TABLE_LEN);

{
  yTable[0] = 0;
  for (let i = 1; i < TABLE_LEN; i++) {
    const z0 = Z_MIN + i - 1;
    const z1 = Z_MIN + i;
    const s0 = getTrackSlope(z0);
    const sm = getTrackSlope(z0 + 0.5);
    const s1 = getTrackSlope(z1);
    yTable[i] = yTable[i - 1] + (s0 + 4 * sm + s1) / 6;
  }
  // Anchor final launch lip cleanly at y = 248m above the ocean!
  const shift = 248 - yTable[COURSE.LAUNCH_Z - Z_MIN];
  for (let i = 0; i < TABLE_LEN; i++) {
    yTable[i] += shift;
  }
}

export function getTrackY(z) {
  if (z <= Z_MIN) return yTable[0] + getTrackSlope(Z_MIN) * (z - Z_MIN);
  if (z >= Z_MAX) return yTable[TABLE_LEN - 1] + getTrackSlope(Z_MAX) * (z - Z_MAX);
  const f = z - Z_MIN;
  const idx = Math.floor(f);
  const frac = f - idx;
  return yTable[idx] + (yTable[idx + 1] - yTable[idx]) * frac;
}

/**
 * Exact signed road curvature d2y/dz2 / (1 + y'^2)^(3/2) for real centripetal G-load calculation.
 */
export function getTrackCurvature(z) {
  const eps = 1.5;
  const s1 = getTrackSlope(z - eps);
  const s2 = getTrackSlope(z + eps);
  const d2y = (s2 - s1) / (2 * eps);
  const s = 0.5 * (s1 + s2);
  return d2y / Math.pow(1 + s * s, 1.5);
}

export function getTrackPitchRad(z) {
  return Math.atan(getTrackSlope(z));
}

export function getTrackHalfWidth(z) {
  if (z < 2300) return 11.5;
  if (z < 2480) return THREE.MathUtils.lerp(11.5, 14.0, (z - 2300) / 180);
  if (z < 3920) return 14.0;
  if (z < 4100) return THREE.MathUtils.lerp(14.0, 11.5, (z - 3920) / 180);
  if (z < 7060) return 11.5;
  if (z < 7320) return THREE.MathUtils.lerp(11.5, 13.5, (z - 7060) / 260);
  if (z < 9000) return 13.5;
  if (z < 9150) return THREE.MathUtils.lerp(13.5, 12.0, (z - 9000) / 150);
  return 12.0;
}

export function getDrivableHalfWidth(z) {
  if (z >= COURSE.HIGHWAY_START_Z - 15 && z <= COURSE.HIGHWAY_END_Z + 15) {
    return 7.4;
  }
  if (z >= COURSE.SUMMIT_Z - 110 && z <= COURSE.SUMMIT_Z + 80) {
    return 7.6;
  }
  return getTrackHalfWidth(z) - 2.3;
}

/**
 * Continuous coastal terrain, expansive sandy beach, and shallow seabed elevation.
 */
export function getBeachGroundY(z) {
  if (z < COURSE.BEACH_START_Z) {
    const t = Math.min(1, Math.max(0, (COURSE.BEACH_START_Z - z) / 900));
    return 6.5 + t * t * 34.0;
  }
  if (z <= COURSE.SHORELINE_Z) {
    const t = (z - COURSE.BEACH_START_Z) / (COURSE.SHORELINE_Z - COURSE.BEACH_START_Z);
    return THREE.MathUtils.lerp(6.5, 0.0, Math.pow(t, 0.88));
  }
  const w = Math.min(1, (z - COURSE.SHORELINE_Z) / 1100);
  return -w * 6.0;
}

export function getBeachGroundSlope(z) {
  const eps = 2.0;
  return (getBeachGroundY(z + eps) - getBeachGroundY(z - eps)) / (2 * eps);
}

export function getStageInfo(z, surface = 'road', finalJumpLaunched = false) {
  if (surface === 'sand' || surface === 'water') {
    return STAGES[5];
  }
  if (finalJumpLaunched) {
    return STAGES[4];
  }
  for (let i = STAGES.length - 1; i >= 0; i--) {
    if (z >= STAGES[i].startZ) return STAGES[i];
  }
  return STAGES[0];
}
