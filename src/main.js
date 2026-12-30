import { SoundEngine } from './audio/SoundEngine.js';
import { ControlsUI } from './ui/ControlsUI.js';
import { GameEngine } from './game/GameEngine.js';

const soundEngine = new SoundEngine();
let gameEngine = null;

const controlsUI = new ControlsUI({
  onStart: () => {
    gameEngine?.startRun();
  },
  onRetry: () => {
    gameEngine?.startRun();
  },
  onToggleMute: () => {
    const nextMuted = !soundEngine.isMuted();
    soundEngine.setMuted(nextMuted);
    return nextMuted;
  }
});

const container = document.getElementById('game-container');
gameEngine = new GameEngine(container, soundEngine, controlsUI);

// Expose for debugging/automated verification if needed
window.__SKY_MEGA_RAMP__ = { gameEngine, controlsUI, soundEngine };
