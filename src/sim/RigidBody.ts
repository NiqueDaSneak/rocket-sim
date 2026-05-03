import { Vector3, Quaternion } from 'three';

/**
 * 6-DOF rigid body.
 *
 * Conventions:
 *   - World frame: right-handed, +Y up.
 *   - Body frame: +Y is the rocket's long axis (nose). Engines apply thrust along +Y.
 *   - Position is the center of mass in world frame.
 *   - Angular velocity is stored in WORLD frame (radians/sec).
 *   - Inertia tensor is diagonal in body frame (good for axisymmetric rockets).
 *
 * Integration: semi-implicit Euler. Stable at the 240Hz substep we run.
 * Used to use RK4 here but at this rate semi-implicit is indistinguishable and far simpler.
 */
export class RigidBody {
  position = new Vector3();
  velocity = new Vector3();
  orientation = new Quaternion();
  /** World-frame angular velocity (rad/s). */
  angularVelocity = new Vector3();

  mass = 1;
  /** Diagonal inertia tensor in body frame. For an axisymmetric rocket, X=Z (transverse), Y is roll. */
  inertiaBody = new Vector3(1, 1, 1);

  // accumulators, cleared at end of step()
  private accForce = new Vector3();
  private accTorque = new Vector3();

  // scratch
  private static _v = new Vector3();
  private static _v2 = new Vector3();
  private static _q = new Quaternion();

  /** Apply a world-frame force at the center of mass. */
  applyForce(f: Vector3) { this.accForce.add(f); }

  /** Apply a world-frame force at a world-frame point (offset from CoM). */
  applyForceAtWorld(f: Vector3, worldOffset: Vector3) {
    this.accForce.add(f);
    RigidBody._v.crossVectors(worldOffset, f);
    this.accTorque.add(RigidBody._v);
  }

  /** Apply a body-frame force at a body-frame offset point. */
  applyForceAtBody(fBody: Vector3, bodyOffset: Vector3) {
    RigidBody._v.copy(fBody).applyQuaternion(this.orientation);
    RigidBody._v2.copy(bodyOffset).applyQuaternion(this.orientation);
    this.applyForceAtWorld(RigidBody._v, RigidBody._v2);
  }

  applyTorque(tWorld: Vector3) { this.accTorque.add(tWorld); }

  /** Body-axis vector in world frame: rocket's nose direction. */
  forward(out = new Vector3()): Vector3 {
    return out.set(0, 1, 0).applyQuaternion(this.orientation);
  }

  step(dt: number) {
    // --- linear (semi-implicit) ---
    if (this.mass > 0) {
      RigidBody._v.copy(this.accForce).multiplyScalar(1 / this.mass);
      this.velocity.addScaledVector(RigidBody._v, dt);
    }
    this.position.addScaledVector(this.velocity, dt);

    // --- angular ---
    // Work in body frame (diagonal inertia → trivial inverse).
    const qInv = RigidBody._q.copy(this.orientation).invert();
    const omegaB = RigidBody._v.copy(this.angularVelocity).applyQuaternion(qInv);
    const torqueB = RigidBody._v2.copy(this.accTorque).applyQuaternion(qInv);

    // Euler's equations: I·α = τ - ω × (I·ω)
    const Ix = this.inertiaBody.x, Iy = this.inertiaBody.y, Iz = this.inertiaBody.z;
    const Iwx = Ix * omegaB.x, Iwy = Iy * omegaB.y, Iwz = Iz * omegaB.z;
    const crossX = omegaB.y * Iwz - omegaB.z * Iwy;
    const crossY = omegaB.z * Iwx - omegaB.x * Iwz;
    const crossZ = omegaB.x * Iwy - omegaB.y * Iwx;
    const ax = (torqueB.x - crossX) / Ix;
    const ay = (torqueB.y - crossY) / Iy;
    const az = (torqueB.z - crossZ) / Iz;

    // Update body-frame angular velocity
    omegaB.x += ax * dt;
    omegaB.y += ay * dt;
    omegaB.z += az * dt;

    // Back to world frame
    this.angularVelocity.copy(omegaB).applyQuaternion(this.orientation);

    // Quaternion update: dq/dt = 0.5 * omega_q ⊗ q
    // omega_q = (wx, wy, wz, 0) world frame
    const wx = this.angularVelocity.x;
    const wy = this.angularVelocity.y;
    const wz = this.angularVelocity.z;
    const qx = this.orientation.x, qy = this.orientation.y, qz = this.orientation.z, qw = this.orientation.w;
    // omega_q * q
    const dx =  wy * qz - wz * qy + wx * qw;
    const dy =  wz * qx - wx * qz + wy * qw;
    const dz =  wx * qy - wy * qx + wz * qw;
    const dw = -wx * qx - wy * qy - wz * qz;
    this.orientation.x += 0.5 * dx * dt;
    this.orientation.y += 0.5 * dy * dt;
    this.orientation.z += 0.5 * dz * dt;
    this.orientation.w += 0.5 * dw * dt;
    this.orientation.normalize();

    // Clear accumulators
    this.accForce.set(0, 0, 0);
    this.accTorque.set(0, 0, 0);
  }

  /** Inertia tensor for a uniform cylinder (radius r, length L, mass m). */
  static cylinderInertia(out: Vector3, mass: number, radius: number, length: number) {
    const Iaxial = 0.5 * mass * radius * radius;             // around long axis (Y)
    const Itrans = (mass / 12) * (3 * radius * radius + length * length); // around X, Z
    out.set(Itrans, Iaxial, Itrans);
  }
}
