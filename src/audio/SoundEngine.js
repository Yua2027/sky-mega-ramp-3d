/**
 * SoundEngine — 100% real-time procedural Web Audio API synthesizer
 * for Sky Mega Ramp 3D (A80 Supra 2JZ-GTE inline-6 twin-turbo, wind,
 * high-altitude flight, brakes/smoke, sand/water surfaces, and one-shot SFX).
 *
 * Zero external audio assets. Mobile Safari / iOS / iPad safe.
 */

const clamp = (val, min, max) => {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
};

const safeNum = (val, fallback = 0) => (Number.isFinite(val) ? val : fallback);

/**
 * Create a warm soft-clipping waveshaper curve (tanh-style saturation)
 * that adds rich inline-6 harmonic growl without harsh digital clipping.
 */
function createSoftClipCurve(drive = 2.6, samples = 1024) {
  const curve = new Float32Array(samples);
  const k = Math.max(0.5, drive);
  const norm = Math.tanh(k);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

/**
 * Create a stereo white noise AudioBuffer (decorrelated L/R for spatial width).
 */
function createWhiteNoiseBuffer(ctx, durationSec = 2.5) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }
  return buffer;
}

/**
 * Create a stereo pink noise AudioBuffer (Paul Kellet's refined filter).
 * Ideal for wind rush, road rumble, sand/water surges, and aero whooshes.
 */
function createPinkNoiseBuffer(ctx, durationSec = 2.5) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let peak = 0.001;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const sample = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
      data[i] = sample;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
    }
    const scale = 0.85 / peak;
    for (let i = 0; i < length; i++) {
      data[i] *= scale;
    }
  }
  return buffer;
}

export class SoundEngine {
  constructor() {
    this._ctx = null;
    this._initialized = false;
    this._muted = false;
    this._masterVolume = 0.82;
    this._maxFreq = 18000;

    // Master & bus nodes
    this._muteGain = null;
    this._masterGain = null;
    this._compressor = null;
    this._engineBus = null;
    this._envBus = null;
    this._sfxBus = null;

    // Shared noise buffers
    this._whiteBuf = null;
    this._pinkBuf = null;

    // Continuous layer nodes
    this._engine = null;
    this._turbo = null;
    this._brake = null;
    this._smoke = null;
    this._wind = null;
    this._flight = null;
    this._surfaces = null;

    // Tracked internal state for smoothing & event cooldowns
    this._boost = 0;
    this._prevThrottle = 0;
    this._lastShiftTime = -10;
    this._lastFlutterTime = -10;
    this._lastGateTime = -10;
    this._lastJumpTime = -10;
    this._lastSandImpactTime = -10;
    this._lastWaterSplashTime = -10;
    this._lastFanfareTime = -10;
    this._currentFundFreq = 60;
    this._currentRpmNorm = 0.12;
  }

  /**
   * Synchronously unlock Web Audio on iOS Safari / iPadOS / mobile browsers.
   * Safe to call multiple times from pointerdown/touchstart/click handlers.
   */
  unlock() {
    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext || window.webkitAudioContext
        : null;
    if (!AudioCtx) return false;

    try {
      if (!this._ctx) {
        this._ctx = new AudioCtx();
        const nyquist = (this._ctx.sampleRate || 44100) * 0.5;
        this._maxFreq = Math.min(18000, Math.max(4000, nyquist * 0.85));
      }

      const ctx = this._ctx;

      if (!this._initialized || ctx.state !== 'running') {
        // Play a 1-sample silent buffer synchronously to unlock iOS Web Audio
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const silentSrc = ctx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(ctx.destination);
        silentSrc.start(0);
      }

      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      }

      if (!this._initialized) {
        this._initGraph();
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Smoothly mute or unmute all audio without clicks or pops.
   */
  setMuted(muted) {
    this._muted = Boolean(muted);
    if (this._initialized && this._ctx && this._muteGain) {
      const now = this._ctx.currentTime;
      this._setTarget(this._muteGain.gain, this._muted ? 0 : 1, now, 0.025);
    }
  }

  isMuted() {
    return this._muted;
  }

  /**
   * Reset transient one-shot timers/flags and settle continuous states for replay.
   */
  reset() {
    this._boost = 0;
    this._prevThrottle = 0;
    this._lastShiftTime = -10;
    this._lastFlutterTime = -10;
    this._lastGateTime = -10;
    this._lastJumpTime = -10;
    this._lastSandImpactTime = -10;
    this._lastWaterSplashTime = -10;
    this._lastFanfareTime = -10;
    this._currentFundFreq = 60;
    this._currentRpmNorm = 0.12;

    if (!this._initialized || !this._ctx) return;
    const now = this._ctx.currentTime;

    if (this._engine) {
      this._setTarget(this._engine.shiftDuckGain.gain, 1.0, now, 0.03);
      this._setTarget(this._engine.outGain.gain, 0.04, now, 0.08);
      this._setTarget(this._engine.subLoadGain.gain, 0.02, now, 0.08);
    }
    if (this._turbo) {
      this._setTarget(this._turbo.oscGain.gain, 0, now, 0.05);
      this._setTarget(this._turbo.airGain.gain, 0, now, 0.05);
    }
    if (this._brake) {
      this._setTarget(this._brake.scrubGain.gain, 0, now, 0.04);
      this._setTarget(this._brake.whineGain.gain, 0, now, 0.04);
      this._setTarget(this._brake.rumbleGain.gain, 0, now, 0.04);
    }
    if (this._smoke) {
      this._setTarget(this._smoke.hissGain.gain, 0, now, 0.05);
      this._setTarget(this._smoke.sizzleGain.gain, 0, now, 0.05);
      this._setTarget(this._smoke.scrubToneGain.gain, 0, now, 0.05);
    }
    if (this._wind) {
      this._setTarget(this._wind.mainGain.gain, 0, now, 0.06);
      this._setTarget(this._wind.highGain.gain, 0, now, 0.06);
    }
    if (this._flight) {
      this._setTarget(this._flight.lowGain.gain, 0, now, 0.06);
      this._setTarget(this._flight.highGain.gain, 0, now, 0.06);
    }
    if (this._surfaces) {
      this._setTarget(this._surfaces.roadGain.gain, 0, now, 0.05);
      this._setTarget(this._surfaces.sandRumbleGain.gain, 0, now, 0.05);
      this._setTarget(this._surfaces.sandSprayGain.gain, 0, now, 0.05);
      this._setTarget(this._surfaces.waterLowGain.gain, 0, now, 0.05);
      this._setTarget(this._surfaces.waterFrothGain.gain, 0, now, 0.05);
    }
  }

  /**
   * Build the persistent Web Audio graph once.
   */
  _initGraph() {
    const ctx = this._ctx;
    if (!ctx || this._initialized) return;

    // Shared stereo noise buffers
    this._whiteBuf = createWhiteNoiseBuffer(ctx, 2.5);
    this._pinkBuf = createPinkNoiseBuffer(ctx, 2.5);

    // Master chain with subtle DynamicsCompressor for headroom & click safety
    this._compressor = ctx.createDynamicsCompressor();
    this._compressor.threshold.value = -13;
    this._compressor.knee.value = 18;
    this._compressor.ratio.value = 4.0;
    this._compressor.attack.value = 0.004;
    this._compressor.release.value = 0.14;

    this._masterGain = ctx.createGain();
    this._masterGain.gain.value = this._masterVolume;

    this._muteGain = ctx.createGain();
    this._muteGain.gain.value = this._muted ? 0 : 1;

    this._compressor.connect(this._masterGain);
    this._masterGain.connect(this._muteGain);
    this._muteGain.connect(ctx.destination);

    // Sub-buses
    this._engineBus = ctx.createGain();
    this._engineBus.gain.value = 0.92;
    this._engineBus.connect(this._compressor);

    this._envBus = ctx.createGain();
    this._envBus.gain.value = 0.95;
    this._envBus.connect(this._compressor);

    this._sfxBus = ctx.createGain();
    this._sfxBus.gain.value = 1.0;
    this._sfxBus.connect(this._compressor);

    this._buildEngineLayer(ctx);
    this._buildTurboLayer(ctx);
    this._buildBrakeLayer(ctx);
    this._buildSmokeLayer(ctx);
    this._buildWindLayer(ctx);
    this._buildFlightLayer(ctx);
    this._buildSurfaceLayers(ctx);

    this._initialized = true;
  }

  _createLoopingNoise(ctx, buffer, offset = 0) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const safeOffset = clamp(offset, 0, Math.max(0, buffer.duration - 0.05));
    src.start(0, safeOffset);
    return src;
  }

  /**
   * A80 Supra 2JZ-GTE Inline-6 Engine Voice:
   * - Fundamental sawtooth + triangle blend (52..245 Hz)
   * - 1.5x fifth harmonic (signature smooth inline-6 character)
   * - 2.0x & 3.0x upper harmonics for screaming redline wail
   * - 0.5x sub-growl for deep exhaust chest & steep uphill strain
   * - Soft-clip WaveShaper + RPM/throttle-tracked resonant LowPass + intake presence peak
   */
  _buildEngineLayer(ctx) {
    const preDrive = ctx.createGain();
    preDrive.gain.value = 0.45;

    const shaper = ctx.createWaveShaper();
    shaper.curve = createSoftClipCurve(2.8, 1024);
    shaper.oversample = '2x';

    const lpFilter = ctx.createBiquadFilter();
    lpFilter.type = 'lowpass';
    lpFilter.frequency.value = 340;
    lpFilter.Q.value = 2.0;

    // Low-mid chest resonance (boosted on steep uphill load)
    const loadShelf = ctx.createBiquadFilter();
    loadShelf.type = 'peaking';
    loadShelf.frequency.value = 185;
    loadShelf.Q.value = 1.1;
    loadShelf.gain.value = 1.5;

    // Throaty intake roar presence peak
    const intakePeak = ctx.createBiquadFilter();
    intakePeak.type = 'peaking';
    intakePeak.frequency.value = 1050;
    intakePeak.Q.value = 1.3;
    intakePeak.gain.value = 0;

    const outGain = ctx.createGain();
    outGain.gain.value = 0.0;

    const shiftDuckGain = ctx.createGain();
    shiftDuckGain.gain.value = 1.0;

    // Oscillators
    const oscFundSaw = ctx.createOscillator();
    oscFundSaw.type = 'sawtooth';
    oscFundSaw.frequency.value = 58;
    const fundSawGain = ctx.createGain();
    fundSawGain.gain.value = 0.38;

    const oscFundTri = ctx.createOscillator();
    oscFundTri.type = 'triangle';
    oscFundTri.frequency.value = 58;
    const fundTriGain = ctx.createGain();
    fundTriGain.gain.value = 0.34;

    const oscFifth = ctx.createOscillator();
    oscFifth.type = 'sawtooth';
    oscFifth.frequency.value = 58 * 1.5;
    oscFifth.detune.value = 3.5;
    const fifthGain = ctx.createGain();
    fifthGain.gain.value = 0.28;

    const oscOctave = ctx.createOscillator();
    oscOctave.type = 'sawtooth';
    oscOctave.frequency.value = 58 * 2.0;
    oscOctave.detune.value = -4.0;
    const octaveGain = ctx.createGain();
    octaveGain.gain.value = 0.16;

    const oscThird = ctx.createOscillator();
    oscThird.type = 'triangle';
    oscThird.frequency.value = 58 * 3.0;
    oscThird.detune.value = 5.0;
    const thirdGain = ctx.createGain();
    thirdGain.gain.value = 0.08;

    const oscSubLoad = ctx.createOscillator();
    oscSubLoad.type = 'triangle';
    oscSubLoad.frequency.value = 29;
    const subLoadGain = ctx.createGain();
    subLoadGain.gain.value = 0.08;

    // Subtle mechanical firing flutter LFO at idle/low RPM
    const flutterLfo = ctx.createOscillator();
    flutterLfo.type = 'sine';
    flutterLfo.frequency.value = 17;
    const flutterDepth = ctx.createGain();
    flutterDepth.gain.value = 0.04;
    flutterLfo.connect(flutterDepth);
    flutterDepth.connect(preDrive.gain);

    // Connect oscillators -> preDrive -> shaper -> filters -> output
    oscFundSaw.connect(fundSawGain);
    fundSawGain.connect(preDrive);

    oscFundTri.connect(fundTriGain);
    fundTriGain.connect(preDrive);

    oscFifth.connect(fifthGain);
    fifthGain.connect(preDrive);

    oscOctave.connect(octaveGain);
    octaveGain.connect(preDrive);

    oscThird.connect(thirdGain);
    thirdGain.connect(preDrive);

    oscSubLoad.connect(subLoadGain);
    subLoadGain.connect(preDrive);

    preDrive.connect(shaper);
    shaper.connect(lpFilter);
    lpFilter.connect(loadShelf);
    loadShelf.connect(intakePeak);
    intakePeak.connect(outGain);
    outGain.connect(shiftDuckGain);
    shiftDuckGain.connect(this._engineBus);

    oscFundSaw.start(0);
    oscFundTri.start(0);
    oscFifth.start(0);
    oscOctave.start(0);
    oscThird.start(0);
    oscSubLoad.start(0);
    flutterLfo.start(0);

    this._engine = {
      oscFundSaw,
      oscFundTri,
      oscFifth,
      oscOctave,
      oscThird,
      oscSubLoad,
      fundSawGain,
      fundTriGain,
      fifthGain,
      octaveGain,
      thirdGain,
      subLoadGain,
      flutterLfo,
      flutterDepth,
      preDrive,
      lpFilter,
      loadShelf,
      intakePeak,
      outGain,
      shiftDuckGain,
    };
  }

  /**
   * Twin-Turbo Spool Whistle (1800–4500 Hz turbine whine + high-Q intake hiss).
   */
  _buildTurboLayer(ctx) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 1900;

    const oscGain = ctx.createGain();
    oscGain.gain.value = 0;

    osc.connect(oscGain);
    oscGain.connect(this._engineBus);
    osc.start(0);

    const airSrc = this._createLoopingNoise(ctx, this._whiteBuf, 0.2);
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 2400;
    airFilter.Q.value = 11;

    const airGain = ctx.createGain();
    airGain.gain.value = 0;

    airSrc.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(this._engineBus);

    this._turbo = {
      osc,
      oscGain,
      airFilter,
      airGain,
    };
  }

  /**
   * High-Performance Brake Friction, Subtle Brake Whine, and Decel Scrub.
   */
  _buildBrakeLayer(ctx) {
    const scrubSrc = this._createLoopingNoise(ctx, this._pinkBuf, 0.5);
    const scrubFilter = ctx.createBiquadFilter();
    scrubFilter.type = 'bandpass';
    scrubFilter.frequency.value = 950;
    scrubFilter.Q.value = 1.6;
    const scrubGain = ctx.createGain();
    scrubGain.gain.value = 0;
    scrubSrc.connect(scrubFilter);
    scrubFilter.connect(scrubGain);
    scrubGain.connect(this._envBus);

    const whineOsc = ctx.createOscillator();
    whineOsc.type = 'sine';
    whineOsc.frequency.value = 2850;
    const whineGain = ctx.createGain();
    whineGain.gain.value = 0;
    whineOsc.connect(whineGain);
    whineGain.connect(this._envBus);
    whineOsc.start(0);

    const rumbleSrc = this._createLoopingNoise(ctx, this._pinkBuf, 1.1);
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.value = 190;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;
    rumbleSrc.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(this._envBus);

    this._brake = {
      scrubFilter,
      scrubGain,
      whineOsc,
      whineGain,
      rumbleGain,
    };
  }

  /**
   * Rear Tire Smoke / Wheelspin Sizzle & Uphill Exhaust Haze.
   */
  _buildSmokeLayer(ctx) {
    const hissSrc = this._createLoopingNoise(ctx, this._whiteBuf, 0.8);
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = 2100;
    hissFilter.Q.value = 1.25;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0;
    hissSrc.connect(hissFilter);
    hissFilter.connect(hissGain);
    hissGain.connect(this._envBus);

    const sizzleSrc = this._createLoopingNoise(ctx, this._whiteBuf, 1.6);
    const sizzleFilter = ctx.createBiquadFilter();
    sizzleFilter.type = 'highpass';
    sizzleFilter.frequency.value = 4200;
    const sizzleGain = ctx.createGain();
    sizzleGain.gain.value = 0;
    sizzleSrc.connect(sizzleFilter);
    sizzleFilter.connect(sizzleGain);
    sizzleGain.connect(this._envBus);

    // Subtle rubber scrub resonance under heavy tire spin
    const scrubToneSrc = this._createLoopingNoise(ctx, this._pinkBuf, 0.3);
    const scrubToneFilter = ctx.createBiquadFilter();
    scrubToneFilter.type = 'bandpass';
    scrubToneFilter.frequency.value = 840;
    scrubToneFilter.Q.value = 6.5;
    const scrubToneGain = ctx.createGain();
    scrubToneGain.gain.value = 0;
    scrubToneSrc.connect(scrubToneFilter);
    scrubToneFilter.connect(scrubToneGain);
    scrubToneGain.connect(this._envBus);

    this._smoke = {
      hissFilter,
      hissGain,
      sizzleGain,
      scrubToneFilter,
      scrubToneGain,
    };
  }

  /**
   * High-Speed Wind Rush (subtle <150 km/h, ramping 250-380, intense 400-460+ km/h).
   */
  _buildWindLayer(ctx) {
    const mainSrc = this._createLoopingNoise(ctx, this._pinkBuf, 0.15);
    const mainFilter = ctx.createBiquadFilter();
    mainFilter.type = 'bandpass';
    mainFilter.frequency.value = 340;
    mainFilter.Q.value = 0.8;
    const mainGain = ctx.createGain();
    mainGain.gain.value = 0;
    mainSrc.connect(mainFilter);
    mainFilter.connect(mainGain);
    mainGain.connect(this._envBus);

    const highSrc = this._createLoopingNoise(ctx, this._whiteBuf, 1.3);
    const highFilter = ctx.createBiquadFilter();
    highFilter.type = 'bandpass';
    highFilter.frequency.value = 2100;
    highFilter.Q.value = 0.9;
    const highGain = ctx.createGain();
    highGain.gain.value = 0;
    highSrc.connect(highFilter);
    highFilter.connect(highGain);
    highGain.connect(this._envBus);

    this._wind = {
      mainFilter,
      mainGain,
      highFilter,
      highGain,
    };
  }

  /**
   * High-Altitude Airborne Soaring Wind (expansive dual-band airy stereo whoosh).
   */
  _buildFlightLayer(ctx) {
    const lowSrc = this._createLoopingNoise(ctx, this._pinkBuf, 1.9);
    const lowFilter = ctx.createBiquadFilter();
    lowFilter.type = 'bandpass';
    lowFilter.frequency.value = 290;
    lowFilter.Q.value = 0.85;
    const lowGain = ctx.createGain();
    lowGain.gain.value = 0;
    lowSrc.connect(lowFilter);
    lowFilter.connect(lowGain);
    lowGain.connect(this._envBus);

    const highSrc = this._createLoopingNoise(ctx, this._whiteBuf, 0.45);
    const highFilter = ctx.createBiquadFilter();
    highFilter.type = 'bandpass';
    highFilter.frequency.value = 1650;
    highFilter.Q.value = 1.8;
    const highGain = ctx.createGain();
    highGain.gain.value = 0;

    // Gentle sky-current modulation for soaring sensation
    const billowLfo = ctx.createOscillator();
    billowLfo.type = 'sine';
    billowLfo.frequency.value = 0.38;
    const billowDepth = ctx.createGain();
    billowDepth.gain.value = 280;
    billowLfo.connect(billowDepth);
    billowDepth.connect(highFilter.frequency);
    billowLfo.start(0);

    highSrc.connect(highFilter);
    highFilter.connect(highGain);
    highGain.connect(this._envBus);

    this._flight = {
      lowFilter,
      lowGain,
      highFilter,
      highGain,
    };
  }

  /**
   * Continuous Surface Layers: Road Tire Hum, Sand Gritty Roar, Water Hydroplane Surge.
   */
  _buildSurfaceLayers(ctx) {
    // Subtle asphalt road roll
    const roadSrc = this._createLoopingNoise(ctx, this._pinkBuf, 0.9);
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'lowpass';
    roadFilter.frequency.value = 220;
    const roadGain = ctx.createGain();
    roadGain.gain.value = 0;
    roadSrc.connect(roadFilter);
    roadFilter.connect(roadGain);
    roadGain.connect(this._envBus);

    // Sand rumble + granular sand spray
    const sandRumbleSrc = this._createLoopingNoise(ctx, this._pinkBuf, 1.4);
    const sandRumbleFilter = ctx.createBiquadFilter();
    sandRumbleFilter.type = 'lowpass';
    sandRumbleFilter.frequency.value = 240;
    const sandRumbleGain = ctx.createGain();
    sandRumbleGain.gain.value = 0;
    sandRumbleSrc.connect(sandRumbleFilter);
    sandRumbleFilter.connect(sandRumbleGain);
    sandRumbleGain.connect(this._envBus);

    const sandSpraySrc = this._createLoopingNoise(ctx, this._whiteBuf, 1.85);
    const sandSprayFilter = ctx.createBiquadFilter();
    sandSprayFilter.type = 'bandpass';
    sandSprayFilter.frequency.value = 2800;
    sandSprayFilter.Q.value = 0.75;
    const sandSprayMod = ctx.createGain();
    sandSprayMod.gain.value = 1.0;
    const sandSprayGain = ctx.createGain();
    sandSprayGain.gain.value = 0;

    // Fast grit texture LFO on sand spray
    const gritLfo = ctx.createOscillator();
    gritLfo.type = 'sine';
    gritLfo.frequency.value = 24;
    const gritDepth = ctx.createGain();
    gritDepth.gain.value = 0.22;
    gritLfo.connect(gritDepth);
    gritDepth.connect(sandSprayMod.gain);
    gritLfo.start(0);

    sandSpraySrc.connect(sandSprayFilter);
    sandSprayFilter.connect(sandSprayMod);
    sandSprayMod.connect(sandSprayGain);
    sandSprayGain.connect(this._envBus);

    // Water hydroplane surge + frothy ocean splash spray
    const waterLowSrc = this._createLoopingNoise(ctx, this._pinkBuf, 2.05);
    const waterLowFilter = ctx.createBiquadFilter();
    waterLowFilter.type = 'bandpass';
    waterLowFilter.frequency.value = 340;
    waterLowFilter.Q.value = 0.75;
    const waterLowGain = ctx.createGain();
    waterLowGain.gain.value = 0;
    waterLowSrc.connect(waterLowFilter);
    waterLowFilter.connect(waterLowGain);
    waterLowGain.connect(this._envBus);

    const waterFrothSrc = this._createLoopingNoise(ctx, this._whiteBuf, 0.65);
    const waterFrothFilter = ctx.createBiquadFilter();
    waterFrothFilter.type = 'bandpass';
    waterFrothFilter.frequency.value = 2600;
    waterFrothFilter.Q.value = 0.6;
    const waterFrothMod = ctx.createGain();
    waterFrothMod.gain.value = 1.0;
    const waterFrothGain = ctx.createGain();
    waterFrothGain.gain.value = 0;

    const frothLfo = ctx.createOscillator();
    frothLfo.type = 'sine';
    frothLfo.frequency.value = 6.5;
    const frothDepth = ctx.createGain();
    frothDepth.gain.value = 0.26;
    frothLfo.connect(frothDepth);
    frothDepth.connect(waterFrothMod.gain);
    frothLfo.start(0);

    waterFrothSrc.connect(waterFrothFilter);
    waterFrothFilter.connect(waterFrothMod);
    waterFrothMod.connect(waterFrothGain);
    waterFrothGain.connect(this._envBus);

    this._surfaces = {
      roadFilter,
      roadGain,
      sandRumbleFilter,
      sandRumbleGain,
      sandSprayFilter,
      sandSprayGain,
      waterLowFilter,
      waterLowGain,
      waterFrothFilter,
      waterFrothGain,
    };
  }

  /**
   * Guarded AudioParam smoothing helper (prevents NaN/Infinity/negative errors).
   */
  _setTarget(param, value, time, timeConstant = 0.04) {
    if (!param) return;
    if (!Number.isFinite(value) || !Number.isFinite(time)) return;
    const tc = clamp(timeConstant, 0.002, 2.0);
    param.setTargetAtTime(value, time, tc);
  }

  _clampFreq(freq) {
    return clamp(freq, 15, this._maxFreq);
  }

  /**
   * Per-frame continuous synthesis update.
   */
  update(state, dt = 1 / 60) {
    if (!this._initialized || !this._ctx || !state) return;
    const ctx = this._ctx;
    if (ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const safeDt = clamp(dt, 0.001, 0.1);

    const speedKmh = clamp(safeNum(state.speedKmh, 0), 0, 1250);
    const rpmNorm = clamp(safeNum(state.rpmNorm, 0.12), 0.05, 1.15);
    const gear = clamp(Math.round(safeNum(state.gear, 1)), 1, 8);
    const throttle = clamp(safeNum(state.throttle, 0), 0, 1);
    const brake = clamp(safeNum(state.brake, 0), 0, 1);
    const slopeDeg = clamp(safeNum(state.slopeDeg, 0), -60, 60);
    const isAirborne = Boolean(state.isAirborne);
    const surface = typeof state.surface === 'string' ? state.surface : 'road';
    const smokeIntensity = clamp(safeNum(state.smokeIntensity, 0), 0, 1);
    const started = Boolean(state.started);
    const finished = Boolean(state.finished);

    this._currentRpmNorm = rpmNorm;

    // ------------------------------------------------------------------
    // 1. Sports Car Engine (A80 Supra 2JZ-GTE inline-6 + uphill load)
    // ------------------------------------------------------------------
    const eng = this._engine;
    const activeFactor = !started && !finished ? 0.28 : finished ? 0.42 : 1.0;

    // Map rpmNorm (~0.12 idle .. 1.0 redline) -> ~52 Hz .. 245 Hz
    const rpmT = clamp((rpmNorm - 0.12) / 0.88, 0, 1.12);
    const gearTint = 1 + (gear - 1) * 0.015; // subtle harmonic rise across higher gears
    const fundFreq = this._clampFreq((52 + rpmT * 193) * gearTint);
    this._currentFundFreq = fundFreq;

    // Steep uphill load factor (slopeDeg > 12 && throttle > 0.3)
    const uphillLoad =
      slopeDeg > 12 && throttle > 0.3 && !isAirborne && surface === 'road'
        ? clamp((slopeDeg - 12) / 22, 0, 1) * clamp((throttle - 0.25) / 0.75, 0, 1)
        : 0;

    // Airborne unloading factor
    const unloadFactor = isAirborne ? 1 : 0;

    this._setTarget(eng.oscFundSaw.frequency, fundFreq, now, 0.025);
    this._setTarget(eng.oscFundTri.frequency, fundFreq, now, 0.025);
    this._setTarget(eng.oscFifth.frequency, this._clampFreq(fundFreq * 1.5), now, 0.025);
    this._setTarget(eng.oscOctave.frequency, this._clampFreq(fundFreq * 2.0), now, 0.025);
    this._setTarget(eng.oscThird.frequency, this._clampFreq(fundFreq * 3.0), now, 0.025);
    this._setTarget(eng.oscSubLoad.frequency, this._clampFreq(fundFreq * 0.5), now, 0.03);

    // Harmonic mix shifts from warm idle to screaming high-RPM inline-6 wail
    const sawAmt = 0.26 + throttle * 0.24 + rpmT * 0.12;
    const triAmt = 0.34 - rpmT * 0.10;
    const fifthAmt = 0.18 + rpmT * 0.22 + throttle * 0.14;
    const octAmt = 0.08 + rpmT * 0.18 + throttle * 0.12;
    const thirdAmt = 0.03 + rpmT * rpmT * 0.16 * (0.4 + 0.6 * throttle);
    const subAmt =
      (0.08 + throttle * 0.14 + uphillLoad * 0.24) * (1 - unloadFactor * 0.45);

    this._setTarget(eng.fundSawGain.gain, sawAmt, now, 0.04);
    this._setTarget(eng.fundTriGain.gain, triAmt, now, 0.04);
    this._setTarget(eng.fifthGain.gain, fifthAmt, now, 0.04);
    this._setTarget(eng.octaveGain.gain, octAmt, now, 0.04);
    this._setTarget(eng.thirdGain.gain, thirdAmt, now, 0.04);
    this._setTarget(eng.subLoadGain.gain, subAmt, now, 0.05);

    // Subtle mechanical firing roughness at low RPM, silky smooth inline-6 at high RPM
    this._setTarget(eng.flutterLfo.frequency, 15 + rpmT * 18, now, 0.05);
    this._setTarget(eng.flutterDepth.gain, (1 - rpmT * 0.78) * 0.045, now, 0.05);

    // Pre-drive saturation rises with throttle & uphill strain, softens slightly when airborne
    const drive =
      (0.38 + throttle * 0.52 + rpmT * 0.22 + uphillLoad * 0.34) *
      (1 - unloadFactor * 0.18);
    this._setTarget(eng.preDrive.gain, clamp(drive, 0.2, 1.45), now, 0.04);

    // Resonant lowpass opens dramatically on MAX throttle + high RPM
    const filterCutoff = this._clampFreq(
      260 +
        rpmT * 1450 +
        throttle * (1100 + rpmT * 1650) +
        unloadFactor * 260 -
        uphillLoad * 180
    );
    const filterQ = clamp(1.7 + throttle * 1.9 + rpmT * 0.7, 0.8, 5.5);
    this._setTarget(eng.lpFilter.frequency, filterCutoff, now, 0.035);
    this._setTarget(eng.lpFilter.Q, filterQ, now, 0.05);

    // Deep low-mid strained growl on uphill climb
    this._setTarget(eng.loadShelf.frequency, 165 + rpmT * 95, now, 0.05);
    this._setTarget(eng.loadShelf.gain, 1.0 + uphillLoad * 7.5 - unloadFactor * 1.5, now, 0.06);

    // Throaty induction roar presence peak
    this._setTarget(eng.intakePeak.frequency, 820 + rpmT * 950, now, 0.05);
    this._setTarget(eng.intakePeak.gain, throttle * 6.0 + rpmT * 2.5, now, 0.05);

    // Overall engine level
    const engLevel =
      (0.16 + throttle * 0.15 + rpmT * 0.11 + uphillLoad * 0.06) *
      activeFactor *
      (1 - unloadFactor * 0.14);
    this._setTarget(eng.outGain.gain, clamp(engLevel, 0, 0.48), now, 0.045);

    // ------------------------------------------------------------------
    // 2. Twin-Turbo Boost Spool & Subtle Lift-Off Flutter
    // ------------------------------------------------------------------
    const targetBoost =
      started && !finished
        ? clamp(
            throttle * (0.25 + 0.75 * rpmT) + uphillLoad * 0.35 - unloadFactor * 0.25,
            0,
            1
          )
        : 0;
    const boostRate = targetBoost > this._boost ? 3.2 : 6.5;
    this._boost = clamp(
      this._boost + (targetBoost - this._boost) * Math.min(1, safeDt * boostRate),
      0,
      1
    );

    // Detect sharp throttle lift-off under high boost for subtle wastegate flutter
    if (
      started &&
      !finished &&
      this._prevThrottle - throttle > 0.38 &&
      this._boost > 0.48 &&
      now - this._lastFlutterTime > 0.45
    ) {
      this._playTurboFlutter(now, clamp(this._boost, 0.4, 1.0) * 0.8);
      this._lastFlutterTime = now;
    }
    this._prevThrottle = throttle;

    const turboFreq = this._clampFreq(1800 + this._boost * 2050 + rpmT * 650);
    const turboGainBase = this._boost * this._boost * activeFactor;
    this._setTarget(this._turbo.osc.frequency, turboFreq, now, 0.04);
    this._setTarget(
      this._turbo.oscGain.gain,
      clamp(turboGainBase * (0.042 + uphillLoad * 0.025), 0, 0.075),
      now,
      0.05
    );
    this._setTarget(this._turbo.airFilter.frequency, this._clampFreq(turboFreq * 1.08), now, 0.04);
    this._setTarget(this._turbo.airFilter.Q, clamp(10 + this._boost * 5, 6, 16), now, 0.05);
    this._setTarget(
      this._turbo.airGain.gain,
      clamp(turboGainBase * (0.065 + uphillLoad * 0.04), 0, 0.12),
      now,
      0.05
    );

    // ------------------------------------------------------------------
    // 3. Brake Friction & Whine (road only, speed > 15 km/h)
    // ------------------------------------------------------------------
    const brakingActive = brake > 0.05 && speedKmh > 15 && surface === 'road' && !isAirborne;
    if (brakingActive) {
      const spdFactor = clamp((speedKmh - 15) / 220, 0.15, 1.0);
      const bAmt = brake * spdFactor;
      this._setTarget(this._brake.scrubFilter.frequency, this._clampFreq(650 + spdFactor * 750), now, 0.04);
      this._setTarget(this._brake.scrubGain.gain, clamp(bAmt * 0.22, 0, 0.26), now, 0.04);

      this._setTarget(this._brake.whineOsc.frequency, this._clampFreq(2150 + spdFactor * 1050), now, 0.05);
      this._setTarget(this._brake.whineGain.gain, clamp(bAmt * brake * 0.028, 0, 0.035), now, 0.05);

      this._setTarget(this._brake.rumbleGain.gain, clamp(bAmt * 0.24, 0, 0.28), now, 0.04);
    } else {
      this._setTarget(this._brake.scrubGain.gain, 0, now, 0.045);
      this._setTarget(this._brake.whineGain.gain, 0, now, 0.045);
      this._setTarget(this._brake.rumbleGain.gain, 0, now, 0.045);
    }

    // ------------------------------------------------------------------
    // 4. Tire Smoke / Wheelspin Sizzle (smokeIntensity > 0.1)
    // ------------------------------------------------------------------
    const smokeActive = smokeIntensity > 0.1 && !isAirborne;
    if (smokeActive) {
      const sNorm = clamp((smokeIntensity - 0.1) / 0.9, 0, 1);
      this._setTarget(this._smoke.hissFilter.frequency, this._clampFreq(1750 + sNorm * 1050), now, 0.05);
      this._setTarget(this._smoke.hissGain.gain, clamp(sNorm * 0.17, 0, 0.20), now, 0.05);
      this._setTarget(this._smoke.sizzleGain.gain, clamp(sNorm * sNorm * 0.09, 0, 0.11), now, 0.05);

      const scrubAmt = smokeIntensity > 0.35 ? clamp((smokeIntensity - 0.35) / 0.65, 0, 1) : 0;
      this._setTarget(this._smoke.scrubToneFilter.frequency, this._clampFreq(780 + rpmT * 210), now, 0.05);
      this._setTarget(this._smoke.scrubToneGain.gain, clamp(scrubAmt * 0.065, 0, 0.08), now, 0.05);
    } else {
      this._setTarget(this._smoke.hissGain.gain, 0, now, 0.06);
      this._setTarget(this._smoke.sizzleGain.gain, 0, now, 0.06);
      this._setTarget(this._smoke.scrubToneGain.gain, 0, now, 0.06);
    }

    // ------------------------------------------------------------------
    // 5. High-Speed Wind Rush & Transonic Air Shear (scales smoothly to 1,100 km/h!)
    // ------------------------------------------------------------------
    let windMainLvl = 0;
    if (speedKmh > 30) {
      if (speedKmh < 180) {
        windMainLvl = ((speedKmh - 30) / 150) * 0.04;
      } else if (speedKmh < 400) {
        windMainLvl = 0.04 + ((speedKmh - 180) / 220) * 0.14;
      } else if (speedKmh < 750) {
        windMainLvl = 0.18 + ((speedKmh - 400) / 350) * 0.20;
      } else {
        windMainLvl = 0.38 + clamp((speedKmh - 750) / 350, 0, 1.1) * 0.20;
      }
    }
    const windHighLvl =
      speedKmh > 260 ? clamp((speedKmh - 260) / 760, 0, 1.15) ** 1.45 * 0.26 : 0;
    const windFreq = this._clampFreq(240 + clamp(speedKmh / 1050, 0, 1.2) * 1650);

    this._setTarget(this._wind.mainFilter.frequency, windFreq, now, 0.06);
    this._setTarget(
      this._wind.mainFilter.Q,
      clamp(0.75 + clamp(speedKmh / 1050, 0, 1) * 0.95, 0.6, 1.85),
      now,
      0.06
    );
    this._setTarget(this._wind.mainGain.gain, clamp(windMainLvl, 0, 0.58), now, 0.07);

    this._setTarget(
      this._wind.highFilter.frequency,
      this._clampFreq(1700 + clamp((speedKmh - 260) / 780, 0, 1.1) * 2900),
      now,
      0.06
    );
    this._setTarget(this._wind.highGain.gain, clamp(windHighLvl, 0, 0.28), now, 0.07);

    // ------------------------------------------------------------------
    // 6. Airborne High-Altitude Soaring Layer
    // ------------------------------------------------------------------
    if (isAirborne) {
      const airSpeedT = clamp(speedKmh / 900, 0.3, 1.25);
      this._setTarget(this._flight.lowFilter.frequency, this._clampFreq(240 + airSpeedT * 220), now, 0.12);
      this._setTarget(this._flight.lowGain.gain, clamp(0.18 + airSpeedT * 0.14, 0, 0.34), now, 0.16);
      this._setTarget(this._flight.highGain.gain, clamp(0.08 + airSpeedT * 0.09, 0, 0.18), now, 0.18);
    } else {
      this._setTarget(this._flight.lowGain.gain, 0, now, 0.07);
      this._setTarget(this._flight.highGain.gain, 0, now, 0.07);
    }

    // ------------------------------------------------------------------
    // 7. Surface Rolling / Sand / Water Continuous Layers
    // ------------------------------------------------------------------
    const surf = this._surfaces;
    const onRoad = surface === 'road' && !isAirborne && speedKmh > 3;
    const onSand = surface === 'sand' && !isAirborne && speedKmh > 1.5;
    const onWater = surface === 'water' && !isAirborne && speedKmh > 1.5;

    if (onRoad) {
      const roadT = clamp(speedKmh / 350, 0, 1);
      this._setTarget(surf.roadFilter.frequency, this._clampFreq(150 + roadT * 260), now, 0.06);
      this._setTarget(surf.roadGain.gain, clamp(0.02 + roadT * 0.09, 0, 0.12), now, 0.06);
    } else {
      this._setTarget(surf.roadGain.gain, 0, now, 0.05);
    }

    if (onSand) {
      const sandT = clamp(speedKmh / 240, 0.08, 1.15);
      this._setTarget(surf.sandRumbleFilter.frequency, this._clampFreq(150 + sandT * 210), now, 0.05);
      this._setTarget(surf.sandRumbleGain.gain, clamp(sandT * 0.36, 0, 0.42), now, 0.05);
      this._setTarget(surf.sandSprayFilter.frequency, this._clampFreq(2100 + sandT * 1800), now, 0.05);
      this._setTarget(surf.sandSprayGain.gain, clamp(sandT * 0.30, 0, 0.36), now, 0.05);
    } else {
      this._setTarget(surf.sandRumbleGain.gain, 0, now, 0.06);
      this._setTarget(surf.sandSprayGain.gain, 0, now, 0.06);
    }

    if (onWater) {
      const waterT = clamp(speedKmh / 220, 0.08, 1.15);
      this._setTarget(surf.waterLowFilter.frequency, this._clampFreq(230 + waterT * 280), now, 0.05);
      this._setTarget(surf.waterLowGain.gain, clamp(waterT * 0.38, 0, 0.44), now, 0.05);
      this._setTarget(surf.waterFrothFilter.frequency, this._clampFreq(1700 + waterT * 2800), now, 0.05);
      this._setTarget(surf.waterFrothGain.gain, clamp(waterT * 0.32, 0, 0.38), now, 0.05);
    } else {
      this._setTarget(surf.waterLowGain.gain, 0, now, 0.07);
      this._setTarget(surf.waterFrothGain.gain, 0, now, 0.07);
    }
  }

  // ====================================================================
  // ONE-SHOT DRAMATIC EVENT METHODS
  // ====================================================================

  /**
   * Gear shift sound:
   * - Upshift: crisp intake cut + exhaust pop + 2JZ turbo flutter (pssh-tu-tu-tu)
   * - Downshift: snappy rev-match intake bark + subtle exhaust burble
   */
  triggerShift(isUpshift = true) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastShiftTime < 0.075) return;
    this._lastShiftTime = now;

    if (isUpshift) {
      // Brief engine intake cut
      if (this._engine && this._engine.shiftDuckGain) {
        const g = this._engine.shiftDuckGain.gain;
        this._setTarget(g, 0.32, now, 0.012);
        this._setTarget(g, 1.0, now + 0.065, 0.045);
      }

      // Punchy exhaust shift pop
      const popOsc = ctx.createOscillator();
      popOsc.type = 'triangle';
      popOsc.frequency.setValueAtTime(118, now);
      popOsc.frequency.exponentialRampToValueAtTime(44, now + 0.085);

      const popGain = ctx.createGain();
      popGain.gain.setValueAtTime(0.0001, now);
      popGain.gain.linearRampToValueAtTime(0.24, now + 0.008);
      popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.10);

      popOsc.connect(popGain);
      popGain.connect(this._sfxBus);
      popOsc.start(now);
      popOsc.stop(now + 0.11);

      // Exhaust crack burst
      const crackSrc = ctx.createBufferSource();
      crackSrc.buffer = this._pinkBuf;
      const crackFilter = ctx.createBiquadFilter();
      crackFilter.type = 'bandpass';
      crackFilter.frequency.setValueAtTime(680, now);
      crackFilter.frequency.exponentialRampToValueAtTime(220, now + 0.08);
      crackFilter.Q.value = 1.8;

      const crackGain = ctx.createGain();
      crackGain.gain.setValueAtTime(0.0001, now);
      crackGain.gain.linearRampToValueAtTime(0.22, now + 0.005);
      crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

      crackSrc.connect(crackFilter);
      crackFilter.connect(crackGain);
      crackGain.connect(this._sfxBus);
      crackSrc.start(now, Math.random() * 1.2);
      crackSrc.stop(now + 0.10);

      // Turbo wastegate flutter (pssh-tu-tu-tu)
      const flutterIntensity = clamp(0.45 + this._boost * 0.65, 0.45, 1.0);
      this._playTurboFlutter(now + 0.015, flutterIntensity);
      this._lastFlutterTime = now;
    } else {
      // Downshift rev-match blip
      const baseF = clamp(this._currentFundFreq, 55, 220);
      const blipOsc = ctx.createOscillator();
      blipOsc.type = 'sawtooth';
      blipOsc.frequency.setValueAtTime(baseF * 1.05, now);
      blipOsc.frequency.exponentialRampToValueAtTime(this._clampFreq(baseF * 1.48), now + 0.055);
      blipOsc.frequency.exponentialRampToValueAtTime(this._clampFreq(baseF * 1.22), now + 0.14);

      const blipFilter = ctx.createBiquadFilter();
      blipFilter.type = 'lowpass';
      blipFilter.frequency.setValueAtTime(1400, now);
      blipFilter.Q.value = 2.0;

      const blipGain = ctx.createGain();
      blipGain.gain.setValueAtTime(0.0001, now);
      blipGain.gain.linearRampToValueAtTime(0.16, now + 0.02);
      blipGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);

      blipOsc.connect(blipFilter);
      blipFilter.connect(blipGain);
      blipGain.connect(this._sfxBus);
      blipOsc.start(now);
      blipOsc.stop(now + 0.16);
    }
  }

  /**
   * Internal 2JZ turbo flutter / compressor surge pulses ("pssh-tu-tu-tu").
   */
  _playTurboFlutter(startTime, intensity = 0.8) {
    const ctx = this._ctx;
    if (!ctx || !this._whiteBuf) return;

    const amt = clamp(intensity, 0.2, 1.0);
    const dur = 0.25;

    const src = ctx.createBufferSource();
    src.buffer = this._whiteBuf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(this._clampFreq(2900), startTime);
    filter.frequency.exponentialRampToValueAtTime(this._clampFreq(1350), startTime + dur);
    filter.Q.value = 6.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);

    // 4 rapid fluttering chirp peaks
    const peaks = [0.0, 0.052, 0.106, 0.162];
    const peakScales = [1.0, 0.72, 0.46, 0.26];
    for (let i = 0; i < peaks.length; i++) {
      const t = startTime + peaks[i];
      const level = 0.14 * amt * peakScales[i];
      gain.gain.linearRampToValueAtTime(Math.max(0.0002, level), t + 0.012);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, level * 0.14), t + 0.048);
    }
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this._sfxBus);

    src.start(startTime, Math.random() * 1.4);
    src.stop(startTime + dur + 0.02);
  }

  /**
   * Quick Doppler whoosh when blasting through track gates/arches.
   */
  triggerGateWhoosh(speedKmh = 260) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastGateTime < 0.09) return;
    this._lastGateTime = now;

    const spd = clamp(safeNum(speedKmh, 260), 40, 560);
    const spdT = clamp((spd - 40) / 420, 0, 1);
    const dur = clamp(0.28 - spdT * 0.12, 0.14, 0.30);
    const peakTime = now + dur * 0.34;
    const level = clamp(0.18 + spdT * 0.24, 0.15, 0.44);

    // Stereo Doppler air noise sweep
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this._pinkBuf;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(this._clampFreq(1400 + spdT * 1800), now);
    bp.frequency.exponentialRampToValueAtTime(this._clampFreq(780 + spdT * 600), peakTime);
    bp.frequency.exponentialRampToValueAtTime(this._clampFreq(210 + spdT * 120), now + dur);
    bp.Q.value = 2.4;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(level, peakTime);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    noiseSrc.connect(bp);
    bp.connect(nGain);
    nGain.connect(this._sfxBus);
    noiseSrc.start(now, Math.random() * 1.3);
    noiseSrc.stop(now + dur + 0.03);

    // Subtle tonal Doppler air pressure body
    const toneOsc = ctx.createOscillator();
    toneOsc.type = 'sine';
    toneOsc.frequency.setValueAtTime(this._clampFreq(240 + spdT * 180), now);
    toneOsc.frequency.exponentialRampToValueAtTime(this._clampFreq(95 + spdT * 45), now + dur);

    const toneGain = ctx.createGain();
    toneGain.gain.setValueAtTime(0.0001, now);
    toneGain.gain.linearRampToValueAtTime(level * 0.38, peakTime);
    toneGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    toneOsc.connect(toneGain);
    toneGain.connect(this._sfxBus);
    toneOsc.start(now);
    toneOsc.stop(now + dur + 0.03);
  }

  /**
   * Dramatic sub-thump + sweeping airy ascent swoosh when launching off the final mega-ramp.
   */
  triggerJumpLaunch() {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastJumpTime < 0.5) return;
    this._lastJumpTime = now;

    // 1. Deep cinematic sub-thump
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(125, now);
    subOsc.frequency.exponentialRampToValueAtTime(34, now + 0.42);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.46, now + 0.014);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);

    subOsc.connect(subGain);
    subGain.connect(this._sfxBus);
    subOsc.start(now);
    subOsc.stop(now + 0.48);

    // 2. Expansive upward airy swoosh
    const swooshSrc = ctx.createBufferSource();
    swooshSrc.buffer = this._pinkBuf;

    const swooshFilter = ctx.createBiquadFilter();
    swooshFilter.type = 'bandpass';
    swooshFilter.frequency.setValueAtTime(280, now);
    swooshFilter.frequency.exponentialRampToValueAtTime(2100, now + 0.34);
    swooshFilter.frequency.exponentialRampToValueAtTime(950, now + 0.82);
    swooshFilter.Q.value = 1.4;

    const swooshGain = ctx.createGain();
    swooshGain.gain.setValueAtTime(0.0001, now);
    swooshGain.gain.linearRampToValueAtTime(0.36, now + 0.14);
    swooshGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);

    swooshSrc.connect(swooshFilter);
    swooshFilter.connect(swooshGain);
    swooshGain.connect(this._sfxBus);
    swooshSrc.start(now, Math.random() * 1.1);
    swooshSrc.stop(now + 0.88);

    // 3. Subtle bright soaring swell harmonic
    const liftOsc = ctx.createOscillator();
    liftOsc.type = 'triangle';
    liftOsc.frequency.setValueAtTime(220, now);
    liftOsc.frequency.exponentialRampToValueAtTime(440, now + 0.55);

    const liftFilter = ctx.createBiquadFilter();
    liftFilter.type = 'lowpass';
    liftFilter.frequency.setValueAtTime(1100, now);

    const liftGain = ctx.createGain();
    liftGain.gain.setValueAtTime(0.0001, now);
    liftGain.gain.linearRampToValueAtTime(0.08, now + 0.18);
    liftGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.72);

    liftOsc.connect(liftFilter);
    liftFilter.connect(liftGain);
    liftGain.connect(this._sfxBus);
    liftOsc.start(now);
    liftOsc.stop(now + 0.75);
  }

  /**
   * Suspension slam thud + brief asphalt tire chirp when touching down on the ramp after a crest leap.
   */
  triggerRoadLanding(impactSpeedMs = 18) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - (this._lastRoadLandTime || 0) < 0.16) return;
    this._lastRoadLandTime = now;

    const intensity = clamp(safeNum(impactSpeedMs, 18) / 28, 0.28, 1.0);

    // 1. Suspension compression low thump
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(118, now);
    thudOsc.frequency.exponentialRampToValueAtTime(34, now + 0.19);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(0.46 * intensity, now + 0.008);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    thudOsc.connect(thudGain);
    thudGain.connect(this._sfxBus);
    thudOsc.start(now);
    thudOsc.stop(now + 0.25);

    // 2. Brief high-speed rubber chirp on asphalt touchdown
    const chirpSrc = ctx.createBufferSource();
    chirpSrc.buffer = this._whiteBuf;
    const chirpFilter = ctx.createBiquadFilter();
    chirpFilter.type = 'bandpass';
    chirpFilter.frequency.setValueAtTime(this._clampFreq(1650), now);
    chirpFilter.frequency.exponentialRampToValueAtTime(this._clampFreq(920), now + 0.14);
    chirpFilter.Q.value = 5.0;

    const chirpGain = ctx.createGain();
    chirpGain.gain.setValueAtTime(0.0001, now);
    chirpGain.gain.linearRampToValueAtTime(0.24 * intensity, now + 0.012);
    chirpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    chirpSrc.connect(chirpFilter);
    chirpFilter.connect(chirpGain);
    chirpGain.connect(this._sfxBus);
    chirpSrc.start(now, Math.random() * 1.1);
    chirpSrc.stop(now + 0.18);
  }

  /**
   * Punchy low-end chassis thud + explosive burst of gritty sand spray on beach landing.
   */
  triggerSandImpact(speedKmh = 240) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastSandImpactTime < 0.25) return;
    this._lastSandImpactTime = now;

    const spd = clamp(safeNum(speedKmh, 240), 30, 500);
    const intensity = clamp(spd / 320, 0.4, 1.0);

    // 1. Punchy low-end suspension/chassis thud
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(140, now);
    thudOsc.frequency.exponentialRampToValueAtTime(30, now + 0.26);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(0.55 * intensity, now + 0.008);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);

    thudOsc.connect(thudGain);
    thudGain.connect(this._sfxBus);
    thudOsc.start(now);
    thudOsc.stop(now + 0.32);

    // 2. Low-mid chassis crunch
    const crunchSrc = ctx.createBufferSource();
    crunchSrc.buffer = this._pinkBuf;
    const crunchFilter = ctx.createBiquadFilter();
    crunchFilter.type = 'bandpass';
    crunchFilter.frequency.setValueAtTime(380, now);
    crunchFilter.frequency.exponentialRampToValueAtTime(125, now + 0.24);
    crunchFilter.Q.value = 1.1;

    const crunchGain = ctx.createGain();
    crunchGain.gain.setValueAtTime(0.0001, now);
    crunchGain.gain.linearRampToValueAtTime(0.42 * intensity, now + 0.01);
    crunchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    crunchSrc.connect(crunchFilter);
    crunchFilter.connect(crunchGain);
    crunchGain.connect(this._sfxBus);
    crunchSrc.start(now, Math.random() * 1.2);
    crunchSrc.stop(now + 0.30);

    // 3. Explosive gritty sand spray burst
    const spraySrc = ctx.createBufferSource();
    spraySrc.buffer = this._whiteBuf;
    const sprayFilter = ctx.createBiquadFilter();
    sprayFilter.type = 'bandpass';
    sprayFilter.frequency.setValueAtTime(3200, now);
    sprayFilter.frequency.exponentialRampToValueAtTime(1150, now + 0.65);
    sprayFilter.Q.value = 0.7;

    const sprayGain = ctx.createGain();
    sprayGain.gain.setValueAtTime(0.0001, now);
    sprayGain.gain.linearRampToValueAtTime(0.44 * intensity, now + 0.015);
    sprayGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.70);

    spraySrc.connect(sprayFilter);
    sprayFilter.connect(sprayGain);
    sprayGain.connect(this._sfxBus);
    spraySrc.start(now, Math.random() * 1.1);
    spraySrc.stop(now + 0.72);
  }

  /**
   * Huge layered liquid splash impact when plunging into the shallow ocean.
   */
  triggerWaterSplash(speedKmh = 200) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastWaterSplashTime < 0.3) return;
    this._lastWaterSplashTime = now;

    const spd = clamp(safeNum(speedKmh, 200), 25, 480);
    const intensity = clamp(spd / 280, 0.45, 1.0);

    // 1. Deep liquid plunge boom
    const boomOsc = ctx.createOscillator();
    boomOsc.type = 'sine';
    boomOsc.frequency.setValueAtTime(110, now);
    boomOsc.frequency.exponentialRampToValueAtTime(32, now + 0.36);

    const boomGain = ctx.createGain();
    boomGain.gain.setValueAtTime(0.0001, now);
    boomGain.gain.linearRampToValueAtTime(0.48 * intensity, now + 0.014);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);

    boomOsc.connect(boomGain);
    boomGain.connect(this._sfxBus);
    boomOsc.start(now);
    boomOsc.stop(now + 0.44);

    // 2. Heavy cascading wave wall
    const wallSrc = ctx.createBufferSource();
    wallSrc.buffer = this._pinkBuf;
    const wallFilter = ctx.createBiquadFilter();
    wallFilter.type = 'bandpass';
    wallFilter.frequency.setValueAtTime(980, now);
    wallFilter.frequency.exponentialRampToValueAtTime(310, now + 0.95);
    wallFilter.Q.value = 0.65;

    const wallGain = ctx.createGain();
    wallGain.gain.setValueAtTime(0.0001, now);
    wallGain.gain.linearRampToValueAtTime(0.50 * intensity, now + 0.025);
    wallGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);

    wallSrc.connect(wallFilter);
    wallFilter.connect(wallGain);
    wallGain.connect(this._sfxBus);
    wallSrc.start(now, Math.random() * 1.0);
    wallSrc.stop(now + 1.08);

    // 3. Sparkling high-mid cascading water spray (double-crest splash)
    const offsets = [0.0, 0.095];
    const gains = [0.42, 0.30];
    const freqs = [3900, 3100];
    for (let i = 0; i < offsets.length; i++) {
      const t0 = now + offsets[i];
      const spraySrc = ctx.createBufferSource();
      spraySrc.buffer = this._whiteBuf;

      const sprayFilter = ctx.createBiquadFilter();
      sprayFilter.type = 'bandpass';
      sprayFilter.frequency.setValueAtTime(this._clampFreq(freqs[i]), t0);
      sprayFilter.frequency.exponentialRampToValueAtTime(this._clampFreq(1400), t0 + 1.1);
      sprayFilter.Q.value = 0.85;

      const sprayGain = ctx.createGain();
      sprayGain.gain.setValueAtTime(0.0001, t0);
      sprayGain.gain.linearRampToValueAtTime(gains[i] * intensity, t0 + 0.03);
      sprayGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.18);

      spraySrc.connect(sprayFilter);
      sprayFilter.connect(sprayGain);
      sprayGain.connect(this._sfxBus);
      spraySrc.start(t0, Math.random() * 1.0);
      spraySrc.stop(t0 + 1.22);
    }
  }

  /**
   * Tasteful, exhilarating bright major-9th chord shimmer on finish.
   */
  triggerFinishFanfare() {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const now = ctx.currentTime;
    if (now - this._lastFanfareTime < 1.0) return;
    this._lastFanfareTime = now;

    // Bright triumphant D major 9 chord bloom (D4, A4, D5, F#5, A5, C#6, E6)
    const notes = [
      { freq: 293.66, delay: 0.0, amp: 0.14, dur: 2.1, type: 'triangle' },
      { freq: 440.0, delay: 0.04, amp: 0.11, dur: 2.0, type: 'triangle' },
      { freq: 587.33, delay: 0.08, amp: 0.12, dur: 1.95, type: 'sine' },
      { freq: 739.99, delay: 0.13, amp: 0.11, dur: 1.9, type: 'triangle' },
      { freq: 880.0, delay: 0.18, amp: 0.09, dur: 1.85, type: 'sine' },
      { freq: 1108.73, delay: 0.24, amp: 0.075, dur: 1.8, type: 'sine' },
      { freq: 1318.51, delay: 0.30, amp: 0.065, dur: 1.75, type: 'sine' },
    ];

    const fanfareFilter = ctx.createBiquadFilter();
    fanfareFilter.type = 'lowpass';
    fanfareFilter.frequency.setValueAtTime(this._clampFreq(1400), now);
    fanfareFilter.frequency.exponentialRampToValueAtTime(this._clampFreq(6200), now + 0.35);
    fanfareFilter.frequency.exponentialRampToValueAtTime(this._clampFreq(2200), now + 2.2);
    fanfareFilter.connect(this._sfxBus);

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const t0 = now + n.delay;

      // Slight stereo/chorus detuned pair for lush shimmer
      const detunes = [-4.5, 4.5];
      for (let d = 0; d < detunes.length; d++) {
        const osc = ctx.createOscillator();
        osc.type = n.type;
        osc.frequency.setValueAtTime(this._clampFreq(n.freq), t0);
        osc.detune.setValueAtTime(detunes[d], t0);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(n.amp * 0.55, t0 + 0.045);
        g.gain.exponentialRampToValueAtTime(n.amp * 0.22, t0 + 0.45);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);

        osc.connect(g);
        g.connect(fanfareFilter);
        osc.start(t0);
        osc.stop(t0 + n.dur + 0.04);
      }
    }

    // Subtle airy sparkle shimmer over the chord
    const airSrc = ctx.createBufferSource();
    airSrc.buffer = this._whiteBuf;
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.setValueAtTime(this._clampFreq(4800), now + 0.12);
    airFilter.frequency.exponentialRampToValueAtTime(this._clampFreq(7400), now + 0.9);
    airFilter.Q.value = 3.2;

    const airGain = ctx.createGain();
    airGain.gain.setValueAtTime(0.0001, now + 0.12);
    airGain.gain.linearRampToValueAtTime(0.04, now + 0.32);
    airGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.5);

    airSrc.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(this._sfxBus);
    airSrc.start(now + 0.12, Math.random() * 0.8);
    airSrc.stop(now + 1.55);
  }
}

export default SoundEngine;
