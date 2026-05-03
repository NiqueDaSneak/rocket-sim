import type { Sim } from '../sim/Sim';
import type { Renderer } from '../render/Renderer';

export class Input {
  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(public sim: Sim, public view: Renderer) {
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('mousedown', (e) => {
      this.dragging = true; this.lastX = e.clientX; this.lastY = e.clientY;
    });
    window.addEventListener('mouseup', () => { this.dragging = false; });
    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      const dx = (e.clientX - this.lastX) / 200;
      const dy = (e.clientY - this.lastY) / 200;
      this.lastX = e.clientX; this.lastY = e.clientY;
      this.view.orbitDelta(-dx, -dy, 0);
    });
    window.addEventListener('wheel', (e) => {
      this.view.orbitDelta(0, 0, e.deltaY * 0.001);
    }, { passive: true });
  }

  update() {}

  private onKey(e: KeyboardEvent) {
    switch (e.code) {
      // Space: direct launch shortcut. When `Countdown.ts` is mid-flight it
      // raises `sim.launchArmed`, in which case we step aside and let the
      // countdown UI own the gesture (no double-fire of sim.launch()).
      case 'Space':
        if (this.sim.launchArmed) break;
        this.sim.launch();
        break;
      case 'KeyR': this.sim.reset(); break;
      case 'Digit1': this.view.cameraMode = 1; break;
      case 'Digit2': this.view.cameraMode = 2; break;
      case 'Digit3': this.view.cameraMode = 3; break;
      case 'Digit4': this.view.cameraMode = 4; break;
      case 'Digit5': this.view.cameraMode = 5; break;
      case 'KeyT':
        this.sim.timeScale = this.sim.timeScale === 1 ? 0.25 :
                             this.sim.timeScale === 0.25 ? 4 : 1;
        break;
      case 'KeyM': this.sim.manual = !this.sim.manual; break;
      case 'KeyX': this.sim.stage(); break;
      // Tactical input: throttle bias + engine-count bias
      case 'ArrowUp':
        if (e.shiftKey) this.sim.throttleBias = Math.min(0.4, this.sim.throttleBias + 0.05);
        break;
      case 'ArrowDown':
        if (e.shiftKey) this.sim.throttleBias = Math.max(-0.4, this.sim.throttleBias - 0.05);
        break;
      case 'Minus':
        this.sim.enginesBias = Math.max(-13, this.sim.enginesBias - 1);
        break;
      case 'Equal':
        this.sim.enginesBias = Math.min(13, this.sim.enginesBias + 1);
        break;
      case 'Backspace':
        this.sim.throttleBias = 0;
        this.sim.enginesBias = 0;
        break;
      // Ship deorbit — fires retrograde burn to drop the second stage out
      // of orbit. Available once ship is in ORBIT_COAST.
      case 'KeyD':
        this.sim.ship?.triggerDeorbit();
        break;
      // Failure injection: F = inject random fault, Shift+F = clear all
      case 'KeyF':
        if (e.shiftKey) this.sim.failures.reset();
        else if (this.sim.failures.engineOut === 0) this.sim.failures.engineOut = 1;
        else this.sim.failures.engineOut = Math.min(8, this.sim.failures.engineOut + 1);
        break;
      // Kinematic controls for testing the arms (will be auto-driven in Phase 5)
      case 'KeyO':
        this.sim.mechazilla.opening = this.sim.mechazilla.opening > 0.5 ? 0 : 1;
        break;
      case 'KeyU': this.sim.mechazilla.carriageHeight =
        Math.min(140, this.sim.mechazilla.carriageHeight + 5); break;
      case 'KeyJ': this.sim.mechazilla.carriageHeight =
        Math.max(0, this.sim.mechazilla.carriageHeight - 5); break;
    }
  }
}
