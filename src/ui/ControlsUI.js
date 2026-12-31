const NOTCH_META = [
  { id: 0, code: 'B3', label: 'B3 · 強ブレーキ', throttle: 0,    brake: 1.0,  state: 'brake' },
  { id: 1, code: 'B2', label: 'B2 · 中ブレーキ', throttle: 0,    brake: 0.65, state: 'brake' },
  { id: 2, code: 'B1', label: 'B1 · 弱ブレーキ', throttle: 0,    brake: 0.32, state: 'brake' },
  { id: 3, code: 'N',  label: 'N · ニュートラル', throttle: 0,   brake: 0,    state: 'neutral' },
  { id: 4, code: 'P1', label: 'P1 · 弱加速',     throttle: 0.32, brake: 0,    state: 'power' },
  { id: 5, code: 'P2', label: 'P2 · 中加速',     throttle: 0.60, brake: 0,    state: 'power' },
  { id: 6, code: 'P3', label: 'P3 · 強加速',     throttle: 0.84, brake: 0,    state: 'power' },
  { id: 7, code: 'MAX', label: 'MAX · フル加速',  throttle: 1.0,  brake: 0,    state: 'max' }
];

const TACHO_COUNT = 18;

export class ControlsUI {
  constructor(callbacks) {
    this.cb = callbacks;
    this.notch = 7; // Start on MAX so driving blasts off immediately after START!

    this.keys = { left: false, right: false };
    this.touchSteer = { left: false, right: false };
    this.keyRepeatTimer = 0;
    this.keyNotchDir = 0;

    this.draggingMascon = false;
    this.masconPointerId = null;

    this.calloutTimer = 0;

    // Cache DOM elements
    this.startScreen = document.getElementById('start-screen');
    this.finishScreen = document.getElementById('finish-screen');
    this.hudBottom = document.getElementById('hud-bottom');
    this.steerOverlay = document.getElementById('steer-overlay');
    this.restartQuickBtn = document.getElementById('restart-quick-btn');

    this.startBtn = document.getElementById('start-btn');
    this.retryBtn = document.getElementById('retry-btn');
    this.muteBtn = document.getElementById('mute-btn');
    this.iconSoundOn = document.getElementById('icon-sound-on');
    this.iconSoundOff = document.getElementById('icon-sound-off');

    this.stageBadge = document.getElementById('stage-badge');
    this.stageName = document.getElementById('stage-name');
    this.progressFill = document.getElementById('course-progress-fill');
    this.hudTimer = document.getElementById('hud-timer');
    this.calloutBanner = document.getElementById('callout-banner');

    this.masconTrack = document.getElementById('mascon-track');
    this.masconFill = document.getElementById('mascon-fill');
    this.masconHandle = document.getElementById('mascon-handle');
    this.masconStatusPill = document.getElementById('mascon-status-pill');
    this.notchBtns = Array.from(document.querySelectorAll('.notch-btn'));

    this.speedValue = document.getElementById('speed-value');
    this.gearValue = document.getElementById('gear-value');
    this.machValue = document.getElementById('mach-value');
    this.gforceValue = document.getElementById('gforce-value');
    this.tachoContainer = document.getElementById('tacho-segments');
    this.tachoSegs = [];

    this.steerLeftBtn = document.getElementById('steer-left-btn');
    this.steerRightBtn = document.getElementById('steer-right-btn');

    this.finalTimeEl = document.getElementById('final-time');
    this.finalTopSpeedEl = document.getElementById('final-top-speed');
    this.finalJumpDistEl = document.getElementById('final-jump-dist');
    this.finalAirTimeEl = document.getElementById('final-air-time');
    this.finalLandingZoneEl = document.getElementById('final-landing-zone');

    this.airtimePill = document.getElementById('airtime-pill');
    this.airtimeVal = document.getElementById('airtime-val');
    this.airdistVal = document.getElementById('airdist-val');

    // Speed lines 2D overlay canvas
    this.speedCanvas = document.getElementById('speed-lines-canvas');
    this.speedCtx = this.speedCanvas.getContext('2d');
    this.speedStreaks = Array.from({ length: 46 }, () => ({
      angle: Math.random() * Math.PI * 2,
      seed: Math.random(),
      len: 0.16 + Math.random() * 0.24,
      width: 1.2 + Math.random() * 2.4
    }));

    this.buildTachometer();
    this.bindEvents();
    this.resizeSpeedCanvas();
    this.renderMascon();
  }

  buildTachometer() {
    this.tachoContainer.innerHTML = '';
    this.tachoSegs = [];
    for (let i = 0; i < TACHO_COUNT; i++) {
      const seg = document.createElement('div');
      seg.className = 'tacho-seg';
      this.tachoContainer.appendChild(seg);
      this.tachoSegs.push(seg);
    }
  }

  bindEvents() {
    // START & RETRY buttons (triggers AudioContext unlock synchronously inside user gesture!)
    this.startBtn.addEventListener('click', () => this.cb.onStart?.());
    this.retryBtn.addEventListener('click', () => this.cb.onRetry?.());
    this.restartQuickBtn.addEventListener('click', () => this.cb.onRetry?.());

    this.muteBtn.addEventListener('click', () => {
      const muted = this.cb.onToggleMute?.();
      this.setMutedVisual(Boolean(muted));
    });

    // Mascon bar pointer drag & click/tap (multi-touch safe via pointerId)
    const updateFromClientX = (clientX) => {
      const rect = this.masconTrack.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
      const idx = Math.floor(ratio * NOTCH_META.length);
      this.setNotch(idx);
    };

    this.masconTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.draggingMascon = true;
      this.masconPointerId = e.pointerId;
      this.masconTrack.setPointerCapture(e.pointerId);
      updateFromClientX(e.clientX);
    });

    this.masconTrack.addEventListener('pointermove', (e) => {
      if (!this.draggingMascon || e.pointerId !== this.masconPointerId) return;
      e.preventDefault();
      updateFromClientX(e.clientX);
    });

    const endMasconDrag = (e) => {
      if (e.pointerId !== this.masconPointerId) return;
      this.draggingMascon = false;
      this.masconPointerId = null;
    };
    this.masconTrack.addEventListener('pointerup', endMasconDrag);
    this.masconTrack.addEventListener('pointercancel', endMasconDrag);

    // Touch Steering Left / Right zones (independent pointers so Mascon + Steer work simultaneously!)
    const bindSteerZone = (el, dir) => {
      const activePointers = new Set();
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activePointers.add(e.pointerId);
        el.setPointerCapture(e.pointerId);
        this.touchSteer[dir] = true;
        el.classList.add('active');
      });
      const release = (e) => {
        activePointers.delete(e.pointerId);
        if (activePointers.size === 0) {
          this.touchSteer[dir] = false;
          el.classList.remove('active');
        }
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', () => {
        activePointers.clear();
        this.touchSteer[dir] = false;
        el.classList.remove('active');
      });
    };
    bindSteerZone(this.steerLeftBtn, 'left');
    bindSteerZone(this.steerRightBtn, 'right');

    // Keyboard controls for PC (Arrow keys + WASD)
    window.addEventListener('keydown', (e) => {
      const code = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
        e.preventDefault();
      }
      if (code === 'ArrowLeft' || code === 'KeyA') this.keys.left = true;
      if (code === 'ArrowRight' || code === 'KeyD') this.keys.right = true;

      if (!e.repeat) {
        if (code === 'ArrowUp' || code === 'KeyW') {
          this.stepNotch(1);
          this.keyNotchDir = 1;
          this.keyRepeatTimer = 0.24;
        } else if (code === 'ArrowDown' || code === 'KeyS') {
          this.stepNotch(-1);
          this.keyNotchDir = -1;
          this.keyRepeatTimer = 0.24;
        } else if (code === 'KeyR') {
          if (!this.startScreen.classList.contains('hidden')) return;
          this.cb.onRetry?.();
        } else if (code === 'Space' || code === 'Enter') {
          if (!this.startScreen.classList.contains('hidden')) {
            this.cb.onStart?.();
          } else if (!this.finishScreen.classList.contains('hidden')) {
            this.cb.onRetry?.();
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      if (code === 'ArrowLeft' || code === 'KeyA') this.keys.left = false;
      if (code === 'ArrowRight' || code === 'KeyD') this.keys.right = false;
      if (code === 'ArrowUp' || code === 'KeyW') {
        if (this.keyNotchDir === 1) this.keyNotchDir = 0;
      }
      if (code === 'ArrowDown' || code === 'KeyS') {
        if (this.keyNotchDir === -1) this.keyNotchDir = 0;
      }
    });

    window.addEventListener('resize', () => this.resizeSpeedCanvas());
  }

  resizeSpeedCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.speedCanvas.width = Math.floor(window.innerWidth * dpr);
    this.speedCanvas.height = Math.floor(window.innerHeight * dpr);
  }

  setNotch(idx) {
    const clamped = Math.max(0, Math.min(NOTCH_META.length - 1, idx));
    if (clamped === this.notch) return;
    this.notch = clamped;
    this.renderMascon();
  }

  stepNotch(delta) {
    this.setNotch(this.notch + delta);
  }

  getControlState() {
    const meta = NOTCH_META[this.notch];
    let steer = 0;
    if (this.keys.left || this.touchSteer.left) steer -= 1;
    if (this.keys.right || this.touchSteer.right) steer += 1;
    return {
      notch: this.notch,
      throttle: meta.throttle,
      brake: meta.brake,
      steer
    };
  }

  renderMascon() {
    const meta = NOTCH_META[this.notch];
    const pctPerNotch = 100 / NOTCH_META.length; // 12.5%

    // Move handle smoothly to active notch
    this.masconHandle.style.left = `calc(${this.notch * pctPerNotch}% + 3px)`;
    this.masconTrack.setAttribute('aria-valuenow', String(this.notch));

    // Update colored bar spanning from Neutral (index 3, center ~43.75%) to current notch
    const neutralCenter = 3.5 * pctPerNotch; // 43.75%
    if (this.notch < 3) {
      const leftPct = this.notch * pctPerNotch;
      const widthPct = neutralCenter - leftPct;
      this.masconFill.style.left = `${leftPct}%`;
      this.masconFill.style.width = `${widthPct}%`;
      this.masconFill.style.background = 'linear-gradient(90deg, rgba(30,144,255,0.88), rgba(56,189,248,0.45))';
    } else if (this.notch > 3) {
      const rightPct = (this.notch + 1) * pctPerNotch;
      const widthPct = rightPct - neutralCenter;
      this.masconFill.style.left = `${neutralCenter}%`;
      this.masconFill.style.width = `${widthPct}%`;
      this.masconFill.style.background = this.notch === 7
        ? 'linear-gradient(90deg, rgba(255,159,28,0.55), rgba(255,91,31,0.88), rgba(255,34,54,0.95))'
        : 'linear-gradient(90deg, rgba(255,159,28,0.48), rgba(255,91,31,0.82))';
    } else {
      this.masconFill.style.left = `${neutralCenter}%`;
      this.masconFill.style.width = '0%';
    }

    // Highlight active notch button
    this.notchBtns.forEach((btn, i) => {
      btn.classList.toggle('active', i === this.notch);
    });

    // Update status badge
    this.masconStatusPill.textContent = meta.label;
    this.masconStatusPill.className = `mascon-status-pill state-${meta.state}`;
  }

  setMutedVisual(muted) {
    this.muteBtn.classList.toggle('muted', muted);
    this.iconSoundOn.classList.toggle('hidden', muted);
    this.iconSoundOff.classList.toggle('hidden', !muted);
  }

  showPlayingUI() {
    this.startScreen.classList.add('hidden');
    this.finishScreen.classList.add('hidden');
    this.hudBottom.classList.remove('hidden');
    this.steerOverlay.classList.remove('hidden');
    this.restartQuickBtn.classList.remove('hidden');
    this.airtimePill.classList.add('hidden');
    this.setNotch(7); // Default to MAX throttle for exhilarating start!
  }

  showFinishUI({ elapsedSec, topSpeedKmh, jumpDistanceM, jumpAirTimeSec, landingZone }) {
    this.hudBottom.classList.add('hidden');
    this.steerOverlay.classList.add('hidden');
    this.airtimePill.classList.add('hidden');
    this.finishScreen.classList.remove('hidden');
    this.finalTimeEl.textContent = this.formatTime(elapsedSec);
    this.finalTopSpeedEl.innerHTML = `${Math.round(topSpeedKmh)} <small>km/h</small>`;
    this.finalJumpDistEl.innerHTML = `${Math.round(jumpDistanceM || 0)} <small>m</small>`;
    this.finalAirTimeEl.innerHTML = `${(jumpAirTimeSec || 0).toFixed(2)} <small>s</small>`;
    if (this.finalLandingZoneEl && landingZone) {
      this.finalLandingZoneEl.textContent = `SPLASHDOWN COMPLETE · ${landingZone}`;
    }
  }

  showCallout(text) {
    this.calloutBanner.textContent = text;
    this.calloutBanner.classList.add('visible');
    this.calloutTimer = 2.4;
  }

  formatTime(sec) {
    const clamped = Math.max(0, sec);
    const mins = Math.floor(clamped / 60);
    const rem = clamped - mins * 60;
    const secs = Math.floor(rem);
    const hundredths = Math.floor((rem - secs) * 100);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  }

  update(telemetry, dt) {
    // Smooth keyboard hold notch stepping
    if (this.keyNotchDir !== 0) {
      this.keyRepeatTimer -= dt;
      if (this.keyRepeatTimer <= 0) {
        this.stepNotch(this.keyNotchDir);
        this.keyRepeatTimer = 0.13;
      }
    }

    // Callout auto-fade
    if (this.calloutTimer > 0) {
      this.calloutTimer -= dt;
      if (this.calloutTimer <= 0) {
        this.calloutBanner.classList.remove('visible');
      }
    }

    // Live Air-Time & Jump Distance telemetry pill when car leaves the ground!
    if (telemetry.isAirborne && telemetry.airTime >= 0.22) {
      this.airtimePill.classList.remove('hidden');
      this.airtimeVal.textContent = `${telemetry.airTime.toFixed(2)}s`;
      this.airdistVal.textContent = `${Math.round(telemetry.liveJumpDist || 0)} m`;
    } else {
      this.airtimePill.classList.add('hidden');
    }

    // Update top telemetry
    this.stageBadge.textContent = `STAGE ${telemetry.stageId} / 6`;
    this.stageName.textContent = telemetry.stageName;
    this.progressFill.style.width = `${Math.round(telemetry.progress * 100)}%`;
    this.hudTimer.textContent = this.formatTime(telemetry.elapsed);

    // Update speedometer, Mach number, G-force, & gear
    const spd = Math.round(telemetry.speedKmh);
    this.speedValue.textContent = String(spd);
    this.speedValue.classList.toggle('hyper', spd >= 400 && spd < 800);
    this.speedValue.classList.toggle('mach', spd >= 800);
    this.gearValue.textContent = String(telemetry.gear);

    if (this.machValue) {
      const m = telemetry.mach || 0;
      this.machValue.textContent = `MACH ${m.toFixed(2)}`;
      this.machValue.classList.toggle('active-mach', m >= 0.65);
    }
    if (this.gforceValue) {
      const g = telemetry.normalG ?? 1.0;
      this.gforceValue.textContent = `${g.toFixed(1)} G`;
    }

    // Update tachometer LED segments (turns bright red on high RPM!)
    const litCount = Math.round(Math.max(0, Math.min(1, telemetry.rpmNorm)) * TACHO_COUNT);
    for (let i = 0; i < TACHO_COUNT; i++) {
      const seg = this.tachoSegs[i];
      if (i < litCount) {
        if (i >= 14) seg.className = 'tacho-seg lit-red';
        else if (i >= 11) seg.className = 'tacho-seg lit-high';
        else if (i >= 6) seg.className = 'tacho-seg lit-mid';
        else seg.className = 'tacho-seg lit-low';
      } else {
        seg.className = 'tacho-seg';
      }
    }

    // Draw high-speed radial motion-blur speed lines around viewport edges
    this.drawSpeedLines(telemetry.speedKmh, telemetry.elapsed, telemetry.isAirborne);
  }

  drawSpeedLines(speedKmh, elapsed, isAirborne) {
    const ctx = this.speedCtx;
    const w = this.speedCanvas.width;
    const h = this.speedCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Scales progressively from 320 km/h up to intense transonic streaks at 900-1,050+ km/h!
    const raw = (speedKmh - 320) / 680;
    const intensity = Math.max(0, Math.min(1, raw)) * (isAirborne ? 0.68 : 1.0);
    if (intensity <= 0.02) return;

    const cx = w * 0.5;
    const cy = h * 0.46;
    const maxR = Math.hypot(cx, cy);

    // Subtle radial edge vignette blur glow at hyper speed (> 390 km/h)
    if (intensity > 0.5) {
      const vig = ctx.createRadialGradient(cx, cy, maxR * 0.52, cx, cy, maxR * 1.04);
      vig.addColorStop(0, 'rgba(255,255,255,0)');
      vig.addColorStop(1, `rgba(215, 240, 255, ${(intensity - 0.5) * 0.28})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.speedStreaks.length; i++) {
      const s = this.speedStreaks[i];
      const phase = (elapsed * (3.6 + intensity * 4.2) + s.seed * 10) % 1;
      const innerR = maxR * (0.46 + (1 - intensity) * 0.16 + phase * 0.18);
      const outerR = innerR + maxR * (s.len * (0.5 + intensity * 0.9));
      const cos = Math.cos(s.angle);
      const sin = Math.sin(s.angle);

      const alpha = Math.sin(phase * Math.PI) * intensity * 0.42;
      if (alpha < 0.02) continue;

      const grad = ctx.createLinearGradient(
        cx + cos * innerR, cy + sin * innerR,
        cx + cos * outerR, cy + sin * outerR
      );
      grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      grad.addColorStop(0.55, `rgba(240, 249, 255, ${alpha})`);
      grad.addColorStop(1, `rgba(255, 255, 255, ${alpha * 1.35})`);

      ctx.strokeStyle = grad;
      ctx.lineWidth = s.width * (0.8 + intensity * 0.9);
      ctx.beginPath();
      ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
      ctx.lineTo(cx + cos * outerR, cy + sin * outerR);
      ctx.stroke();
    }
    ctx.restore();
  }
}
