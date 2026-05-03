import { Vector3 } from 'three';
import type { RigidBody } from './RigidBody';

/**
 * Cold-gas RCS at the booster nose. Torque-only model — each demand axis maps
 * directly to a body-frame torque, scaled by the cluster's authority. Real
 * Superheavy uses N₂ thrusters at the interstage; the lever arm + multi-pair
 * geometry is absorbed into the per-axis MAX_TORQUE constants.
 *
 * Authority is small compared to engine gimbal (~1 MN·m vs ~180 MN·m), but
 * it's the only attitude actuator available during engine-off coast — which is
 * exactly when the booster needs to flip retrograde.
 *
 * Cold-gas budget: bounded mass tank. Demanding all axes simultaneously drains
 * faster, so the player / autopilot has to be economical.
 */
export class RCS {
  /** Max body-frame torque per axis (N·m). Pitch/yaw are large, roll is smaller. */
  static readonly MAX_PITCH_TORQUE = 2_400_000;
  static readonly MAX_YAW_TORQUE = 2_400_000;
  static readonly MAX_ROLL_TORQUE = 250_000;

  /** Cold-gas tank size (kg). Enough for ~4 minutes of attitude work. */
  static readonly TANK_CAPACITY_KG = 1500;
  /** Mass burn per unit demand × dt (kg per |torque-frac|·second across all axes). */
  static readonly BURN_RATE_KG_PER_S = 4.0;

  /** Demand in [-1, 1] per axis. Set by Sim.applyGuidance dispatcher. */
  pitchDemand = 0;  // body X torque
  yawDemand = 0;    // body Z torque
  rollDemand = 0;   // body Y torque

  enabled = true;
  gasMass = RCS.TANK_CAPACITY_KG;

  reset() {
    this.gasMass = RCS.TANK_CAPACITY_KG;
    this.pitchDemand = 0;
    this.yawDemand = 0;
    this.rollDemand = 0;
    this.enabled = true;
  }

  /** Apply demanded torque to the body and burn cold gas. */
  apply(body: RigidBody, dt: number) {
    if (!this.enabled || this.gasMass <= 0) return;

    const px = clamp(this.pitchDemand, -1, 1);
    const py = clamp(this.rollDemand, -1, 1);
    const pz = clamp(this.yawDemand, -1, 1);
    const usage = Math.abs(px) + Math.abs(py) + Math.abs(pz);
    if (usage < 0.001) return;

    const tx = px * RCS.MAX_PITCH_TORQUE;
    const ty = py * RCS.MAX_ROLL_TORQUE;
    const tz = pz * RCS.MAX_YAW_TORQUE;

    // Body-frame torque → world frame
    _TMP.set(tx, ty, tz).applyQuaternion(body.orientation);
    body.applyTorque(_TMP);

    // Consume cold gas in proportion to demand
    const burn = usage * RCS.BURN_RATE_KG_PER_S * dt;
    this.gasMass = Math.max(0, this.gasMass - burn);
  }
}

const _TMP = new Vector3();
function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
