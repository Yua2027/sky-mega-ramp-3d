import * as THREE from 'three';
import {
  COURSE,
  getTrackY,
  getTrackPitchRad,
  getTrackHalfWidth
} from './CourseData.js';
import {
  createOrangeRampTexture,
  createHighwayAsphaltTexture,
  createRampGrayTexture,
  createBlueDescentTexture,
  createHazardStripeTexture,
  createApexBannerTexture
} from './Textures.js';

/**
 * Builds the continuous sky mega-ramp ribbon, side walls, structural underside trusses,
 * architectural white arches, yellow/black hazard gate, blue lighted descent gates,
 * iconic orange & blue APEX arch gate, parked colorful cars, and 3D floating distance marker.
 */
export class CourseBuilder {
  constructor(scene) {
    this.scene = scene;
    this.courseGroup = new THREE.Group();
    this.scene.add(this.courseGroup);

    this.trafficSlots = [];
    this.parkedCarsGroup = new THREE.Group();
    this.courseGroup.add(this.parkedCarsGroup);

    // Floating 3D white distance marker ("1.2 KM" countdown)
    this.distSprite = null;
    this.distCanvas = null;
    this.distCtx = null;
    this.distTexture = null;
    this.lastDistLabel = '';

    // Animated pace car on Stage 1 orange ramp
    this.paceCar = null;
    this.paceCarZ = 180;
  }

  build() {
    this.buildRoadDeckSections();
    this.buildSideGuardrailsAndUnderTruss();
    this.buildIntroGate();
    this.buildWhiteArches();
    this.buildYellowBlackGate();
    this.buildBlueDescentGates();
    this.buildApexArchGate();
    this.buildLaunchLipBeacons();
    this.prepareTrafficCarSlots();
    this.buildFloatingDistanceMarker();
  }

  /**
   * Generates a smooth continuous road ribbon strip from zStart to zEnd with exact
   * arc-length UV mapping so road textures never stretch on steep climbs/plunges.
   */
  createRoadStrip(zStart, zEnd, step, material, uvMetersPerRepeat = 24, yOffset = 0) {
    const zs = [];
    for (let z = zStart; z < zEnd; z += step) zs.push(z);
    if (zs[zs.length - 1] !== zEnd) zs.push(zEnd);

    const count = zs.length;
    const positions = new Float32Array(count * 2 * 3);
    const uvs = new Float32Array(count * 2 * 2);
    const indices = [];

    let arcLen = 0;
    let prevY = getTrackY(zs[0]);
    let prevZ = zs[0];

    for (let i = 0; i < count; i++) {
      const z = zs[i];
      const y = getTrackY(z) + yOffset;
      const hw = getTrackHalfWidth(z);

      if (i > 0) {
        const dz = z - prevZ;
        const dy = y - prevY;
        arcLen += Math.hypot(dz, dy);
      }
      prevY = y;
      prevZ = z;

      const v = arcLen / uvMetersPerRepeat;
      const vi = i * 2;
      // Left edge (-hw)
      positions[vi * 3] = -hw;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = 0;
      uvs[vi * 2 + 1] = v;

      // Right edge (+hw)
      positions[(vi + 1) * 3] = hw;
      positions[(vi + 1) * 3 + 1] = y;
      positions[(vi + 1) * 3 + 2] = z;
      uvs[(vi + 1) * 2] = 1;
      uvs[(vi + 1) * 2 + 1] = v;

      if (i < count - 1) {
        const a = vi;
        const b = vi + 1;
        const c = vi + 2;
        const d = vi + 3;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Builds extruded solid side fascia / structural deck thickness beneath the track.
   */
  createRoadUndersideBox(zStart, zEnd, step, depth, sideMat) {
    const zs = [];
    for (let z = zStart; z < zEnd; z += step) zs.push(z);
    if (zs[zs.length - 1] !== zEnd) zs.push(zEnd);

    const count = zs.length;
    // 4 verts per slice: top-left, top-right, bottom-left, bottom-right
    const positions = new Float32Array(count * 4 * 3);
    const indices = [];

    for (let i = 0; i < count; i++) {
      const z = zs[i];
      const y = getTrackY(z) - 0.06;
      const hw = getTrackHalfWidth(z) + 0.35;
      const base = i * 4;

      // 0: top-left, 1: top-right, 2: bot-left, 3: bot-right
      positions[(base + 0) * 3] = -hw;
      positions[(base + 0) * 3 + 1] = y;
      positions[(base + 0) * 3 + 2] = z;

      positions[(base + 1) * 3] = hw;
      positions[(base + 1) * 3 + 1] = y;
      positions[(base + 1) * 3 + 2] = z;

      positions[(base + 2) * 3] = -hw * 0.88;
      positions[(base + 2) * 3 + 1] = y - depth;
      positions[(base + 2) * 3 + 2] = z;

      positions[(base + 3) * 3] = hw * 0.88;
      positions[(base + 3) * 3 + 1] = y - depth;
      positions[(base + 3) * 3 + 2] = z;

      if (i < count - 1) {
        const n = (i + 1) * 4;
        // Left wall
        indices.push(base + 0, base + 2, n + 0, n + 0, base + 2, n + 2);
        // Right wall
        indices.push(base + 1, n + 1, base + 3, base + 3, n + 1, n + 3);
        // Bottom soffit
        indices.push(base + 2, base + 3, n + 2, n + 2, base + 3, n + 3);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, sideMat);
  }

  buildRoadDeckSections() {
    const orangeMat = new THREE.MeshStandardMaterial({
      map: createOrangeRampTexture(),
      roughness: 0.52,
      metalness: 0.08
    });
    const highwayMat = new THREE.MeshStandardMaterial({
      map: createHighwayAsphaltTexture(),
      roughness: 0.78,
      metalness: 0.05
    });
    const grayRampMat = new THREE.MeshStandardMaterial({
      map: createRampGrayTexture(),
      roughness: 0.72,
      metalness: 0.08
    });
    const blueDescentMat = new THREE.MeshStandardMaterial({
      map: createBlueDescentTexture(),
      roughness: 0.45,
      metalness: 0.14
    });

    // Stage 1: Orange-Red intro ramp
    this.courseGroup.add(this.createRoadStrip(-55, COURSE.HIGHWAY_START_Z, 12, orangeMat, 26));
    // Stage 2A: Car-lined gray asphalt straight with long black center tire marks
    this.courseGroup.add(this.createRoadStrip(COURSE.HIGHWAY_START_Z, COURSE.HIGHWAY_END_Z, 12, highwayMat, 28));
    // Stage 2B + Stage 3: White arch slope -> Yellow/Black gate -> Extreme steep skyward climb -> Summit
    this.courseGroup.add(this.createRoadStrip(COURSE.HIGHWAY_END_Z, 3890, 10, grayRampMat, 26));
    // Stage 4A: Blue horizontal striped steep plunge zone
    this.courseGroup.add(this.createRoadStrip(3890, 4295, 8, blueDescentMat, 22));
    // Stage 4B: Wide gray plunge straight + APEX gate
    this.courseGroup.add(this.createRoadStrip(4295, COURSE.JUMP_RAMP_START_Z, 8, grayRampMat, 26));
    // Stage 5: Final orange-red super jump launch ramp!
    this.courseGroup.add(this.createRoadStrip(COURSE.JUMP_RAMP_START_Z, COURSE.LAUNCH_Z, 5, orangeMat, 20));

    // Continuous solid structural underside beam
    const deckOrangeSide = new THREE.MeshStandardMaterial({ color: 0xb83010, roughness: 0.6, metalness: 0.2 });
    const deckSteelSide = new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.55, metalness: 0.35 });
    const deckBlueSide = new THREE.MeshStandardMaterial({ color: 0x0a64c8, roughness: 0.4, metalness: 0.3 });

    this.courseGroup.add(this.createRoadUndersideBox(-55, COURSE.HIGHWAY_START_Z, 16, 3.8, deckOrangeSide));
    this.courseGroup.add(this.createRoadUndersideBox(COURSE.HIGHWAY_START_Z, 3890, 14, 4.2, deckSteelSide));
    this.courseGroup.add(this.createRoadUndersideBox(3890, 4295, 10, 4.2, deckBlueSide));
    this.courseGroup.add(this.createRoadUndersideBox(4295, COURSE.JUMP_RAMP_START_Z, 10, 4.2, deckSteelSide));
    this.courseGroup.add(this.createRoadUndersideBox(COURSE.JUMP_RAMP_START_Z, COURSE.LAUNCH_Z, 6, 4.6, deckOrangeSide));
  }

  buildSideGuardrailsAndUnderTruss() {
    // Sleek continuous safety curbs along left and right edges
    const curbOrangeMat = new THREE.MeshStandardMaterial({ color: 0xff6b24, roughness: 0.45, metalness: 0.15 });
    const curbWhiteMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.15 });
    const curbBlueMat = new THREE.MeshStandardMaterial({
      color: 0x0e9aff,
      emissive: 0x064c9e,
      emissiveIntensity: 0.55,
      roughness: 0.3
    });

    const addCurbRail = (zStart, zEnd, step, height, mat) => {
      const zs = [];
      for (let z = zStart; z < zEnd; z += step) zs.push(z);
      if (zs[zs.length - 1] !== zEnd) zs.push(zEnd);

      for (const side of [-1, 1]) {
        const count = zs.length;
        const positions = new Float32Array(count * 4 * 3);
        const indices = [];
        for (let i = 0; i < count; i++) {
          const z = zs[i];
          const y = getTrackY(z);
          const hw = getTrackHalfWidth(z);
          const xIn = side * (hw - 0.1);
          const xOut = side * (hw + 0.55);
          const b = i * 4;
          // 0: inner bottom, 1: inner top, 2: outer top, 3: outer bottom
          positions[(b + 0) * 3] = xIn;  positions[(b + 0) * 3 + 1] = y;          positions[(b + 0) * 3 + 2] = z;
          positions[(b + 1) * 3] = xIn;  positions[(b + 1) * 3 + 1] = y + height; positions[(b + 1) * 3 + 2] = z;
          positions[(b + 2) * 3] = xOut; positions[(b + 2) * 3 + 1] = y + height; positions[(b + 2) * 3 + 2] = z;
          positions[(b + 3) * 3] = xOut; positions[(b + 3) * 3 + 1] = y;          positions[(b + 3) * 3 + 2] = z;

          if (i < count - 1) {
            const n = (i + 1) * 4;
            if (side === 1) {
              indices.push(b + 0, b + 1, n + 0, n + 0, b + 1, n + 1);
              indices.push(b + 1, b + 2, n + 1, n + 1, b + 2, n + 2);
              indices.push(b + 2, b + 3, n + 2, n + 2, b + 3, n + 3);
            } else {
              indices.push(b + 0, n + 0, b + 1, n + 0, n + 1, b + 1);
              indices.push(b + 1, n + 1, b + 2, n + 1, n + 2, b + 2);
              indices.push(b + 2, n + 2, b + 3, n + 2, n + 3, b + 3);
            }
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setIndex(indices);
        geo.computeVertexNormals();
        this.courseGroup.add(new THREE.Mesh(geo, mat));
      }
    };

    addCurbRail(-55, COURSE.HIGHWAY_START_Z, 16, 0.95, curbOrangeMat);
    addCurbRail(COURSE.HIGHWAY_START_Z, 3890, 14, 1.05, curbWhiteMat);
    // Tall glowing blue side walls along the blue descent gate section!
    addCurbRail(3890, 4295, 10, 2.6, curbBlueMat);
    addCurbRail(4295, COURSE.JUMP_RAMP_START_Z, 10, 1.15, curbWhiteMat);
    addCurbRail(COURSE.JUMP_RAMP_START_Z, COURSE.LAUNCH_Z, 6, 1.25, curbOrangeMat);

    // Tall steel support towers descending toward the landscape below for monumental scale
    const pillarGeo = new THREE.CylinderGeometry(1.4, 2.3, 1, 6);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.65, metalness: 0.35 });
    const pillarPositions = [];
    for (let z = 120; z <= 4620; z += 220) {
      const y = getTrackY(z) - 3.5;
      const hw = getTrackHalfWidth(z) - 2.4;
      const height = Math.min(340, y - 10);
      if (height > 20) {
        pillarPositions.push({ x: -hw, y: y - height * 0.5, z, h: height });
        pillarPositions.push({ x: hw, y: y - height * 0.5, z, h: height });
      }
    }
    const instPillars = new THREE.InstancedMesh(pillarGeo, pillarMat, pillarPositions.length);
    const dummy = new THREE.Object3D();
    pillarPositions.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.scale.set(1, p.h, 1);
      dummy.updateMatrix();
      instPillars.setMatrixAt(idx, dummy.matrix);
    });
    instPillars.instanceMatrix.needsUpdate = true;
    this.courseGroup.add(instPillars);
  }

  /**
   * Helper: creates a group aligned to the track surface at position Z (tilted along slope pitch).
   */
  makeTrackAlignedGroup(z, tiltWithSlope = true) {
    const g = new THREE.Group();
    g.position.set(0, getTrackY(z), z);
    if (tiltWithSlope) {
      // Road goes +Z and climbs +Y; negative X rotation tilts local +Z upward!
      g.rotation.x = -getTrackPitchRad(z);
    }
    this.courseGroup.add(g);
    return g;
  }

  buildIntroGate() {
    const z = COURSE.INTRO_GATE_Z;
    const hw = getTrackHalfWidth(z) + 0.8;
    const g = this.makeTrackAlignedGroup(z, true);

    const frameMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.25 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xff4514, emissive: 0x551200, roughness: 0.35 });

    const leftCol = new THREE.Mesh(new THREE.BoxGeometry(1.6, 13, 1.8), frameMat);
    leftCol.position.set(-hw, 6.5, 0);
    g.add(leftCol);

    const rightCol = new THREE.Mesh(new THREE.BoxGeometry(1.6, 13, 1.8), frameMat);
    rightCol.position.set(hw, 6.5, 0);
    g.add(rightCol);

    const beam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 2.4, 2.4, 2.2), accentMat);
    beam.position.set(0, 12.6, 0);
    g.add(beam);

    // Glowing overhead strip
    const glow = new THREE.Mesh(
      new THREE.BoxGeometry(hw * 1.9, 0.45, 2.3),
      new THREE.MeshBasicMaterial({ color: 0xffd166 })
    );
    glow.position.set(0, 11.4, 0);
    g.add(glow);
  }

  /**
   * Stage 2B: Series of crisp sculptural pure-white arches framing the ascending slope.
   */
  buildWhiteArches() {
    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.28,
      metalness: 0.12
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.4,
      metalness: 0.4
    });

    for (let z = COURSE.WHITE_ARCH_START_Z; z <= COURSE.WHITE_ARCH_END_Z; z += 76) {
      const hw = getTrackHalfWidth(z) + 0.6;
      const g = this.makeTrackAlignedGroup(z, true);

      // Sweeping semicircular white arch rib
      const archGeo = new THREE.TorusGeometry(hw, 0.85, 10, 28, Math.PI);
      const arch = new THREE.Mesh(archGeo, whiteMat);
      arch.position.set(0, 2.2, 0);
      g.add(arch);

      // Left & right white abutment legs
      const legGeo = new THREE.BoxGeometry(1.8, 3.2, 2.0);
      const legL = new THREE.Mesh(legGeo, trimMat);
      legL.position.set(-hw, 1.4, 0);
      g.add(legL);
      const legR = new THREE.Mesh(legGeo, trimMat);
      legR.position.set(hw, 1.4, 0);
      g.add(legR);
    }
  }

  /**
   * Stage 2 end: Bold Yellow & Black hazard-framed steel gate before the extreme skyward climb!
   */
  buildYellowBlackGate() {
    const z = COURSE.YELLOW_GATE_Z;
    const hw = getTrackHalfWidth(z) + 0.8;
    const g = this.makeTrackAlignedGroup(z, true);

    const hazardTex = createHazardStripeTexture();
    hazardTex.repeat.set(1, 5);
    const hazardMat = new THREE.MeshStandardMaterial({ map: hazardTex, roughness: 0.45, metalness: 0.2 });

    const hazardTopTex = createHazardStripeTexture();
    hazardTopTex.repeat.set(8, 1);
    const hazardTopMat = new THREE.MeshStandardMaterial({ map: hazardTopTex, roughness: 0.45, metalness: 0.2 });

    const blackSteelMat = new THREE.MeshStandardMaterial({ color: 0x161a22, roughness: 0.45, metalness: 0.6 });

    const colGeo = new THREE.BoxGeometry(2.1, 14.5, 2.2);
    const colL = new THREE.Mesh(colGeo, hazardMat);
    colL.position.set(-hw, 7.25, 0);
    g.add(colL);

    const colR = new THREE.Mesh(colGeo, hazardMat);
    colR.position.set(hw, 7.25, 0);
    g.add(colR);

    // Outer heavy black steel frame surround
    const outerBeam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 4.4, 3.4, 2.6), blackSteelMat);
    outerBeam.position.set(0, 14.5, 0);
    g.add(outerBeam);

    const stripeBeam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 1.8, 2.1, 2.8), hazardTopMat);
    stripeBeam.position.set(0, 14.5, 0);
    g.add(stripeBeam);

    // Bright yellow warning beacon lamps along top edge
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xffe042 });
    for (let lx = -hw + 2; lx <= hw - 2; lx += 4.5) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.55, 3.0), lightMat);
      lamp.position.set(lx, 12.6, 0);
      g.add(lamp);
    }
  }

  /**
   * Stage 4A: Iconic Blue Descent Gates with blue side walls & bright glowing blue/cyan light bars!
   */
  buildBlueDescentGates() {
    const blueBodyMat = new THREE.MeshStandardMaterial({
      color: 0x0b5ed7,
      roughness: 0.3,
      metalness: 0.35
    });
    const cyanGlowMat = new THREE.MeshBasicMaterial({ color: 0x5ceeff });

    const gateZs = [COURSE.BLUE_GATE_1_Z, COURSE.BLUE_GATE_2_Z];
    for (const z of gateZs) {
      const hw = getTrackHalfWidth(z) + 0.7;
      const g = this.makeTrackAlignedGroup(z, true);

      // Angled futuristic blue gantry columns
      const colGeo = new THREE.BoxGeometry(2.2, 13.5, 3.2);
      const colL = new THREE.Mesh(colGeo, blueBodyMat);
      colL.position.set(-hw, 6.75, 0);
      g.add(colL);

      const colR = new THREE.Mesh(colGeo, blueBodyMat);
      colR.position.set(hw, 6.75, 0);
      g.add(colR);

      // Overhead blue canopy beam
      const topBeam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 3.2, 2.6, 3.6), blueBodyMat);
      topBeam.position.set(0, 13.2, 0);
      g.add(topBeam);

      // Bright glowing inner cyan light frames on left, right, and ceiling
      const stripVGeo = new THREE.BoxGeometry(0.45, 11.8, 3.45);
      const stripL = new THREE.Mesh(stripVGeo, cyanGlowMat);
      stripL.position.set(-hw + 1.15, 6.2, 0);
      g.add(stripL);
      const stripR = new THREE.Mesh(stripVGeo, cyanGlowMat);
      stripR.position.set(hw - 1.15, 6.2, 0);
      g.add(stripR);

      const stripTop = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 - 1.6, 0.55, 3.7), cyanGlowMat);
      stripTop.position.set(0, 11.8, 0);
      g.add(stripTop);
    }
  }

  /**
   * Stage 4B: Massive iconic Orange & Blue "APEX" Arch Gate straddling the wide gray plunge straight!
   */
  buildApexArchGate() {
    const z = COURSE.APEX_GATE_Z;
    const hw = getTrackHalfWidth(z) + 1.6;
    const g = this.makeTrackAlignedGroup(z, true);

    const orangeMat = new THREE.MeshStandardMaterial({ color: 0xff6210, roughness: 0.35, metalness: 0.2 });
    const blueMat = new THREE.MeshStandardMaterial({ color: 0x0668dc, roughness: 0.35, metalness: 0.25 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });

    // Sculpted towering twin blue-and-orange arch piers
    const pierGeo = new THREE.BoxGeometry(3.2, 16.5, 4.2);
    const pierL = new THREE.Mesh(pierGeo, blueMat);
    pierL.position.set(-hw, 8.25, 0);
    g.add(pierL);

    const pierR = new THREE.Mesh(pierGeo, blueMat);
    pierR.position.set(hw, 8.25, 0);
    g.add(pierR);

    // Orange inner accents on piers
    const accentGeo = new THREE.BoxGeometry(0.9, 15.5, 4.5);
    const accL = new THREE.Mesh(accentGeo, orangeMat);
    accL.position.set(-hw + 1.6, 8.0, 0);
    g.add(accL);
    const accR = new THREE.Mesh(accentGeo, orangeMat);
    accR.position.set(hw - 1.6, 8.0, 0);
    g.add(accR);

    // Sweeping giant orange & blue arch crest above the banner
    const archGeo = new THREE.TorusGeometry(hw, 1.35, 10, 32, Math.PI);
    const arch = new THREE.Mesh(archGeo, orangeMat);
    arch.position.set(0, 10.5, 0);
    arch.scale.set(1.0, 0.56, 1.2);
    g.add(arch);

    // Prominent "APEX" signboard spanning the entire road width!
    const apexTex = createApexBannerTexture();
    const bannerMat = new THREE.MeshBasicMaterial({ map: apexTex });
    const signBoxMats = [blueMat, blueMat, orangeMat, whiteMat, bannerMat, bannerMat];
    const sign = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 2.4, 6.2, 1.8), signBoxMats);
    sign.position.set(0, 15.4, 0);
    g.add(sign);
  }

  buildLaunchLipBeacons() {
    const z = COURSE.LAUNCH_Z - 6;
    const hw = getTrackHalfWidth(z);
    const g = this.makeTrackAlignedGroup(z, true);
    const glowOrange = new THREE.MeshBasicMaterial({ color: 0xff8c1a });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });

    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.1, 6.5, 1.4), whiteMat);
      pylon.position.set(side * (hw + 0.5), 3.25, 0);
      g.add(pylon);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.2, 1.6), glowOrange);
      tip.position.set(side * (hw + 0.5), 6.2, 0);
      g.add(tip);
    }
  }

  /**
   * Computes placement slots for all colorful roadside & summit cars, plus the Stage 1 intro cars.
   */
  prepareTrafficCarSlots() {
    const palette = [
      0x1d68f0, // Vibrant racing blue
      0xe62626, // Crimson red
      0xf5c400, // Vivid yellow
      0xf4f7fb, // Pearl white
      0x0ea5e9, // Sky cyan
      0xff6b1a, // Sunset orange
      0x16a34a, // Emerald green
      0x94a3b8  // Metallic silver
    ];

    // Stage 1: Ahead cars on the orange ramp (kept slightly off-center so you blast smoothly past them!)
    this.trafficSlots.push({ x: 5.4, z: 320, color: 0xe62626, yaw: 0 });
    this.trafficSlots.push({ x: -5.6, z: 680, color: 0x1d68f0, yaw: 0 });

    // Stage 2A: Dense rows of colorful cars lining BOTH sides of the straight highway!
    let colorIdx = 0;
    for (let z = COURSE.HIGHWAY_START_Z + 22; z <= COURSE.HIGHWAY_END_Z - 18; z += 14.5) {
      const hw = getTrackHalfWidth(z);
      const xSide = hw - 2.65; // Parked cleanly on the outer lane shoulders
      this.trafficSlots.push({
        x: -xSide,
        z: z + (colorIdx % 2) * 1.4,
        color: palette[colorIdx % palette.length],
        yaw: 0.04
      });
      colorIdx++;
      this.trafficSlots.push({
        x: xSide,
        z: z + ((colorIdx + 1) % 2) * 1.6,
        color: palette[(colorIdx + 2) % palette.length],
        yaw: -0.04
      });
      colorIdx++;
    }

    // Stage 3 Summit overlook: Colorful cars staged on the sides near the cloud-high peak!
    const summitSpots = [
      { x: -7.5, z: COURSE.SUMMIT_Z - 48, color: 0xf5c400 },
      { x: 7.5,  z: COURSE.SUMMIT_Z - 30, color: 0xe62626 },
      { x: -7.6, z: COURSE.SUMMIT_Z - 6,  color: 0x1d68f0 },
      { x: 7.6,  z: COURSE.SUMMIT_Z + 18, color: 0xf4f7fb },
      { x: -7.8, z: COURSE.SUMMIT_Z + 42, color: 0xff6b1a }
    ];
    for (const s of summitSpots) {
      this.trafficSlots.push({ x: s.x, z: s.z, color: s.color, yaw: s.x < 0 ? 0.08 : -0.08 });
    }
  }

  /**
   * Populates all parked/staged traffic cars using the Blender-exported `traffic_car.glb`
   * (with crisp color variations & optimized cloned/shared geometries).
   */
  populateTrafficCars(trafficModelScene) {
    // Clear any existing fallback cars
    while (this.parkedCarsGroup.children.length > 0) {
      this.parkedCarsGroup.remove(this.parkedCarsGroup.children[0]);
    }

    // Create cached colored materials per unique hex color so draw state stays fast
    const paintCache = new Map();
    const getPaintMat = (hex, templateMat) => {
      if (!paintCache.has(hex)) {
        const m = templateMat
          ? templateMat.clone()
          : new THREE.MeshStandardMaterial({ roughness: 0.25, metalness: 0.35 });
        m.color.setHex(hex);
        paintCache.set(hex, m);
      }
      return paintCache.get(hex);
    };

    for (const slot of this.trafficSlots) {
      const car = trafficModelScene
        ? trafficModelScene.clone(true)
        : this.createFallbackTrafficCar(slot.color);

      if (trafficModelScene) {
        car.traverse((child) => {
          if (child.isMesh && child.material) {
            const matName = child.material.name || '';
            if (matName.includes('TrafficBodyPaint') || matName.includes('Body')) {
              child.material = getPaintMat(slot.color, child.material);
            }
          }
        });
      }

      const y = getTrackY(slot.z);
      const pitch = getTrackPitchRad(slot.z);
      car.position.set(slot.x, y, slot.z);
      car.rotation.order = 'YXZ';
      car.rotation.y = slot.yaw;
      car.rotation.x = -pitch;
      this.parkedCarsGroup.add(car);
    }

    // Also add one dynamic cruising car ahead on Stage 1 intro orange ramp!
    this.paceCar = trafficModelScene
      ? trafficModelScene.clone(true)
      : this.createFallbackTrafficCar(0x0ea5e9);
    if (trafficModelScene) {
      this.paceCar.traverse((child) => {
        if (child.isMesh && child.material && (child.material.name || '').includes('TrafficBodyPaint')) {
          child.material = getPaintMat(0x0ea5e9, child.material);
        }
      });
    }
    this.paceCarZ = 140;
    this.courseGroup.add(this.paceCar);
  }

  createFallbackTrafficCar(hex) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.8, 0.72, 4.3),
      new THREE.MeshStandardMaterial({ color: hex, roughness: 0.25, metalness: 0.3 })
    );
    body.position.y = 0.62;
    g.add(body);
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.55, 2.0),
      new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.1, metalness: 0.2 })
    );
    cabin.position.set(0, 1.15, -0.2);
    g.add(cabin);
    return g;
  }

  /**
   * Creates the crisp white 3D floating distance marker ("1.2 KM" -> "0.0 KM")
   * anchored in 3D space toward the finish shoreline during the scenic plunge & flight!
   */
  buildFloatingDistanceMarker() {
    this.distCanvas = document.createElement('canvas');
    this.distCanvas.width = 512;
    this.distCanvas.height = 256;
    this.distCtx = this.distCanvas.getContext('2d');
    this.distTexture = new THREE.CanvasTexture(this.distCanvas);
    this.distTexture.colorSpace = THREE.SRGBColorSpace;

    const mat = new THREE.SpriteMaterial({
      map: this.distTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    this.distSprite = new THREE.Sprite(mat);
    this.distSprite.visible = false;
    this.distSprite.renderOrder = 999;
    this.scene.add(this.distSprite);
    this.redrawDistanceMarker('1.2 KM');
  }

  redrawDistanceMarker(text) {
    if (text === this.lastDistLabel) return;
    this.lastDistLabel = text;

    const ctx = this.distCtx;
    ctx.clearRect(0, 0, 512, 256);

    // Subtle dark glow backdrop for crystal legibility against bright sky & clouds
    ctx.save();
    ctx.font = '900 104px Orbitron, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(6, 18, 42, 0.78)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 256, 98);

    // Sleek floating white target diamond / downward chevron pointer
    ctx.beginPath();
    ctx.moveTo(256, 224);
    ctx.lineTo(222, 174);
    ctx.lineTo(290, 174);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Subtle crisp ring above arrow
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.beginPath();
    ctx.moveTo(150, 152);
    ctx.lineTo(362, 152);
    ctx.stroke();
    ctx.restore();

    this.distTexture.needsUpdate = true;
  }

  update(dt, carPos, started) {
    // Move the Stage 1 intro pace car smoothly up the orange ramp ahead of the player
    if (this.paceCar) {
      if (started && this.paceCarZ < COURSE.HIGHWAY_START_Z - 40) {
        this.paceCarZ += 72 * dt; // ~260 km/h so player catches & blasts right past it!
      }
      const py = getTrackY(this.paceCarZ);
      const pitch = getTrackPitchRad(this.paceCarZ);
      this.paceCar.position.set(4.5, py, this.paceCarZ);
      this.paceCar.rotation.x = -pitch;
    }

    // Update 3D floating white distance marker ("1.2 KM" counting down in real time!)
    if (this.distSprite && carPos) {
      if (carPos.z >= COURSE.PLUNGE_MARKER_START_Z && carPos.z < COURSE.FINISH_Z - 15) {
        this.distSprite.visible = true;
        // Map remaining distance from top of plunge (1.2 KM) smoothly down to finish (0.0 KM)
        const totalSpan = COURSE.FINISH_Z - COURSE.PLUNGE_MARKER_START_Z;
        const frac = THREE.MathUtils.clamp((COURSE.FINISH_Z - carPos.z) / totalSpan, 0, 1);
        const km = frac * 1.2;
        const label = km >= 0.1 ? `${km.toFixed(1)} KM` : `${Math.max(10, Math.round(km * 1000))} M`;
        this.redrawDistanceMarker(label);

        // Anchor the 3D sprite along the vector toward the coastal finish zone,
        // kept at a clean visual distance so it floats crisply in 3D space without shrinking to a dot!
        const targetPos = new THREE.Vector3(0, 32, COURSE.FINISH_Z);
        const dir = targetPos.clone().sub(carPos);
        const trueDist = dir.length();
        const displayDist = Math.min(trueDist, 240);
        dir.normalize();
        const markerPos = carPos.clone().addScaledVector(dir, displayDist);
        markerPos.y += Math.max(14, displayDist * 0.11);
        this.distSprite.position.copy(markerPos);

        const scale = Math.max(18, displayDist * 0.19);
        this.distSprite.scale.set(scale * 2.0, scale, 1);
      } else {
        this.distSprite.visible = false;
      }
    }
  }

  reset() {
    this.paceCarZ = 140;
    if (this.paceCar) {
      this.paceCar.position.set(4.5, getTrackY(140), 140);
      this.paceCar.rotation.x = -getTrackPitchRad(140);
    }
    if (this.distSprite) {
      this.distSprite.visible = false;
    }
  }
}
