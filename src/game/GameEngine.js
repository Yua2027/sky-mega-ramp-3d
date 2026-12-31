import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  COURSE,
  getTrackY,
  getTrackSlope,
  getTrackPitchRad,
  getDrivableHalfWidth,
  getBeachGroundY,
  getBeachGroundSlope,
  getStageInfo
} from './CourseData.js';
import { WorldBuilder } from './WorldBuilder.js';
import { CourseBuilder } from './CourseBuilder.js';
import { ParticleSystem } from './Particles.js';

const GEAR_SPEED_BOUNDS = [0, 72, 138, 212, 294, 382, 485]; // 6-speed gearbox km/h bands
const GRAVITY = 20.0; // Unified 3D gravity (m/s^2) for crests, mid-course jumps, and final flight
const PHYSICS_SUBSTEPS = 4;

const GATE_TRIGGERS = [
  COURSE.INTRO_GATE_Z,
  COURSE.YELLOW_GATE_Z,
  COURSE.BLUE_GATE_1_Z,
  COURSE.BLUE_GATE_2_Z,
  COURSE.APEX_GATE_Z
];

export class GameEngine {
  constructor(container, soundEngine, controlsUI) {
    this.container = container;
    this.sound = soundEngine;
    this.ui = controlsUI;

    // Renderer configured for crisp sunny PBR reflections & zero whiteout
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

    // Scene & Camera with massive far clip plane (48 km) so coast, ocean, & sky NEVER clip
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.5,
      48000
    );

    // World, Course, and Pooled Particles
    this.world = new WorldBuilder(this.scene, this.renderer);
    this.world.build();

    this.course = new CourseBuilder(this.scene);
    this.course.build();

    this.particles = new ParticleSystem(this.scene);

    // Player Car Group & references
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

    // True 3D Newtonian Kinematics State
    this.pos = new THREE.Vector3(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.vel = new THREE.Vector3(0, 0, 0);
    this.grounded = true;
    this.surface = 'road'; // 'road' | 'air' | 'sand' | 'water'
    this.yaw = 0;
    this.pitch = getTrackPitchRad(COURSE.START_Z);
    this.roll = 0;

    // Suspension spring-damper state for tactile landing compression
    this.suspensionY = 0;
    this.suspensionVel = 0;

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

    this.gear = 1;
    this.rpmNorm = 0.16;
    this.cameraShake = 0;
    this.jumpCamBlend = 0;
    this.crestCamBlend = 0;

    // Camera smoothed state
    this.camPos = new THREE.Vector3(0, getTrackY(0) + 4.5, -11);
    this.camLook = new THREE.Vector3(0, getTrackY(0) + 2, 16);
    this.currentFov = 62;

    // Reusable scratch vectors to avoid GC churn inside sub-steps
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
    this.ui.showCallout('STAGE 1 · ORANGE BOOST RAMP');
  }

  resetRun(startImmediately = true) {
    this.started = startImmediately;
    this.finished = false;
    this.elapsed = 0;
    this.topSpeedKmh = 0;
    this.lastStageId = 1;
    this.passedGates.clear();

    const startPitch = getTrackPitchRad(COURSE.START_Z);
    const startSpeed = startImmediately ? 18 : 0;

    this.pos.set(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.vel.set(0, Math.sin(startPitch) * startSpeed, Math.cos(startPitch) * startSpeed);
    this.grounded = true;
    this.surface = 'road';
    this.yaw = 0;
    this.pitch = startPitch;
    this.roll = 0;
    this.suspensionY = 0;
    this.suspensionVel = 0;

    this.airTime = 0;
    this.jumpStartZ = 0;
    this.midAirSwooshPlayed = false;
    this.finalJumpLaunched = false;
    this.finalJumpRecorded = false;
    this.finalJumpDistance = 0;
    this.finalJumpAirTime = 0;
    this.finalLandingZone = '白い砂浜';
    this.waterTime = 0;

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

  /**
   * Queries the physical drivable surface directly underneath world coordinate (z).
   * Returns { y, slope, type: 'road' | 'sand' | 'water' } with unit normal & tangent.
   */
  sampleSurface(z) {
    if (z <= COURSE.LAUNCH_Z) {
      const y = getTrackY(z);
      const slope = getTrackSlope(z);
      return { y, slope, type: 'road' };
    }
    const beachY = getBeachGroundY(z);
    if (z >= COURSE.SHORELINE_Z && beachY <= 0.04) {
      // Shallow & deep ocean water plane at y = 0.0
      return { y: COURSE.OCEAN_Y, slope: 0, type: 'water' };
    }
    return { y: beachY, slope: getBeachGroundSlope(z), type: 'sand' };
  }

  updateGearAndRpm(speedKmh, throttle, isAirborne, dt) {
    let targetGear = 1;
    for (let g = 1; g <= 6; g++) {
      if (speedKmh >= GEAR_SPEED_BOUNDS[g - 1]) targetGear = g;
    }

    if (targetGear > this.gear && speedKmh > GEAR_SPEED_BOUNDS[this.gear] + 4) {
      this.gear = targetGear;
      if (this.started && !this.finished) this.sound.triggerShift(true);
    } else if (targetGear < this.gear && speedKmh < GEAR_SPEED_BOUNDS[this.gear - 1] - 10) {
      this.gear = targetGear;
      if (this.started && !this.finished) this.sound.triggerShift(false);
    }

    const lo = GEAR_SPEED_BOUNDS[this.gear - 1];
    const hi = GEAR_SPEED_BOUNDS[this.gear];
    const span = Math.max(25, hi - lo);
    let targetRpm = 0.20 + THREE.MathUtils.clamp((speedKmh - lo) / span, 0, 1) * 0.78;
    if (isAirborne) {
      // Unloaded free-revving RPM while tires are off the ground
      targetRpm = 0.28 + throttle * 0.56;
    } else if (speedKmh < 3) {
      targetRpm = 0.14 + throttle * 0.28;
    }
    this.rpmNorm = THREE.MathUtils.lerp(this.rpmNorm, THREE.MathUtils.clamp(targetRpm, 0.12, 1.0), Math.min(1, dt * 10));
  }

  /**
   * True 3D Newtonian sub-stepped physics simulation:
   * - No rail-locking to road height!
   * - Gravity & 3D velocity vector (vx, vy, vz) updated every sub-step.
   * - Drive, brake, friction, and normal reaction apply ONLY when tires touch a surface.
   * - Cresting a drop-off at high speed naturally launches tires into parabolic flight;
   *   using Mascon brakes keeps the car planted along the steep descent!
   */
  stepPhysics(dt, ctrl) {
    const subDt = dt / PHYSICS_SUBSTEPS;
    let smokeIntensity = 0;
    let slopeDeg = 0;
    let frameAirborned = false;

    for (let step = 0; step < PHYSICS_SUBSTEPS; step++) {
      const prevZ = this.pos.z;
      const prevY = this.pos.y;
      const wasGrounded = this.grounded;

      // 1. ALWAYS apply 3D Gravity & Aerodynamic Drag
      this.vel.y -= GRAVITY * subDt;

      const speed3D = this.vel.length();
      if (speed3D > 0.05) {
        // Aerodynamic drag calibrated so MAX throttle on level road balances ~402 km/h (~111.7 m/s)
        // Lower aero drag in free flight so horizontal momentum carries cleanly through the parabola!
        const aeroK = this.grounded ? 0.00295 : 0.00055;
        const dragMag = aeroK * speed3D * speed3D;
        const factor = Math.max(0, 1 - (dragMag * subDt) / speed3D);
        this.vel.multiplyScalar(factor);
      }

      // 2. Apply Ground Contact Forces ONLY when tires are touching a surface!
      if (this.grounded) {
        const surf = this.sampleSurface(this.pos.z);
        const invLen = 1 / Math.hypot(1, surf.slope);
        const tx = 0;
        const ty = surf.slope * invLen;
        const tz = 1 * invLen;
        this._tangent.set(tx, ty, tz);

        const forwardSpeed = this.vel.dot(this._tangent);
        const sinPitch = ty;

        if (surf.type === 'road') {
          // Twin-turbo engine drive force along road tangent
          const maxPowerAccel = 39.2;
          const lowSpeedBoost = ctrl.throttle * Math.max(0, 1 - Math.max(0, forwardSpeed) / 72) * 20.5;
          const driveForce = ctrl.throttle * maxPowerAccel + lowSpeedBoost;

          // Additional uphill climb grade load on Stage 3 steep climb (~28-31 deg) so speed settles ~242-254 km/h
          const steepLoadExtra = (this.pos.z < COURSE.SUMMIT_Z + 50 && sinPitch > 0.22)
            ? -(sinPitch - 0.22) * 42.5
            : 0;

          // High-speed plunge boost so diving down the -36 deg plunge hits 440-465 km/h!
          const plungeGravityBoost = sinPitch < -0.25 ? (-sinPitch - 0.25) * 16.0 : 0;

          // Mascon Brakes (B1/B2/B3) — strong & responsive so players can actively control crest liftoff!
          const brakeForce = forwardSpeed > 0.2 ? ctrl.brake * 78.0 : 0;
          const rolling = forwardSpeed > 0.2 ? 1.35 : 0;

          const tangAccel = driveForce + steepLoadExtra + plungeGravityBoost - brakeForce - rolling;
          this.vel.addScaledVector(this._tangent, tangAccel * subDt);

          // Prevent reversing backward down a hill while braking
          const newFwd = this.vel.dot(this._tangent);
          if (newFwd < 0 && ctrl.brake > 0) {
            this.vel.addScaledVector(this._tangent, -newFwd);
          }

          // Cap max grounded speed ~472 km/h (131 m/s)
          const cappedFwd = this.vel.dot(this._tangent);
          if (cappedFwd > 131) {
            this.vel.addScaledVector(this._tangent, 131 - cappedFwd);
          }

          // Lateral steering (-ctrl.steer maps screen-right to -X) + gentle centerline assist
          const steerAccel = -ctrl.steer * 38.0;
          const centerAssist = -this.pos.x * (ctrl.steer === 0 ? 5.2 : 1.3);
          this.vel.x += (steerAccel + centerAssist) * subDt;
          this.vel.x *= Math.pow(0.055, subDt);
        } else if (surf.type === 'sand') {
          // High-drag white sandy beach: rapidly decelerates high-speed landings toward ~130 km/h,
          // while still letting slow landings drive down into the turquoise ocean!
          const spd = Math.max(0, forwardSpeed);
          const sandDrag = spd > 36
            ? 14.0 + (spd - 36) * 0.62
            : 4.2 + spd * 0.08;
          const sandDrive = ctrl.throttle * 18.0 + (spd < 28 ? 8.0 : 0);
          const sandBrake = spd > 0.5 ? ctrl.brake * 42.0 : 0;
          this.vel.addScaledVector(this._tangent, (sandDrive - sandDrag - sandBrake) * subDt);

          if (this.vel.z < 12 && this.pos.z < COURSE.SHORELINE_Z) {
            this.vel.z = Math.max(this.vel.z, 14);
          }

          this.vel.x += (-ctrl.steer * 22.0 - this.pos.x * 0.9) * subDt;
          this.vel.x *= Math.pow(0.08, subDt);
        } else if (surf.type === 'water') {
          // Turquoise shallow / offshore ocean hydrodynamic drag -> slows down to ~60-70 km/h!
          this.waterTime += subDt;
          const spd = Math.max(0, this.vel.z);
          const waterDrag = 7.5 + Math.max(0, spd - 16.5) * 0.72 + ctrl.brake * 18.0;
          const nextVz = Math.max(15.5, spd - waterDrag * subDt);
          this.vel.z = nextVz;
          this.vel.y = 0;

          this.vel.x += (-ctrl.steer * 14.0 - this.pos.x * 1.1) * subDt;
          this.vel.x *= Math.pow(0.10, subDt);

          // Finish cleanly once car has splashed through the shallow/offshore sea and slowed to ~60-72 km/h!
          if ((this.waterTime > 2.3 && nextVz <= 20.5) || this.waterTime > 3.6 || this.pos.z >= COURSE.FINISH_Z + 420) {
            this.finishRun();
          }
        }
      } else {
        // AIRBORNE: Pure 3D ballistic parabola + very light aerodynamic lateral trim
        this.airTime += subDt;
        this.vel.x += (-ctrl.steer * 10.0 - this.pos.x * 0.14) * subDt;
        this.vel.x *= Math.pow(0.65, subDt);
      }

      // 3. Integrate 3D Position via True Velocity Vector (NO rail snapping!)
      this.pos.addScaledVector(this.vel, subDt);

      // Detect crossing the Final Giant Jump Ramp lip cleanly (unconditional, even if micro-hopping!)
      if (!this.finalJumpLaunched && prevZ < COURSE.LAUNCH_Z && this.pos.z >= COURSE.LAUNCH_Z) {
        this.finalJumpLaunched = true;
        this.grounded = false;
        this.surface = 'air';
        this.airTime = 0;
        this.jumpStartZ = COURSE.LAUNCH_Z;
        this.midAirSwooshPlayed = true;
        this.sound.triggerJumpLaunch();
        this.ui.showCallout('MEGA SKY JUMP!');
        this.cameraShake = 0.42;
      }

      // Lateral containment walls on mega-ramp (prevents frustrating side-falls while allowing full vertical air-time!)
      if (this.pos.z <= COURSE.LAUNCH_Z) {
        const maxLat = getDrivableHalfWidth(this.pos.z);
        if (Math.abs(this.pos.x) > maxLat) {
          this.pos.x = Math.sign(this.pos.x) * maxLat;
          this.vel.x *= -0.25;
        }
      } else {
        this.pos.x = THREE.MathUtils.clamp(this.pos.x, -55, 55);
      }

      // 4. Surface Contact Detection, Natural Crest Liftoff, & Landing Resolution
      const surf = this.sampleSurface(this.pos.z);
      const invLen = 1 / Math.hypot(1, surf.slope);
      this._normal.set(0, 1 * invLen, -surf.slope * invLen);
      this._tangent.set(0, surf.slope * invLen, 1 * invLen);

      const contactTol = wasGrounded ? 0.075 : 0.02;
      const validDeckContact = surf.type !== 'road' || prevY >= surf.y - 8.0;

      if (validDeckContact && this.pos.y <= surf.y + contactTol) {
        const vn = this.vel.dot(this._normal); // Negative = moving into surface

        // If grounded and moving away from surface faster than gravity pulls down, LIFT OFF!
        if (wasGrounded && vn > 0.35 && this.pos.y > surf.y + 0.01) {
          this.grounded = false;
          this.surface = 'air';
          this.airTime = 0;
          this.jumpStartZ = this.pos.z;
          this.midAirSwooshPlayed = false;
          frameAirborned = true;
        } else {
          // Physical surface contact!
          this.pos.y = surf.y;
          const impactSpeed = Math.max(0, -vn);
          const wasAirborne = !wasGrounded;

          if (wasAirborne && impactSpeed > 2.2) {
            // Tactile suspension compression & camera thump!
            this.suspensionVel -= Math.min(9.8, impactSpeed * 0.34);
            this.cameraShake = Math.max(this.cameraShake, Math.min(1.15, impactSpeed * 0.036));
            const spdKmh = this.vel.length() * 3.6;

            // Record Final Jump telemetry on the FIRST landing after launching off Stage 5!
            if (this.finalJumpLaunched && !this.finalJumpRecorded) {
              this.finalJumpRecorded = true;
              this.finalJumpDistance = Math.max(0, this.pos.z - COURSE.LAUNCH_Z);
              this.finalJumpAirTime = this.airTime;
              if (surf.type === 'water') {
                this.finalLandingZone = this.pos.z > COURSE.SHORELINE_Z + 180
                  ? '沖の海（オフショア着水）'
                  : '浅瀬の海（ダイレクト着水）';
              } else {
                this.finalLandingZone = '白い砂浜（ビーチ着地）';
              }
              this.ui.showCallout(
                `LANDED! ${Math.round(this.finalJumpDistance)}m · ${this.finalJumpAirTime.toFixed(2)}s`
              );
            }

            // Surface-specific impact audio & particles!
            if (surf.type === 'road') {
              this.sound.triggerRoadLanding(impactSpeed);
              this.particles.emitRoadLandingBurst(this.pos, this.carRoot.quaternion, impactSpeed);
              if (this.airTime > 0.75) {
                const dist = Math.round(this.pos.z - this.jumpStartZ);
                this.ui.showCallout(`AIR LANDING! ${dist}m`);
              }
            } else if (surf.type === 'sand') {
              this.sound.triggerSandImpact(spdKmh);
              this.particles.emitSandPlume(this.pos, this.vel.length(), 48, subDt);
              if (!this.finalJumpRecorded) this.ui.showCallout('BEACH TOUCHDOWN!');
            } else if (surf.type === 'water') {
              this.sound.triggerWaterSplash(spdKmh);
              this.particles.emitWaterSplash(this.pos, this.vel.length(), 68, subDt);
              this.ui.showCallout('OCEAN SPLASHDOWN!');
            }

            // Light physical bounce restitution on hard road/sand impacts
            const restitution = surf.type === 'road' ? 0.16 : surf.type === 'sand' ? 0.11 : 0.0;
            const bounceVn = impactSpeed * restitution;
            if (bounceVn > 3.6) {
              this.vel.addScaledVector(this._normal, impactSpeed + bounceVn);
              this.grounded = false;
              this.surface = 'air';
              this.airTime = 0; // Reset airTime so micro-bounce doesn't double-count the main jump!
              this.jumpStartZ = this.pos.z;
              continue;
            }
          } else if (wasGrounded && this.surface === 'sand' && surf.type === 'water') {
            this.waterTime = 0;
            this.cameraShake = Math.max(this.cameraShake, 0.82);
            this.sound.triggerWaterSplash(this.vel.length() * 3.6);
            this.particles.emitWaterSplash(this.pos, this.vel.length(), 64, subDt);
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
        // Tires are physically in mid-air above the surface!
        if (wasGrounded) {
          this.grounded = false;
          this.surface = 'air';
          this.airTime = 0;
          this.jumpStartZ = this.pos.z;
          this.midAirSwooshPlayed = false;
          frameAirborned = true;
        }
      }

      // Check Gate Whoosh Audio Triggers (works whether grounded OR flying through a gate!)
      for (const gz of GATE_TRIGGERS) {
        if (prevZ < gz && this.pos.z >= gz && !this.passedGates.has(gz)) {
          this.passedGates.add(gz);
          this.sound.triggerGateWhoosh(this.vel.length() * 3.6);
          if (gz === COURSE.APEX_GATE_Z) {
            this.ui.showCallout('APEX · FULL SPEED!');
            this.cameraShake = Math.max(this.cameraShake, 0.36);
          }
        }
      }
    }

    // Play subtle airy launch swoosh on significant mid-course crest leaps (e.g. Stage 3 summit leap!)
    if (!this.grounded && !this.finalJumpLaunched && !this.midAirSwooshPlayed && this.airTime > 0.28) {
      this.midAirSwooshPlayed = true;
      this.sound.triggerJumpLaunch();
      if (this.pos.z > COURSE.SUMMIT_Z - 40 && this.pos.z < COURSE.APEX_GATE_Z) {
        this.ui.showCallout('CREST AIRTIME!');
      }
    }

    // Update damped suspension spring-mass oscillation
    const springK = 68.0;
    const damperC = 11.5;
    const suspAccel = -springK * this.suspensionY - damperC * this.suspensionVel;
    this.suspensionVel += suspAccel * dt;
    this.suspensionY = THREE.MathUtils.clamp(this.suspensionY + this.suspensionVel * dt, -0.26, 0.16);

    // Update car pitch, yaw, and body roll naturally from 3D velocity & surface!
    const speedMs = this.vel.length();
    const speedKmh = speedMs * 3.6;
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;

    if (this.grounded) {
      const surf = this.sampleSurface(this.pos.z);
      const targetPitch = surf.type === 'water' ? 0.055 : Math.atan(surf.slope);
      slopeDeg = THREE.MathUtils.radToDeg(targetPitch);
      this.pitch = THREE.MathUtils.lerp(this.pitch, targetPitch, Math.min(1, dt * 15));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.vel.x * 0.012, Math.min(1, dt * 10));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.048, Math.min(1, dt * 10));
    } else {
      // Airborne: nose smoothly pitches from launch angle downward along the ballistic velocity vector!
      const velPitch = Math.atan2(this.vel.y, Math.max(8, this.vel.z));
      // Slight gentle nose-down gravity torque during extended flights
      const targetAirPitch = THREE.MathUtils.clamp(velPitch * 0.85, -0.68, 0.52);
      slopeDeg = THREE.MathUtils.radToDeg(this.pitch);
      this.pitch = THREE.MathUtils.lerp(this.pitch, targetAirPitch, Math.min(1, dt * 3.2));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.vel.x * 0.008, Math.min(1, dt * 5));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.14, Math.min(1, dt * 5));
    }

    // Continuous surface particles (rear tire smoke on steep climb, sand plumes on beach, twin ocean spray!)
    if (this.grounded && this.surface === 'road') {
      if (slopeDeg > 13 && ctrl.throttle > 0.35 && speedMs > 22) {
        smokeIntensity = THREE.MathUtils.clamp(((slopeDeg - 11) / 18) * ctrl.throttle, 0.25, 1.0);
      } else if (ctrl.throttle > 0.85 && speedMs > 8 && speedMs < 55) {
        smokeIntensity = 0.65;
      }
      if (smokeIntensity > 0.02) {
        this.particles.emitRearSmoke(this.pos, this.carRoot.quaternion, speedMs, smokeIntensity, dt);
      }
    } else if (this.grounded && this.surface === 'sand') {
      this.particles.emitSandPlume(this.pos, speedMs, 0, dt);
    } else if (this.grounded && this.surface === 'water') {
      this.particles.emitWaterSplash(this.pos, speedMs, 0, dt);
    }

    // Update gears & RPM
    this.updateGearAndRpm(speedKmh, ctrl.throttle, !this.grounded, dt);

    // Brighten smoked taillights when braking!
    if (this.tailLightGlowMat && this.tailLightGlowMat.emissive) {
      const targetGlow = ctrl.brake > 0.05 ? 4.8 : 1.3;
      this.tailLightGlowMat.emissiveIntensity = THREE.MathUtils.lerp(
        this.tailLightGlowMat.emissiveIntensity ?? 1.3,
        targetGlow,
        Math.min(1, dt * 14)
      );
    }

    // Spin wheels (slows down smoothly when airborne unless throttling!) & steer front wheels
    const wheelRadius = 0.33;
    const wheelSpeed = this.grounded ? speedMs : (speedMs * 0.45 + ctrl.throttle * 38);
    this.wheelSpin += (wheelSpeed / wheelRadius) * dt;
    const frontSteerAngle = -ctrl.steer * 0.24;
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

    // Update Web Audio real-time synth (drops road/load instantly whenever airborne!)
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

    return frameAirborned;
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
    this.carRoot.rotation.x = -this.pitch - this.suspensionY * 0.24;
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

    // 1. Final Sky Jump dramatic overhead-rear aerial view looking down over roof & GT wing at beach/ocean!
    const isFinalFlight = this.finalJumpLaunched && !this.grounded;
    this.jumpCamBlend = THREE.MathUtils.lerp(
      this.jumpCamBlend,
      isFinalFlight ? 1.0 : 0.0,
      Math.min(1, dt * (isFinalFlight ? 1.65 : 4.2))
    );

    // 2. Mid-course Crest Leap camera lift so player feels the massive gap below tires!
    const isCrestAir = !this.grounded && !this.finalJumpLaunched && this.airTime > 0.12;
    this.crestCamBlend = THREE.MathUtils.lerp(
      this.crestCamBlend,
      isCrestAir ? 1.0 : 0.0,
      Math.min(1, dt * (isCrestAir ? 3.2 : 5.0))
    );

    const chaseDist = 7.8 + THREE.MathUtils.clamp((speedKmh - 180) / 280, 0, 1) * 1.5 + this.crestCamBlend * 2.6;
    const chaseHeight = 2.85 + Math.max(0, -this.pitch) * 2.0 + this.crestCamBlend * 2.4;
    const backDir = new THREE.Vector3(0, 0, -1).applyEuler(
      new THREE.Euler(-this.pitch * 0.52, this.yaw, 0, 'YXZ')
    );
    const normalCamPos = this.pos.clone()
      .addScaledVector(backDir, chaseDist)
      .add(new THREE.Vector3(0, chaseHeight, 0));

    // Scenic sweeping aerial rear-overhead angle during final sky flight
    // Shows car roof, rear wing, green coastal hills, golden-white beach, turquoise surf, & deep blue ocean!
    const airCamPos = new THREE.Vector3(
      this.pos.x * 0.88,
      this.pos.y + 11.5,
      this.pos.z - 10.5
    );
    const desiredPos = normalCamPos.lerp(airCamPos, this.jumpCamBlend);

    const normalLook = new THREE.Vector3(
      this.pos.x * 0.82,
      this.pos.y + 1.4 + Math.sin(this.pitch) * 16 - this.crestCamBlend * 3.5,
      this.pos.z + 28
    );
    const airLook = new THREE.Vector3(
      this.pos.x * 0.65,
      this.pos.y - 16,
      this.pos.z + 38
    );
    const desiredLook = normalLook.lerp(airLook, this.jumpCamBlend);

    // Impact shake + subtle high-speed road vibration
    this.cameraShake = Math.max(0, this.cameraShake - dt * 1.9);
    const speedVib = speedKmh > 330 && this.grounded && this.surface === 'road'
      ? ((speedKmh - 330) / 150) * 0.08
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

    const speedNorm = THREE.MathUtils.clamp(speedKmh / 460, 0, 1);
    const targetFov = 59 + Math.pow(speedNorm, 1.35) * 32 + this.jumpCamBlend * 5 + this.crestCamBlend * 4;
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

    this.ui.update({
      stageId: stageInfo.id,
      stageName: stageInfo.name,
      progress,
      elapsed: this.elapsed,
      speedKmh: this.vel.length() * 3.6,
      gear: this.gear,
      rpmNorm: this.rpmNorm,
      isAirborne: !this.grounded,
      airTime: this.airTime,
      liveJumpDist
    }, dt);

    this.renderer.render(this.scene, this.camera);
  };
}
