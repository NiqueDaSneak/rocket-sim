import { Vector3, Quaternion } from 'three';

/**
 * State for the launch + catch tower (a.k.a. Mechazilla).
 *
 * Coordinates:
 *   - Tower base sits at world (towerX, 0, towerZ).
 *   - Arm carriage slides along the tower at world Y = baseY + carriageHeight.
 *   - Arms are mounted on the carriage's rocket-facing edge and pivot around vertical (Y) axis.
 *   - opening = 0 → arms closed (pointing at each other across the catch volume).
 *   - opening = 1 → arms fully open (rotated 90° outward, ready to receive booster).
 *
 * Phase 3 is kinematic only. Phase 5 wires the closing motion to a capture trigger
 * and adds the constraint that locks the booster.
 */
export class Mechazilla {
  // Geometry constants
  static readonly TOWER_HEIGHT = 150;     // m
  static readonly TOWER_WIDTH = 10;       // square cross-section
  static readonly CARRIAGE_LENGTH = 14;
  static readonly ARM_LENGTH = 30;
  static readonly ARM_THICKNESS = 1.4;
  static readonly ARM_HINGE_OFFSET_X = 6;  // half-length of carriage (each arm hinge is at +/- this)

  // Position of tower base in world
  baseX: number;
  baseZ: number;

  /** Carriage height above tower base (m). 0 → arms at ground, TOWER_HEIGHT → at top. */
  carriageHeight: number;

  /** Arms opening 0..1 (0 closed, 1 open). */
  opening: number;

  /** Latched flag — true once the booster has been caught and bolted to the carriage. */
  latched = false;

  constructor(opts: { baseX: number; baseZ: number; carriageHeight?: number; opening?: number }) {
    this.baseX = opts.baseX;
    this.baseZ = opts.baseZ;
    this.carriageHeight = opts.carriageHeight ?? 95;
    this.opening = opts.opening ?? 1.0;
  }

  /**
   * World-frame position of the catch volume center.
   *
   * NOTE: this is a FIXED reach independent of arm angle. Real Mechazilla
   * catches the booster between fully-open arms (the booster slots in, then
   * the arms close around it). If we coupled this to arm angle, opening
   * the arms would move the catch target away from where the booster is
   * actually flying — and the booster would miss. So the catch point is the
   * "ideal latch position" for the booster's catch pins; the arms close
   * around that position after detection.
   */
  static readonly CATCH_REACH = 22;

  catchPoint(out = new Vector3()): Vector3 {
    return out.set(this.baseX + Mechazilla.CATCH_REACH, this.carriageHeight, this.baseZ);
  }

  /** Arm rotation angle in radians. Closed = 0, Open = π/2. */
  armAngleRad(): number {
    return this.opening * (Math.PI / 2);
  }

  /** Approximate world-frame center of left arm (-Z side). */
  leftArmEnd(out = new Vector3()): Vector3 {
    const a = this.armAngleRad();
    // Hinge at (+ARM_HINGE_OFFSET_X, 0, -CARRIAGE_LENGTH/2). Arm extends along (cos a, 0, sin a).
    // Closed (a=0): arm points +X (toward catch point)
    // Open (a=π/2): arm points +Z (parallel to tower face) ... we want -Z mirrored.
    // We'll model: left arm extends +X·cos(a) − Z·sin(a) so it "opens" sideways.
    const dx = Math.cos(a) * Mechazilla.ARM_LENGTH;
    const dz = -Math.sin(a) * Mechazilla.ARM_LENGTH;
    return out.set(this.baseX + Mechazilla.ARM_HINGE_OFFSET_X * 0 + dx,
                   this.carriageHeight,
                   this.baseZ - Mechazilla.CARRIAGE_LENGTH / 2 + dz);
  }

  rightArmEnd(out = new Vector3()): Vector3 {
    const a = this.armAngleRad();
    const dx = Math.cos(a) * Mechazilla.ARM_LENGTH;
    const dz = Math.sin(a) * Mechazilla.ARM_LENGTH;
    return out.set(this.baseX + dx,
                   this.carriageHeight,
                   this.baseZ + Mechazilla.CARRIAGE_LENGTH / 2 + dz);
  }

  /** Linearly approach a target opening at given rate (per second). */
  driveOpening(target: number, rate: number, dt: number) {
    const t = Math.max(0, Math.min(1, target));
    const delta = t - this.opening;
    const step = Math.sign(delta) * Math.min(Math.abs(delta), rate * dt);
    this.opening += step;
  }

  driveHeight(target: number, rate: number, dt: number) {
    const delta = target - this.carriageHeight;
    const step = Math.sign(delta) * Math.min(Math.abs(delta), rate * dt);
    this.carriageHeight += step;
    this.carriageHeight = Math.max(0, Math.min(Mechazilla.TOWER_HEIGHT, this.carriageHeight));
  }
}

// Re-export Quaternion to avoid pulling three at import sites that just want the type
export { Quaternion };
