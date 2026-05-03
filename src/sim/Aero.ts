import { Vector3, Quaternion } from 'three';
import type { RigidBody } from './RigidBody';

/**
 * Crude axial+normal drag model for an axisymmetric rocket.
 *
 * Decomposes airspeed in body frame into axial (along Y) and lateral components.
 * Each gets its own drag coefficient × reference area. Drag force is applied at the
 * center of pressure, which sits ABOVE the center of mass for a rear-engined rocket.
 * That offset makes the unpowered rocket aerodynamically unstable — exactly the
 * dynamic the control loop has to fight.
 */
export class Aero {
  /** Body radius (m) */
  radius: number;
  /** Body length (m) — used for broadside drag area */
  length: number;
  /** Drag coefficient along the long axis (nose-on or tail-on flow) */
  CdAxial = 0.7;
  /** Drag coefficient broadside (cylinder in cross-flow) */
  CdNormal = 1.4;
  /** Body-frame offset where aero force is applied. Positive Y = above CoM. */
  centerOfPressure: Vector3;

  constructor(opts: { radius: number; length: number; copOffsetY: number }) {
    this.radius = opts.radius;
    this.length = opts.length;
    this.centerOfPressure = new Vector3(0, opts.copOffsetY, 0);
  }

  /** Apply aerodynamic drag to body given air density and (optional) wind. */
  apply(body: RigidBody, rho: number, wind: Vector3 = ZERO) {
    if (rho <= 0) return;
    // air-relative velocity (world)
    const vRel = TMP_A.copy(body.velocity).sub(wind);
    const speed = vRel.length();
    if (speed < 0.05) return;

    // body-frame airspeed (this is which way air flows over the body)
    const qInv = TMP_Q.copy(body.orientation).invert();
    const vBody = TMP_B.copy(vRel).applyQuaternion(qInv);

    // Decompose into axial (Y) and lateral (X,Z) components
    const vAxial = vBody.y;
    const vLatX = vBody.x;
    const vLatZ = vBody.z;

    const Aaxial = Math.PI * this.radius * this.radius;
    const Anormal = 2 * this.radius * this.length;

    // Drag in body frame, opposing motion
    const dragAxial = -0.5 * rho * Math.abs(vAxial) * vAxial * this.CdAxial * Aaxial;
    const dragLatX  = -0.5 * rho * Math.abs(vLatX)  * vLatX  * this.CdNormal * Anormal;
    const dragLatZ  = -0.5 * rho * Math.abs(vLatZ)  * vLatZ  * this.CdNormal * Anormal;

    const dragBody = TMP_C.set(dragLatX, dragAxial, dragLatZ);
    body.applyForceAtBody(dragBody, this.centerOfPressure);
  }
}

const ZERO = new Vector3();
const TMP_A = new Vector3();
const TMP_B = new Vector3();
const TMP_C = new Vector3();
const TMP_Q = new Quaternion();
