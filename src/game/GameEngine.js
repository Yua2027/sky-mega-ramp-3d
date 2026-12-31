import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  COURSE,
  getTrackY,
  getTrackSlope,
  getTrackCurvature,
  getTrackPitchRad,
  getDrivableHalfWidth,
  getBeachGroundY,
  getBeachGroundSlope,
  getStageInfo
} from './CourseData.js';
import { WorldBuilder } from './WorldBuilder.js';
import { CourseBuilder } from './CourseBuilder.js';
import { ParticleSystem } from './Particles.js';

// 8-speed sequential hyper-spec gearbox (km/h shift bands up to 1,150 km/h)
const GEAR_SPEED_BOUNDS = [0, 115, 225, 355, 500, 655, 815, 965, 1160];

// Real-World SI Physics Constants
const PHYS = {
  MASS: 1520,            // kg (A80 Supra hyper-spec curb mass)
  G_EARTH: 9.80665,      // m/s^2 (exact standard Earth gravity)
  RHO_0: 1.225,          // kg/m^3 (sea-level standard air density)
  SCALE_HEIGHT: 8500,    // m (barometric atmospheric scale height)
  SPEED_OF_SOUND: 340.3, // m/s (sea-level Mach 1)
  CD_A: 0.58,            // m^2 (aerodynamic drag area Cd * A)
  CL_A: 1.15,            // m^2 (active GT rear wing + diffuser downforce Cl * A)
  CG_HEIGHT: 0.44,       // m (center of gravity height for weight transfer)
  I_PITCH: 2250,         // kg*m^2 (pitch moment of inertia)
  I_ROLL: 640,           // kg*m^2 (roll moment of inertia)
  MU_ROAD: 1.65,         // high-grip racing slick friction coefficient
  MU_SAND: 0.62,         // loose coastal sand friction coefficient
  CRR_ROAD: 0.015,       // asphalt rolling resistance coefficient
  CRR_SAND: 0.28,        // soft beach sand sinkage rolling resistance
  SUBSTEPS: 6            // high-frequency sub-steps for razor-accurate 1000 km/h collisions
};

const GATE_TRIGGERS = [
  COURSE.INTRO_GATE_Z,
  COURSE.YELLOW_GATE_Z,
  COURSE.BLUE_GATE_1_Z,
  COURSE.BLUE_GATE_2_Z,
  COURSE.APEX_GATE_Z
];

function getAirDensity(altitudeY) {
  return PHYS.RHO_0 * Math.exp(-Math.max(0, altitudeY) / PHYS.SCALE_HEIGHT);
}

export class GameEngine {
  constructor(container, soundEngine, controlsUI) {
    this.container = container;
    this.sound = soundEngine;
    this.ui = controlsUI;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    // 72 km far clip so 1.4 km summit, 2.2 km flight, 44 km ocean, and 54 km sky NEVER clip
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.5,
      72000
    );

    this.world = new WorldBuilder(this.scene, this.renderer);
    this.world.build();

    this.course = new CourseBuilder(this.scene);
    this.course.build();

    this.particles = new ParticleSystem(this.scene);

    // Player Car Hierarchy
    this.carRoot = new THREE.Group();
    this.carBodyPivot = new THREE.Group();
    this.carRoot.add(this.carBodyPivot);
    this.scene.add(this.carRoot);

    this.wheels = { fl: null, fr: null, rl: null, rr: null };
    this.tailLightGlowMat = null;
    this.wheelSpin = 0;

    this.installFallbackPlayerCar();
    this.loadBlenderModels();

    // Game & Telemetry State
    this.started = false;
    this.finished = false;
    this.elapsed = 0;
    this.topSpeedKmh = 0;
    this.lastStageId = 1;
    this.passedGates = new Set();

    // True 3D Rigid-Body Kinematics (SI units: m, m/s, rad, rad/s)
    this.pos = new THREE.Vector3(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.vel = new THREE.Vector3(0, 0, 0);
    this.grounded = true;
    this.surface = 'road'; // 'road' | 'air' | 'sand' | 'water'

    this.yaw = 0;
    this.pitch = getTrackPitchRad(COURSE.START_Z);
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;

    // Real suspension spring-damper & G-load telemetry
    this.suspensionY = 0;
    this.suspensionVel = 0;
    this.normalG = 1.0;
    this.longAccel = 0;
    this.latAccel = 0;

    // Jump & Air-Time Tracking
    this.airTime = 0;
    this.jumpStartZ = 0;
    this.midAirSwooshPlayed = false;
    this.finalJumpLaunched = false;
    this.finalJumpRecorded = false;
    this.finalJumpDistance = 0;
    this.finalJumpAirTime = 0;
    this.finalLandingZone = '白い砂浜';
    this.waterTime = 0;
    this.waterSkipCount = 0;

    this.gear = 1;
    this.rpmNorm = 0.16;
    this.cameraShake = 0;
    this.jumpCamBlend = 0;
    this.crestCamBlend = 0;

    this.camPos = new THREE.Vector3(0, getTrackY(0) + 4.5, -11);
    this.camLook = new THREE.Vector3(0, getTrackY(0) + 2, 16);
    this.currentFov = 62;

    this._normal = new THREE.Vector3();
    this._tangent = new THREE.Vector3();

    this.clock = new THREE.Clock();
    this.bindResize();
    this.resetRun(false);
    this.animate();
  }

  bindResize() {
    window.addEventListener('resize', () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.particles.onResize();
    });
  }

  installFallbackPlayerCar() {
    const g = new THREE.Group();
    const paint = new THREE.MeshPhysicalMaterial({
      color: 0x0a0b0e,
      metalness: 0.35,
      roughness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.72, 4.45), paint);
    body.position.y = 0.62;
    body.castShadow = true;
    g.add(body);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.5, 2.0), paint);
    cabin.position.set(0, 1.12, -0.22);
    g.add(cabin);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.36), paint);
    wing.position.set(0, 1.32, -2.02);
    g.add(wing);
    this.carBodyPivot.add(g);
  }

  loadBlenderModels() {
    const loader = new GLTFLoader();

    loader.load(
      './models/supra_a80.glb',
      (gltf) => {
        const model = gltf.scene;
        while (this.carBodyPivot.children.length > 0) {
          this.carBodyPivot.remove(this.carBodyPivot.children[0]);
        }

        model.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            const matName = child.material?.name || '';
            if (matName.includes('BodyPaint')) {
              child.material.envMapIntensity = 1.75;
              if ('clearcoat' in child.material) {
                child.material.clearcoat = 1.0;
                child.material.clearcoatRoughness = 0.03;
              }
            } else if (matName.includes('GlassTint')) {
              child.material.envMapIntensity = 1.95;
            } else if (matName.includes('TailLightGlow') || child.name.includes('TailLight_Glow')) {
              this.tailLightGlowMat = child.material;
              if (this.tailLightGlowMat.emissive) {
                this.tailLightGlowMat.emissive.setRGB(0.8, 0.03, 0.02);
                this.tailLightGlowMat.emissiveIntensity = 1.3;
              }
            }
          }
          if (child.name === 'Wheel_FL') this.wheels.fl = child;
          if (child.name === 'Wheel_FR') this.wheels.fr = child;
          if (child.name === 'Wheel_RL') this.wheels.rl = child;
          if (child.name === 'Wheel_RR') this.wheels.rr = child;
        });

        this.carBodyPivot.add(model);
      },
      undefined,
      (err) => {
        console.warn('Could not load supra_a80.glb, keeping fallback car:', err);
      }
    );

    loader.load(
      './models/traffic_car.glb',
      (gltf) => {
        this.course.populateTrafficCars(gltf.scene);
      },
      undefined,
      () => {
        this.course.populateTrafficCars(null);
      }
    );
  }

  startRun() {
    this.sound.unlock();
    this.resetRun(true);
    this.ui.showPlayingUI();
    this.ui.showCallout('STAGE 1 · HYPER BOOST RAMP');
  }

  resetRun(startImmediately = true) {
    this.started = startImmediately;
    this.finished = false;
    this.elapsed = 0;
    this.topSpeedKmh = 0;
    this.lastStageId = 1;
    this.passedGates.clear();

    const startPitch = getTrackPitchRad(COURSE.START_Z);
    const startSpeed = startImmediately ? 20 : 0;

    this.pos.set(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.vel.set(0, Math.sin(startPitch) * startSpeed, Math.cos(startPitch) * startSpeed);
    this.grounded = true;
    this.surface = 'road';
    this.yaw = 0;
    this.pitch = startPitch;
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;

    this.suspensionY = 0;
    this.suspensionVel = 0;
    this.normalG = 1.0;
    this.longAccel = 0;
    this.latAccel = 0;

    this.airTime = 0;
    this.jumpStartZ = 0;
    this.midAirSwooshPlayed = false;
    this.finalJumpLaunched = false;
    this.finalJumpRecorded = false;
    this.finalJumpDistance = 0;
    this.finalJumpAirTime = 0;
    this.finalLandingZone = '白い砂浜';
    this.waterTime = 0;
    this.waterSkipCount = 0;

    this.gear = 1;
    this.rpmNorm = 0.18;
    this.cameraShake = 0;
    this.jumpCamBlend = 0;
    this.crestCamBlend = 0;

    this.course.reset();
    this.particles.reset();
    this.sound.reset();
    this.syncCarTransform();

    if (startImmediately) {
      this.camPos.set(0, this.pos.y + 3.2, this.pos.z - 8.2);
      this.camLook.set(0, this.pos.y + 1.4, this.pos.z + 24);
    }
  }

  sampleSurface(z) {
    if (z <= COURSE.LAUNCH_Z) {
      return {
        y: getTrackY(z),
        slope: getTrackSlope(z),
        curvature: getTrackCurvature(z),
        type: 'road'
      };
    }
    const beachY = getBeachGroundY(z);
    if (z >= COURSE.SHORELINE_Z && beachY <= 0.04) {
      return { y: COURSE.OCEAN_Y, slope: 0, curvature: 0, type: 'water' };
    }
    return { y: beachY, slope: getBeachGroundSlope(z), curvature: 0, type: 'sand' };
  }

  updateGearAndRpm(speedKmh, throttle, isAirborne, dt) {
    let targetGear = 1;
    for (let g = 1; g <= 8; g++) {
      if (speedKmh >= GEAR_SPEED_BOUNDS[g - 1]) targetGear = g;
    }

    if (targetGear > this.gear && speedKmh > GEAR_SPEED_BOUNDS[this.gear] + 5) {
      this.gear = targetGear;
      if (this.started && !this.finished) this.sound.triggerShift(true);
    } else if (targetGear < this.gear && speedKmh < GEAR_SPEED_BOUNDS[this.gear - 1] - 12) {
      this.gear = targetGear;
      if (this.started && !this.finished) this.sound.triggerShift(false);
    }

    const lo = GEAR_SPEED_BOUNDS[this.gear - 1];
    const hi = GEAR_SPEED_BOUNDS[this.gear];
    const span = Math.max(35, hi - lo);
    let targetRpm = 0.22 + THREE.MathUtils.clamp((speedKmh - lo) / span, 0, 1) * 0.76;
    if (isAirborne) {
      targetRpm = 0.26 + throttle * 0.58;
    } else if (speedKmh < 3) {
      targetRpm = 0.14 + throttle * 0.28;
    }
    this.rpmNorm = THREE.MathUtils.lerp(
      this.rpmNorm,
      THREE.MathUtils.clamp(targetRpm, 0.12, 1.0),
      Math.min(1, dt * 10)
    );
  }

  /**
   * True SI-Unit Newtonian & Rigid-Body Vehicle Physics Simulation:
   * - Exact Earth gravity (9.80665 m/s^2)
   * - Altitude-dependent air density rho(y)
   * - Quadratic aerodynamic drag (0.5 * rho * Cd*A * v^2) & GT wing downforce (0.5 * rho * Cl*A * v^2)
   * - Real curvature centripetal normal load N = m*g*cos(theta) + F_down + m*v^2*kappa
   * - Natural liftoff whenever centrifugal force exceeds gravity + downforce (N <= 0)
   * - Real Coulomb tire grip (mu * N), wheelspin smoke, weight-transfer squat/dive,
   *   mid-air aerodynamic weathervane torque, and high-speed water-skipping hydrodynamics!
   */
  stepPhysics(dt, ctrl) {
    const subDt = dt / PHYS.SUBSTEPS;
    let smokeIntensity = 0;
    let slopeDeg = 0;
    let latestNormalG = this.grounded ? 1.0 : 0.0;
    let latestLongAccel = 0;
    let latestLatAccel = 0;

    for (let step = 0; step < PHYS.SUBSTEPS; step++) {
      const prevZ = this.pos.z;
      const prevY = this.pos.y;
      const wasGrounded = this.grounded;

      // 1. REAL ATMOSPHERIC DENSITY & QUADRATIC AERODYNAMIC DRAG (ALWAYS ACTIVE)
      const rho = getAirDensity(this.pos.y);
      const speed3D = this.vel.length();
      const qDyn = 0.5 * rho * speed3D * speed3D; // Dynamic pressure (Pa)

      // Apply exact Earth gravity: F_g = -m * g
      this.vel.y -= PHYS.G_EARTH * subDt;

      // Apply quadratic aerodynamic drag: F_drag = qDyn * Cd*A opposing velocity
      if (speed3D > 0.05) {
        const dragForce = qDyn * PHYS.CD_A;
        const dragAccel = dragForce / PHYS.MASS;
        const dragFactor = Math.max(0, 1 - (dragAccel * subDt) / speed3D);
        this.vel.multiplyScalar(dragFactor);
      }

      // 2. GROUND CONTACT FORCES (F = ma) — ONLY WHEN TIRES TOUCH SURFACE!
      if (this.grounded) {
        const surf = this.sampleSurface(this.pos.z);
        const invLen = 1 / Math.hypot(1, surf.slope);
        const ny = invLen;
        const nz = -surf.slope * invLen;
        const ty = surf.slope * invLen;
        const tz = invLen;
        this._normal.set(0, ny, nz);
        this._tangent.set(0, ty, tz);

        const vFwd = this.vel.dot(this._tangent);
        const cosPitch = ny;

        // Real aerodynamic downforce from GT rear wing + diffuser (acts along -N)
        const downforce = surf.type === 'road'
          ? 0.5 * rho * PHYS.CL_A * vFwd * Math.abs(vFwd)
          : 0.5 * rho * PHYS.CL_A * 0.4 * vFwd * Math.abs(vFwd);

        // Real total normal reaction force including road curvature centripetal load (m * v^2 * kappa)!
        const rawNormalForce =
          PHYS.MASS * PHYS.G_EARTH * cosPitch +
          downforce +
          PHYS.MASS * vFwd * vFwd * surf.curvature;

        // TRUE CENTRIFUGAL CREST LIFTOFF!
        // When convex road curvature drops away faster than gravity + downforce can press the tires down,
        // Normal Force N drops to <= 0 and the tires PHYSICALLY BREAK FREE into ballistic flight!
        if (surf.type === 'road' && rawNormalForce <= 0) {
          this.grounded = false;
          this.surface = 'air';
          this.airTime = 0;
          this.jumpStartZ = this.pos.z;
          this.midAirSwooshPlayed = false;
          // Front wheels leave a convex crest slightly before rear wheels -> subtle real pitch-up angular rate!
          this.pitchVel = THREE.MathUtils.clamp(this.pitchVel + 0.12, -0.4, 0.45);
          latestNormalG = 0;
        } else {
          const N = Math.max(0, rawNormalForce);
          latestNormalG = N / (PHYS.MASS * PHYS.G_EARTH);

          // Real aerodynamic downforce vector acts along -N (pressing the car onto the track!)
          this.vel.addScaledVector(this._normal, -(downforce / PHYS.MASS) * subDt);

          // Real G-force suspension compression in concave bowls / high downforce!
          const gDelta = latestNormalG - 1.0;
          if (Math.abs(gDelta) > 0.08) {
            this.suspensionVel -= gDelta * 5.2 * subDt;
          }

          if (surf.type === 'road') {
            // Hybrid land-speed hyper powertrain (scales realistically with atmospheric air density rho/RHO_0!):
            // - Mechanical twin-turbo rear-wheel drive (subject to real tire traction mu * N_rear)
            // - High-speed ram-air / hyper-boost thrust (~900 km/h level, ~760 km/h climb, ~1,040+ km/h plunge!)
            const airRatio = rho / PHYS.RHO_0;
            const rearLoad = N * (0.55 + Math.max(0, ty) * 0.15);
            const maxWheelTraction = PHYS.MU_ROAD * rearLoad;
            const reqWheelForce = ctrl.throttle * 16800 * airRatio;
            const actualWheelForce = Math.min(reqWheelForce, maxWheelTraction);

            // Real wheelspin ratio triggers rear tire smoke physically!
            if (reqWheelForce > maxWheelTraction * 0.86 && vFwd > 5) {
              const slip = THREE.MathUtils.clamp((reqWheelForce - maxWheelTraction * 0.82) / 7000, 0.25, 1.0);
              smokeIntensity = Math.max(smokeIntensity, slip);
            }

            // Ram-air / hyper-boost scales with atmospheric density & speed (~970 km/h level, ~1,050+ km/h plunge!)
            const ramFactor = THREE.MathUtils.smoothstep(vFwd, 25, 195);
            const boostForce = ctrl.throttle * (10200 + ramFactor * 7200) * airRatio;

            // Real carbon-ceramic braking physically limited by Coulomb tire grip (mu * N)!
            const reqBrakeForce = vFwd > 0.2 ? ctrl.brake * 62000 : 0;
            const maxBrakeGrip = PHYS.MU_ROAD * N * 1.15;
            const actualBrakeForce = Math.min(reqBrakeForce, maxBrakeGrip);

            // Real rolling resistance C_rr * N
            const rollingForce = vFwd > 0.2 ? PHYS.CRR_ROAD * N : 0;

            // Net tangential force F_t = F_wheel + F_boost - F_brake - F_rr
            const netTangForce = actualWheelForce + boostForce - actualBrakeForce - rollingForce;
            const tangAccel = netTangForce / PHYS.MASS;
            this.vel.addScaledVector(this._tangent, tangAccel * subDt);
            latestLongAccel = tangAccel - PHYS.G_EARTH * ty;

            // Prevent rolling backward when braking to a stop
            const newFwd = this.vel.dot(this._tangent);
            if (newFwd < 0 && ctrl.brake > 0) {
              this.vel.addScaledVector(this._tangent, -newFwd);
            }

            // Lateral cornering force bounded by real tire friction circle (mu * N)!
            const maxLatForce = PHYS.MU_ROAD * N * 0.85;
            const reqLatForce = (-ctrl.steer * 52000) + (-this.pos.x * (ctrl.steer === 0 ? 7800 : 2100));
            const clampedLatForce = THREE.MathUtils.clamp(reqLatForce, -maxLatForce, maxLatForce);
            const latAccel = clampedLatForce / PHYS.MASS;
            this.vel.x += latAccel * subDt;
            this.vel.x *= Math.pow(0.055, subDt);
            latestLatAccel = latAccel;
          } else if (surf.type === 'sand') {
            const spd = Math.max(0, vFwd);
            const sandRoll = PHYS.CRR_SAND * N;
            const sandPlow = 1.65 * spd * spd;
            const sandDrive = ctrl.throttle * Math.min(18000, PHYS.MU_SAND * N * 1.45);
            const sandBrake = spd > 0.5 ? Math.min(ctrl.brake * 35000, PHYS.MU_SAND * N) : 0;
            const netForce = sandDrive - sandRoll - sandPlow - sandBrake;
            const tangAccel = netForce / PHYS.MASS;
            this.vel.addScaledVector(this._tangent, tangAccel * subDt);
            latestLongAccel = tangAccel;

            if (ctrl.throttle > 0.2 && this.vel.z < 18 && this.pos.z < COURSE.SHORELINE_Z) {
              this.vel.z += 12 * subDt;
            }

            const latForce = THREE.MathUtils.clamp(-ctrl.steer * 28000 - this.pos.x * 1400, -PHYS.MU_SAND * N, PHYS.MU_SAND * N);
            this.vel.x += (latForce / PHYS.MASS) * subDt;
            this.vel.x *= Math.pow(0.08, subDt);
            latestLatAccel = latForce / PHYS.MASS;
          } else if (surf.type === 'water') {
            this.waterTime += subDt;
            const spd = Math.max(0, this.vel.z);
            const wettedCdA = 0.012 + 0.055 / (1 + spd * 0.035);
            const hydroDragForce = 0.5 * 1000 * wettedCdA * spd * spd + 4800;
            const brakeDrag = ctrl.brake * 18000;
            const decel = Math.min(58, (hydroDragForce + brakeDrag) / PHYS.MASS);
            const nextVz = Math.max(15.5, spd - decel * subDt);
            this.vel.z = nextVz;
            this.vel.y = 0;
            latestLongAccel = -decel;

            this.vel.x += (-ctrl.steer * 13.0 - this.pos.x * 0.9) * subDt;
            this.vel.x *= Math.pow(0.10, subDt);

            if ((this.waterTime > 2.4 && nextVz <= 22.0) || this.waterTime > 4.2) {
              this.finishRun();
            }
          }
        }
      } else {
        this.airTime += subDt;
        latestNormalG = 0.0;
        this.vel.x += (-ctrl.steer * 9.0 - this.pos.x * 0.08) * subDt;
        this.vel.x *= Math.pow(0.75, subDt);
      }

      // 3. INTEGRATE 3D POSITION VIA TRUE VELOCITY VECTOR
      this.pos.addScaledVector(this.vel, subDt);

      // Detect crossing the Final Launch Lip unconditionally
      if (!this.finalJumpLaunched && prevZ < COURSE.LAUNCH_Z && this.pos.z >= COURSE.LAUNCH_Z) {
        const alreadyFlying = !this.grounded && this.airTime > 0.3;
        this.finalJumpLaunched = true;
        this.grounded = false;
        this.surface = 'air';
        if (!alreadyFlying) {
          this.airTime = 0;
          this.jumpStartZ = COURSE.LAUNCH_Z;
          this.pitchVel = THREE.MathUtils.clamp(this.pitchVel + 0.08, -0.3, 0.35);
          this.sound.triggerJumpLaunch();
          this.ui.showCallout('BALLISTIC SKY LAUNCH!');
          this.cameraShake = 0.45;
        }
        this.midAirSwooshPlayed = true;
      }

      // Lateral guardrail bounds on mega-ramp
      if (this.pos.z <= COURSE.LAUNCH_Z) {
        const maxLat = getDrivableHalfWidth(this.pos.z);
        if (Math.abs(this.pos.x) > maxLat) {
          this.pos.x = Math.sign(this.pos.x) * maxLat;
          this.vel.x *= -0.25;
        }
      } else {
        this.pos.x = THREE.MathUtils.clamp(this.pos.x, -85, 85);
      }

      // 4. COLLISION, NORMAL PROJECTION, WATER-SKIPPING, & LANDING IMPULSE RESOLUTION
      const surf = this.sampleSurface(this.pos.z);
      const invLen = 1 / Math.hypot(1, surf.slope);
      this._normal.set(0, invLen, -surf.slope * invLen);
      this._tangent.set(0, surf.slope * invLen, invLen);

      const contactTol = wasGrounded && this.grounded ? 0.075 : 0.02;
      const validDeckContact = surf.type !== 'road' || prevY >= surf.y - 10.0;

      if (validDeckContact && this.pos.y <= surf.y + contactTol) {
        const vn = this.vel.dot(this._normal); // Negative = colliding into surface

        if (wasGrounded && this.grounded && vn > 0.35 && this.pos.y > surf.y + 0.01) {
          this.grounded = false;
          this.surface = 'air';
          this.airTime = 0;
          this.jumpStartZ = this.pos.z;
          this.midAirSwooshPlayed = false;
        } else {
          this.pos.y = surf.y;
          const impactSpeed = Math.max(0, -vn);
          const wasAirborne = !wasGrounded || !this.grounded;

          if (wasAirborne && impactSpeed > 2.2) {
            // Real suspension impact compression + pitch slam impulse!
            this.suspensionVel -= Math.min(11.0, impactSpeed * 0.35);
            const surfPitch = Math.atan(surf.slope);
            this.pitchVel += THREE.MathUtils.clamp((surfPitch - this.pitch) * 6.5, -3.5, 3.5);
            this.cameraShake = Math.max(this.cameraShake, Math.min(1.25, impactSpeed * 0.036));
            const spdKmh = this.vel.length() * 3.6;

            // Record Final Jump telemetry on the FIRST impact after launching off Stage 5!
            if (this.finalJumpLaunched && !this.finalJumpRecorded) {
              this.finalJumpRecorded = true;
              this.finalJumpDistance = Math.max(0, this.pos.z - this.jumpStartZ);
              this.finalJumpAirTime = this.airTime;
              if (surf.type === 'water') {
                this.finalLandingZone = this.pos.z > COURSE.SHORELINE_Z + 450
                  ? '沖の海（スーパーオフショア着水）'
                  : '浅瀬の海（ダイレクト着水）';
              } else {
                this.finalLandingZone = '白い砂浜（ビーチ着地）';
              }
              this.ui.showCallout(
                `LANDED! ${Math.round(this.finalJumpDistance)}m · ${this.finalJumpAirTime.toFixed(2)}s`
              );
            }

            if (surf.type === 'road') {
              this.sound.triggerRoadLanding(impactSpeed);
              this.particles.emitRoadLandingBurst(this.pos, this.carRoot.quaternion, impactSpeed);
              if (this.airTime > 0.8) {
                const dist = Math.round(this.pos.z - this.jumpStartZ);
                this.ui.showCallout(`AIR LANDING! ${dist}m`);
              }
            } else if (surf.type === 'sand') {
              this.sound.triggerSandImpact(spdKmh);
              this.particles.emitSandPlume(this.pos, this.vel.length(), 52, subDt);
              if (!this.finalJumpRecorded) this.ui.showCallout('BEACH TOUCHDOWN!');
            } else if (surf.type === 'water') {
              this.sound.triggerWaterSplash(spdKmh);
              this.particles.emitWaterSplash(this.pos, this.vel.length(), 72, subDt);
              this.ui.showCallout(this.waterSkipCount === 0 ? 'WATER SKIP!' : 'OCEAN SPLASHDOWN!');
            }

            // Real physical restitution bounce (plus high-speed shallow-angle WATER SKIPPING!)
            if (surf.type === 'water' && this.waterSkipCount < 2 && this.vel.z > 95 && impactSpeed > 12) {
              // Real hydrodynamic skipping off the ocean surface at hyper-speed!
              this.waterSkipCount++;
              const skipLift = Math.min(26, impactSpeed * 0.42);
              this.vel.y = skipLift;
              this.vel.z *= 0.72; // Significant energy lost to gigantic water splash wall!
              this.pitchVel += 0.65; // Nose kicks upward off wave crest!
              this.grounded = false;
              this.surface = 'air';
              this.airTime = 0;
              this.jumpStartZ = this.pos.z;
              continue;
            }

            const restitution = surf.type === 'road' ? 0.16 : surf.type === 'sand' ? 0.11 : 0.0;
            const bounceVn = impactSpeed * restitution;
            if (bounceVn > 3.6) {
              this.vel.addScaledVector(this._normal, impactSpeed + bounceVn);
              this.grounded = false;
              this.surface = 'air';
              this.airTime = 0;
              this.jumpStartZ = this.pos.z;
              continue;
            }
          } else if (wasGrounded && this.surface === 'sand' && surf.type === 'water') {
            this.waterTime = 0;
            this.cameraShake = Math.max(this.cameraShake, 0.85);
            this.sound.triggerWaterSplash(this.vel.length() * 3.6);
            this.particles.emitWaterSplash(this.pos, this.vel.length(), 68, subDt);
            this.ui.showCallout('OCEAN SPLASHDOWN!');
          }

          if (vn < 0) {
            this.vel.addScaledVector(this._normal, -vn);
          }
          this.grounded = true;
          this.surface = surf.type;
          this.airTime = 0;
        }
      } else {
        if (wasGrounded && this.grounded) {
          this.grounded = false;
          this.surface = 'air';
          this.airTime = 0;
          this.jumpStartZ = this.pos.z;
          this.midAirSwooshPlayed = false;
        }
      }

      // Gate Whoosh Audio Triggers
      for (const gz of GATE_TRIGGERS) {
        if (prevZ < gz && this.pos.z >= gz && !this.passedGates.has(gz)) {
          this.passedGates.add(gz);
          this.sound.triggerGateWhoosh(this.vel.length() * 3.6);
          if (gz === COURSE.APEX_GATE_Z) {
            this.ui.showCallout('APEX · MACH SPEED!');
            this.cameraShake = Math.max(this.cameraShake, 0.42);
          }
        }
      }
    }

    // Store smoothed telemetry
    this.normalG = THREE.MathUtils.lerp(this.normalG, latestNormalG, Math.min(1, dt * 10));
    this.longAccel = THREE.MathUtils.lerp(this.longAccel, latestLongAccel, Math.min(1, dt * 10));
    this.latAccel = THREE.MathUtils.lerp(this.latAccel, latestLatAccel, Math.min(1, dt * 10));

    // Mid-course crest airtime swoosh & alert
    if (!this.grounded && !this.finalJumpLaunched && !this.midAirSwooshPlayed && this.airTime > 0.30) {
      this.midAirSwooshPlayed = true;
      this.sound.triggerJumpLaunch();
      if (this.pos.z > COURSE.SUMMIT_Z - 120 && this.pos.z < COURSE.APEX_GATE_Z) {
        this.ui.showCallout('CREST BALLISTIC AIRTIME!');
      }
    }

    // Damped spring-mass suspension ODE (k=72, c=11.5)
    const suspAccel = -72.0 * this.suspensionY - 11.5 * this.suspensionVel;
    this.suspensionVel += suspAccel * dt;
    this.suspensionY = THREE.MathUtils.clamp(this.suspensionY + this.suspensionVel * dt, -0.28, 0.18);

    // 5. TRUE ROTATIONAL RIGID-BODY ANGULAR DYNAMICS (tau = I * alpha)
    const speedMs = this.vel.length();
    const speedKmh = speedMs * 3.6;
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;
    const rhoNow = getAirDensity(this.pos.y);

    if (this.grounded) {
      const surf = this.sampleSurface(this.pos.z);
      const surfPitch = surf.type === 'water' ? 0.065 : Math.atan(surf.slope);
      slopeDeg = THREE.MathUtils.radToDeg(surfPitch);

      // Weight transfer pitch squat under acceleration (+pitch) and nose-dive under braking (-pitch)!
      const weightTransferTorque = PHYS.MASS * THREE.MathUtils.clamp(this.longAccel, -40, 35) * PHYS.CG_HEIGHT * 0.24;
      const springPitchTorque = 185000 * (surfPitch - this.pitch) - 24000 * this.pitchVel;
      const pitchAlpha = (springPitchTorque + weightTransferTorque) / PHYS.I_PITCH;
      this.pitchVel += pitchAlpha * dt;
      this.pitch = THREE.MathUtils.clamp(this.pitch + this.pitchVel * dt, -0.95, 0.85);

      // Lateral weight transfer body roll torque
      const targetRollTorque = -PHYS.MASS * THREE.MathUtils.clamp(this.latAccel, -30, 30) * PHYS.CG_HEIGHT * 0.18;
      const springRollTorque = -48000 * this.roll - 6800 * this.rollVel;
      const rollAlpha = (springRollTorque + targetRollTorque) / PHYS.I_ROLL;
      this.rollVel += rollAlpha * dt;
      this.roll = THREE.MathUtils.clamp(this.roll + this.rollVel * dt, -0.18, 0.18);

      this.yaw = THREE.MathUtils.lerp(this.yaw, this.vel.x * 0.011, Math.min(1, dt * 10));
    } else {
      // AIRBORNE: Real aerodynamic weathervane stability from GT rear wing & body!
      const velPitch = Math.atan2(this.vel.y, Math.max(8, this.vel.z));
      const qDyn = 0.5 * rhoNow * speedMs * speedMs;
      // Restoring torque aligns nose smoothly toward the ballistic flight path vector proportional to dynamic pressure!
      const aeroStiff = 0.26 * Math.min(qDyn, 26000) + 1800;
      const aeroDamp = 16.0 * rhoNow * Math.min(speedMs, 260) + 3200;
      const pitchTorque = aeroStiff * (velPitch - this.pitch) - aeroDamp * this.pitchVel;
      this.pitchVel += (pitchTorque / PHYS.I_PITCH) * dt;
      this.pitch = THREE.MathUtils.clamp(this.pitch + this.pitchVel * dt, -0.85, 0.72);
      slopeDeg = THREE.MathUtils.radToDeg(this.pitch);

      // Gentle aerodynamic roll trim
      const rollTorque = (-ctrl.steer * 1400 - 16000 * this.roll - 4200 * this.rollVel);
      this.rollVel += (rollTorque / PHYS.I_ROLL) * dt;
      this.roll = THREE.MathUtils.clamp(this.roll + this.rollVel * dt, -0.24, 0.24);
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.vel.x * 0.007, Math.min(1, dt * 4));
    }

    // Surface particles (wheelspin/uphill tire smoke, beach sand plumes, twin water rooster-tails)
    if (this.grounded && this.surface === 'road') {
      if (slopeDeg > 13 && ctrl.throttle > 0.35 && speedMs > 25) {
        smokeIntensity = Math.max(smokeIntensity, THREE.MathUtils.clamp(((slopeDeg - 11) / 18) * ctrl.throttle, 0.3, 1.0));
      }
      if (smokeIntensity > 0.02) {
        this.particles.emitRearSmoke(this.pos, this.carRoot.quaternion, speedMs, smokeIntensity, dt);
      }
    } else if (this.grounded && this.surface === 'sand') {
      this.particles.emitSandPlume(this.pos, speedMs, 0, dt);
    } else if (this.grounded && this.surface === 'water') {
      this.particles.emitWaterSplash(this.pos, speedMs, 0, dt);
    }

    // Update 8-speed gearbox & RPM
    this.updateGearAndRpm(speedKmh, ctrl.throttle, !this.grounded, dt);

    // Smoked round taillight brake glow
    if (this.tailLightGlowMat && this.tailLightGlowMat.emissive) {
      const targetGlow = ctrl.brake > 0.05 ? 4.8 : 1.3;
      this.tailLightGlowMat.emissiveIntensity = THREE.MathUtils.lerp(
        this.tailLightGlowMat.emissiveIntensity ?? 1.3,
        targetGlow,
        Math.min(1, dt * 14)
      );
    }

    // Wheel rotation & front wheel steering
    const wheelRadius = 0.33;
    const wheelSpeed = this.grounded ? speedMs : (speedMs * 0.40 + ctrl.throttle * 45);
    this.wheelSpin += (wheelSpeed / wheelRadius) * dt;
    const frontSteerAngle = -ctrl.steer * 0.22;
    if (this.wheels.fl) {
      this.wheels.fl.rotation.order = 'YXZ';
      this.wheels.fl.rotation.y = frontSteerAngle;
      this.wheels.fl.rotation.x = this.wheelSpin;
    }
    if (this.wheels.fr) {
      this.wheels.fr.rotation.order = 'YXZ';
      this.wheels.fr.rotation.y = frontSteerAngle;
      this.wheels.fr.rotation.x = this.wheelSpin;
    }
    if (this.wheels.rl) this.wheels.rl.rotation.x = this.wheelSpin;
    if (this.wheels.rr) this.wheels.rr.rotation.x = this.wheelSpin;

    // Stage transition callouts
    const stageInfo = getStageInfo(this.pos.z, this.surface, this.finalJumpLaunched);
    if (stageInfo.id !== this.lastStageId) {
      this.lastStageId = stageInfo.id;
      if (stageInfo.id === 2 || stageInfo.id === 3 || stageInfo.id === 4) {
        this.ui.showCallout(stageInfo.callout);
      }
    }

    // Real-time Web Audio synth
    this.sound.update({
      speedKmh,
      rpmNorm: this.rpmNorm,
      gear: this.gear,
      throttle: ctrl.throttle,
      brake: this.grounded ? ctrl.brake : 0,
      slopeDeg: this.grounded ? slopeDeg : 0,
      isAirborne: !this.grounded,
      surface: this.grounded ? this.surface : 'air',
      smokeIntensity: this.grounded ? smokeIntensity : 0,
      started: this.started,
      finished: this.finished
    }, dt);
  }

  finishRun() {
    if (this.finished) return;
    this.finished = true;
    this.sound.triggerFinishFanfare();
    this.ui.showFinishUI({
      elapsedSec: this.elapsed,
      topSpeedKmh: this.topSpeedKmh,
      jumpDistanceM: this.finalJumpDistance,
      jumpAirTimeSec: this.finalJumpAirTime,
      landingZone: this.finalLandingZone
    });
  }

  syncCarTransform() {
    this.carRoot.position.copy(this.pos);
    this.carRoot.rotation.order = 'YXZ';
    this.carRoot.rotation.y = this.yaw;
    this.carRoot.rotation.x = -this.pitch;
    this.carRoot.rotation.z = this.roll;
    this.carBodyPivot.position.y = this.suspensionY;
  }

  updateCamera(dt, totalTime) {
    const speedKmh = this.vel.length() * 3.6;

    if (!this.started && !this.finished) {
      const angle = Math.sin(totalTime * 0.25) * 0.42;
      const dist = 7.4;
      const targetCam = new THREE.Vector3(
        this.pos.x + Math.sin(angle) * dist,
        this.pos.y + 2.45,
        this.pos.z - Math.cos(angle) * dist
      );
      this.camPos.lerp(targetCam, Math.min(1, dt * 4));
      this.camLook.set(this.pos.x, this.pos.y + 1.15, this.pos.z + 12);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, 58, Math.min(1, dt * 4));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
      return;
    }

    if (this.finished) {
      const orbitAngle = totalTime * 0.45;
      const desired = new THREE.Vector3(
        this.pos.x + Math.sin(orbitAngle) * 10.5,
        this.pos.y + 4.4,
        this.pos.z - Math.cos(orbitAngle) * 10.5
      );
      this.camPos.lerp(desired, Math.min(1, dt * 2.5));
      this.camLook.lerp(new THREE.Vector3(this.pos.x, this.pos.y + 1.0, this.pos.z + 2), Math.min(1, dt * 4));
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, 60, Math.min(1, dt * 3));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
      return;
    }

    const isFinalFlight = this.finalJumpLaunched && !this.grounded;
    this.jumpCamBlend = THREE.MathUtils.lerp(
      this.jumpCamBlend,
      isFinalFlight ? 1.0 : 0.0,
      Math.min(1, dt * (isFinalFlight ? 1.55 : 4.2))
    );

    const isCrestAir = !this.grounded && !this.finalJumpLaunched && this.airTime > 0.12;
    this.crestCamBlend = THREE.MathUtils.lerp(
      this.crestCamBlend,
      isCrestAir ? 1.0 : 0.0,
      Math.min(1, dt * (isCrestAir ? 3.2 : 5.0))
    );

    const chaseDist = 7.8 + THREE.MathUtils.clamp((speedKmh - 200) / 800, 0, 1) * 2.1 + this.crestCamBlend * 2.8;
    const chaseHeight = 2.85 + Math.max(0, -this.pitch) * 2.2 + this.crestCamBlend * 2.5;
    const backDir = new THREE.Vector3(0, 0, -1).applyEuler(
      new THREE.Euler(-this.pitch * 0.50, this.yaw, 0, 'YXZ')
    );
    const normalCamPos = this.pos.clone()
      .addScaledVector(backDir, chaseDist)
      .add(new THREE.Vector3(0, chaseHeight, 0));

    const airCamPos = new THREE.Vector3(
      this.pos.x * 0.88,
      this.pos.y + 12.2,
      this.pos.z - 11.2
    );
    const desiredPos = normalCamPos.lerp(airCamPos, this.jumpCamBlend);

    const normalLook = new THREE.Vector3(
      this.pos.x * 0.82,
      this.pos.y + 1.4 + Math.sin(this.pitch) * 18 - this.crestCamBlend * 3.8,
      this.pos.z + 32
    );
    const airLook = new THREE.Vector3(
      this.pos.x * 0.65,
      this.pos.y - 16,
      this.pos.z + 42
    );
    const desiredLook = normalLook.lerp(airLook, this.jumpCamBlend);

    this.cameraShake = Math.max(0, this.cameraShake - dt * 1.9);
    const speedVib = speedKmh > 450 && this.grounded && this.surface === 'road'
      ? ((speedKmh - 450) / 600) * 0.11
      : 0;
    const totalShake = this.cameraShake * 0.48 + speedVib;
    if (totalShake > 0.002) {
      desiredPos.x += (Math.random() - 0.5) * totalShake;
      desiredPos.y += (Math.random() - 0.5) * totalShake;
    }

    this.camPos.lerp(desiredPos, Math.min(1, dt * 11));
    this.camLook.lerp(desiredLook, Math.min(1, dt * 12));
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);

    // Wide cinematic hyper-speed FOV scaling up to 100 deg at 1,000+ km/h!
    const speedNorm = THREE.MathUtils.clamp(speedKmh / 1020, 0, 1);
    const targetFov = 59 + Math.pow(speedNorm, 1.18) * 39 + this.jumpCamBlend * 4 + this.crestCamBlend * 3;
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, Math.min(1, dt * 6));
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
  }

  animate = () => {
    requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const totalTime = this.clock.elapsedTime;

    if (this.started && !this.finished) {
      this.elapsed += dt;
      const ctrl = this.ui.getControlState();
      this.stepPhysics(dt, ctrl);
      this.syncCarTransform();
    } else if (this.finished) {
      if (this.vel.z > 1.5) {
        this.vel.z = Math.max(0, this.vel.z - 14 * dt);
        this.pos.z += this.vel.z * dt;
        this.particles.emitWaterSplash(this.pos, this.vel.z * 0.6, 0, dt);
        this.syncCarTransform();
      }
      this.sound.update({
        speedKmh: this.vel.length() * 3.6,
        rpmNorm: 0.14,
        gear: 1,
        throttle: 0,
        brake: 0,
        slopeDeg: 0,
        isAirborne: false,
        surface: 'water',
        smokeIntensity: 0,
        started: true,
        finished: true
      }, dt);
    }

    this.world.update(dt, totalTime, this.pos);
    this.course.update(dt, this.pos, this.started);
    this.particles.update(dt);
    this.updateCamera(dt, totalTime);

    const stageInfo = getStageInfo(this.pos.z, this.surface, this.finalJumpLaunched);
    const progress = THREE.MathUtils.clamp(this.pos.z / COURSE.FINISH_Z, 0, 1);
    const liveJumpDist = !this.grounded ? Math.max(0, this.pos.z - this.jumpStartZ) : 0;
    const speedMs = this.vel.length();

    this.ui.update({
      stageId: stageInfo.id,
      stageName: stageInfo.name,
      progress,
      elapsed: this.elapsed,
      speedKmh: speedMs * 3.6,
      mach: speedMs / PHYS.SPEED_OF_SOUND,
      normalG: this.normalG,
      gear: this.gear,
      rpmNorm: this.rpmNorm,
      isAirborne: !this.grounded,
      airTime: this.airTime,
      liveJumpDist
    }, dt);

    this.renderer.render(this.scene, this.camera);
  };
}
