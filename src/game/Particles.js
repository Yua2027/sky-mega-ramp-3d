import * as THREE from 'three';
import { createSoftParticleTexture } from './Textures.js';

/**
 * High-performance pooled particle emitter using THREE.Points with custom vertex
 * sizes and per-particle alpha/color fading. Runs smoothly at 60fps on mobile.
 */
export class ParticleSystem {
  constructor(scene) {
    this.maxParticles = 420;
    this.particles = [];
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        age: 0,
        life: 1,
        px: 0, py: -9999, pz: 0,
        vx: 0, vy: 0, vz: 0,
        gravity: 0,
        drag: 0.96,
        sizeStart: 1,
        sizeEnd: 3,
        r: 1, g: 1, b: 1,
        alphaStart: 0.7
      });
    }
    this.cursor = 0;

    this.positions = new Float32Array(this.maxParticles * 3);
    this.colors = new Float32Array(this.maxParticles * 3);
    this.sizes = new Float32Array(this.maxParticles);
    this.alphas = new Float32Array(this.maxParticles);

    for (let i = 0; i < this.maxParticles; i++) {
      this.positions[i * 3 + 1] = -9999;
      this.alphas[i] = 0;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));

    const tex = createSoftParticleTexture();
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: tex },
        uScale: { value: window.innerHeight * 0.55 }
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uScale;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (uScale / max(1.0, -mvPosition.z)), 2.0, 220.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec4 texColor = texture2D(uMap, gl_PointCoord);
          float alpha = texColor.a * vAlpha;
          if (alpha <= 0.005) discard;
          gl_FragColor = vec4(vColor * texColor.rgb, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending
    });

    this.material = material;
    this.geometry = geometry;
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    scene.add(this.points);

    this.smokeAccum = 0;
    this.sandAccum = 0;
    this.waterAccum = 0;
  }

  onResize() {
    this.material.uniforms.uScale.value = window.innerHeight * 0.55;
  }

  spawn(opts) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;
    p.active = true;
    p.age = 0;
    p.life = opts.life;
    p.px = opts.px;
    p.py = opts.py;
    p.pz = opts.pz;
    p.vx = opts.vx;
    p.vy = opts.vy;
    p.vz = opts.vz;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 0.96;
    p.sizeStart = opts.sizeStart ?? 1.2;
    p.sizeEnd = opts.sizeEnd ?? 4.0;
    p.r = opts.r ?? 1;
    p.g = opts.g ?? 1;
    p.b = opts.b ?? 1;
    p.alphaStart = opts.alphaStart ?? 0.65;
  }

  /**
   * Emits trailing white tire smoke / exhaust haze from rear tires & dual exhaust tips.
   */
  emitRearSmoke(carPos, carQuat, speedMs, intensity, dt) {
    if (intensity <= 0.02) return;
    const rate = 28 + intensity * 62;
    this.smokeAccum += rate * dt;
    const count = Math.min(8, Math.floor(this.smokeAccum));
    this.smokeAccum -= count;

    const localOffsets = [
      new THREE.Vector3(0.805, 0.22, -1.30),  // Rear left tire (+X left)
      new THREE.Vector3(-0.805, 0.22, -1.30), // Rear right tire (-X right)
      new THREE.Vector3(0.46, 0.215, -2.28),  // Left exhaust tip
      new THREE.Vector3(-0.46, 0.215, -2.28)  // Right exhaust tip
    ];
    const backDir = new THREE.Vector3(0, 0.08, -1).applyQuaternion(carQuat);

    for (let i = 0; i < count; i++) {
      const origin = localOffsets[i % localOffsets.length].clone().applyQuaternion(carQuat).add(carPos);
      const backSpeed = Math.max(8, speedMs * 0.22);
      this.spawn({
        life: 0.45 + Math.random() * 0.42,
        px: origin.x + (Math.random() - 0.5) * 0.35,
        py: origin.y + (Math.random() - 0.5) * 0.16,
        pz: origin.z + (Math.random() - 0.5) * 0.35,
        vx: backDir.x * backSpeed + (Math.random() - 0.5) * 2.8,
        vy: backDir.y * backSpeed + 1.4 + Math.random() * 2.2,
        vz: backDir.z * backSpeed + (Math.random() - 0.5) * 2.5,
        gravity: -2.2,
        drag: 0.94,
        sizeStart: 1.0 + intensity * 0.7,
        sizeEnd: 4.5 + intensity * 3.8,
        r: 0.96, g: 0.97, b: 0.99,
        alphaStart: 0.42 + intensity * 0.34
      });
    }
  }

  /**
   * Emits a crisp 4-wheel white tire smoke burst when slamming back onto the asphalt after air-time.
   */
  emitRoadLandingBurst(carPos, carQuat, impactSpeed) {
    const count = Math.min(28, Math.max(10, Math.round(impactSpeed * 0.9)));
    const wheels = [
      new THREE.Vector3(0.805, 0.16, 1.34),
      new THREE.Vector3(-0.805, 0.16, 1.34),
      new THREE.Vector3(0.805, 0.16, -1.30),
      new THREE.Vector3(-0.805, 0.16, -1.30)
    ];
    for (let i = 0; i < count; i++) {
      const origin = wheels[i % 4].clone().applyQuaternion(carQuat).add(carPos);
      const side = (i % 2 === 0 ? 1 : -1);
      this.spawn({
        life: 0.45 + Math.random() * 0.35,
        px: origin.x + (Math.random() - 0.5) * 0.4,
        py: origin.y + Math.random() * 0.2,
        pz: origin.z + (Math.random() - 0.5) * 0.5,
        vx: side * (2.5 + Math.random() * 5.0),
        vy: 1.5 + Math.random() * 3.2,
        vz: -6.0 + (Math.random() - 0.5) * 4.0,
        gravity: -1.2,
        drag: 0.92,
        sizeStart: 1.3,
        sizeEnd: 5.4,
        r: 0.95, g: 0.96, b: 0.98,
        alphaStart: 0.65
      });
    }
  }

  /**
   * Emits massive white-gold sand dust plumes during beach landing & deceleration.
   */
  emitSandPlume(carPos, speedMs, burstCount = 0, dt = 0.016) {
    let count = burstCount;
    if (burstCount === 0) {
      const rate = Math.min(115, speedMs * 1.45);
      this.sandAccum += rate * dt;
      count = Math.min(12, Math.floor(this.sandAccum));
      this.sandAccum -= count;
    }

    for (let i = 0; i < count; i++) {
      const side = (i % 2 === 0 ? -1 : 1);
      const isBurst = burstCount > 0;
      const spreadX = side * (1.2 + Math.random() * (isBurst ? 11.0 : 4.2));
      this.spawn({
        life: (isBurst ? 0.9 : 0.65) + Math.random() * 0.55,
        px: carPos.x + side * (0.85 + Math.random() * 0.6),
        py: carPos.y + 0.25 + Math.random() * 0.45,
        pz: carPos.z + (Math.random() - 0.5) * 3.2,
        vx: spreadX,
        vy: (isBurst ? 7.5 : 3.5) + Math.random() * (isBurst ? 9.0 : 5.5),
        vz: -speedMs * 0.16 + (Math.random() - 0.5) * 8.0,
        gravity: 11.0,
        drag: 0.95,
        sizeStart: isBurst ? 2.4 : 1.8,
        sizeEnd: isBurst ? 10.5 : 7.8,
        r: 0.95, g: 0.89, b: 0.74,
        alphaStart: isBurst ? 0.78 : 0.62
      });
    }
  }

  /**
   * Emits huge twin white/turquoise water splashes on left and right sides of the car in shallow sea.
   */
  emitWaterSplash(carPos, speedMs, burstCount = 0, dt = 0.016) {
    let count = burstCount;
    if (burstCount === 0) {
      const rate = Math.min(130, 35 + speedMs * 2.4);
      this.waterAccum += rate * dt;
      count = Math.min(14, Math.floor(this.waterAccum));
      this.waterAccum -= count;
    }

    for (let i = 0; i < count; i++) {
      const side = (i % 2 === 0 ? -1 : 1);
      const isBurst = burstCount > 0;
      const outSpeed = (isBurst ? 9.0 : 5.2) + Math.random() * (isBurst ? 11.5 : 6.5);
      const upSpeed = (isBurst ? 10.5 : 5.8) + Math.random() * (isBurst ? 10.0 : 6.8);
      const tint = Math.random() < 0.25;
      this.spawn({
        life: (isBurst ? 0.95 : 0.68) + Math.random() * 0.45,
        px: carPos.x + side * (0.95 + Math.random() * 0.5),
        py: 0.25 + Math.random() * 0.4,
        pz: carPos.z + (Math.random() - 0.3) * 3.0,
        vx: side * outSpeed,
        vy: upSpeed,
        vz: speedMs * 0.25 + (Math.random() - 0.5) * 6.0,
        gravity: 21.0,
        drag: 0.96,
        sizeStart: isBurst ? 2.5 : 1.7,
        sizeEnd: isBurst ? 9.5 : 7.0,
        r: tint ? 0.72 : 0.95,
        g: tint ? 0.95 : 0.98,
        b: 1.0,
        alphaStart: isBurst ? 0.85 : 0.72
      });
    }
  }

  reset() {
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles[i].active = false;
      this.positions[i * 3 + 1] = -9999;
      this.alphas[i] = 0;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }

  update(dt) {
    const pos = this.positions;
    const col = this.colors;
    const sz = this.sizes;
    const alp = this.alphas;

    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        pos[i * 3 + 1] = -9999;
        alp[i] = 0;
        continue;
      }

      const damp = Math.pow(p.drag, dt * 60);
      p.vx *= damp;
      p.vz *= damp;
      p.vy -= p.gravity * dt;

      p.px += p.vx * dt;
      p.py += p.vy * dt;
      p.pz += p.vz * dt;

      const t = p.age / p.life;
      pos[i * 3] = p.px;
      pos[i * 3 + 1] = p.py;
      pos[i * 3 + 2] = p.pz;

      col[i * 3] = p.r;
      col[i * 3 + 1] = p.g;
      col[i * 3 + 2] = p.b;

      sz[i] = p.sizeStart + (p.sizeEnd - p.sizeStart) * Math.pow(t, 0.7);
      // Smooth fade-in then fade-out
      const fadeIn = Math.min(1, t * 7);
      const fadeOut = Math.pow(1 - t, 1.35);
      alp[i] = p.alphaStart * fadeIn * fadeOut;
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aColor.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }
}
