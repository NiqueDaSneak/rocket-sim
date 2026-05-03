import { Vector3 } from 'three';
import type { Sim } from '../sim/Sim';
import type { Renderer } from '../render/Renderer';
import type { AudioEngine, AudioLoop } from './AudioEngine';

/**
 * AudioController — bridges sim state to AudioEngine. Stateless about audio
 * routing (the AudioEngine owns that); stateful about *what* should be
 * playing right now given the sim's current phase, velocity, altitude, etc.
 *
 * The five MVP features land here:
 *   1. Spatialized engine bed     — `updateEngineBed`
 *   2. Sub-bass ground rumble     — `updateGroundRumble`
 *   3. Phase-driven hero callouts — `updatePhaseCallouts`
 *   4. Sonic boom one-shot        — `updateSonicBoom`
 *   5. Catch confirmation         — `updateCatchConfirm`
 *
 * The controller assumes the AudioEngine is initialized; if the underlying
 * AudioContext is suspended the calls below are still safe — they just won't
 * make sound. Asset misses are also tolerated (AudioEngine.play returns
 * a no-op handle).
 */
export class AudioController {
  // Engine bed state
  private engineLoop: AudioLoop | null = null;
  private engineFadeoutT = -1; // sim.tPlus when fadeout started (>50km), <0 = inactive
  private engineFadingOut = false;

  // Ground rumble state
  private rumbleFired = false;
  private rumblePlayer: ReturnType<AudioEngine['play']> | null = null;
  private rumbleStartedAt = -1;

  // Phase callout dedup
  private firedEvents = new Set<string>();

  // Sonic boom
  private prevMach = 0;
  private prevVy = 0;

  // Catch confirm
  private caughtFired = false;

  // Scratch — avoid per-frame allocation
  private _forward = new Vector3();
  private _up = new Vector3(0, 1, 0);
  private _camPrev = new Vector3();
  private _camVel = new Vector3();
  private hasCamPrev = false;

  constructor(
    private sim: Sim,
    private audio: AudioEngine,
    private view: Renderer,
  ) {}

  /** Per-frame update. Must be cheap — runs in the requestAnimationFrame loop. */
  update(dtRender: number): void {
    if (!this.audio.context()) return;

    this.updateListener(dtRender);
    this.updateEngineBed(dtRender);
    this.updateGroundRumble();
    this.updatePhaseCallouts();
    this.updateSonicBoom();
    this.updateCatchConfirm();
  }

  // ────────────────────────────── Listener ────────────────────────────────

  private updateListener(dtRender: number): void {
    const cam = this.view.camera;
    const pos = cam.position;
    cam.getWorldDirection(this._forward);

    if (this.hasCamPrev && dtRender > 0) {
      this._camVel.copy(pos).sub(this._camPrev).divideScalar(dtRender);
    } else {
      this._camVel.set(0, 0, 0);
    }
    this._camPrev.copy(pos);
    this.hasCamPrev = true;

    this.audio.setListenerPosition(pos, this._camVel, this._forward, this._up);
  }

  // ────────────────────────────── Engine bed ──────────────────────────────

  private updateEngineBed(_dt: number): void {
    const v = this.sim.vehicle;
    const cam = this.view.camera;
    const enginesActive = v.engines.active > 0 && v.engines.throttle > 0 && v.fuelBooster > 0;
    const altitude = v.altitude();
    const pos = v.body.position;
    const distance = pos.distanceTo(cam.position);

    // Above 50 km, fade to silent over 2s and stop. Re-arms if altitude drops
    // back (re-entry burn comes back into atmo).
    if (altitude > 50_000) {
      if (this.engineLoop && !this.engineFadingOut) {
        this.engineFadingOut = true;
        this.engineFadeoutT = this.sim.tPlus;
        this.engineLoop.setGain(0);
      }
    } else {
      this.engineFadingOut = false;
    }

    if (this.engineFadingOut && this.engineLoop) {
      // Wait 2s of *real* time after fade-start before stopping. We approximate
      // with sim time but with timeScale this could be much shorter — fine.
      if (this.sim.tPlus - this.engineFadeoutT > 2) {
        this.engineLoop.stop();
        this.engineLoop = null;
        this.engineFadingOut = false;
      }
      return;
    }

    if (enginesActive) {
      // Ensure loop is alive
      if (!this.engineLoop) {
        // Routed through AudioEngine.engineBus, which sits behind the engine
        // PannerNode + lowpass. We don't pass `position` here so it goes through
        // the dedicated engine route.
        this.engineLoop = this.audio.loop('engine-loop', { bus: 'engine', gain: 1.0 });
      }
      // Engine voice gain — base 0.6, scales with throttle * (active/33).
      const throttleGain = 0.6 + 0.4 * v.engines.throttle * (v.engines.active / 33);
      this.audio.setEngineGain(throttleGain);

      // HF rolloff approximating thicker-air and distance attenuation. Linear
      // taper 20 kHz at 0 m down to 200 Hz at >1300 m.
      const lowpassHz = clamp(20000 - distance * 15, 200, 20000);
      this.audio.setEngineSource({
        x: pos.x, y: pos.y, z: pos.z,
        lowpassHz,
      });
    } else {
      // No active engines — kill the bed.
      if (this.engineLoop) {
        this.engineLoop.setGain(0);
        this.engineLoop.stop();
        this.engineLoop = null;
      }
    }
  }

  // ────────────────────────────── Ground rumble ───────────────────────────

  private updateGroundRumble(): void {
    const v = this.sim.vehicle;
    if (!this.rumbleFired) {
      if (this.sim.phase === 'LIFTOFF' || this.sim.phase === 'PITCHOVER') {
        // Listener-frame distance delay: pad is at origin, listener at camera.
        const distance = v.body.position.distanceTo(this.view.camera.position);
        const delaySec = Math.min(2.0, distance / 343);
        this.rumblePlayer = this.audio.play('ground-rumble', {
          bus: 'env',
          delay: delaySec,
          gain: 0.0, // ramp up below
          position: { x: v.body.position.x, y: 0, z: v.body.position.z },
          refDistance: 200,
          rolloffFactor: 1.0,
        });
        this.rumbleStartedAt = this.sim.tPlus + delaySec;
        this.rumblePlayer.setGain(1.0); // setTargetAtTime: a smooth ramp up
        this.rumbleFired = true;
      }
    }

    // Fade out above 5 km altitude — booster has left the immediate ground field.
    if (this.rumblePlayer && v.altitude() > 5000) {
      this.rumblePlayer.setGain(0);
    }
  }

  // ────────────────────────────── Phase callouts ──────────────────────────

  private updatePhaseCallouts(): void {
    const phase = this.sim.phase;
    const t = this.sim.tPlus;

    // 1. Countdown begin — 10s before launch (we start at T-10).
    if (!this.firedEvents.has('countdown-begin') && t >= -10 && t < -8 && phase === 'PRELAUNCH') {
      this.audio.play('cue-countdown-begin', { bus: 'comms' });
      this.firedEvents.add('countdown-begin');
    }
    // 2. Final countdown (T-3)
    if (!this.firedEvents.has('final-countdown') && t >= -3 && phase === 'PRELAUNCH') {
      this.audio.play('cue-final-countdown', { bus: 'comms' });
      this.firedEvents.add('final-countdown');
    }
    // 3. Liftoff
    if (!this.firedEvents.has('liftoff') && phase === 'LIFTOFF') {
      this.audio.play('cue-liftoff', { bus: 'comms' });
      // Crowd cheer pairs nicely with liftoff
      this.audio.play('cheer-launch', { bus: 'crowd', delay: 0.3, gain: 0.7 });
      this.firedEvents.add('liftoff');
    }
    // 4. MaxQ
    if (!this.firedEvents.has('maxq') && phase === 'MAXQ') {
      this.audio.play('cue-maxq', { bus: 'comms' });
      this.firedEvents.add('maxq');
    }
    // 5. MECO
    if (!this.firedEvents.has('meco') && phase === 'MECO') {
      this.audio.play('cue-meco', { bus: 'comms' });
      this.firedEvents.add('meco');
    }
    // 6. Stage sep
    if (!this.firedEvents.has('stage-sep') && phase === 'STAGE_SEP') {
      this.audio.play('cue-stage-sep', { bus: 'comms' });
      this.firedEvents.add('stage-sep');
    }
    // 7. Boostback
    if (!this.firedEvents.has('boostback') && phase === 'BOOSTBACK') {
      this.audio.play('cue-boostback', { bus: 'comms' });
      this.firedEvents.add('boostback');
    }
    // 8a. Catch (engineering loop) — at landing burn
    if (!this.firedEvents.has('catch-eng') && phase === 'LANDING_BURN') {
      this.audio.play('cue-catch-eng', { bus: 'comms' });
      this.firedEvents.add('catch-eng');
    }
    // 8b. Catch (host loop) — at catch approach
    if (!this.firedEvents.has('catch-host') && phase === 'CATCH_APPROACH') {
      this.audio.play('cue-catch-host', { bus: 'comms' });
      this.firedEvents.add('catch-host');
    }
  }

  // ────────────────────────────── Sonic boom ──────────────────────────────

  /**
   * Detect Mach 1 ascending crossing and play a delayed sonic-boom one-shot.
   * Mach number computed with a coarse temperature-independent speed of sound
   * (343 m/s) — atmosphere temperature lapse would lower this at altitude but
   * the sim's coarse atmosphere model doesn't track temperature, and the
   * audible result is the same.
   */
  private updateSonicBoom(): void {
    const v = this.sim.vehicle;
    const speed = v.body.velocity.length();
    const c = 343;
    const mach = speed / c;
    const vy = v.body.velocity.y;

    if (this.prevMach < 1 && mach >= 1 && vy > 0 && this.prevVy >= 0) {
      // Listener-frame delay: distance from rocket to camera / c
      const distance = v.body.position.distanceTo(this.view.camera.position);
      const delaySec = Math.min(5.0, distance / c);
      this.audio.play('sonic-boom', {
        bus: 'env',
        delay: delaySec,
        position: { x: v.body.position.x, y: v.body.position.y, z: v.body.position.z },
        refDistance: 100,
        rolloffFactor: 1.2,
      });
    }
    this.prevMach = mach;
    this.prevVy = vy;
  }

  // ────────────────────────────── Catch confirm ───────────────────────────

  private updateCatchConfirm(): void {
    if (!this.caughtFired && this.sim.phase === 'CAUGHT') {
      // Two metal clangs offset by ~80ms — mimic a real twin-impact
      this.audio.play('catch-clang-a', { bus: 'env', gain: 1.0 });
      this.audio.play('catch-clang-b', { bus: 'env', delay: 0.08, gain: 0.85 });
      // Crowd roar a beat later
      this.audio.play('cheer-launch', { bus: 'crowd', delay: 0.4, gain: 0.9 });
      this.audio.play('gasp-awe',     { bus: 'crowd', delay: 0.0, gain: 0.5 });
      this.caughtFired = true;
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
