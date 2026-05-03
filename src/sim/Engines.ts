import { Vector3 } from 'three';
import type { RigidBody } from './RigidBody';

/**
 * Lumped engine cluster. Models thrust + mass flow + gimbal as a single force vector
 * applied at a body-frame offset point. Real Booster has 33 Raptors but for
 * dynamics what matters is total thrust, total mdot, and effective gimbal authority.
 */
export class EngineCluster {
  /** Thrust per engine at sea level (N) */
  thrustSL: number;
  /** Thrust per engine in vacuum (N) */
  thrustVac: number;
  /** Specific impulse at sea level (s) */
  ispSL: number;
  /** Specific impulse in vacuum (s) */
  ispVac: number;
  /** Number of engines */
  count: number;
  /** Body-frame offset of thrust application (e.g. base of booster) */
  position: Vector3;

  /** Throttle command 0..1 */
  throttle = 0;
  /** Minimum throttle when running (Raptor: ~0.4) */
  minThrottle = 0.4;
  /** Number of engines currently running */
  active = 0;

  /**
   * Ignition transient: 0 just-lit, 1 fully spooled up. Real Raptor takes
   * ~0.6 s to reach commanded thrust from start. Multiplied into final
   * thrust + plume brightness so the launch ramps smoothly instead of
   * snapping to full throttle.
   */
  ignitionProgress = 0;
  static readonly IGNITION_RAMP_S = 0.7;

  /** Gimbal angles (radians). pitch tilts thrust in body XZ towards -Z; yaw towards +X. */
  gimbalPitch = 0;
  gimbalYaw = 0;
  /** Max gimbal deflection (rad) */
  gimbalLimit = 10 * Math.PI / 180;

  constructor(opts: {
    thrustSL: number; thrustVac: number; ispSL: number; ispVac: number;
    count: number; position: Vector3;
  }) {
    this.thrustSL = opts.thrustSL;
    this.thrustVac = opts.thrustVac;
    this.ispSL = opts.ispSL;
    this.ispVac = opts.ispVac;
    this.count = opts.count;
    this.position = opts.position.clone();
  }

  /** Set how many engines are running (0..count). */
  setActive(n: number) {
    const next = Math.max(0, Math.min(this.count, Math.floor(n)));
    // If we're going from off to on, restart the ignition ramp.
    if (this.active === 0 && next > 0) this.ignitionProgress = 0;
    if (next === 0) this.ignitionProgress = 0;
    this.active = next;
  }

  /** Step the ignition ramp. Called per fixed-step from Vehicle. */
  stepIgnition(dt: number) {
    if (this.active <= 0) { this.ignitionProgress = 0; return; }
    const rate = 1 / EngineCluster.IGNITION_RAMP_S;
    this.ignitionProgress = Math.min(1, this.ignitionProgress + dt * rate);
  }

  /** Thrust per engine at given air density (lerp SL→Vac by rho/rho0). */
  thrustPerEngine(rho: number, rho0: number) {
    const inAtm = Math.min(1, Math.max(0, rho / rho0));
    return this.thrustVac + (this.thrustSL - this.thrustVac) * inAtm;
  }

  ispEffective(rho: number, rho0: number) {
    const inAtm = Math.min(1, Math.max(0, rho / rho0));
    return this.ispVac + (this.ispSL - this.ispVac) * inAtm;
  }

  /**
   * Apply thrust to body. Returns mass flow rate (kg/s, positive).
   * Caller handles fuel depletion + automatic shutdown.
   */
  applyTo(body: RigidBody, rho: number, rho0: number, fuelAvailable: boolean): number {
    if (this.active <= 0 || this.throttle <= 0 || !fuelAvailable) return 0;

    const t = Math.max(this.minThrottle, Math.min(1, this.throttle));
    // Ignition ramp scales actual delivered thrust during startup.
    const thrust = this.thrustPerEngine(rho, rho0) * this.active * t * this.ignitionProgress;

    // Gimbal: rotate +Y by (pitch around X, yaw around Z)
    const gp = clamp(this.gimbalPitch, -this.gimbalLimit, this.gimbalLimit);
    const gy = clamp(this.gimbalYaw, -this.gimbalLimit, this.gimbalLimit);
    // Body-frame thrust direction
    const cy = Math.cos(gy), sy = Math.sin(gy);
    const cp = Math.cos(gp), sp = Math.sin(gp);
    // Order: pitch around X then yaw around Z, applied to (0,1,0)
    // After pitch around X: (0, cp, -sp)
    // After yaw around Z:  (cp*sy + 0, cp*cy + 0*sy, -sp) — but yaw around Z rotates X↔Y. Easier explicit:
    // We want: yaw around Z (rocket's roll axis is Y, but here Z is a transverse axis), pitch around X.
    // Use both transverse rotations applied to +Y nominal thrust.
    // thrust_body = (sin(gy)*cos(gp), cos(gy)*cos(gp), -sin(gp))
    // Verified: gy=gp=0 → (0,1,0). gp small → (0, ~1, -gp). gy small → (gy, ~1, 0).
    const thrustBody = vec3(sy * cp, cy * cp, -sp).multiplyScalar(thrust);

    body.applyForceAtBody(thrustBody, this.position);

    const isp = this.ispEffective(rho, rho0);
    const g0 = 9.80665;
    const mdot = thrust / (isp * g0);
    return mdot;
  }
}

function vec3(x: number, y: number, z: number) { return new Vector3(x, y, z); }
function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
