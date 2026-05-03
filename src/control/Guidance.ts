import { Vector3 } from 'three';
import type { Sim } from '../sim/Sim';
import { Vehicle } from '../sim/Vehicle';

/**
 * Phase state machine + guidance law.
 *
 * Each phase produces:
 *   - targetForward: where the nose should point (world frame, unit vector)
 *   - targetThrottle: 0..1
 *   - desiredEngines: how many engines on (0 = idle, 33 = full booster)
 *
 * Phase transitions are altitude / fuel / velocity / time based.
 *
 * Two flight profiles:
 *   - Booster:   liftoff → pitchover → maxQ → meco → stage → boostback → coast → entry → landing → catch
 *   - Ship: independently flies post-sep but for now just runs straight-up burn (Phase 4 won't
 *           build a full ship orbital insertion — that's not the focus).
 */
export type Phase =
  | 'PRELAUNCH' | 'LIFTOFF' | 'PITCHOVER' | 'MAXQ' | 'MECO'
  | 'STAGE_SEP' | 'BOOSTBACK' | 'COAST' | 'ENTRY_BURN'
  | 'LANDING_BURN' | 'CATCH_APPROACH' | 'CAUGHT' | 'CRASHED';

export interface GuidanceCommand {
  phase: Phase;
  targetForward: Vector3;
  throttle: number;
  engines: number;
  // Whether the guidance wants the engines lit (overrides ignite logic for re-light)
  ignite: boolean;
}

export class Guidance {
  /** Last computed command (HUD reads this). */
  cmd: GuidanceCommand = {
    phase: 'PRELAUNCH',
    targetForward: new Vector3(0, 1, 0),
    throttle: 0,
    engines: 0,
    ignite: false,
  };

  /** Pitch program parameter — fraction tilted toward downrange. */
  private pitchProg = 0;

  /** Sim-time when the current phase was entered. Updated every transition. */
  private phaseEntryT = 0;
  private prevPhase: Phase = 'PRELAUNCH';

  /** Downrange direction — +X by convention (rocket goes +X first). */
  static readonly DOWNRANGE = new Vector3(1, 0, 0);

  step(sim: Sim) {
    const v = sim.vehicle;
    const phase = sim.phase as Phase;
    const baseAlt = v.altitude();

    // Track phase entry time so per-phase timers work regardless of which code
    // path triggered the transition (autopilot, sim.stage(), or user input).
    if (phase !== this.prevPhase) {
      this.phaseEntryT = sim.tPlus;
      this.prevPhase = phase;
    }

    switch (phase) {
      case 'PRELAUNCH':
        this.cmd.phase = 'PRELAUNCH';
        this.cmd.targetForward.set(0, 1, 0);
        this.cmd.throttle = 0;
        this.cmd.engines = 0;
        this.cmd.ignite = false;
        break;

      case 'LIFTOFF': {
        this.cmd.phase = 'LIFTOFF';
        this.cmd.targetForward.set(0, 1, 0);
        this.cmd.throttle = 1.0;
        this.cmd.engines = 33;
        this.cmd.ignite = true;
        if (baseAlt > 250) sim.phase = 'PITCHOVER';
        break;
      }

      case 'PITCHOVER': {
        // Open-loop pitch program: tilt linearly with altitude in [250, 8000] m.
        const t = clamp((baseAlt - 250) / (8000 - 250), 0, 1);
        const targetTilt = lerp(0.02, 0.55, t); // radians from vertical, ~31°
        this.pitchProg = Math.max(this.pitchProg, targetTilt);
        const alpha = this.pitchProg;
        // tilt toward +X direction: forward = (sin α, cos α, 0)
        this.cmd.targetForward.set(Math.sin(alpha), Math.cos(alpha), 0);
        this.cmd.throttle = 1.0;
        this.cmd.engines = 33;
        this.cmd.ignite = true;
        this.cmd.phase = 'PITCHOVER';
        // Begin throttle-down through MaxQ regime
        const speed = v.speed();
        if (speed > 350) sim.phase = 'MAXQ';
        break;
      }

      case 'MAXQ': {
        // Track velocity vector to minimize angle of attack ("gravity turn").
        const vel = v.body.velocity;
        if (vel.length() > 5) this.cmd.targetForward.copy(vel).normalize();
        this.cmd.throttle = 0.7;
        this.cmd.engines = 33;
        this.cmd.ignite = true;
        this.cmd.phase = 'MAXQ';
        if (baseAlt > 18_000) sim.phase = 'MECO';
        break;
      }

      case 'MECO': {
        // Throttle up briefly while we wait for MECO altitude / fuel
        const vel = v.body.velocity;
        if (vel.length() > 5) this.cmd.targetForward.copy(vel).normalize();
        this.cmd.throttle = 1.0;
        this.cmd.engines = 33;
        this.cmd.ignite = true;
        this.cmd.phase = 'MECO';
        // Stage when high enough or fuel low enough
        if (baseAlt > 65_000 || v.fuelBooster < 1_500_000) {
          // shut down all but a few engines to symbolize MECO
          sim.stage();
        }
        break;
      }

      case 'STAGE_SEP': {
        // 4-second pure-coast separation phase. Engines OFF, RCS dampens any
        // residual tumble from the staging kick + transfers angular velocity
        // toward zero. Target = retrograde so RCS at least starts the turn.
        // Real flip happens in BOOSTBACK with engines on (gimbal authority is
        // ~200× RCS, so the engines do the heavy lifting on the 180° flip).
        const vel = v.body.velocity;
        if (vel.length() > 5) {
          this.cmd.targetForward.copy(vel).multiplyScalar(-1).normalize();
        }
        this.cmd.throttle = 0.0;
        this.cmd.engines = 0;
        this.cmd.ignite = false;
        this.cmd.phase = 'STAGE_SEP';

        if (sim.tPlus - this.phaseEntryT > 4) {
          sim.phase = 'BOOSTBACK';
        }
        break;
      }

      case 'BOOSTBACK': {
        // Closed-loop return guidance.
        //   1) Estimate time-to-ground (apogee then fall): rough kinematic.
        //   2) Required horizontal velocity to cover (tower - position) in that time.
        //   3) Δv = target_horiz_vel - current_horiz_vel. Aim thrust along Δv.
        //   4) Exit when |Δv| is small (we've achieved the return trajectory).
        const tower = TOWER_VEC.set(sim.world.towerX, 0, sim.world.towerZ);
        const toTower = TMP_A.subVectors(tower, v.body.position);
        toTower.y = 0;
        const horizDist = toTower.length();

        const vy = v.body.velocity.y;
        const g = sim.world.g;
        // Time from now to ground (assumes free-fall from current state, ignoring drag/landing burn).
        // Useful as a planning horizon, not literal touchdown time.
        const tGround = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * Math.max(1, baseAlt)))) / g;

        // Aim to arrive over the tower at landing-burn time. Fraction picked so
        // the residual velocity gets us home without over-shooting and forcing
        // the LANDING_BURN to do impossible lateral work. 0.85 means use most
        // of free-fall time as the coast budget — gives a gentler return vx.
        const window = Math.max(60, tGround * 0.85);
        const needed = horizDist / window;
        const target = TMP_B.copy(toTower).normalize().multiplyScalar(needed);

        const horizVel = TMP_C.copy(v.body.velocity); horizVel.y = 0;
        const dv = TMP_D.copy(target).sub(horizVel);

        // We want thrust along dv. Body +Y aligns with thrust, so target nose ∝ dv.
        // If dv is short, default to vertical-up (skip burn).
        if (dv.length() > 1) {
          this.cmd.targetForward.copy(dv).normalize();
          this.cmd.throttle = 1.0;
          this.cmd.engines = 13;
          this.cmd.ignite = true;
        } else {
          this.cmd.targetForward.set(0, 1, 0);
          this.cmd.throttle = 0;
          this.cmd.engines = 0;
          this.cmd.ignite = false;
        }
        this.cmd.phase = 'BOOSTBACK';

        // Exit only after enough burn time AND velocity targeting is reached.
        // The early-exit at dv<25 alone was firing at ~10s of burn, before the
        // booster had reversed enough horizontal velocity to make it home.
        const elapsed = sim.tPlus - this.phaseEntryT;
        const horizVelMag = horizVel.length();
        const dirAligned = horizVel.dot(target) > 0; // pointing back home
        const sufficient = dv.length() < 25 && dirAligned && horizVelMag > 50;
        if (sufficient && elapsed > 20) {
          sim.phase = 'COAST';
        }
        // Or out of headroom — skip the boost-back, go straight to entry burn
        if (baseAlt < 5000 && vy < -50) sim.phase = 'ENTRY_BURN';
        break;
      }

      case 'COAST': {
        // Engines OFF. RCS holds retrograde for stable atmospheric reentry
        // posture (engines first into the airstream, like a real Falcon 9).
        const vel = v.body.velocity;
        if (vel.length() > 5) this.cmd.targetForward.copy(vel).multiplyScalar(-1).normalize();
        this.cmd.throttle = 0;
        this.cmd.engines = 0;
        this.cmd.ignite = false;
        this.cmd.phase = 'COAST';
        if (baseAlt < 12_000 && v.body.velocity.y < -100) sim.phase = 'ENTRY_BURN';
        break;
      }

      case 'ENTRY_BURN': {
        // Acceleration-vector guidance with explicit vy and lateral targets.
        // Vertical: track a target vy that ramps from -100 (approach) to -60 (handoff) as we descend.
        // Lateral: PD on position toward catch.
        const catchX = sim.world.towerX + 22;
        const catchZ = sim.world.towerZ;
        const errX = catchX - v.body.position.x;
        const errZ = catchZ - v.body.position.z;
        const vx = v.body.velocity.x;
        const vz = v.body.velocity.z;
        const vy = v.body.velocity.y;

        // Target descent rate during entry: more aggressive than before so the
        // handoff to LANDING_BURN happens at a survivable speed (~-50 m/s
        // instead of -120). Floor of -30 keeps a usable approach near handoff.
        const vyTarget = -clamp(15 + 0.008 * baseAlt, 30, 120);
        const aV_track = 0.7 * (vyTarget - vy);
        const aV = Math.max(2, sim.world.g + aV_track);

        const aHX_raw = 0.025 * errX - 2.0 * vx;
        const aHZ_raw = 0.025 * errZ - 2.0 * vz;
        const tiltCap = 0.50 * aV;
        const aHX = clamp(aHX_raw, -tiltCap, tiltCap);
        const aHZ = clamp(aHZ_raw, -tiltCap, tiltCap);

        const aDes = TMP_A.set(aHX, aV, aHZ);
        this.cmd.targetForward.copy(aDes).normalize();

        const m = v.body.mass;
        const fNeed = m * aDes.length();
        const tPerEng = v.engines.thrustPerEngine(sim.world.density(Math.max(0, baseAlt)), sim.world.rho0);
        let eng = Math.ceil(fNeed / (tPerEng * 0.95));
        eng = clamp(eng, 3, 13);
        const fAvail = tPerEng * eng;
        const throttle = clamp(fNeed / fAvail, v.engines.minThrottle, 1.0);
        this.cmd.engines = eng;
        this.cmd.throttle = throttle;
        this.cmd.ignite = true;
        this.cmd.phase = 'ENTRY_BURN';

        const lateralErr = Math.hypot(errX, errZ);
        const lateralVel = Math.hypot(vx, vz);
        const ready = vy > -45 && lateralErr < 40 && lateralVel < 15;
        // Lowered noChoice altitude — give entry more headroom to brake before
        // handing off. Was 1200, now 700 — gets handoff vy down from -120 to ~-60.
        const noChoice = baseAlt < 700;
        if (ready || noChoice) sim.phase = 'LANDING_BURN';
        break;
      }

      case 'LANDING_BURN': {
        // Acceleration-vector guidance.
        //   - Vertical: track suicide trajectory toward target body-Y where catch pins reach carriage.
        //   - Horizontal: PD on position toward catch X/Z.
        // The pin offset accounts for the fact that the body CoM is ~31.5 m below the catch pins.
        // catchX is offset 22m east of tower center — keeps the booster fuselage
        // well clear of the lattice (tower half-width 5m + booster radius 4.5m
        // + safety margin) while still inside reach of the chopstick arms.
        const catchX = sim.world.towerX + 22;
        const catchZ = sim.world.towerZ;
        const PIN_Y_OFFSET = Vehicle.BOOSTER_HEIGHT / 2 - 4;     // pin position above body CoM
        const catchY = sim.mechazilla.carriageHeight - PIN_Y_OFFSET; // body-Y target so pin meets carriage

        const px = v.body.position.x, py = v.body.position.y, pz = v.body.position.z;
        const vx = v.body.velocity.x, vy = v.body.velocity.y, vz = v.body.velocity.z;

        // Horizontal PD on position. Critically-tuned (kD ≈ 2·sqrt(kP)) to
        // approach the catch volume without overshooting toward the tower.
        // Saturated tiltCap dominates the early phase; PD region takes over
        // for the final approach.
        const kP_h = 0.05;
        const kD_h = 0.5;
        const aHX = kP_h * (catchX - px) - kD_h * vx;
        const aHZ = kP_h * (catchZ - pz) - kD_h * vz;

        // Vertical control: track a "suicide trajectory" — the fastest descent profile that
        // can still arrest at the catch point. At distance |dy| from catch, the maximum descent
        // speed that can be fully arrested with our max upward thrust is:
        //     vy_suicide = -sqrt(vy_touchdown² + 2 · a_max · |dy|)
        // We follow 70% of that for margin, then PD-track it.
        const dy = catchY - py; // negative when above catch
        const dyAbs = Math.abs(dy);
        const vyTouchdown = 3; // m/s — small residual descent at catch
        // Approx max upward acceleration we can produce: 13 engines × thrust / mass − g
        const tPerEngEst = v.engines.thrustPerEngine(sim.world.density(Math.max(0, baseAlt)), sim.world.rho0);
        const aMax = Math.max(2, (tPerEngEst * 13) / v.body.mass - sim.world.g);
        const vySuicide = -Math.sqrt(vyTouchdown * vyTouchdown + 2 * aMax * dyAbs);
        // Use 20% of the max-descent envelope. Lower = slower descent =
        // booster reaches catch window with vy in [-8,-3] instead of plowing
        // through at -13 m/s. Trades fuel for catch precision.
        const vTarget = vySuicide * 0.20;
        const aV_track = 0.8 * (vTarget - vy);
        // If we want to fall FASTER than current, cut thrust and coast — never thrust downward.
        if (aV_track < -1) {
          this.cmd.targetForward.set(0, 1, 0);
          this.cmd.throttle = 0;
          this.cmd.engines = 0;
          this.cmd.ignite = false;
          this.cmd.phase = 'LANDING_BURN';
          if (Math.abs(dy) < 12 && Math.abs(vy) < 12 && Math.hypot(catchX - px, catchZ - pz) < 12) {
            sim.phase = 'CATCH_APPROACH';
          }
          if (baseAlt < 2 && Math.abs(vy) > 25) sim.phase = 'CRASHED';
          break;
        }
        const aV = Math.max(2, sim.world.g + aV_track);

        // Tilt limit: up to 70% of vertical (~35° tilt) so big lateral errors
        // can be corrected. Booster is light at this point and engines have
        // gimbal authority.
        const tiltCap = 0.70 * aV;
        const aHX_clamped = clamp(aHX, -tiltCap, tiltCap);
        const aHZ_clamped = clamp(aHZ, -tiltCap, tiltCap);

        const aDes = TMP_A.set(aHX_clamped, aV, aHZ_clamped);
        this.cmd.targetForward.copy(aDes).normalize();

        const m = v.body.mass;
        const fNeed = m * aDes.length();

        const tPerEng = v.engines.thrustPerEngine(sim.world.density(Math.max(0, baseAlt)), sim.world.rho0);
        let eng = Math.ceil(fNeed / (tPerEng * 0.95));
        eng = clamp(eng, 3, 13);
        const fAvail = tPerEng * eng;
        const throttle = clamp(fNeed / fAvail, v.engines.minThrottle, 1.0);

        this.cmd.engines = eng;
        this.cmd.throttle = throttle;
        this.cmd.ignite = true;
        this.cmd.phase = 'LANDING_BURN';

        // Hand-off to CATCH_APPROACH a bit earlier so the gentle approach controller
        // can hover the booster onto the catch pins. Was 12/12/12; bumped vy/dy
        // windows so the trigger fires while we still have margin to slow further.
        const lateralErr = Math.hypot(catchX - px, catchZ - pz);
        if (Math.abs(dy) < 20 && Math.abs(vy) < 14 && lateralErr < 18) sim.phase = 'CATCH_APPROACH';
        if (baseAlt < 2 && Math.abs(vy) > 25) sim.phase = 'CRASHED';
        break;
      }

      case 'CATCH_APPROACH': {
        // Hold over catch point and gently descend so the catch detector can trigger.
        const PIN_Y_OFFSET = Vehicle.BOOSTER_HEIGHT / 2 - 4;
        const catchX = sim.world.towerX + 22;
        const catchZ = sim.world.towerZ;
        const catchY_body = sim.mechazilla.carriageHeight - PIN_Y_OFFSET;

        const px = v.body.position.x, py = v.body.position.y, pz = v.body.position.z;
        const vx = v.body.velocity.x, vy = v.body.velocity.y, vz = v.body.velocity.z;

        // Target: descend at -1 m/s when far, hover at touchdown
        const dy = catchY_body - py;
        const targetVy = clamp(dy * 0.5, -3, 1.5);
        const aV_track = 0.8 * (targetVy - vy);
        const aV = Math.max(2, sim.world.g + aV_track);

        const aHX = clamp(0.10 * (catchX - px) - 1.5 * vx, -0.4 * aV, 0.4 * aV);
        const aHZ = clamp(0.10 * (catchZ - pz) - 1.5 * vz, -0.4 * aV, 0.4 * aV);
        const aDes = TMP_A.set(aHX, aV, aHZ);
        this.cmd.targetForward.copy(aDes).normalize();

        const m = v.body.mass;
        const fNeed = m * aDes.length();
        const tPerEng = v.engines.thrustPerEngine(sim.world.density(Math.max(0, baseAlt)), sim.world.rho0);
        let eng = Math.ceil(fNeed / (tPerEng * 0.95));
        eng = clamp(eng, 3, 13);
        const fAvail = tPerEng * eng;
        this.cmd.engines = eng;
        this.cmd.throttle = clamp(fNeed / fAvail, v.engines.minThrottle, 1.0);
        this.cmd.ignite = true;
        this.cmd.phase = 'CATCH_APPROACH';
        break;
      }

      case 'CAUGHT':
      case 'CRASHED':
        this.cmd.targetForward.set(0, 1, 0);
        this.cmd.throttle = 0;
        this.cmd.engines = 0;
        this.cmd.ignite = false;
        this.cmd.phase = phase;
        break;
    }
  }

  private lastPhaseT = 0;
}

function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }

const TOWER_VEC = new Vector3();
const TMP_A = new Vector3();
const TMP_B = new Vector3();
const TMP_C = new Vector3();
const TMP_D = new Vector3();

// Avoid TS warning for unused class field
void Vehicle;
