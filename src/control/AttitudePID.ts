import { Vector3, Quaternion } from 'three';
import type { RigidBody } from '../sim/RigidBody';

/**
 * PD attitude controller. Returns a body-frame torque demand vector that the
 * Sim dispatcher allocates to whichever actuator is available — gimbal when
 * engines are firing, RCS during coast, grid fins in atmosphere.
 *
 * No integral term — for thrust-vectored rockets the lever arm is roughly
 * constant and integral wind-up does more harm than good.
 *
 * Sign conventions:
 *   - torqueDemand.x > 0: rotate body around +X (pitches nose toward -Z)
 *   - torqueDemand.z > 0: rotate body around +Z (yaws nose toward +X)
 *   - torqueDemand.y > 0: rotate body around +Y (rolls clockwise looking down nose)
 *
 * gimbalPitch / gimbalYaw are the engine commands that *would* produce the
 * demanded torque if engines are on at full thrust. They're a proxy: small
 * angles when error is small, capped to engine gimbalLimit by EngineCluster.
 */
export class AttitudePID {
  kP: number;
  kD: number;
  /** Roll damping. Gimbaling can't create roll torque, but RCS can. */
  kRoll = 0.4;

  constructor(opts: { kP?: number; kD?: number; kRoll?: number } = {}) {
    this.kP = opts.kP ?? 0.6;
    this.kD = opts.kD ?? 1.4;
    this.kRoll = opts.kRoll ?? 0.4;
  }

  compute(body: RigidBody, targetForward: Vector3): AttitudeCmd {
    const tf = TMP_A.copy(targetForward).normalize();
    const targetQ = TMP_Q.setFromUnitVectors(UP, tf);
    const errQ = TMP_Q2.copy(body.orientation).invert().premultiply(targetQ);

    if (errQ.w < 0) errQ.x = -errQ.x, errQ.y = -errQ.y, errQ.z = -errQ.z, errQ.w = -errQ.w;
    const errWorld = TMP_B.set(errQ.x, errQ.y, errQ.z).multiplyScalar(2);

    const qInv = TMP_Q.copy(body.orientation).invert();
    const errBody = TMP_C.copy(errWorld).applyQuaternion(qInv);
    const omegaBody = TMP_D.copy(body.angularVelocity).applyQuaternion(qInv);

    // PD on transverse axes (X, Z) for pitch/yaw control.
    const torqueX = this.kP * errBody.x - this.kD * omegaBody.x;
    const torqueZ = this.kP * errBody.z - this.kD * omegaBody.z;
    // Roll damping only — no command, just stop rotation around long axis.
    const torqueY = -this.kRoll * omegaBody.y;

    return {
      torqueBody: new Vector3(torqueX, torqueY, torqueZ),
      gimbalPitch: torqueX,
      gimbalYaw: torqueZ,
    };
  }
}

export interface AttitudeCmd {
  /** Body-frame torque demand. Dispatcher converts to gimbal/RCS/grid fin output. */
  torqueBody: Vector3;
  /** Gimbal pitch command (rad-ish — clipped by EngineCluster.gimbalLimit). */
  gimbalPitch: number;
  /** Gimbal yaw command (rad-ish). */
  gimbalYaw: number;
}

const UP = new Vector3(0, 1, 0);
const TMP_A = new Vector3();
const TMP_B = new Vector3();
const TMP_C = new Vector3();
const TMP_D = new Vector3();
const TMP_Q = new Quaternion();
const TMP_Q2 = new Quaternion();
