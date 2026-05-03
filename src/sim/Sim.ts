import { Vector3 } from 'three';
import { Vehicle } from './Vehicle';
import { Ship } from './Ship';
import { World } from './World';
import { Mechazilla } from './Mechazilla';
import { Guidance } from '../control/Guidance';
import { AttitudePID } from '../control/AttitudePID';
import { Failures } from './Failures';

/**
 * Top-level simulation. Owns vehicle(s) + world.
 *
 * Render-rate step() accumulates fixed-timestep substeps so physics stays stable.
 * Pre-staging the booster carries booster+ship combined mass. Hot-stage event
 * spawns a Ship rigid body at the booster's nose pose with matched velocity, then
 * both bodies integrate independently.
 */
export class Sim {
  readonly world = new World();
  readonly vehicle = new Vehicle();
  ship: Ship | null = null;
  readonly mechazilla: Mechazilla;
  readonly guidance = new Guidance();
  readonly pid = new AttitudePID();
  readonly failures = new Failures();

  /** Phase identifier, set by guidance. */
  phase: string = 'PRELAUNCH';

  /** Wall-clock seconds since launch (T+). Negative before liftoff. */
  tPlus = -10;

  /** User-controlled time multiplier. */
  timeScale = 1;

  /** Director-camera multiplier. Composes with timeScale (Sim.dt = dtRender·timeScale·directorScale). */
  directorScale = 1;

  /** Manual override flag (player flying). */
  manual = false;

  /**
   * Set true by `Countdown.ts` while a hold-to-launch countdown is active.
   * `Input.ts` checks this flag and ignores its own Space handler when true,
   * so the countdown UI owns the Space gesture without double-firing launch().
   */
  launchArmed = false;

  /**
   * Tactical-input biases. Applied on top of guidance command in applyGuidance.
   * Player presses Shift+↑/↓ to nudge throttle and -/= for engine count, while
   * the autopilot still flies. Backspace clears.
   */
  throttleBias = 0;
  enginesBias = 0;

  /** Fixed physics timestep. */
  static readonly DT = 1 / 240;

  private accumulator = 0;
  private launched = false;

  constructor() {
    this.mechazilla = new Mechazilla({
      baseX: this.world.towerX,
      baseZ: this.world.towerZ,
      carriageHeight: 95,
      opening: 1.0,
    });
  }

  step(dtRender: number) {
    const dt = dtRender * this.timeScale * this.directorScale;
    this.accumulator += dt;
    // Safety cap: spiral-of-death guard. Bumped to allow ~1s of sim per render
    // frame (240 substeps) so high-timescale fast-forward survives slow frames
    // — which happens under parallel headless test load and was flaking the
    // staging spec.
    let safety = 240;
    while (this.accumulator >= Sim.DT && safety-- > 0) {
      this.fixedStep(Sim.DT);
      this.accumulator -= Sim.DT;
    }
  }

  private fixedStep(dt: number) {
    // Only advance T+ once the user has fired the launch. Before that, the
    // mission clock stays frozen at -10 — otherwise the MissionTape ribbon
    // scrolls past LIFTOFF visually even though the booster never lit, which
    // makes the user's launch action feel non-load-bearing.
    if (this.launched) this.tPlus += dt;

    // Guidance computes setpoints (target nose direction + throttle + engine count).
    this.guidance.step(this);
    if (!this.manual) this.applyGuidance(dt);

    this.driveMechazilla(dt);
    this.vehicle.step(dt, this);
    if (this.ship) this.ship.step(dt, this);

    // Auto-deorbit fallback: 10 s after CAUGHT, if user hasn't pressed D yet,
    // fire the deorbit burn so the ship's third-act lands without input.
    if (this.caughtAt !== null && this.ship && this.ship.phase === 'ORBIT_COAST'
        && this.tPlus - this.caughtAt > 10) {
      this.ship.triggerDeorbit();
      this.caughtAt = null;
    }

    if (this.vehicle.latched) {
      // Hold the booster pinned to the catch point — body origin matches catch volume center.
      const cp = this.mechazilla.catchPoint(_TMP_V);
      this.vehicle.body.position.copy(cp);
      this.vehicle.body.orientation.identity();
    } else {
      this.checkCatch();
      this.checkCrash();
    }
  }

  /**
   * Tower automation:
   *   - Pre-launch / ascent: arms open, carriage at default catch height.
   *   - During landing approach: track booster vertically, stay open.
   *   - On capture: close arms.
   */
  private driveMechazilla(dt: number) {
    const m = this.mechazilla;
    const v = this.vehicle;

    if (this.phase === 'CAUGHT') {
      // Snap shut around the catch pins after capture. Slow first half-second
      // (the booster's still settling into the arms), then accelerate to a
      // tight grip. Rate of 0.7 means full close in ~1.4s.
      m.driveOpening(0.0, 0.7, dt);
      return;
    }

    if (this.phase === 'LANDING_BURN' || this.phase === 'CATCH_APPROACH') {
      // Carriage at nominal catch height (95 m). Arms FULL OPEN so the booster
      // can slot between them — real Mechazilla holds the chopsticks wide
      // until the catch pins are above the arm rails. Was 0.25 (half-closed),
      // which is wrong: the booster would clip the arms before they ever
      // reached the catch position.
      m.driveHeight(95, 4, dt);
      m.driveOpening(1.0, 0.6, dt);
      return;
    }

    // Pre-launch / ascent: arms open and out of the way
    m.driveOpening(1.0, 0.3, dt);
    m.driveHeight(95, 3, dt);
  }

  /**
   * Catch detection. Catches if and only if the booster is in the right place at the
   * right velocity at the right attitude when the catch pins reach arm height.
   * Otherwise the booster keeps falling and we'll detect a crash separately.
   */
  private checkCatch() {
    const v = this.vehicle;
    if (v.crashed || v.latched || !v.staged) return;
    if (this.phase !== 'LANDING_BURN' && this.phase !== 'CATCH_APPROACH') return;

    const cp = this.mechazilla.catchPoint(_TMP_V);
    const pinOffset = _TMP_V2.set(0, Vehicle.BOOSTER_HEIGHT / 2 - 4, 0).applyQuaternion(v.body.orientation);
    const pinWorld = _TMP_V3.copy(v.body.position).add(pinOffset);

    const dx = pinWorld.x - cp.x;
    const dy = pinWorld.y - cp.y;
    const dz = pinWorld.z - cp.z;
    const lateral = Math.hypot(dx, dz);

    const vy = v.body.velocity.y;
    const vxz = Math.hypot(v.body.velocity.x, v.body.velocity.z);
    const upRight = v.body.forward(_TMP_V4).y;

    // capture window: pins very near arm height, slow descent, mostly vertical, on-target laterally
    const inWindow =
      Math.abs(dy) < 2 &&
      lateral < 5 &&
      vxz < 6 &&
      vy < 0 && vy > -8 &&
      upRight > 0.95;

    if (inWindow) {
      v.latched = true;
      v.engines.throttle = 0;
      v.engines.setActive(0);
      // Zero velocity immediately on catch — Vehicle.step normally zeros it
      // when latched, but checkCatch runs AFTER vehicle.step in the same
      // frame, so without this the booster carries its pre-catch velocity to
      // the next frame's read.
      v.body.velocity.set(0, 0, 0);
      v.body.angularVelocity.set(0, 0, 0);
      this.phase = 'CAUGHT';

      // Auto-trigger ship deorbit ~10 s after the booster is caught. The user
      // can press 'D' earlier for an immediate burn. Auto-fallback ensures
      // the third act always runs even without input.
      this.caughtAt = this.tPlus;
    }
  }

  /** Sim-time when CAUGHT fired. Used to auto-trigger ship deorbit on a delay. */
  caughtAt: number | null = null;

  /**
   * Crash detection — anything that means the mission failed in a non-recoverable way.
   *   - High-speed surface impact
   *   - Booster missed the catch and dropped past arm level
   *   - Hit the tower
   */
  private checkCrash() {
    const v = this.vehicle;
    if (v.crashed || v.latched) return;
    if (this.phase === 'CRASHED') { v.crashed = true; return; }

    const baseY = v.body.position.y - Vehicle.BOOSTER_HEIGHT / 2;
    const speed = v.body.velocity.length();

    // Hard surface impact at speed (anything above 12 m/s)
    if (baseY <= 1 && speed > 12) {
      v.crashed = true;
      v.engines.setActive(0);
      v.engines.throttle = 0;
      this.phase = 'CRASHED';
      return;
    }

    // Sailed past tower carriage too far below capture point — only flag once we're
    // at low altitude (< 100m baseY) so we don't trigger during normal descent.
    if (v.staged && this.phase === 'LANDING_BURN' && baseY < 80) {
      const cp = this.mechazilla.catchPoint(_TMP_V);
      if (v.body.position.y < cp.y - 30) {
        this.phase = 'CRASHED';
        v.crashed = true;
      }
    }

    // Hit the tower core (XZ box around (towerX, towerZ), half-width = TOWER_WIDTH/2 + 1)
    const tx = v.body.position.x - this.world.towerX;
    const tz = v.body.position.z - this.world.towerZ;
    if (Math.abs(tx) < (Mechazilla.TOWER_WIDTH / 2 + Vehicle.RADIUS) &&
        Math.abs(tz) < (Mechazilla.TOWER_WIDTH / 2 + Vehicle.RADIUS) &&
        v.body.position.y < Mechazilla.TOWER_HEIGHT && v.staged) {
      this.phase = 'CRASHED';
      v.crashed = true;
    }
  }

  /**
   * Dispatcher: take guidance + PID demand and allocate it across the booster's
   * actuators (gimbal / RCS / grid fins). Engines-on phases use gimbal as primary
   * and RCS as fine-tuning. Engines-off coast/sep phases let RCS own attitude.
   * Grid fins always engaged in atmosphere — produce torque only when there's
   * dynamic pressure, which the actuator itself gates on.
   */
  private applyGuidance(_dt: number) {
    const cmd = this.guidance.cmd;
    const v = this.vehicle;

    if (cmd.ignite && !v.ignited) v.ignite();
    // Failures.engineOut reduces effective engine count (e.g., manifold burst
    // takes a Raptor out for the rest of the mission).
    const engines = Math.max(0, Math.min(33,
      Math.round(cmd.engines + this.enginesBias - this.failures.engineOut)));
    v.engines.setActive(engines);
    const rawThrottle = cmd.throttle + this.throttleBias;
    const throttle = engines > 0 ? Math.max(0.4, Math.min(1, rawThrottle)) : 0;
    v.engines.throttle = cmd.throttle === 0 ? 0 : throttle;

    // Attitude command from PID — body-frame torque demand.
    const att = this.pid.compute(v.body, cmd.targetForward);
    const enginesActive = engines > 0 && v.engines.throttle > 0 && v.fuelBooster > 0;

    if (enginesActive) {
      // Gimbal owns pitch/yaw. RCS does roll damping only.
      const gPitch = this.failures.gimbalStuck ? this.failures.lastGimbalPitch : att.gimbalPitch;
      const gYaw = this.failures.gimbalStuck ? this.failures.lastGimbalYaw : att.gimbalYaw;
      v.engines.gimbalPitch = gPitch;
      v.engines.gimbalYaw = gYaw;
      this.failures.lastGimbalPitch = gPitch;
      this.failures.lastGimbalYaw = gYaw;
      v.rcs.pitchDemand = 0;
      v.rcs.yawDemand = 0;
      v.rcs.rollDemand = clamp(att.torqueBody.y / 200_000, -1, 1);
    } else {
      // Coast: gimbal is irrelevant. RCS owns attitude.
      v.engines.gimbalPitch = 0;
      v.engines.gimbalYaw = 0;
      v.rcs.pitchDemand = clamp(att.torqueBody.x * 3.5, -1, 1);
      v.rcs.yawDemand = clamp(att.torqueBody.z * 3.5, -1, 1);
      v.rcs.rollDemand = clamp(att.torqueBody.y / 200_000, -1, 1);
    }

    // Grid fins assist in atmosphere — failures.gridFinStuck overrides PID
    // demand with a frozen deflection (asymmetric drag during entry).
    const finLimit = 20 * Math.PI / 180;
    v.gridFins.pitchDeflection = this.failures.gridFinStuckPitch !== 0
      ? this.failures.gridFinStuckPitch
      : clamp(att.torqueBody.x * 0.5, -finLimit, finLimit);
    v.gridFins.yawDeflection = this.failures.gridFinStuckYaw !== 0
      ? this.failures.gridFinStuckYaw
      : clamp(att.torqueBody.z * 0.5, -finLimit, finLimit);

    // RCS gas leak from failures (drains tank even when not commanded).
    if (this.failures.rcsLeakRate > 0) {
      v.rcs.gasMass = Math.max(0, v.rcs.gasMass - this.failures.rcsLeakRate * _dt);
    }
  }

  launch() {
    if (this.launched) return;
    this.launched = true;
    this.tPlus = 0;
    this.phase = 'LIFTOFF';
    // guidance will handle ignition
  }

  reset() {
    this.launched = false;
    this.tPlus = -10;
    this.phase = 'PRELAUNCH';
    this.vehicle.reset();
    this.ship = null;
    this.caughtAt = null;
    this.throttleBias = 0;
    this.enginesBias = 0;
    // failures persist across reset on purpose — user can lock in a scenario
    // and replay it. To clear, call sim.failures.reset() explicitly.
  }

  /**
   * Hot-stage separation event.
   *  - Compute the world-frame pose of the ship attached to the booster's top.
   *  - Spawn a Ship rigid body with matched velocity + small relative kick.
   *  - Mark booster as staged → Vehicle will recompute its mass + inertia without ship.
   *  - Throttle booster down (most engines off — only outer 3 stay on for boost-back later).
   *  - Ignite ship engines.
   */
  stage() {
    if (this.vehicle.staged) return;
    const v = this.vehicle;

    // Body origin = booster CoM. Ship CoM in pre-sep body frame is above booster top
    // by half the ship height (plus a small ring/gap).
    const RING_GAP = 1.5;
    const shipBodyOffsetY = Vehicle.BOOSTER_HEIGHT / 2 + Ship.HEIGHT / 2 + RING_GAP;
    const shipBodyOffset = new Vector3(0, shipBodyOffsetY, 0);
    const shipWorldPos = shipBodyOffset.clone().applyQuaternion(v.body.orientation).add(v.body.position);

    const ship = new Ship();
    ship.body.position.copy(shipWorldPos);
    ship.body.orientation.copy(v.body.orientation);
    // Linear velocity matches booster CoM + ω × r contribution
    const omegaCrossR = new Vector3().crossVectors(v.body.angularVelocity, shipBodyOffset.clone().applyQuaternion(v.body.orientation));
    ship.body.velocity.copy(v.body.velocity).add(omegaCrossR);
    ship.body.angularVelocity.copy(v.body.angularVelocity);

    // Hot-stage kick: ship ignites and pushes off. Give it a +Y impulse (along its current axis).
    const kick = new Vector3(0, 8, 0).applyQuaternion(ship.body.orientation); // m/s
    ship.body.velocity.add(kick);
    // And a counter-impulse on booster (vents through hot-stage ring slow it down a touch)
    const counterKick = new Vector3(0, -2, 0).applyQuaternion(v.body.orientation);
    v.body.velocity.add(counterKick);

    ship.ignite();
    this.ship = ship;

    v.staged = true;
    // Booster steps down to a few engines for the burn budget
    v.engines.setActive(13);
    v.engines.throttle = 0.8;
    v.recomputeMassProps();
    ship.recomputeMassProps();
    this.phase = 'STAGE_SEP';
  }
}

const _TMP_V = new Vector3();
const _TMP_V2 = new Vector3();
const _TMP_V3 = new Vector3();
const _TMP_V4 = new Vector3();

function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
