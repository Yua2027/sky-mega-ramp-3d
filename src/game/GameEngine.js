import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  COURSE,
  getTrackY,
  getTrackPitchRad,
  getDrivableHalfWidth,
  getBeachGroundY,
  getStageInfo
} from './CourseData.js';
import { WorldBuilder } from './WorldBuilder.js';
import { CourseBuilder } from './CourseBuilder.js';
import { ParticleSystem } from './Particles.js';

const GEAR_SPEED_BOUNDS = [0, 72, 138, 212, 294, 382, 485]; // 6-speed gearbox km/h bands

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

    // Renderer configured for crisp sunny PBR reflections & mobile 60fps
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    // Scene & Camera
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.4,
      19000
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

    // Build instant placeholder car until GLB finishes loading
    this.installFallbackPlayerCar();
    this.loadBlenderModels();

    // Game & Physics State
    this.started = false;
    this.finished = false;
    this.elapsed = 0;
    this.topSpeedKmh = 0;
    this.lastStageId = 1;
    this.passedGates = new Set();

    // Car kinematics
    this.pos = new THREE.Vector3(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.speedMs = 0; // forward speed along road/ground in m/s
    this.vel = new THREE.Vector3(); // 3D velocity vector when airborne
    this.lateralVel = 0;
    this.yaw = 0;
    this.pitch = getTrackPitchRad(COURSE.START_Z);
    this.roll = 0;
    this.surface = 'road'; // 'road' | 'air' | 'sand' | 'water'
    this.airTime = 0;
    this.waterTime = 0;
    this.gear = 1;
    this.rpmNorm = 0.16;
    this.cameraShake = 0;
    this.jumpCamBlend = 0;

    // Camera smoothed state
    this.camPos = new THREE.Vector3(0, getTrackY(0) + 4.5, -11);
    this.camLook = new THREE.Vector3(0, getTrackY(0) + 2, 16);
    this.currentFov = 62;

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

    // Load sculpted Blender A80 Supra Gloss Black Coupe
    loader.load(
      './models/supra_a80.glb',
      (gltf) => {
        const model = gltf.scene;
        // Clear fallback placeholder
        while (this.carBodyPivot.children.length > 0) {
          this.carBodyPivot.remove(this.carBodyPivot.children[0]);
        }

        // Enhance PBR materials & bind animated wheel / smoked taillight references
        model.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            const matName = child.material?.name || '';
            if (matName.includes('BodyPaint')) {
              child.material.envMapIntensity = 1.65;
              if ('clearcoat' in child.material) {
                child.material.clearcoat = 1.0;
                child.material.clearcoatRoughness = 0.03;
              }
            } else if (matName.includes('GlassTint')) {
              child.material.envMapIntensity = 1.9;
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

    // Load Blender Traffic Car GLB for all colorful roadside & summit cars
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

    this.pos.set(0, getTrackY(COURSE.START_Z), COURSE.START_Z);
    this.speedMs = startImmediately ? 18 : 0; // Snappy rolling launch on start!
    this.vel.set(0, 0, this.speedMs);
    this.lateralVel = 0;
    this.yaw = 0;
    this.pitch = getTrackPitchRad(COURSE.START_Z);
    this.roll = 0;
    this.surface = 'road';
    this.airTime = 0;
    this.waterTime = 0;
    this.gear = 1;
    this.rpmNorm = 0.18;
    this.cameraShake = 0;
    this.jumpCamBlend = 0;

    this.course.reset();
    this.particles.reset();
    this.sound.reset();
    this.syncCarTransform();

    if (startImmediately) {
      this.camPos.set(0, this.pos.y + 3.2, this.pos.z - 8.2);
      this.camLook.set(0, this.pos.y + 1.4, this.pos.z + 24);
    }
  }

  updateGearAndRpm(speedKmh, throttle, isAirborne, dt) {
    let targetGear = 1;
    for (let g = 1; g <= 6; g++) {
      if (speedKmh >= GEAR_SPEED_BOUNDS[g - 1]) targetGear = g;
    }

    // Small hysteresis to avoid rapid gear chatter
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
      targetRpm = 0.35 + throttle * 0.52;
    } else if (speedKmh < 3) {
      targetRpm = 0.14 + throttle * 0.28;
    }
    this.rpmNorm = THREE.MathUtils.lerp(this.rpmNorm, THREE.MathUtils.clamp(targetRpm, 0.12, 1.0), Math.min(1, dt * 10));
  }

  stepPhysics(dt, ctrl) {
    const prevZ = this.pos.z;
    let smokeIntensity = 0;
    let slopeDeg = 0;

    if (this.surface === 'road') {
      const pitchRad = getTrackPitchRad(this.pos.z);
      slopeDeg = THREE.MathUtils.radToDeg(pitchRad);
      const sinPitch = Math.sin(pitchRad);
      const cosPitch = Math.cos(pitchRad);

      // Compute stage-tuned target cruising & top speeds so every stage matches authentic feel!
      // Stage 1: ramps rapidly to ~395 km/h
      // Stage 2: cruises smoothly ~390-405 km/h
      // Stage 3: steep skyward climb pulls speed down to ~242-255 km/h at MAX throttle!
      // Stage 4: steep ocean plunge rockets speed up to 440-465 km/h!
      // Stage 5 ramp lip: enters jump at ~415-445 km/h!
      const maxPowerAccel = 39.5; // High-output twin-turbo thrust (~402 km/h level cruising)
      const throttleForce = ctrl.throttle * maxPowerAccel;

      // Extra launch punch at low speed so Stage 1 leaps quickly toward 400 km/h
      const lowSpeedBoost = ctrl.throttle * Math.max(0, 1 - this.speedMs / 75) * 20.0;

      // Gravity along slope (tuned so ~30 deg climb settles around 243-252 km/h at MAX throttle,
      // and ~-35 deg plunge rockets to 445-462 km/h!)
      const gravityEffect = sinPitch > 0
        ? -sinPitch * 47.2
        : -sinPitch * 27.5;

      // Aerodynamic drag proportional to v^2
      const aeroDrag = 0.00295 * this.speedMs * this.speedMs;

      // Braking force (B1/B2/B3)
      const brakeForce = ctrl.brake * 64.0;

      // Gentle rolling friction
      const rolling = this.speedMs > 0.2 ? 1.35 : 0;

      // Final jump ramp boost so car blasts off the sky lip over 405+ km/h!
      let launchAssist = 0;
      if (this.pos.z > COURSE.JUMP_RAMP_START_Z && this.speedMs < 117) {
        launchAssist = 48.0;
      }

      const netAccel = throttleForce + lowSpeedBoost + gravityEffect - aeroDrag - brakeForce - rolling + launchAssist;
      this.speedMs = THREE.MathUtils.clamp(this.speedMs + netAccel * dt, 0, 128.5); // Cap ~462.6 km/h

      // Advance along track surface (arc step -> horizontal dz)
      const dz = this.speedMs * cosPitch * dt;
      this.pos.z += dz;

      // Steering with smooth lane-centering assist so players never fall off the sky ramp!
      // Facing +Z with +Y up: screen-right is -X, screen-left is +X.
      const maxLat = getDrivableHalfWidth(this.pos.z);
      const steerAccel = -ctrl.steer * 36.0;
      const centerAssist = -this.pos.x * (ctrl.steer === 0 ? 5.2 : 1.4);
      this.lateralVel += (steerAccel + centerAssist) * dt;
      this.lateralVel *= Math.pow(0.06, dt); // snappy lateral damping
      this.pos.x += this.lateralVel * dt;

      if (Math.abs(this.pos.x) > maxLat) {
        this.pos.x = Math.sign(this.pos.x) * maxLat;
        this.lateralVel *= -0.25;
      }

      // Compute car pitch, subtle body roll, and yaw
      this.pitch = THREE.MathUtils.lerp(this.pitch, pitchRad, Math.min(1, dt * 14));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.lateralVel * 0.012, Math.min(1, dt * 10));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.045, Math.min(1, dt * 10));

      // Detect rear tire smoke & exhaust mist on steep climb or hard launch acceleration!
      if (slopeDeg > 13 && ctrl.throttle > 0.35 && this.speedMs > 25) {
        smokeIntensity = THREE.MathUtils.clamp(((slopeDeg - 11) / 18) * ctrl.throttle, 0.25, 1.0);
      } else if (ctrl.throttle > 0.85 && this.speedMs > 8 && this.speedMs < 55) {
        smokeIntensity = 0.65;
      }

      // Check Gate Whoosh Audio Triggers
      for (const gz of GATE_TRIGGERS) {
        if (prevZ < gz && this.pos.z >= gz && !this.passedGates.has(gz)) {
          this.passedGates.add(gz);
          this.sound.triggerGateWhoosh(this.speedMs * 3.6);
          if (gz === COURSE.APEX_GATE_Z) {
            this.ui.showCallout('APEX · FULL SPEED!');
            this.cameraShake = 0.38;
          }
        }
      }

      // Check Launch off the Final Giant Jump Ramp!
      if (this.pos.z >= COURSE.LAUNCH_Z) {
        const launchPitch = getTrackPitchRad(COURSE.LAUNCH_Z);
        // Ensure a thrilling >410 km/h high-altitude trajectory straight onto the gleaming white beach!
        const launchSpeed = Math.max(this.speedMs, 114);
        this.speedMs = launchSpeed;
        this.surface = 'air';
        this.airTime = 0;
        this.vel.set(
          this.lateralVel * 0.35,
          Math.sin(launchPitch) * launchSpeed,
          Math.cos(launchPitch) * launchSpeed
        );
        this.pos.y = getTrackY(COURSE.LAUNCH_Z);
        this.sound.triggerJumpLaunch();
        this.ui.showCallout('MEGA SKY JUMP!');
        this.cameraShake = 0.45;
      } else {
        this.pos.y = getTrackY(this.pos.z);
      }
    } else if (this.surface === 'air') {
      // High-altitude panoramic sky flight!
      this.airTime += dt;
      const airGravity = 31.0; // Tuned for ~6.0s dramatic parabolic glide onto the white beach
      this.vel.y -= airGravity * dt;

      // Subtle mid-air aerodynamic lateral trimming toward center beach
      this.vel.x += (-ctrl.steer * 14.0 - this.pos.x * 0.18) * dt;
      this.vel.x *= Math.pow(0.45, dt);

      this.pos.addScaledVector(this.vel, dt);
      this.pos.x = THREE.MathUtils.clamp(this.pos.x, -48, 48);

      // Car nose gracefully follows parabolic flight arc
      const flightPitch = Math.atan2(this.vel.y, Math.max(10, this.vel.z)) * 0.72;
      this.pitch = THREE.MathUtils.lerp(this.pitch, flightPitch, Math.min(1, dt * 4.5));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.vel.x * 0.008, Math.min(1, dt * 6));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.14, Math.min(1, dt * 6));

      this.speedMs = Math.hypot(this.vel.z, this.vel.y * 0.45);
      slopeDeg = THREE.MathUtils.radToDeg(this.pitch);

      // Check Touchdown on the White Sandy Beach!
      const beachY = getBeachGroundY(this.pos.z);
      if (this.pos.y <= beachY) {
        this.pos.y = beachY;
        this.surface = this.pos.z >= COURSE.SHORELINE_Z ? 'water' : 'sand';
        this.speedMs = Math.max(this.vel.z, 92);
        this.lateralVel = this.vel.x * 0.4;
        this.pitch = -0.02;
        this.cameraShake = 0.95;

        if (this.surface === 'sand') {
          this.sound.triggerSandImpact(this.speedMs * 3.6);
          this.particles.emitSandPlume(this.pos, this.speedMs, 42, dt);
          this.ui.showCallout('BEACH TOUCHDOWN!');
        } else {
          this.sound.triggerWaterSplash(this.speedMs * 3.6);
          this.particles.emitWaterSplash(this.pos, this.speedMs, 55, dt);
        }
      }
    } else if (this.surface === 'sand') {
      // High-speed white sand beach touchdown -> steep deceleration into ~130 km/h range!
      const distToShore = Math.max(1, COURSE.SHORELINE_Z - this.pos.z);
      // Dynamically guide deceleration so car reaches the ocean shoreline around 128-138 km/h (~36-38 m/s)!
      const targetShoreSpeed = 37.5; // 135 km/h
      const requiredDecel = this.speedMs > targetShoreSpeed
        ? (this.speedMs * this.speedMs - targetShoreSpeed * targetShoreSpeed) / (2 * distToShore)
        : 0;
      const sandDecel = Math.max(14.0, Math.min(48.0, requiredDecel)) + ctrl.brake * 18.0;
      const sandDrive = ctrl.throttle * 6.5;

      this.speedMs = Math.max(26, this.speedMs + (sandDrive - sandDecel) * dt);
      this.pos.z += this.speedMs * dt;
      this.pos.y = getBeachGroundY(this.pos.z);

      // Steer gently across beach
      this.lateralVel += (-ctrl.steer * 22.0 - this.pos.x * 1.2) * dt;
      this.lateralVel *= Math.pow(0.08, dt);
      this.pos.x = THREE.MathUtils.clamp(this.pos.x + this.lateralVel * dt, -36, 36);

      this.pitch = THREE.MathUtils.lerp(this.pitch, -0.025, Math.min(1, dt * 10));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.lateralVel * 0.014, Math.min(1, dt * 8));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.05, Math.min(1, dt * 8));

      // Continuous thick sand dust plumes!
      this.particles.emitSandPlume(this.pos, this.speedMs, 0, dt);

      // Enter the turquoise shallow ocean!
      if (this.pos.z >= COURSE.SHORELINE_Z) {
        this.surface = 'water';
        this.waterTime = 0;
        this.cameraShake = 0.85;
        this.sound.triggerWaterSplash(this.speedMs * 3.6);
        this.particles.emitWaterSplash(this.pos, this.speedMs, 64, dt);
        this.ui.showCallout('OCEAN SPLASHDOWN!');
      }
    } else if (this.surface === 'water') {
      // Shallow turquoise ocean hydroplane deceleration from ~135 km/h down to ~62-68 km/h -> FINISH!
      this.waterTime += dt;
      const targetWaterEndSpeed = 18.2; // ~65.5 km/h
      const waterDrag = 5.4 + (this.speedMs - targetWaterEndSpeed) * 0.45 + ctrl.brake * 12.0;
      this.speedMs = Math.max(17.6, this.speedMs - Math.max(2.0, waterDrag) * dt);

      this.pos.z += this.speedMs * dt;
      this.pos.y = Math.max(-0.22, getBeachGroundY(this.pos.z) * 0.45);

      this.lateralVel += (-ctrl.steer * 14.0 - this.pos.x * 1.4) * dt;
      this.lateralVel *= Math.pow(0.1, dt);
      this.pos.x = THREE.MathUtils.clamp(this.pos.x + this.lateralVel * dt, -26, 26);

      // Subtle nose-up hydroplane trim!
      this.pitch = THREE.MathUtils.lerp(this.pitch, 0.055, Math.min(1, dt * 6));
      this.yaw = THREE.MathUtils.lerp(this.yaw, this.lateralVel * 0.012, Math.min(1, dt * 6));
      this.roll = THREE.MathUtils.lerp(this.roll, -ctrl.steer * 0.05, Math.min(1, dt * 6));

      // Twin massive water rooster-tails shooting up on left & right of the car!
      this.particles.emitWaterSplash(this.pos, this.speedMs, 0, dt);

      // Trigger Finish once crossing the ocean finish line (at ~60-70 km/h)!
      if (this.pos.z >= COURSE.FINISH_Z || (this.waterTime > 2.6 && this.speedMs <= 19.8)) {
        this.finishRun();
      }
    }

    // Track peak speed
    const speedKmh = this.speedMs * 3.6;
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;

    // Update gears & RPM
    this.updateGearAndRpm(speedKmh, ctrl.throttle, this.surface === 'air', dt);

    // Emit rear tire smoke / exhaust haze particles
    if (smokeIntensity > 0.02) {
      this.particles.emitRearSmoke(this.pos, this.carRoot.quaternion, this.speedMs, smokeIntensity, dt);
    }

    // Brighten dark smoked taillights when braking!
    if (this.tailLightGlowMat && this.tailLightGlowMat.emissive) {
      const targetGlow = ctrl.brake > 0.05 ? 4.5 : 1.3;
      this.tailLightGlowMat.emissiveIntensity = THREE.MathUtils.lerp(
        this.tailLightGlowMat.emissiveIntensity ?? 1.3,
        targetGlow,
        Math.min(1, dt * 14)
      );
    }

    // Spin wheels & steer front wheels
    const wheelRadius = 0.33;
    this.wheelSpin += (this.speedMs / wheelRadius) * dt;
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
    const stageInfo = getStageInfo(this.pos.z, this.surface);
    if (stageInfo.id !== this.lastStageId) {
      this.lastStageId = stageInfo.id;
      if (stageInfo.id === 2 || stageInfo.id === 3 || stageInfo.id === 4) {
        this.ui.showCallout(stageInfo.callout);
      }
    }

    // Update Web Audio real-time synth
    this.sound.update({
      speedKmh,
      rpmNorm: this.rpmNorm,
      gear: this.gear,
      throttle: ctrl.throttle,
      brake: ctrl.brake,
      slopeDeg,
      isAirborne: this.surface === 'air',
      surface: this.surface,
      smokeIntensity,
      started: this.started,
      finished: this.finished
    }, dt);
  }

  finishRun() {
    if (this.finished) return;
    this.finished = true;
    this.sound.triggerFinishFanfare();
    this.ui.showFinishUI(this.elapsed, this.topSpeedKmh);
  }

  syncCarTransform() {
    this.carRoot.position.copy(this.pos);
    this.carRoot.rotation.order = 'YXZ';
    this.carRoot.rotation.y = this.yaw;
    this.carRoot.rotation.x = -this.pitch;
    this.carRoot.rotation.z = this.roll;
  }

  updateCamera(dt, totalTime) {
    const speedKmh = this.speedMs * 3.6;

    if (!this.started && !this.finished) {
      // Hero showcase orbit around the glossy black Supra on the sunlit orange ramp!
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
      // Celebratory slow dramatic water-level orbit around the car in the turquoise shallows!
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

    // Smooth blend into dramatic steep overhead-rear jump camera during high-altitude flight!
    const targetJumpBlend = this.surface === 'air' ? 1.0 : 0.0;
    const blendRate = this.surface === 'air' ? 1.75 : 4.2;
    this.jumpCamBlend = THREE.MathUtils.lerp(this.jumpCamBlend, targetJumpBlend, Math.min(1, dt * blendRate));

    // Standard third-person chase offset along track slope
    const chaseDist = 7.8 + THREE.MathUtils.clamp((speedKmh - 180) / 280, 0, 1) * 1.4;
    const chaseHeight = 2.85 + Math.max(0, -this.pitch) * 2.2;
    const backDir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(-this.pitch * 0.65, this.yaw, 0, 'YXZ'));
    const normalCamPos = this.pos.clone()
      .addScaledVector(backDir, chaseDist)
      .add(new THREE.Vector3(0, chaseHeight, 0));

    // Dramatic aerial overhead-rear angle during flight showing car roof + rear wing + beach & turquoise sea below!
    const airCamPos = new THREE.Vector3(
      this.pos.x * 0.88,
      this.pos.y + 13.5,
      this.pos.z - 8.2
    );

    const desiredPos = normalCamPos.lerp(airCamPos, this.jumpCamBlend);

    // Look target: forward down the ramp normally; steeply downward past car toward beach & ocean during flight!
    const normalLook = new THREE.Vector3(
      this.pos.x * 0.82,
      this.pos.y + 1.5 + Math.sin(this.pitch) * 18,
      this.pos.z + 28
    );
    const airLook = new THREE.Vector3(
      this.pos.x * 0.6,
      this.pos.y - 24,
      this.pos.z + 32
    );
    const desiredLook = normalLook.lerp(airLook, this.jumpCamBlend);

    // Subtle high-speed vibration + impact shake
    this.cameraShake = Math.max(0, this.cameraShake - dt * 1.9);
    const speedVib = speedKmh > 330 && this.surface === 'road'
      ? ((speedKmh - 330) / 150) * 0.09
      : 0;
    const totalShake = this.cameraShake * 0.45 + speedVib;
    if (totalShake > 0.002) {
      desiredPos.x += (Math.random() - 0.5) * totalShake;
      desiredPos.y += (Math.random() - 0.5) * totalShake;
    }

    this.camPos.lerp(desiredPos, Math.min(1, dt * 11));
    this.camLook.lerp(desiredLook, Math.min(1, dt * 12));
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);

    // Dynamic FOV widening with speed (60 deg slow -> 92 deg at 450 km/h plunge!)
    const speedNorm = THREE.MathUtils.clamp(speedKmh / 460, 0, 1);
    const targetFov = 59 + Math.pow(speedNorm, 1.35) * 33 + this.jumpCamBlend * 4;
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
      // Gently settle car coasting in shallow turquoise sea while finish overlay shows
      if (this.speedMs > 2) {
        this.speedMs = Math.max(0, this.speedMs - 14 * dt);
        this.pos.z += this.speedMs * dt;
        this.particles.emitWaterSplash(this.pos, this.speedMs * 0.6, 0, dt);
        this.syncCarTransform();
      }
      this.sound.update({
        speedKmh: this.speedMs * 3.6,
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

    // Update HUD & speed lines overlay
    const stageInfo = getStageInfo(this.pos.z, this.surface);
    const progress = THREE.MathUtils.clamp(this.pos.z / COURSE.FINISH_Z, 0, 1);
    this.ui.update({
      stageId: stageInfo.id,
      stageName: stageInfo.name,
      progress,
      elapsed: this.elapsed,
      speedKmh: this.speedMs * 3.6,
      gear: this.gear,
      rpmNorm: this.rpmNorm,
      isAirborne: this.surface === 'air'
    }, dt);

    this.renderer.render(this.scene, this.camera);
  };
}
