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
    this.scene.background = new THREE.Color(0x3a96f5);
    // Distant blue horizon haze only past 7 km so the entire 1000 km/h plunge & 2.2 km flight stay crystal-clear!
    this.scene.fog = new THREE.Fog(0x7ac6fc, 7000, 46000);

    const hemi = new THREE.HemisphereLight(0xd2eeff, 0x4f7850, 0.90);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4df, 2.05);
    sun.position.copy(this.sunDir).multiplyScalar(1500);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 4200;
    const d = 150;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    this.sunLight = sun;
    this.scene.add(sun);
    this.scene.add(sun.target);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();

    const envSkyGeo = new THREE.SphereGeometry(50, 24, 16);
    const envSkyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uSunDir: { value: this.sunDir } },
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
   * Always-visible giant daytime sky dome (radius 54 km, inside camera.far = 72 km).
   */
  buildSkyDome() {
    const geo = new THREE.SphereGeometry(54000, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { uSunDir: { value: this.sunDir } },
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
          vec3 zenith  = vec3(0.05, 0.36, 0.88);
          vec3 midSky  = vec3(0.22, 0.62, 0.96);
          vec3 horizon = vec3(0.58, 0.84, 0.99);
          vec3 oceanBg = vec3(0.03, 0.24, 0.58);

          vec3 col;
          if (h > 0.0) {
            col = mix(horizon, midSky, smoothstep(0.0, 0.22, h));
            col = mix(col, zenith, smoothstep(0.18, 0.82, h));
          } else {
            col = mix(horizon, oceanBg, smoothstep(0.0, 0.26, -h));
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
   * Fair-weather clouds distributed across the 1.4 km summit sky & coastal bay,
   * strictly outside the flight corridor so the camera never hits whiteout.
   */
  buildClouds() {
    const puffGeo = new THREE.IcosahedronGeometry(1, 2);
    const puffMat = new THREE.MeshLambertMaterial({
      color: 0xf6faff,
      emissive: 0xaad4f5,
      emissiveIntensity: 0.15
    });

    const cloudClusters = [];
    for (let i = 0; i < 120; i++) {
      const z = -1000 + hash2(i, 1.3) * 23000;
      const side = (i % 2 === 0 ? 1 : -1);
      const lateralMin = (z > 6800) ? 380 : 220;
      const x = side * (lateralMin + hash2(i, 2.7) * 5200);
      const y = (z > 7400 ? 680 : 420) + hash2(i, 4.1) * 1250;
      const baseScale = 40 + hash2(i, 5.9) * 90;
      cloudClusters.push({ x, y, z, baseScale, seed: i });
    }
    for (let i = 0; i < 48; i++) {
      const z = 600 + hash2(i + 200, 1.7) * 24000;
      const x = (hash2(i + 200, 3.1) - 0.5) * 9000;
      const y = 1650 + hash2(i + 200, 6.2) * 520;
      const baseScale = 75 + hash2(i + 200, 8.4) * 110;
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
   * Early-stage sunlit dry grassland plateau & rocky canyon hills (z = -1400 .. 5200).
   */
  buildStartHighlands() {
    const width = 9200;
    const length = 6600;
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
      const vz = pos.getZ(i) + 1900; // z = -1400 .. 5200
      pos.setZ(i, vz);

      const centerDist = Math.abs(vx);
      const n1 = fbm(vx * 0.00045 + 4.1, vz * 0.00045 + 2.3);
      const n2 = fbm(vx * 0.0014 + 9.2, vz * 0.0014 + 1.7);
      const endFade = vz > 4000 ? Math.max(0, 1 - (vz - 4000) / 1200) : 1.0;

      let h = 42 + n1 * 110 + n2 * 28;
      if (centerDist > 160) {
        const flankBoost = Math.min(1, (centerDist - 160) / 1100);
        h += flankBoost * (65 + n1 * 240);
      } else {
        h = Math.min(h, 118);
      }
      h *= endFade;
      pos.setY(i, h);

      const rockMask = THREE.MathUtils.clamp((h - 150) / 130 + n2 * 0.35, 0, 1);
      tmp.copy(cDryGrass).lerp(cSage, n2);
      tmp.lerp(cRock, rockMask * 0.85);
      if (h > 250) tmp.lerp(cRidge, Math.min(1, (h - 250) / 120));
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
   * Lush emerald coastal hills & dense forest carpeting the valley beneath Stages 3-5
   * seamlessly down into the sandy beach backshore (z = 4800 .. 9600).
   */
  buildCoastalHillsAndForest() {
    const width = 12000;
    const length = 5400;
    const segX = 88;
    const segZ = 60;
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
      const vz = pos.getZ(i) + 7500; // z = 4800 .. 10200
      pos.setZ(i, vz);

      const n1 = fbm(vx * 0.0005 + 12.4, vz * 0.0005 + 7.1);
      const n2 = fbm(vx * 0.0018 + 3.2, vz * 0.0018 + 6.8);

      const beachBlend = THREE.MathUtils.clamp((vz - 8950) / 960, 0, 1);
      const coastalFactor = 1.0 - beachBlend * beachBlend * (3 - 2 * beachBlend);
      const flankBoost = Math.min(1, Math.max(0, (Math.abs(vx) - 180) / 1300));

      let h = (16 + n1 * 95 + n2 * 26 + flankBoost * (85 + n1 * 210)) * coastalFactor;

      const baseBeachY = getBeachGroundY(vz);
      if (vz > 9300 && Math.abs(vx) < 180) {
        const corT = THREE.MathUtils.clamp((vz - 9300) / 560, 0, 1);
        h = THREE.MathUtils.lerp(h, baseBeachY - 0.15, corT);
      } else if (vz > 9650) {
        const mergeT = THREE.MathUtils.clamp((vz - 9650) / 420, 0, 1);
        h = THREE.MathUtils.lerp(Math.max(h, baseBeachY), baseBeachY - 0.45, mergeT);
      }

      pos.setY(i, h);

      tmp.copy(cDeepForest).lerp(cLush, n1).lerp(cBrightGreen, n2 * 0.6);
      if (vz > 9200) {
        tmp.lerp(cCoastalGrass, THREE.MathUtils.clamp((vz - 9200) / 480, 0, 0.55));
      }
      if (vz > 9600) {
        const sT = THREE.MathUtils.clamp((vz - 9600) / 400, 0, 1);
        tmp.lerp(cSandEdge, sT * 0.92);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;

      const clearRunway = vz > 9450 && Math.abs(vx) < 55;
      if (!clearRunway && vz > 6200 && vz < 9950 && Math.abs(vx) < 2600 && h > 4.5 && hash2(vx * 0.08, vz * 0.11) > 0.38) {
        hillHeights.push({ x: vx, y: h, z: vz });
      }
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const hills = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    hills.receiveShadow = true;
    this.scene.add(hills);

    const treeCount = Math.min(1200, hillHeights.length + 340);
    const trunkGeo = new THREE.CylinderGeometry(0.55, 0.95, 7.0, 5);
    trunkGeo.translate(0, 3.5, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x5c4028 });

    const crownGeo = new THREE.ConeGeometry(5.6, 15.0, 6);
    crownGeo.translate(0, 11.2, 0);
    const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
    const dummy = new THREE.Object3D();
    const treeColor = new THREE.Color();

    let count = 0;
    for (let i = 0; i < hillHeights.length && count < treeCount - 320; i++) {
      const p = hillHeights[i];
      const jitterX = (hash2(i, 1.1) - 0.5) * 65;
      const jitterZ = (hash2(i, 2.2) - 0.5) * 65;
      if (p.z + jitterZ > 9450 && Math.abs(p.x + jitterX) < 55) continue;
      const scale = 0.95 + hash2(i, 3.3) * 1.65;
      dummy.position.set(p.x + jitterX, p.y - 0.8, p.z + jitterZ);
      dummy.scale.set(scale, scale * (0.9 + hash2(i, 4.4) * 0.4), scale);
      dummy.rotation.y = hash2(i, 5.5) * Math.PI * 2;
      dummy.updateMatrix();
      trunks.setMatrixAt(count, dummy.matrix);
      crowns.setMatrixAt(count, dummy.matrix);
      treeColor.setHSL(0.32 + (hash2(i, 6.6) - 0.5) * 0.07, 0.58, 0.22 + hash2(i, 7.7) * 0.16);
      crowns.setColorAt(count, treeColor);
      count++;
    }

    for (let i = 0; count < treeCount; i++) {
      const z = 9400 + hash2(i + 900, 1.3) * 520;
      const side = (i % 2 === 0 ? -1 : 1);
      const x = side * (62 + hash2(i + 900, 2.9) * 1650);
      const y = getBeachGroundY(z);
      const scale = 1.1 + hash2(i + 900, 4.1) * 1.3;
      dummy.position.set(x, y - 0.6, z);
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
   * Expansive sunlit golden-white sandy beach bay (z = 9700 .. 13100) with crisp dry-sand,
   * darker wet shoreline band, and shallow turquoise reef bed.
   */
  buildWhiteSandBeach() {
    const width = 14000;
    const length = 3400; // z = 9700 .. 13100
    const segX = 80;
    const segZ = 60;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    const cBackGrass = new THREE.Color(0x9ab06d);
    const cDrySand = new THREE.Color(0xf0e1be);
    const cWarmDune = new THREE.Color(0xe3cc9e);
    const cWetSand = new THREE.Color(0xb89e74);
    const cShallowBed = new THREE.Color(0x52c4bd);
    const cDeepBed = new THREE.Color(0x165e8a);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 11400; // z = 9700 .. 13100
      pos.setZ(i, vz);

      const curveMask = THREE.MathUtils.smoothstep(Math.abs(vx), 120, 680);
      const coastCurve = (Math.sin(vx * 0.00055) * 65 - Math.min(360, Math.abs(vx) * 0.055)) * curveMask;
      const effZ = vz + coastCurve;

      let y = getBeachGroundY(effZ);
      const ripple = fbm(vx * 0.0045, vz * 0.0045);
      if (Math.abs(vx) > 85 && effZ < COURSE.SHORELINE_Z - 60) {
        y += ripple * 4.2;
      }
      pos.setY(i, y);

      if (effZ < COURSE.BEACH_START_Z + 80) {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.BEACH_START_Z - 80)) / 160, 0, 1);
        tmp.copy(cBackGrass).lerp(cDrySand, t);
      } else if (effZ < COURSE.SHORELINE_Z - 110) {
        tmp.copy(cDrySand).lerp(cWarmDune, ripple * 0.55);
      } else if (effZ < COURSE.SHORELINE_Z + 35) {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.SHORELINE_Z - 110)) / 145, 0, 1);
        tmp.copy(cDrySand).lerp(cWetSand, t);
      } else {
        const t = THREE.MathUtils.clamp((effZ - (COURSE.SHORELINE_Z + 35)) / 900, 0, 1);
        tmp.copy(cShallowBed).lerp(cDeepBed, t);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const sandTex = createBeachSandTexture();
    sandTex.repeat.set(48, 36);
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
   * Tropical palm groves, coastal boulders, colorful umbrellas, and distance flags
   * along the 1.53 km beach bay for sharp altitude & speed sensation!
   */
  buildBeachLandmarks() {
    const palmCount = 210;
    const trunkGeo = new THREE.CylinderGeometry(0.32, 0.58, 13.0, 6);
    trunkGeo.translate(0, 6.5, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x7c5a3c });

    const frondGeo = new THREE.ConeGeometry(5.5, 3.6, 7);
    frondGeo.translate(0, 13.0, 0);
    const frondMat = new THREE.MeshLambertMaterial({ color: 0x2f943c });

    const palmTrunks = new THREE.InstancedMesh(trunkGeo, trunkMat, palmCount);
    const palmFronds = new THREE.InstancedMesh(frondGeo, frondMat, palmCount);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < palmCount; i++) {
      const side = (i % 2 === 0 ? -1 : 1);
      const x = side * (60 + hash2(i, 3.1) * 1100);
      const z = COURSE.BEACH_START_Z + 40 + hash2(i, 7.2) * (COURSE.SHORELINE_Z - COURSE.BEACH_START_Z - 110);
      const y = getBeachGroundY(z);
      const sc = 0.9 + hash2(i, 5.4) * 0.75;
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

    // Coastal boulders
    const rockCount = 72;
    const rockGeo = new THREE.DodecahedronGeometry(1, 1);
    const rockMat = new THREE.MeshLambertMaterial({ color: 0x766e64 });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    for (let i = 0; i < rockCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (95 + hash2(i + 40, 2.1) * 1350);
      const z = COURSE.BEACH_START_Z + 80 + hash2(i + 40, 4.7) * 1500;
      const y = getBeachGroundY(z);
      const rx = 5 + hash2(i + 40, 6.1) * 18;
      const ry = 3 + hash2(i + 40, 8.2) * 10;
      dummy.position.set(x, y + ry * 0.2, z);
      dummy.scale.set(rx, ry, rx * 0.85);
      dummy.rotation.set(0, hash2(i + 40, 9.4) * Math.PI, 0);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
    }
    rocks.instanceMatrix.needsUpdate = true;
    this.scene.add(rocks);

    // Colorful beach umbrellas along beach flanks
    const umbCount = 84;
    const umbGeo = new THREE.ConeGeometry(3.8, 1.5, 8);
    umbGeo.translate(0, 3.8, 0);
    const umbMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const umbs = new THREE.InstancedMesh(umbGeo, umbMat, umbCount);
    const umbColors = [0xff4b3e, 0x0ea5e9, 0xfacc15, 0xf97316, 0x22c55e, 0xffffff];
    const tmpCol = new THREE.Color();
    for (let i = 0; i < umbCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (56 + hash2(i + 120, 1.5) * 440);
      const z = COURSE.BEACH_START_Z + 180 + hash2(i + 120, 3.9) * (COURSE.SHORELINE_Z - COURSE.BEACH_START_Z - 260);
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

    this.buildBeachRunwayMarkers();
    this.buildOceanFinishBuoys();
  }

  buildBeachRunwayMarkers() {
    const group = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
    const orangeFlagMat = new THREE.MeshStandardMaterial({ color: 0xff5b1f, roughness: 0.4 });
    const cyanFlagMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4 });

    for (let z = COURSE.BEACH_START_Z + 80; z <= COURSE.SHORELINE_Z - 60; z += 180) {
      const y = getBeachGroundY(z);
      for (const side of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 10, 6), poleMat);
        pole.position.set(side * 46, y + 5, z);
        group.add(pole);

        const flag = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.0, 0.25), z > COURSE.SHORELINE_Z - 500 ? cyanFlagMat : orangeFlagMat);
        flag.position.set(side * 48.2, y + 8.8, z);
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

    const sideOffsets = [-38, 38];
    for (const sx of sideOffsets) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.8, 3.6, 2.4, 12), flagMat);
      base.position.set(sx, 0.5, COURSE.FINISH_Z);
      buoyGroup.add(base);

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 20, 8), postMat);
      pole.position.set(sx, 10.2, COURSE.FINISH_Z);
      buoyGroup.add(pole);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.3, 8, 20), glowMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(sx, 0.3, COURSE.FINISH_Z);
      buoyGroup.add(ring);
    }

    const bannerGeo = new THREE.BoxGeometry(78, 4.4, 1.0);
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
    banner.position.set(0, 19.5, COURSE.FINISH_Z);
    buoyGroup.add(banner);

    this.scene.add(buoyGroup);
  }

  /**
   * Vast crystal-clear turquoise shallows -> deep sapphire ocean extending 44 km to the horizon!
   */
  buildAnimatedOcean() {
    const geo = new THREE.PlaneGeometry(54000, 44000, 72, 72);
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
          float wave = sin(wp.x * 0.018 + uTime * 1.5) * 0.20 + cos(wp.z * 0.022 - uTime * 1.9) * 0.20;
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
          float curveMask = smoothstep(120.0, 680.0, abs(vWorldPos.x));
          float coastCurve = (sin(vWorldPos.x * 0.00055) * 65.0 - min(360.0, abs(vWorldPos.x) * 0.055)) * curveMask;
          float distFromShore = (vWorldPos.z + coastCurve) - uShoreZ;

          if (distFromShore < -14.0) discard;

          float shallowT = clamp(distFromShore / 950.0, 0.0, 1.0);
          float midT = clamp((distFromShore - 750.0) / 3200.0, 0.0, 1.0);

          vec3 colFoam    = vec3(0.92, 0.98, 1.0);
          vec3 colShallow = vec3(0.06, 0.76, 0.82);
          vec3 colMid     = vec3(0.02, 0.44, 0.78);
          vec3 colDeep    = vec3(0.01, 0.16, 0.44);

          vec3 waterCol = mix(colShallow, colMid, smoothstep(0.0, 1.0, shallowT));
          waterCol = mix(waterCol, colDeep, smoothstep(0.0, 1.0, midT));

          float w1 = sin(vWorldPos.x * 0.10 + uTime * 2.1) * cos(vWorldPos.z * 0.09 - uTime * 1.7);
          float w2 = sin((vWorldPos.x + vWorldPos.z) * 0.16 - uTime * 2.6);
          vec3 normal = normalize(vec3((w1 + w2) * 0.08, 1.0, (w1 - w2) * 0.08));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 110.0);
          float wideGlint = pow(max(dot(normal, halfVec), 0.0), 22.0);
          float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.4);

          waterCol = mix(waterCol, vec3(0.36, 0.74, 0.98), fresnel * 0.38);
          waterCol += vec3(1.0, 0.96, 0.86) * clamp(spec * 0.95 + wideGlint * 0.16, 0.0, 0.85);

          float surf1 = smoothstep(34.0, 0.0, abs(distFromShore - 18.0 + sin(vWorldPos.x * 0.022 + uTime * 1.8) * 9.0));
          float surf2 = smoothstep(18.0, 0.0, abs(distFromShore - 68.0 + cos(vWorldPos.x * 0.032 - uTime * 1.4) * 7.0));
          waterCol = mix(waterCol, colFoam, clamp(surf1 * 0.72 + surf2 * 0.35, 0.0, 0.82));

          float camDist = length(cameraPosition - vWorldPos);
          float haze = smoothstep(8500.0, 42000.0, camDist);
          waterCol = mix(waterCol, vec3(0.56, 0.83, 0.99), haze * 0.88);

          float alpha = mix(0.62, 0.98, smoothstep(-6.0, 52.0, distFromShore));

          gl_FragColor = vec4(waterCol, alpha);
        }
      `
    });

    const ocean = new THREE.Mesh(geo, mat);
    ocean.position.set(0, COURSE.OCEAN_Y, 32600); // spans z = 10600 .. 54600
    ocean.frustumCulled = false;
    this.scene.add(ocean);
  }

  buildDistantMountains() {
    const peakGeo = new THREE.ConeGeometry(1, 1, 7);
    peakGeo.translate(0, 0.5, 0);
    const peakMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const peaks = [];
    for (let i = 0; i < 60; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = -1200 + (i / 60) * 14500 + (hash2(i, 9.1) - 0.5) * 600;
      const x = side * (3200 + hash2(i, 4.2) * 3200);
      const radius = 580 + hash2(i, 3.3) * 950;
      const height = 420 + hash2(i, 7.7) * 860;
      peaks.push({ x, z, radius, height, coastal: z > 5800 });
    }
    for (let i = 0; i < 18; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = 14800 + hash2(i + 50, 2.1) * 11500;
      const x = side * (2800 + hash2(i + 50, 5.4) * 7800);
      const radius = 850 + hash2(i + 50, 8.2) * 1100;
      const height = 280 + hash2(i + 50, 6.7) * 520;
      peaks.push({ x, z, radius, height, coastal: true });
    }

    const inst = new THREE.InstancedMesh(peakGeo, peakMat, peaks.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    peaks.forEach((p, idx) => {
      dummy.position.set(p.x, -16, p.z);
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
