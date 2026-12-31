import * as THREE from 'three';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function configureTexture(tex, repeatX = 1, repeatY = 1) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Stage 1: Vivid orange-to-red high-speed intro ramp surface with sleek directional chevrons.
 */
export function createOrangeRampTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');

  // Rich orange-red racing deck gradient
  const grad = ctx.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0.0, '#c82c14');
  grad.addColorStop(0.12, '#ea4a18');
  grad.addColorStop(0.5, '#ff6818');
  grad.addColorStop(0.88, '#ea4a18');
  grad.addColorStop(1.0, '#c82c14');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Fine high-grip surface grain
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  for (let i = 0; i < 1400; i++) {
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 6);
  }

  // White edge racing lines
  ctx.fillStyle = '#fff5ea';
  ctx.fillRect(26, 0, 12, 512);
  ctx.fillRect(474, 0, 12, 512);

  // Subtle center speed chevrons pointing forward (-V/+V mapped along Z)
  ctx.strokeStyle = 'rgba(255, 240, 210, 0.42)';
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let y = 70; y < 512; y += 170) {
    ctx.beginPath();
    ctx.moveTo(180, y + 48);
    ctx.lineTo(256, y);
    ctx.lineTo(332, y + 48);
    ctx.stroke();
  }

  // Dark tire grooves slightly visible
  ctx.fillStyle = 'rgba(30, 10, 5, 0.16)';
  ctx.fillRect(204, 0, 22, 512);
  ctx.fillRect(286, 0, 22, 512);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1);
}

/**
 * Stage 2: Gray asphalt highway with prominent dark black tire skid marks down the center driving line.
 */
export function createHighwayAsphaltTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');

  // Realistic sunlit medium-gray asphalt
  ctx.fillStyle = '#5c626c';
  ctx.fillRect(0, 0, 512, 512);

  // Asphalt micro-speckle texture
  for (let i = 0; i < 3600; i++) {
    const shade = 72 + Math.floor(Math.random() * 44);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }

  // Subtle parking bay lines near left/right edges (where colorful cars line up)
  ctx.fillStyle = 'rgba(240, 244, 250, 0.55)';
  ctx.fillRect(108, 0, 7, 512);
  ctx.fillRect(397, 0, 7, 512);

  // Outer shoulder solid white lines
  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(18, 0, 10, 512);
  ctx.fillRect(484, 0, 10, 512);

  // Long dark black rubber tire skid marks along the center driving line!
  const drawSkid = (cx, w, alpha) => {
    const g = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
    g.addColorStop(0, 'rgba(14,16,20,0)');
    g.addColorStop(0.25, `rgba(14,16,20,${alpha})`);
    g.addColorStop(0.5, `rgba(8,10,13,${alpha * 1.15})`);
    g.addColorStop(0.75, `rgba(14,16,20,${alpha})`);
    g.addColorStop(1, 'rgba(14,16,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - w, 0, w * 2, 512);
  };
  drawSkid(226, 17, 0.62);
  drawSkid(286, 17, 0.62);
  // Secondary overlapped racing rubber marks
  drawSkid(214, 9, 0.25);
  drawSkid(298, 9, 0.25);

  // Subtle dashed center lane ticks peeking beneath skid marks
  ctx.fillStyle = 'rgba(245, 248, 255, 0.35)';
  ctx.fillRect(253, 30, 6, 110);
  ctx.fillRect(253, 286, 6, 110);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1);
}

/**
 * Stage 3 & Stage 4/5: Clean gray concrete/asphalt mega-ramp road with subtle center rubber and white shoulders.
 */
export function createRampGrayTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#676e78';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 2800; i++) {
    const v = 86 + Math.floor(Math.random() * 40);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 3);
  }

  // Expansion joint subtle transverse seams
  ctx.fillStyle = 'rgba(30, 35, 42, 0.22)';
  ctx.fillRect(0, 0, 512, 4);
  ctx.fillRect(0, 256, 512, 4);

  // Crisp bright white edge lines
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(22, 0, 12, 512);
  ctx.fillRect(478, 0, 12, 512);

  // Center tire tracks
  ctx.fillStyle = 'rgba(20, 24, 30, 0.28)';
  ctx.fillRect(216, 0, 20, 512);
  ctx.fillRect(276, 0, 20, 512);

  // Center dashed white guide line
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.fillRect(252, 40, 8, 120);
  ctx.fillRect(252, 296, 8, 120);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1);
}

/**
 * Stage 4 Blue Descent Zone: Gray road overlaid with bright electric-blue horizontal guide stripes.
 */
export function createBlueDescentTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#4e5868';
  ctx.fillRect(0, 0, 512, 512);

  // Blue glowing shoulder rails
  ctx.fillStyle = '#1890ff';
  ctx.fillRect(0, 0, 36, 512);
  ctx.fillRect(476, 0, 36, 512);
  ctx.fillStyle = '#80e5ff';
  ctx.fillRect(36, 0, 10, 512);
  ctx.fillRect(466, 0, 10, 512);

  // Bold horizontal blue guide stripes across the road!
  for (let y = 32; y < 512; y += 128) {
    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(54, y, 404, 34);
    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(54, y + 10, 404, 14);
  }

  // Subtle tire marks over stripes
  ctx.fillStyle = 'rgba(15, 20, 30, 0.25)';
  ctx.fillRect(212, 0, 24, 512);
  ctx.fillRect(276, 0, 24, 512);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1);
}

/**
 * Yellow & Black hazard chevron texture for Stage 2's iconic frame gate.
 */
export function createHazardStripeTexture() {
  const c = makeCanvas(256, 256);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#12151b';
  for (let i = -256; i < 512; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 32, 0);
    ctx.lineTo(i - 96, 256);
    ctx.lineTo(i - 128, 256);
    ctx.closePath();
    ctx.fill();
  }
  return configureTexture(new THREE.CanvasTexture(c), 1, 1);
}

/**
 * Bold Orange & Blue "APEX" arch gate banner texture.
 */
export function createApexBannerTexture() {
  const c = makeCanvas(1024, 256);
  const ctx = c.getContext('2d');

  // Vibrant racing blue & orange split background
  const bg = ctx.createLinearGradient(0, 0, 1024, 0);
  bg.addColorStop(0.0, '#0264d4');
  bg.addColorStop(0.24, '#0b82ff');
  bg.addColorStop(0.26, '#ff6210');
  bg.addColorStop(0.74, '#ff7a18');
  bg.addColorStop(0.76, '#0b82ff');
  bg.addColorStop(1.0, '#0264d4');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 256);

  // Sleek white racing border lines top & bottom
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 10, 1024, 10);
  ctx.fillRect(0, 236, 1024, 10);

  // Diagonal speed accents on blue wings
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  for (let x = 40; x < 220; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 26);
    ctx.lineTo(x + 24, 26);
    ctx.lineTo(x - 16, 230);
    ctx.lineTo(x - 40, 230);
    ctx.closePath();
    ctx.fill();
  }
  for (let x = 800; x < 980; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 26);
    ctx.lineTo(x + 24, 26);
    ctx.lineTo(x + 64, 230);
    ctx.lineTo(x + 40, 230);
    ctx.closePath();
    ctx.fill();
  }

  // Crisp bold "APEX" logo typography
  ctx.save();
  ctx.font = '900 150px Orbitron, Impact, Arial Black, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(10, 18, 34, 0.35)';
  ctx.fillText('APEX', 518, 138);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('APEX', 512, 132);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Soft radial puff texture for tire smoke, sand dust, and ocean spray particles.
 */
export function createSoftParticleTexture() {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.75)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.22)');
  g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Creates a crisp sunlit white-sand texture for the beach.
 */
export function createBeachSandTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e5d4b0';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle horizontal coastal wind-blown sand ripples for crisp altitude & speed depth cues
  for (let y = 0; y < 512; y += 16) {
    ctx.fillStyle = 'rgba(182, 152, 108, 0.24)';
    ctx.fillRect(0, y, 512, 5);
    ctx.fillStyle = 'rgba(250, 240, 214, 0.28)';
    ctx.fillRect(0, y + 6, 512, 4);
  }

  for (let i = 0; i < 6500; i++) {
    const shade = 195 + Math.floor(Math.random() * 48);
    ctx.fillStyle = `rgba(${shade}, ${shade - 16}, ${shade - 44}, 0.5)`;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 3, 2);
  }
  return configureTexture(new THREE.CanvasTexture(c), 28, 22);
}

/**
 * Creates a subtle glistening wave normal/albedo texture for the sparkling ocean.
 */
export function createOceanWaveTexture() {
  const c = makeCanvas(512, 512);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0c88c9';
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 16) {
    for (let x = 0; x < 512; x += 32) {
      const alpha = 0.08 + Math.random() * 0.14;
      ctx.fillStyle = `rgba(210, 248, 255, ${alpha})`;
      ctx.beginPath();
      ctx.ellipse(x + (y % 32) * 0.5, y, 16 + Math.random() * 14, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return configureTexture(new THREE.CanvasTexture(c), 32, 32);
}
