import * as THREE from 'three';
import { COURSE, getBeachGroundY } from './CourseData.js';
import { createBeachSandTexture } from './Textures.js';

function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * ux) + (c - a) * uz * (1 - ux) + (d - b) * ux * uz;
}

function fbm(x, z) {
  let v = 0;
  let amp = 0.5;
  let freq = 1.0;
  for (let i = 0; i < 4; i++) {
    v += amp * smoothNoise(x * freq, z * freq);
    freq *= 2.04;
    amp *= 0.5;
  }
  return v;
}

export class WorldBuilder {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.oceanUniforms = null;
    this.sunDir = new THREE.Vector3(0.42, 0.62, 0.66).normalize();
  }

  build() {
    this.setupLightingAndEnv();
    this.buildSkyDome();
    this.buildClouds();
    this.buildStartHighlands();
    this.buildCoastalHillsAndForest();
    this.buildWhiteSandBeach();
    this.buildBeachLandmarks();
    this.buildAnimatedOcean();
    this.buildDistantMountains();
  }

  setupLightingAndEnv() {
    // Vivid azure daytime fallback background so screen can NEVER flash white
    this.scene.background = new THREE.Color(0x3a96f5);

    // Distant blue atmospheric horizon haze ONLY starting at 4.5 km!
    // Everything within 4.5 km (ramps, green hills, beach, turquoise sea) stays 100% crisp & vivid!
    this.scene.fog = new THREE.Fog(0x7ac6fc, 4500, 29000);

    // Balanced daylight bounce (keeps glossy Supra shiny while preventing white sand blowout)
    const hemi = new THREE.HemisphereLight(0xd2eeff, 0x4f7850, 0.90);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4df, 2.05);
    sun.position.copy(this.sunDir).multiplyScalar(1500);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 3600;
    const d = 140;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    this.sunLight = sun;
    this.scene.add(sun);
    this.scene.add(sun.target);

    // Bright sunny blue-sky PMREM reflection map for glossy black Supra paint
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();

    const envSkyGeo = new THREE.SphereGeometry(50, 24, 16);
    const envSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uSunDir: { value: this.sunDir }
      },
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vPos;
        uniform vec3 uSunDir;
        void main() {
          float h = vPos.y;
          vec3 zenith = vec3(0.08, 0.44, 0.94);
          vec3 horizon = vec3(0.66, 0.87, 1.0);
          vec3 ground = vec3(0.16, 0.36, 0.44);
          vec3 col = h >= 0.0
            ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55))
            : mix(horizon, ground, pow(clamp(-h, 0.0, 1.0), 0.45));
          float sunDot = max(0.0, dot(normalize(vPos), normalize(uSunDir)));
          col += vec3(1.0, 0.95, 0.84) * pow(sunDot, 24.0) * 1.4;
          col += vec3(1.0, 0.98, 0.92) * smoothstep(0.992, 0.998, sunDot) * 3.5;
          float cloudBand = smoothstep(0.08, 0.25, h) * (1.0 - smoothstep(0.25, 0.55, h));
          col = mix(col, vec3(0.96, 0.98, 1.0), cloudBand * 0.22);
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    envScene.add(new THREE.Mesh(envSkyGeo, envSkyMat));
    const envRT = pmrem.fromScene(envScene, 0.02);
    this.scene.environment = envRT.texture;
    envSkyGeo.dispose();
    envSkyMat.dispose();
    pmrem.dispose();
  }

  /**
   * Always-visible giant sunlit daytime sky dome (radius 34,000m, well inside camera.far = 48,000m).
   */
  buildSkyDome() {
    const geo = new THREE.SphereGeometry(34000, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uSunDir: { value: this.sunDir }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vWorldDir;
        uniform vec3 uSunDir;
        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = dir.y;
          vec3 zenith  = vec3(0.06, 0.40, 0.90);
          vec3 midSky  = vec3(0.22, 0.62, 0.96);
          vec3 horizon = vec3(0.58, 0.84, 0.99);
          vec3 oceanBg = vec3(0.04, 0.28, 0.62);

          vec3 col;
          if (h > 0.0) {
            col = mix(horizon, midSky, smoothstep(0.0, 0.22, h));
            col = mix(col, zenith, smoothstep(0.18, 0.82, h));
          } else {
            // Deep oceanic blue below the horizon so downward views never clip to white
            col = mix(horizon, oceanBg, smoothstep(0.0, 0.28, -h));
          }

          float sunAmt = max(0.0, dot(dir, normalize(uSunDir)));
          col += vec3(1.0, 0.92, 0.76) * pow(sunAmt, 16.0) * 0.32;
          col += vec3(1.0, 0.97, 0.88) * pow(sunAmt, 180.0) * 0.95;
          col += vec3(1.0, 1.0, 0.95) * smoothstep(0.9990, 0.9997, sunAmt) * 1.6;

          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const sky = new THREE.Mesh(geo, mat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.skyMesh = sky;
    this.scene.add(sky);
  }

  /**
   * Fluffy sunlit white clouds kept strictly outside the jump & flight corridor so camera never enters white fog/clouds.
   */
  buildClouds() {
    const puffGeo = new THREE.IcosahedronGeometry(1, 2);
    const puffMat = new THREE.MeshLambertMaterial({
      color: 0xf6faff,
      emissive: 0xaad4f5,
      emissiveIntensity: 0.16
    });

    const cloudClusters = [];
    // Flanking scenic clouds along both left & right skies
    for (let i = 0; i < 92; i++) {
      const z = -600 + hash2(i, 1.3) * 12500;
      const side = (i % 2 === 0 ? 1 : -1);
      // Generous clear sky corridor around the plunge & flight trajectory!
      const lateralMin = (z > 3700) ? 280 : 165;
      const x = side * (lateralMin + hash2(i, 2.7) * 3200);
      const y = (z > 4200 ? 440 : 340) + hash2(i, 4.1) * 760;
      const baseScale = 28 + hash2(i, 5.9) * 64;
      cloudClusters.push({ x, y, z, baseScale, seed: i });
    }
    // High overhead fair-weather cumulus well above the highest crest (y > 1060m)
    for (let i = 0; i < 40; i++) {
      const z = 400 + hash2(i + 200, 1.7) * 13000;
      const x = (hash2(i + 200, 3.1) - 0.5) * 5200;
      const y = 1080 + hash2(i + 200, 6.2) * 420;
      const baseScale = 52 + hash2(i + 200, 8.4) * 82;
      cloudClusters.push({ x, y, z, baseScale, seed: i + 200 });
    }

    const puffsPerCloud = 5;
    const totalPuffs = cloudClusters.length * puffsPerCloud;
    const inst = new THREE.InstancedMesh(puffGeo, puffMat, totalPuffs);
    const dummy = new THREE.Object3D();
    let idx = 0;

    for (const c of cloudClusters) {
      for (let p = 0; p < puffsPerCloud; p++) {
        const angle = (p / puffsPerCloud) * Math.PI * 2 + hash2(c.seed, p) * 1.4;
        const rad = p === 0 ? 0 : c.baseScale * (0.45 + hash2(c.seed, p + 10) * 0.6);
        dummy.position.set(
          c.x + Math.cos(angle) * rad * 1.35,
          c.y + (p === 0 ? c.baseScale * 0.22 : (hash2(c.seed, p + 20) - 0.5) * c.baseScale * 0.26),
          c.z + Math.sin(angle) * rad * 0.9
        );
        const sx = c.baseScale * (p === 0 ? 1.35 : 0.72 + hash2(c.seed, p + 30) * 0.55);
        const sy = sx * (0.34 + hash2(c.seed, p + 40) * 0.16);
        const sz = sx * (0.68 + hash2(c.seed, p + 50) * 0.35);
        dummy.scale.set(sx, sy, sz);
        dummy.rotation.set(0, hash2(c.seed, p + 60) * Math.PI, 0);
        dummy.updateMatrix();
        inst.setMatrixAt(idx++, dummy.matrix);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.frustumCulled = false;
    this.scene.add(inst);
  }

  /**
   * Early-stage sunlit dry grassland plateau & rocky hills (z = -1000 .. 2780).
   */
  buildStartHighlands() {
    const width = 5600;
    const length = 3800;
    const segX = 76;
    const segZ = 56;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cDryGrass = new THREE.Color(0xb69e54);
    const cSage = new THREE.Color(0x7e8e4a);
    const cRock = new THREE.Color(0x887460);
    const cRidge = new THREE.Color(0x6b5f52);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 890; // z = -1010 .. 2790
      pos.setZ(i, vz);

      const centerDist = Math.abs(vx);
      const n1 = fbm(vx * 0.00075 + 4.1, vz * 0.00075 + 2.3);
      const n2 = fbm(vx * 0.0022 + 9.2, vz * 0.0022 + 1.7);
      const endFade = vz > 2050 ? Math.max(0, 1 - (vz - 2050) / 740) : 1.0;

      let h = 42 + n1 * 92 + n2 * 24;
      if (centerDist > 120) {
        const flankBoost = Math.min(1, (centerDist - 120) / 750);
        h += flankBoost * (45 + n1 * 185);
      } else {
        h = Math.min(h, 118);
      }
      h *= endFade;
      pos.setY(i, h);

      const rockMask = THREE.MathUtils.clamp((h - 135) / 110 + n2 * 0.35, 0, 1);
      tmp.copy(cDryGrass).lerp(cSage, n2);
      tmp.lerp(cRock, rockMask * 0.85);
      if (h > 210) tmp.lerp(cRidge, Math.min(1, (h - 210) / 90));
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  /**
   * Lush emerald coastal hills & dense forest seamlessly carpeting the terrain
   * beneath Stages 3, 4, and 5 all the way down to the sandy beach backshore (z = 2480 .. 5120).
   */
  buildCoastalHillsAndForest() {
    const width = 6600;
    const length = 2640;
    const segX = 84;
    const segZ = 56;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cLush = new THREE.Color(0x287836);
    const cBrightGreen = new THREE.Color(0x4a9e42);
    const cDeepForest = new THREE.Color(0x1b5226);
    const cCoastalGrass = new THREE.Color(0x6b9e46);
    const cSandEdge = new THREE.Color(0xdccba2);
    const tmp = new THREE.Color();

    const hillHeights = [];

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 3800; // z = 2480 .. 5120
      pos.setZ(i, vz);

      const n1 = fbm(vx * 0.0008 + 12.4, vz * 0.0008 + 7.1);
      const n2 = fbm(vx * 0.0028 + 3.2, vz * 0.0028 + 6.8);

      // Keep a smooth scenic green valley under the central jump corridor (|x| < 120)
      // while rising into lush forested hills on the flanks!
      const beachBlend = THREE.MathUtils.clamp((vz - 4420) / 560, 0, 1);
      const coastalFactor = 1.0 - beachBlend * beachBlend * (3 - 2 * beachBlend);
      const flankBoost = Math.min(1, Math.max(0, (Math.abs(vx) - 140) / 800));

      let h = (14 + n1 * 76 + n2 * 22 + flankBoost * (55 + n1 * 145)) * coastalFactor;

      // Seamlessly stitch into getBeachGroundY(vz) near backshore!
      const baseBeachY = getBeachGroundY(vz);
      if (vz > 4650 && Math.abs(vx) < 120) {
        const corT = THREE.MathUtils.clamp((vz - 4650) / 300, 0, 1);
        h = THREE.MathUtils.lerp(h, baseBeachY - 0.15, corT);
      } else if (vz > 4880) {
        const mergeT = THREE.MathUtils.clamp((vz - 4880) / 220, 0, 1);
        h = THREE.MathUtils.lerp(Math.max(h, baseBeachY), baseBeachY - 0.45, mergeT);
      }

      pos.setY(i, h);

      tmp.copy(cDeepForest).lerp(cLush, n1).lerp(cBrightGreen, n2 * 0.6);
      if (vz > 4600) {
        tmp.lerp(cCoastalGrass, THREE.MathUtils.clamp((vz - 4600) / 300, 0, 0.55));
      }
      if (vz > 4850) {
        const sT = THREE.MathUtils.clamp((vz - 4850) / 220, 0, 1);
        tmp.lerp(cSandEdge, sT * 0.92);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;

      // Dense forest placement across visible hills & beneath flight zone (leaving landing center open)
      const clearRunway = vz > 4760 && Math.abs(vx) < 42;
      if (!clearRunway && vz > 3250 && vz < 5020 && Math.abs(vx) < 1450 && h > 4.0 && hash2(vx * 0.13, vz * 0.17) > 0.36) {
        hillHeights.push({ x: vx, y: h, z: vz });
      }
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const hills = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    hills.receiveShadow = true;
    this.scene.add(hills);

    // 1,050 instanced vibrant forest trees carpeting hills & coastal edge
    const treeCount = Math.min(1050, hillHeights.length + 280);
    const trunkGeo = new THREE.CylinderGeometry(0.45, 0.78, 5.5, 5);
    trunkGeo.translate(0, 2.75, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x5c4028 });

    const crownGeo = new THREE.ConeGeometry(4.5, 12.2, 6);
    crownGeo.translate(0, 9.0, 0);
    const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
    const dummy = new THREE.Object3D();
    const treeColor = new THREE.Color();

    let count = 0;
    for (let i = 0; i < hillHeights.length && count < treeCount - 260; i++) {
      const p = hillHeights[i];
      const jitterX = (hash2(i, 1.1) - 0.5) * 38;
      const jitterZ = (hash2(i, 2.2) - 0.5) * 38;
      if (p.z + jitterZ > 4780 && Math.abs(p.x + jitterX) < 42) continue;
      const scale = 0.88 + hash2(i, 3.3) * 1.45;
      dummy.position.set(p.x + jitterX, p.y - 0.6, p.z + jitterZ);
      dummy.scale.set(scale, scale * (0.9 + hash2(i, 4.4) * 0.4), scale);
      dummy.rotation.y = hash2(i, 5.5) * Math.PI * 2;
      dummy.updateMatrix();
      trunks.setMatrixAt(count, dummy.matrix);
      crowns.setMatrixAt(count, dummy.matrix);
      treeColor.setHSL(0.32 + (hash2(i, 6.6) - 0.5) * 0.07, 0.58, 0.22 + hash2(i, 7.7) * 0.16);
      crowns.setColorAt(count, treeColor);
      count++;
    }

    // Lush coastal forest fringe flanking the backshore (left & right of the landing zone)
    for (let i = 0; count < treeCount; i++) {
      const z = 4740 + hash2(i + 900, 1.3) * 265;
      const side = (i % 2 === 0 ? -1 : 1);
      const x = side * (46 + hash2(i + 900, 2.9) * 950);
      const y = getBeachGroundY(z);
      const scale = 1.05 + hash2(i + 900, 4.1) * 1.15;
      dummy.position.set(x, y - 0.5, z);
      dummy.scale.set(scale, scale * 1.12, scale);
      dummy.rotation.y = hash2(i + 900, 5.8) * Math.PI * 2;
      dummy.updateMatrix();
      trunks.setMatrixAt(count, dummy.matrix);
      crowns.setMatrixAt(count, dummy.matrix);
      treeColor.setHSL(0.33 + (hash2(i + 900, 6.1) - 0.5) * 0.06, 0.62, 0.26 + hash2(i + 900, 7.4) * 0.14);
      crowns.setColorAt(count, treeColor);
      count++;
    }

    trunks.count = count;
    crowns.count = count;
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    this.scene.add(trunks);
    this.scene.add(crowns);
  }

  /**
   * Warm sunlit golden-white sandy beach with distinct dry-sand, darker wet-sand tidal strip,
   * and submerged turquoise shallow seabed — ZERO whiteout glare!
   */
  buildWhiteSandBeach() {
    const width = 8600;
    const length = 1480; // z = 4860 .. 6340 (backshore -> beach -> shallow reef seabed!)
    const segX = 72;
    const segZ = 52;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    const cBackGrass = new THREE.Color(0x9ab06d);
    const cDrySand = new THREE.Color(0xf0e1be);     // Warm sunlit ivory-gold sand (crisp, never clips white!)
    const cWarmDune = new THREE.Color(0xe3cc9e);
    const cWetSand = new THREE.Color(0xb89e74);     // Rich wet shoreline sand for crystal-clear coastline contrast!
    const cShallowBed = new THREE.Color(0x52c4bd);  // Bright turquoise shallow reef bed underwater!
    const cDeepBed = new THREE.Color(0x165e8a);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 5600; // z = 4860 .. 6340
      pos.setZ(i, vz);

      // Natural sweeping bay curve outside central landing corridor
      const curveMask = THREE.MathUtils.smoothstep(Math.abs(vx), 80, 420);
      const coastCurve = (Math.sin(vx * 0.00095) * 42 - Math.min(220, Math.abs(vx) * 0.065)) * curveMask;
      const effZ = vz + coastCurve;

      let y = getBeachGroundY(effZ);
      const ripple = fbm(vx * 0.007, vz * 0.007);
      if (Math.abs(vx) > 65 && effZ < COURSE.SHORELINE_Z - 40) {
        y += ripple * 3.2;
      }
      pos.setY(i, y);

      // Color banding for crystal-clear depth perception from 300m altitude!
      if (effZ < COURSE.BEACH_START_Z + 45) {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.BEACH_START_Z - 55)) / 100, 0, 1);
        tmp.copy(cBackGrass).lerp(cDrySand, t);
      } else if (effZ < COURSE.SHORELINE_Z - 75) {
        tmp.copy(cDrySand).lerp(cWarmDune, ripple * 0.55);
      } else if (effZ < COURSE.SHORELINE_Z + 20) {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.SHORELINE_Z - 75)) / 95, 0, 1);
        tmp.copy(cDrySand).lerp(cWetSand, t);
      } else {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.SHORELINE_Z + 20)) / 480, 0, 1);
        tmp.copy(cShallowBed).lerp(cDeepBed, t);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const sandTex = createBeachSandTexture();
    const mat = new THREE.MeshStandardMaterial({
      map: sandTex,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.02
    });

    const beach = new THREE.Mesh(geo, mat);
    beach.receiveShadow = true;
    this.scene.add(beach);
  }

  /**
   * Adds rich visual scale & altitude reference landmarks along the beach & shallow sea:
   * tropical palm groves, coastal rock outcrops, colorful beach umbrellas, and ocean finish buoys!
   */
  buildBeachLandmarks() {
    // 1. Tropical Palm Trees flanking the white sandy beach (|x| = 48 .. 620, z = 4980 .. 5460)
    const palmCount = 130;
    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.52, 11.5, 6);
    trunkGeo.translate(0, 5.75, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x7c5a3c });

    const frondGeo = new THREE.ConeGeometry(4.8, 3.2, 7);
    frondGeo.translate(0, 11.4, 0);
    const frondMat = new THREE.MeshLambertMaterial({ color: 0x2f943c });

    const palmTrunks = new THREE.InstancedMesh(trunkGeo, trunkMat, palmCount);
    const palmFronds = new THREE.InstancedMesh(frondGeo, frondMat, palmCount);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < palmCount; i++) {
      const side = (i % 2 === 0 ? -1 : 1);
      const x = side * (48 + hash2(i, 3.1) * 580);
      const z = 4980 + hash2(i, 7.2) * 460;
      const y = getBeachGroundY(z);
      const sc = 0.85 + hash2(i, 5.4) * 0.65;
      dummy.position.set(x, y - 0.3, z);
      dummy.rotation.set(
        (hash2(i, 8.1) - 0.5) * 0.22,
        hash2(i, 9.3) * Math.PI * 2,
        side * -(0.08 + hash2(i, 6.2) * 0.14)
      );
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      palmTrunks.setMatrixAt(i, dummy.matrix);
      palmFronds.setMatrixAt(i, dummy.matrix);
    }
    palmTrunks.instanceMatrix.needsUpdate = true;
    palmFronds.instanceMatrix.needsUpdate = true;
    this.scene.add(palmTrunks);
    this.scene.add(palmFronds);

    // 2. Sculpted Coastal Headland Rocks along outer beach flanks
    const rockCount = 54;
    const rockGeo = new THREE.DodecahedronGeometry(1, 1);
    const rockMat = new THREE.MeshLambertMaterial({ color: 0x766e64 });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    for (let i = 0; i < rockCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (72 + hash2(i + 40, 2.1) * 760);
      const z = 5020 + hash2(i + 40, 4.7) * 580;
      const y = getBeachGroundY(z);
      const rx = 4 + hash2(i + 40, 6.1) * 14;
      const ry = 2.5 + hash2(i + 40, 8.2) * 8;
      dummy.position.set(x, y + ry * 0.2, z);
      dummy.scale.set(rx, ry, rx * 0.85);
      dummy.rotation.set(0, hash2(i + 40, 9.4) * Math.PI, 0);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
    }
    rocks.instanceMatrix.needsUpdate = true;
    this.scene.add(rocks);

    // 3. Vibrant Beach Umbrellas along the beach flanks (crisp colorful dots visible from sky!)
    const umbCount = 48;
    const umbGeo = new THREE.ConeGeometry(3.2, 1.3, 8);
    umbGeo.translate(0, 3.2, 0);
    const umbMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const umbs = new THREE.InstancedMesh(umbGeo, umbMat, umbCount);
    const umbColors = [0xff4b3e, 0x0ea5e9, 0xfacc15, 0xf97316, 0x22c55e, 0xffffff];
    const tmpCol = new THREE.Color();
    for (let i = 0; i < umbCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (46 + hash2(i + 120, 1.5) * 260);
      const z = 5160 + hash2(i + 120, 3.9) * 340;
      const y = getBeachGroundY(z);
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, hash2(i + 120, 5.2) * Math.PI, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      umbs.setMatrixAt(i, dummy.matrix);
      tmpCol.setHex(umbColors[i % umbColors.length]);
      umbs.setColorAt(i, tmpCol);
    }
    umbs.instanceMatrix.needsUpdate = true;
    if (umbs.instanceColor) umbs.instanceColor.needsUpdate = true;
    this.scene.add(umbs);

    // 4. Distance Marker Flags along the beach & shallow ocean (500m / 700m / 900m jump markers!)
    this.buildBeachRunwayMarkers();
    this.buildOceanFinishBuoys();
  }

  buildBeachRunwayMarkers() {
    const group = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
    const orangeFlagMat = new THREE.MeshStandardMaterial({ color: 0xff5b1f, roughness: 0.4 });
    const cyanFlagMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4 });

    // Flanking marker flags along the wide beach corridor (|x| = 40) every 110m for dramatic speed & depth cues!
    for (let z = 5020; z <= 5540; z += 105) {
      const y = getBeachGroundY(z);
      for (const side of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 7.5, 6), poleMat);
        pole.position.set(side * 38, y + 3.75, z);
        group.add(pole);

        const flag = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.5, 0.2), z > 5350 ? cyanFlagMat : orangeFlagMat);
        flag.position.set(side * 39.6, y + 6.6, z);
        group.add(flag);
      }
    }
    this.scene.add(group);
  }

  buildOceanFinishBuoys() {
    const buoyGroup = new THREE.Group();
    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xff4518, emissive: 0x330a00, roughness: 0.4 });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x38f2ff });

    const sideOffsets = [-30, 30];
    for (const sx of sideOffsets) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 3.0, 2.2, 12), flagMat);
      base.position.set(sx, 0.4, COURSE.FINISH_Z);
      buoyGroup.add(base);

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.48, 17, 8), postMat);
      pole.position.set(sx, 8.8, COURSE.FINISH_Z);
      buoyGroup.add(pole);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.26, 8, 20), glowMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(sx, 0.25, COURSE.FINISH_Z);
      buoyGroup.add(ring);
    }

    const bannerGeo = new THREE.BoxGeometry(62, 3.6, 0.8);
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#071426';
    ctx.fillRect(0, 0, 512, 64);
    for (let x = 0; x < 512; x += 32) {
      ctx.fillStyle = (x / 32) % 2 === 0 ? '#ffffff' : '#0ea5e9';
      ctx.fillRect(x, 0, 32, 12);
      ctx.fillRect(x, 52, 32, 12);
    }
    ctx.font = '900 34px Orbitron, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SPLASHDOWN ZONE', 256, 33);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const banner = new THREE.Mesh(bannerGeo, new THREE.MeshBasicMaterial({ map: tex }));
    banner.position.set(0, 16.5, COURSE.FINISH_Z);
    buoyGroup.add(banner);

    this.scene.add(buoyGroup);
  }

  /**
   * Vast crystal-clear turquoise shallows -> deep sapphire ocean extending 28 km to the horizon!
   * Zero fog whiteout, clamped sun glints, animated rolling surf foam!
   */
  buildAnimatedOcean() {
    const geo = new THREE.PlaneGeometry(34000, 28000, 72, 72);
    geo.rotateX(-Math.PI / 2);

    this.oceanUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDir },
      uShoreZ: { value: COURSE.SHORELINE_Z }
    };

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      fog: false,
      uniforms: this.oceanUniforms,
      vertexShader: `
        uniform float uTime;
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float wave = sin(wp.x * 0.022 + uTime * 1.5) * 0.18 + cos(wp.z * 0.028 - uTime * 1.9) * 0.18;
          wp.y += wave;
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform float uShoreZ;
        varying vec3 vWorldPos;

        void main() {
          // Match the natural subtle bay curve along the outer coastline
          float curveMask = smoothstep(80.0, 420.0, abs(vWorldPos.x));
          float coastCurve = (sin(vWorldPos.x * 0.00095) * 42.0 - min(220.0, abs(vWorldPos.x) * 0.065)) * curveMask;
          float distFromShore = (vWorldPos.z + coastCurve) - uShoreZ;

          if (distFromShore < -10.0) discard;

          float shallowT = clamp(distFromShore / 520.0, 0.0, 1.0);
          float midT = clamp((distFromShore - 380.0) / 1800.0, 0.0, 1.0);

          // Vibrant tropical turquoise shallows -> rich cerulean -> deep royal ocean blue!
          vec3 colFoam    = vec3(0.92, 0.98, 1.0);
          vec3 colShallow = vec3(0.06, 0.76, 0.82);
          vec3 colMid     = vec3(0.02, 0.44, 0.78);
          vec3 colDeep    = vec3(0.01, 0.16, 0.44);

          vec3 waterCol = mix(colShallow, colMid, smoothstep(0.0, 1.0, shallowT));
          waterCol = mix(waterCol, colDeep, smoothstep(0.0, 1.0, midT));

          // Animated wave ripples & crisp clamped sunlight shimmer (never blows out to white!)
          float w1 = sin(vWorldPos.x * 0.12 + uTime * 2.1) * cos(vWorldPos.z * 0.10 - uTime * 1.7);
          float w2 = sin((vWorldPos.x + vWorldPos.z) * 0.20 - uTime * 2.6);
          vec3 normal = normalize(vec3((w1 + w2) * 0.08, 1.0, (w1 - w2) * 0.08));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 110.0);
          float wideGlint = pow(max(dot(normal, halfVec), 0.0), 22.0);
          float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.4);

          waterCol = mix(waterCol, vec3(0.36, 0.74, 0.98), fresnel * 0.38);
          waterCol += vec3(1.0, 0.96, 0.86) * clamp(spec * 0.95 + wideGlint * 0.16, 0.0, 0.85);

          // Rolling white shoreline surf waves
          float surf1 = smoothstep(26.0, 0.0, abs(distFromShore - 12.0 + sin(vWorldPos.x * 0.028 + uTime * 1.8) * 7.0));
          float surf2 = smoothstep(14.0, 0.0, abs(distFromShore - 46.0 + cos(vWorldPos.x * 0.042 - uTime * 1.4) * 5.0));
          waterCol = mix(waterCol, colFoam, clamp(surf1 * 0.72 + surf2 * 0.35, 0.0, 0.82));

          // Gentle distant horizon blend ONLY beyond 5 km so nearby sea stays 100% vivid!
          float camDist = length(cameraPosition - vWorldPos);
          float haze = smoothstep(5000.0, 26000.0, camDist);
          waterCol = mix(waterCol, vec3(0.56, 0.83, 0.99), haze * 0.88);

          // Crystal clear shallow edge transparency so wet sand & seabed blend naturally
          float alpha = mix(0.62, 0.98, smoothstep(-4.0, 38.0, distFromShore));

          gl_FragColor = vec4(waterCol, alpha);
        }
      `
    });

    const ocean = new THREE.Mesh(geo, mat);
    ocean.position.set(0, COURSE.OCEAN_Y, 19400); // spans z = 5400 .. 33400
    ocean.frustumCulled = false;
    this.scene.add(ocean);
  }

  /**
   * Distant mountain chains & tropical bay headlands framing the horizon.
   */
  buildDistantMountains() {
    const peakGeo = new THREE.ConeGeometry(1, 1, 7);
    peakGeo.translate(0, 0.5, 0);
    const peakMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const peaks = [];
    for (let i = 0; i < 48; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = -800 + (i / 48) * 8400 + (hash2(i, 9.1) - 0.5) * 400;
      const x = side * (2200 + hash2(i, 4.2) * 2100);
      const radius = 400 + hash2(i, 3.3) * 650;
      const height = 290 + hash2(i, 7.7) * 560;
      peaks.push({ x, z, radius, height, coastal: z > 3200 });
    }
    // Scenic tropical headland islands framing the far ocean bay
    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = 8200 + hash2(i + 50, 2.1) * 6500;
      const x = side * (1800 + hash2(i + 50, 5.4) * 4800);
      const radius = 580 + hash2(i + 50, 8.2) * 780;
      const height = 210 + hash2(i + 50, 6.7) * 380;
      peaks.push({ x, z, radius, height, coastal: true });
    }

    const inst = new THREE.InstancedMesh(peakGeo, peakMat, peaks.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    peaks.forEach((p, idx) => {
      dummy.position.set(p.x, -12, p.z);
      dummy.scale.set(p.radius, p.height, p.radius * 0.9);
      dummy.rotation.y = hash2(idx, 11.4) * Math.PI * 2;
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      if (p.coastal) {
        col.setHSL(0.52 + (hash2(idx, 2.8) - 0.5) * 0.06, 0.36, 0.36 + hash2(idx, 1.9) * 0.14);
      } else {
        col.setHSL(0.09 + (hash2(idx, 2.8) - 0.5) * 0.04, 0.24, 0.44 + hash2(idx, 1.9) * 0.14);
      }
      inst.setColorAt(idx, col);
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.scene.add(inst);
  }

  update(dt, elapsed, carPos) {
    if (this.oceanUniforms) {
      this.oceanUniforms.uTime.value = elapsed;
    }
    if (this.skyMesh && carPos) {
      this.skyMesh.position.copy(carPos);
    }
    if (this.sunLight && carPos) {
      this.sunLight.position.copy(carPos).addScaledVector(this.sunDir, 450);
      this.sunLight.target.position.copy(carPos);
      this.sunLight.target.updateMatrixWorld();
    }
  }
}
