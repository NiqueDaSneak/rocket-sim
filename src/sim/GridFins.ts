import { Vector3 } from 'three';
import type { RigidBody } from './RigidBody';

/**
 * Aerodynamic grid fins at the booster's interstage. Pitch + yaw deflection
 * produces body-frame torque proportional to dynamic pressure (q = ½ρv²) and
 * the fin's lever arm above the CoM. Real Starship superheavy has 4 grid fins;
 * we lump them as a pair-of-pairs (2 control pitch, 2 control yaw).
 *
 * No roll authority — grid fins on opposite sides + roll-coupled deflection is
 * possible in principle but the booster doesn't fly that way; roll stays under
 * RCS control.
 *
 * Effective only in the lower atmosphere (~30 km and below). Above that the
 * dynamic-pressure term collapses and the fins do nothing useful.
 */
export class GridFins {
  /** Combined fin reference area (m²) — 4 fins × ~2.5 m² each. */
  static readonly REF_AREA = 10.0;
  /** Lever arm above CoM (m). */
  static readonly LEVER_ARM = 30.0;
  /** Lift coefficient. Grid fins are aerodynamically efficient (~1.4 effective). */
  static readonly LIFT_COEFF = 1.4;
  /** Max deflection (radians, ±20°). */
  static readonly DEFLECTION_LIMIT = 20 * Math.PI / 180;

  /** Fin deflection demands (rad). +pitch torques body around +X. */
  pitchDeflection = 0;
  yawDeflection = 0;

  reset() {
    this.pitchDeflection = 0;
    this.yawDeflection = 0;
  }

  /** Apply aero torque from current deflections. */
  apply(body: RigidBody, rho: number) {
    if (rho <= 0.0005) return;
    const speed = body.velocity.length();
    if (speed < 30) return;

    const q = 0.5 * rho * speed * speed;
    const tPitch = q * GridFins.LIFT_COEFF * GridFins.REF_AREA *
                   Math.sin(this.pitchDeflection) * GridFins.LEVER_ARM;
    const tYaw = q * GridFins.LIFT_COEFF * GridFins.REF_AREA *
                 Math.sin(this.yawDeflection) * GridFins.LEVER_ARM;

    _TMP.set(tPitch, 0, tYaw).applyQuaternion(body.orientation);
    body.applyTorque(_TMP);
  }
}

const _TMP = new Vector3();
