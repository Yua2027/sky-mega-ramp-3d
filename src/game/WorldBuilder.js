import * as THREE from 'three';
import { COURSE, getBeachGroundY } from './CourseData.js';
import { createBeachSandTexture } from './Textures.js';

/**
 * Deterministic fast hash for repeatable scenic mountain/hill/tree placement.
 */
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
    this.cloudGroup = null;
    this.sunDir = new THREE.Vector3(0.42, 0.62, 0.66).normalize();
  }

  build() {
    this.setupLightingAndEnv();
    this.buildSkyDome();
    this.buildClouds();
    this.buildStartHighlands();
    this.buildCoastalHillsAndForest();
    this.buildWhiteSandBeach();
    this.buildAnimatedOcean();
    this.buildDistantMountains();
  }

  setupLightingAndEnv() {
    // Crisp bright daytime fog that preserves overwhelming vistas
    this.scene.fog = new THREE.FogExp2(0x9bd4ff, 0.000115);

    // Hemisphere bounce: azure sky above, sunlit warm earth/turquoise below
    const hemi = new THREE.HemisphereLight(0xdff3ff, 0x6b8b60, 1.15);
    this.scene.add(hemi);

    // Strong bright daytime sun directional light
    const sun = new THREE.DirectionalLight(0xfff7e6, 2.65);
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

    // Generate a bright sky-and-sun PMREM environment map so glossy black Supra paint shines!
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
          vec3 zenith = vec3(0.10, 0.48, 0.96);
          vec3 horizon = vec3(0.76, 0.91, 1.0);
          vec3 ground = vec3(0.24, 0.42, 0.48);
          vec3 col = h >= 0.0
            ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55))
            : mix(horizon, ground, pow(clamp(-h, 0.0, 1.0), 0.45));
          float sunDot = max(0.0, dot(normalize(vPos), normalize(uSunDir)));
          col += vec3(1.0, 0.96, 0.85) * pow(sunDot, 24.0) * 1.6;
          col += vec3(1.0, 0.98, 0.92) * smoothstep(0.992, 0.998, sunDot) * 4.0;
          // Subtle bright cloud bands in reflection
          float cloudBand = smoothstep(0.08, 0.25, h) * (1.0 - smoothstep(0.25, 0.55, h));
          col = mix(col, vec3(0.98, 0.99, 1.0), cloudBand * 0.22);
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

  buildSkyDome() {
    const geo = new THREE.SphereGeometry(14000, 32, 20);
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
          vec3 zenith = vec3(0.07, 0.44, 0.94);
          vec3 midSky = vec3(0.26, 0.67, 0.98);
          vec3 horizon = vec3(0.76, 0.92, 1.0);
          vec3 lower = vec3(0.55, 0.80, 0.96);

          vec3 col;
          if (h > 0.0) {
            col = mix(horizon, midSky, smoothstep(0.0, 0.24, h));
            col = mix(col, zenith, smoothstep(0.20, 0.85, h));
          } else {
            col = mix(horizon, lower, clamp(-h * 4.0, 0.0, 1.0));
          }

          float sunAmt = max(0.0, dot(dir, normalize(uSunDir)));
          col += vec3(1.0, 0.93, 0.78) * pow(sunAmt, 14.0) * 0.45;
          col += vec3(1.0, 0.98, 0.90) * pow(sunAmt, 180.0) * 1.1;
          col += vec3(1.0, 1.0, 0.96) * smoothstep(0.9990, 0.9997, sunAmt) * 2.2;

          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const sky = new THREE.Mesh(geo, mat);
    sky.frustumCulled = false;
    this.skyMesh = sky;
    this.scene.add(sky);
  }

  buildClouds() {
    // Instanced puffy bright white daytime clouds across high altitude & horizon
    const puffGeo = new THREE.IcosahedronGeometry(1, 2);
    const puffMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      emissive: 0xdbeeff,
      emissiveIntensity: 0.32
    });

    const cloudClusters = [];
    // Generate ~95 scenic cloud clusters distributed along the course & flanks
    for (let i = 0; i < 95; i++) {
      const z = -600 + hash2(i, 1.3) * 8600;
      const side = (i % 2 === 0 ? 1 : -1);
      // Keep direct center road clear below summit, allow dramatic nearby clouds at high altitude!
      const lateralMin = (z > 2900 && z < 4400) ? 75 : 150;
      const x = side * (lateralMin + hash2(i, 2.7) * 2400);
      const y = 320 + hash2(i, 4.1) * 780;
      const baseScale = 24 + hash2(i, 5.9) * 58;
      cloudClusters.push({ x, y, z, baseScale, seed: i });
    }
    // Add high overhead clouds directly above the sky & ocean
    for (let i = 0; i < 36; i++) {
      const z = 400 + hash2(i + 200, 1.7) * 7200;
      const x = (hash2(i + 200, 3.1) - 0.5) * 3200;
      const y = 960 + hash2(i + 200, 6.2) * 360;
      const baseScale = 45 + hash2(i + 200, 8.4) * 75;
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
          c.y + (p === 0 ? c.baseScale * 0.22 : (hash2(c.seed, p + 20) - 0.5) * c.baseScale * 0.28),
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
    this.cloudMesh = inst;
    this.scene.add(inst);
  }

  /**
   * Early-stage sunlit dry grassland plateau & rocky canyon hills (z = -900 .. 2700).
   */
  buildStartHighlands() {
    const width = 4600;
    const length = 3700;
    const segX = 72;
    const segZ = 56;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cDryGrass = new THREE.Color(0xb8a35c);
    const cSage = new THREE.Color(0x8c9652);
    const cRock = new THREE.Color(0x8e7c68);
    const cRidge = new THREE.Color(0x70655a);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 900; // covers z = -950 .. 2750
      pos.setZ(i, vz);

      // Keep terrain clearly underneath the start ramp (y=140 at z=0) while flanking with scenic rock ridges
      const centerDist = Math.abs(vx);
      const n1 = fbm(vx * 0.00075 + 4.1, vz * 0.00075 + 2.3);
      const n2 = fbm(vx * 0.0022 + 9.2, vz * 0.0022 + 1.7);

      // Taper downward toward the lush valley past z = 2100
      const endFade = vz > 2000 ? Math.max(0, 1 - (vz - 2000) / 750) : 1.0;

      let h = 42 + n1 * 92 + n2 * 24;
      // Add rocky mesas/ridges on left & right flanks
      if (centerDist > 120) {
        const flankBoost = Math.min(1, (centerDist - 120) / 750);
        h += flankBoost * (45 + n1 * 185);
      } else {
        // Keep central valley nicely beneath the orange ramp (which starts at y=140)
        h = Math.min(h, 118);
      }
      h *= endFade;
      pos.setY(i, h);

      // Vertex color blending: dry golden grassland + rocky slopes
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

    const mat = new THREE.MeshLambertMaterial({
      vertexColors: true
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  /**
   * Mid-to-late-stage lush green rolling hills & coastal forest leading down to the white beach!
   */
  buildCoastalHillsAndForest() {
    const width = 5200;
    const length = 2700; // z = 2500 .. 5200
    const segX = 76;
    const segZ = 52;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cLush = new THREE.Color(0x2f7d3a);
    const cBrightGreen = new THREE.Color(0x4ea147);
    const cDeepForest = new THREE.Color(0x1f592c);
    const cSandEdge = new THREE.Color(0xe9dfb7);
    const tmp = new THREE.Color();

    const hillHeights = [];

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 3820; // covers z = 2470 .. 5170
      pos.setZ(i, vz);

      const n1 = fbm(vx * 0.0008 + 12.4, vz * 0.0008 + 7.1);
      const n2 = fbm(vx * 0.0028 + 3.2, vz * 0.0028 + 6.8);

      // Smooth slope down to beach elevation as vz approaches 4980
      const beachBlend = THREE.MathUtils.clamp((vz - 4380) / 620, 0, 1);
      const coastalFactor = 1.0 - beachBlend * beachBlend * (3 - 2 * beachBlend);

      const flankBoost = Math.min(1, Math.max(0, (Math.abs(vx) - 180) / 900));
      let h = (14 + n1 * 72 + n2 * 22 + flankBoost * (45 + n1 * 120)) * coastalFactor;

      // Gently merge into backshore sand height around z >= 4920
      const baseBeachY = getBeachGroundY(vz);
      if (vz > 4850) {
        const mergeT = THREE.MathUtils.clamp((vz - 4850) / 260, 0, 1);
        h = THREE.MathUtils.lerp(Math.max(h, baseBeachY), baseBeachY - 0.6, mergeT);
      }

      pos.setY(i, h);

      // Rich lush coastal vegetation vertex colors
      tmp.copy(cDeepForest).lerp(cLush, n1).lerp(cBrightGreen, n2 * 0.65);
      if (vz > 4760) {
        const sT = THREE.MathUtils.clamp((vz - 4760) / 260, 0, 1);
        tmp.lerp(cSandEdge, sT * 0.9);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;

      // Record sample tree positions on lush green hills right below the sky flight path!
      if (vz > 3350 && vz < 4980 && Math.abs(vx) < 1200 && h > 4.5 && hash2(vx * 0.13, vz * 0.17) > 0.42) {
        hillHeights.push({ x: vx, y: h, z: vz });
      }
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const hills = new THREE.Mesh(geo, mat);
    hills.receiveShadow = true;
    this.scene.add(hills);

    // Instanced lush green forest trees (trunks + leafy crowns) carpeting the hills & coastal fringe!
    const treeCount = Math.min(850, hillHeights.length + 280);
    const trunkGeo = new THREE.CylinderGeometry(0.45, 0.75, 5.5, 5);
    trunkGeo.translate(0, 2.75, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x5d432c });

    const crownGeo = new THREE.ConeGeometry(4.2, 11.5, 6);
    crownGeo.translate(0, 8.8, 0);
    const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
    const dummy = new THREE.Object3D();
    const treeColor = new THREE.Color();

    let count = 0;
    for (let i = 0; i < hillHeights.length && count < treeCount - 220; i++) {
      const p = hillHeights[i];
      const jitterX = (hash2(i, 1.1) - 0.5) * 42;
      const jitterZ = (hash2(i, 2.2) - 0.5) * 42;
      const scale = 0.85 + hash2(i, 3.3) * 1.45;
      dummy.position.set(p.x + jitterX, p.y - 0.5, p.z + jitterZ);
      dummy.scale.set(scale, scale * (0.9 + hash2(i, 4.4) * 0.4), scale);
      dummy.rotation.y = hash2(i, 5.5) * Math.PI * 2;
      dummy.updateMatrix();
      trunks.setMatrixAt(count, dummy.matrix);
      crowns.setMatrixAt(count, dummy.matrix);
      treeColor.setHSL(0.31 + (hash2(i, 6.6) - 0.5) * 0.07, 0.56, 0.24 + hash2(i, 7.7) * 0.16);
      crowns.setColorAt(count, treeColor);
      count++;
    }

    // Add lush coastal tree line right behind the white sand beach (z = 4860 .. 5010)
    // leaving a generous clear corridor in the center-beach for the landing!
    for (let i = 0; count < treeCount; i++) {
      const z = 4780 + hash2(i + 900, 1.3) * 235;
      const x = (hash2(i + 900, 2.9) - 0.5) * 1450;
      const y = getBeachGroundY(z);
      const scale = 1.0 + hash2(i + 900, 4.1) * 1.1;
      dummy.position.set(x, y - 0.4, z);
      dummy.scale.set(scale, scale * 1.1, scale);
      dummy.rotation.y = hash2(i + 900, 5.8) * Math.PI * 2;
      dummy.updateMatrix();
      trunks.setMatrixAt(count, dummy.matrix);
      crowns.setMatrixAt(count, dummy.matrix);
      treeColor.setHSL(0.32 + (hash2(i + 900, 6.1) - 0.5) * 0.06, 0.60, 0.28 + hash2(i + 900, 7.4) * 0.14);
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
   * Wide gleaming sunlit white sandy beach (z = 4900 .. 5660) sloping seamlessly into shallow turquoise sea.
   */
  buildWhiteSandBeach() {
    const width = 4600;
    const length = 920; // z = 4900 .. 5820 (extends slightly underwater as bright white shallow seabed!)
    const segX = 48;
    const segZ = 36;
    const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i) + 5360; // z = 4900 .. 5820
      pos.setZ(i, vz);
      // Slight gentle natural curve to the coastline away from center
      const coastCurve = Math.sin(vx * 0.0012) * 28;
      let y = getBeachGroundY(vz + coastCurve * (Math.abs(vx) > 90 ? 1 : 0));
      // Subtle organic sand dune ripples far away from landing runway
      if (Math.abs(vx) > 85 && vz < COURSE.SHORELINE_Z - 40) {
        y += fbm(vx * 0.008, vz * 0.008) * 2.4;
      }
      pos.setY(i, y);
    }
    geo.computeVertexNormals();

    const sandTex = createBeachSandTexture();
    const mat = new THREE.MeshStandardMaterial({
      map: sandTex,
      color: 0xfff8ea,
      roughness: 0.88,
      metalness: 0.02
    });

    const beach = new THREE.Mesh(geo, mat);
    beach.receiveShadow = true;
    this.scene.add(beach);

    // Subtle celebratory coastal finish line buoys out in the shallow turquoise sea!
    this.buildOceanFinishBuoys();
  }

  buildOceanFinishBuoys() {
    const buoyGroup = new THREE.Group();
    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xff4518, emissive: 0x441000, roughness: 0.4 });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x38f2ff });

    const sideOffsets = [-24, 24];
    for (const sx of sideOffsets) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.8, 2.0, 12), flagMat);
      base.position.set(sx, 0.4, COURSE.FINISH_Z);
      buoyGroup.add(base);

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 16, 8), postMat);
      pole.position.set(sx, 8.5, COURSE.FINISH_Z);
      buoyGroup.add(pole);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.25, 8, 20), glowMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(sx, 0.25, COURSE.FINISH_Z);
      buoyGroup.add(ring);
    }

    // Floating translucent checkered banner archway in the turquoise shallows
    const bannerGeo = new THREE.BoxGeometry(50, 3.2, 0.8);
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
    ctx.fillText('SPLASHDOWN FINISH', 256, 33);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const banner = new THREE.Mesh(bannerGeo, new THREE.MeshBasicMaterial({ map: tex }));
    banner.position.set(0, 15.5, COURSE.FINISH_Z);
    buoyGroup.add(banner);

    this.scene.add(buoyGroup);
  }

  /**
   * Sparkling turquoise-shallow to deep-sapphire-blue animated ocean with sun glint & surf foam!
   */
  buildAnimatedOcean() {
    const geo = new THREE.PlaneGeometry(16000, 12000, 64, 64);
    geo.rotateX(-Math.PI / 2);

    this.oceanUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDir },
      uShoreZ: { value: COURSE.SHORELINE_Z }
    };

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: this.oceanUniforms,
      vertexShader: `
        uniform float uTime;
        varying vec3 vWorldPos;
        void main() {
          vec3 p = position;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          float wave = sin(wp.x * 0.025 + uTime * 1.4) * 0.16 + cos(wp.z * 0.032 - uTime * 1.8) * 0.16;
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
          float distFromShore = vWorldPos.z - uShoreZ;
          float shallowT = clamp(distFromShore / 580.0, 0.0, 1.0);
          float midT = clamp((distFromShore - 380.0) / 1600.0, 0.0, 1.0);

          // Crystal clear turquoise shallows -> vivid cyan-blue -> deep azure ocean!
          vec3 colFoam = vec3(0.92, 0.99, 1.0);
          vec3 colShallow = vec3(0.10, 0.82, 0.86);
          vec3 colMid = vec3(0.03, 0.48, 0.82);
          vec3 colDeep = vec3(0.02, 0.20, 0.52);

          vec3 waterCol = mix(colShallow, colMid, smoothstep(0.0, 1.0, shallowT));
          waterCol = mix(waterCol, colDeep, smoothstep(0.0, 1.0, midT));

          // Animated micro-wave normal perturbation for shimmering sunlight sparkle
          float w1 = sin(vWorldPos.x * 0.14 + uTime * 2.1) * cos(vWorldPos.z * 0.11 - uTime * 1.7);
          float w2 = sin((vWorldPos.x + vWorldPos.z) * 0.23 - uTime * 2.8);
          vec3 normal = normalize(vec3((w1 + w2) * 0.09, 1.0, (w1 - w2) * 0.09));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 96.0);
          float wideGlint = pow(max(dot(normal, halfVec), 0.0), 18.0);
          float fresnel = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.2);

          // Sky reflection tint on grazing angles
          waterCol = mix(waterCol, vec3(0.55, 0.85, 1.0), fresnel * 0.48);
          waterCol += vec3(1.0, 0.97, 0.88) * (spec * 1.35 + wideGlint * 0.24);

          // Gentle animated shoreline surf foam ribbons!
          float foamBand = smoothstep(38.0, 0.0, abs(distFromShore - 14.0 + sin(vWorldPos.x * 0.03 + uTime * 1.6) * 8.0));
          float foamBand2 = smoothstep(18.0, 0.0, abs(distFromShore - 52.0 + cos(vWorldPos.x * 0.045 - uTime * 1.3) * 6.0));
          waterCol = mix(waterCol, colFoam, clamp(foamBand * 0.65 + foamBand2 * 0.32, 0.0, 0.85));

          // Smooth distance atmospheric haze toward horizon
          float camDist = length(cameraPosition - vWorldPos);
          float haze = 1.0 - exp(-pow(camDist * 0.000105, 1.55));
          waterCol = mix(waterCol, vec3(0.68, 0.87, 0.99), clamp(haze, 0.0, 0.85));

          // Subtle transparency in the very shallow surf edge so white sand peeks through
          float alpha = smoothstep(-8.0, 32.0, distFromShore);
          alpha = mix(0.68, 0.98, alpha);
          if (distFromShore < -12.0) discard;

          gl_FragColor = vec4(waterCol, alpha);
        }
      `
    });

    const ocean = new THREE.Mesh(geo, mat);
    ocean.position.set(0, COURSE.OCEAN_Y, 11400); // spans z = 5400 .. 17400
    ocean.frustumCulled = false;
    this.scene.add(ocean);
  }

  /**
   * Distant mountain ranges framing the horizon on far left, right, and distant coastal headlands.
   */
  buildDistantMountains() {
    const peakGeo = new THREE.ConeGeometry(1, 1, 7);
    peakGeo.translate(0, 0.5, 0);
    const peakMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    const peaks = [];
    // Left and right distant mountain chains running along the world flanks
    for (let i = 0; i < 44; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = -800 + (i / 44) * 7600 + (hash2(i, 9.1) - 0.5) * 400;
      const x = side * (2200 + hash2(i, 4.2) * 1900);
      const radius = 380 + hash2(i, 3.3) * 620;
      const height = 280 + hash2(i, 7.7) * 540;
      peaks.push({ x, z, radius, height, coastal: z > 3200 });
    }
    // Far island headland silhouettes out on the distant ocean horizon
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = 7800 + hash2(i + 50, 2.1) * 3200;
      const x = side * (1600 + hash2(i + 50, 5.4) * 3200);
      const radius = 520 + hash2(i + 50, 8.2) * 680;
      const height = 190 + hash2(i + 50, 6.7) * 340;
      peaks.push({ x, z, radius, height, coastal: true });
    }

    const inst = new THREE.InstancedMesh(peakGeo, peakMat, peaks.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    peaks.forEach((p, idx) => {
      dummy.position.set(p.x, -10, p.z);
      dummy.scale.set(p.radius, p.height, p.radius * 0.9);
      dummy.rotation.y = hash2(idx, 11.4) * Math.PI * 2;
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      if (p.coastal) {
        col.setHSL(0.54 + (hash2(idx, 2.8) - 0.5) * 0.05, 0.34, 0.44 + hash2(idx, 1.9) * 0.14);
      } else {
        col.setHSL(0.09 + (hash2(idx, 2.8) - 0.5) * 0.04, 0.24, 0.48 + hash2(idx, 1.9) * 0.14);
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
