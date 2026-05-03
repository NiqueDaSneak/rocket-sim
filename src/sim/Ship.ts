import { Vector3, Quaternion } from 'three';
import type { Sim } from './Sim';
import { RigidBody } from './RigidBody';
import { EngineCluster } from './Engines';
import { Aero } from './Aero';
import { Vehicle } from './Vehicle';

/**
 * Ship (second stage). Spawned at hot-stage separation. After that it lives as its
 * own rigid body, integrated independently. Has 6 engines (3 SL Raptor + 3 RVac).
 *
 * Phase machine:
 *   BOOST        — ascend with gravity turn (vertical → eastward tilt with altitude).
 *                  Cuts off when altitude > 200 km AND horizontal velocity > 7600 m/s.
 *   ORBIT_COAST  — engines off, point-mass gravity toward Earth center. Coasts indefinitely.
 *   DEORBIT      — reserved for future v2 (not implemented).
 *
 * Earth model: a point mass at world (0, -EARTH_RADIUS, 0). Below ~80 km we keep the
 * flat-Earth gravity from `World.g` so the rest of the sim (booster catch) doesn't
 * change behavior. Above that we blend toward the central-force model so apogee/orbit
 * geometry behaves correctly. Earth-fixed frame, no rotation — keeps math simple.
 */
export type ShipPhase =
  | 'BOOST'
  | 'ORBIT_COAST'
  | 'DEORBIT_BURN'
  | 'REENTRY'
  | 'LANDING_BURN'
  | 'LANDED'
  | 'CRASHED';

export class Ship {
  body = new RigidBody();
  fuel = Vehicle.PROP_SHIP;

  static readonly DRY = Vehicle.DRY_SHIP;
  static readonly HEIGHT = Vehicle.SHIP_HEIGHT;
  static readonly RADIUS = Vehicle.RADIUS;

  /** Earth radius (m). Real value — used for orbit math and the EarthView mapping. */
  static readonly EARTH_RADIUS = 6_378_000;
  /** Standard gravitational parameter GM (m³/s²). */
  static readonly EARTH_MU = 3.986_004_418e14;
  /** Altitude (m) at which we cross over from flat-Earth gravity to point-mass. */
  static readonly GRAVITY_BLEND_LO = 30_000;
  static readonly GRAVITY_BLEND_HI = 90_000;
  /** Orbital insertion targets. */
  static readonly TARGET_ORBIT_ALT = 200_000;     // m
  static readonly TARGET_ORBIT_VEL = 7_600;       // m/s horizontal

  ignited = false;
  phase: ShipPhase = 'BOOST';

  engines = new EngineCluster({
    thrustSL:  2_300_000,
    thrustVac: 2_650_000,
    ispSL: 340,
    ispVac: 365,
    count: 6,
    position: new Vector3(0, -Ship.HEIGHT / 2, 0),
  });

  aero = new Aero({
    radius: Ship.RADIUS,
    length: Ship.HEIGHT,
    copOffsetY: Ship.HEIGHT * 0.05,
  });

  recomputeMassProps() {
    this.body.mass = Ship.DRY + this.fuel;
    RigidBody.cylinderInertia(this.body.inertiaBody, this.body.mass, Ship.RADIUS, Ship.HEIGHT);
  }

  ignite() {
    this.ignited = true;
    this.engines.throttle = 1.0;
    this.engines.setActive(6);
  }

  /** Altitude above pad (m). For orbit math we add EARTH_RADIUS. */
  altitude(): number { return this.body.position.y - Ship.HEIGHT / 2; }

  /** Horizontal speed in the launch-east (+X) direction is what we accumulate during the gravity turn. */
  horizontalSpeed(): number {
    const vx = this.body.velocity.x;
    const vz = this.body.velocity.z;
    return Math.hypot(vx, vz);
  }

  step(dt: number, sim: Sim) {
    this.recomputeMassProps();
    const w = sim.world;
    const baseAlt = this.altitude();
    const rho = w.density(Math.max(0, baseAlt));

    this.applyGravity(baseAlt, w.g);

    // Aero only matters in lower atmosphere — above ~80 km it's effectively zero
    // already because rho is exponential. Skip the call entirely to avoid
    // numerical drag on tiny rounding errors during orbit coast.
    if (baseAlt < 100_000) this.aero.apply(this.body, rho);

    if (this.phase === 'BOOST') {
      this.stepBoost(dt, sim, baseAlt, rho, w.rho0);
    } else if (this.phase === 'ORBIT_COAST') {
      this.engines.throttle = 0;
      this.engines.setActive(0);
      this.engines.stepIgnition(dt);
      // No automatic exit; user presses 'D' to fire DEORBIT_BURN.
    } else if (this.phase === 'DEORBIT_BURN') {
      // Retrograde burn — point the ship opposite to velocity, fire engines
      // to drop perigee into the atmosphere. Burn until vy is negative and
      // total speed is well below orbital velocity.
      const vel = this.body.velocity;
      if (vel.length() > 5) {
        _DIR.copy(vel).multiplyScalar(-1).normalize();
        setOrientationFromForward(this.body, _DIR, dt);
      }
      this.engines.throttle = 1.0;
      this.engines.setActive(3); // 3 RSL engines for deorbit, easier to control
      this.engines.stepIgnition(dt);
      const mdot = this.engines.applyTo(this.body, rho, w.rho0, this.fuel > 0);
      this.fuel = Math.max(0, this.fuel - mdot * dt);
      // Exit when speed has dropped enough — once below 4 km/s and descending,
      // we'll fall through atmosphere on a reentry trajectory.
      const speed = this.body.velocity.length();
      if (speed < 4_000 && this.body.velocity.y < 0) this.phase = 'REENTRY';
      if (this.fuel <= 0) this.phase = 'REENTRY';
    } else if (this.phase === 'REENTRY') {
      // Atmospheric reentry. Engines off. Aero drag slows the vehicle.
      // Orient retrograde (heat shield forward) for the ride down.
      this.engines.throttle = 0;
      this.engines.setActive(0);
      this.engines.stepIgnition(dt);
      const vel = this.body.velocity;
      if (vel.length() > 5) {
        _DIR.copy(vel).multiplyScalar(-1).normalize();
        setOrientationFromForward(this.body, _DIR, dt);
      }
      // Trigger landing burn at 1500 m AGL when we still have fuel
      if (baseAlt < 1500 && this.fuel > 0) this.phase = 'LANDING_BURN';
      // Crash if we fall too fast at low altitude with no fuel
      if (baseAlt < 50 && this.fuel <= 0) this.phase = 'CRASHED';
    } else if (this.phase === 'LANDING_BURN') {
      // Suicide-burn-style landing: 3 RSL engines fire, ship pulls vertical,
      // descent rate brakes from -200 m/s to soft touchdown. Simplified
      // (skips real bellyflop+flip dynamics; handled as future work).
      const targetVy = Math.max(-100, -baseAlt * 0.15); // slower descent as we get lower
      const vyErr = targetVy - this.body.velocity.y;
      const desiredAccel = Math.max(2, w.g + vyErr * 0.5);
      // Aim straight up
      _DIR.set(0, 1, 0);
      setOrientationFromForward(this.body, _DIR, dt);
      // Throttle proportional to needed thrust
      const fNeed = this.body.mass * desiredAccel;
      const tPerEng = this.engines.thrustPerEngine(rho, w.rho0);
      this.engines.setActive(3);
      this.engines.throttle = clamp(fNeed / (3 * tPerEng), 0.4, 1);
      this.engines.stepIgnition(dt);
      const mdot = this.engines.applyTo(this.body, rho, w.rho0, this.fuel > 0);
      this.fuel = Math.max(0, this.fuel - mdot * dt);

      // Touchdown
      if (baseAlt < 5 && Math.abs(this.body.velocity.y) < 8) {
        this.phase = 'LANDED';
        this.engines.setActive(0);
        this.engines.throttle = 0;
        this.body.velocity.set(0, 0, 0);
        this.body.angularVelocity.set(0, 0, 0);
      } else if (baseAlt < 1 && Math.abs(this.body.velocity.y) > 12) {
        this.phase = 'CRASHED';
        this.engines.setActive(0);
        this.engines.throttle = 0;
      } else if (this.fuel <= 0 && baseAlt < 50) {
        this.phase = 'CRASHED';
      }
    } else if (this.phase === 'LANDED') {
      // Frozen.
      this.engines.throttle = 0;
      this.engines.setActive(0);
      this.body.velocity.set(0, 0, 0);
      this.body.angularVelocity.set(0, 0, 0);
      // Don't apply gravity to a landed ship — physics frozen.
      return;
    } else {
      // CRASHED or other terminal
      this.engines.throttle = 0;
      this.engines.setActive(0);
    }

    this.body.step(dt);
  }

  /** Trigger deorbit. Called from user input or auto-trigger after booster catch. */
  triggerDeorbit(): boolean {
    if (this.phase !== 'ORBIT_COAST') return false;
    this.phase = 'DEORBIT_BURN';
    return true;
  }

  /**
   * Hybrid gravity. Flat-Earth at low altitude (matches the rest of the sim),
   * blends to point-mass toward Earth center for high-altitude / orbital flight.
   */
  private applyGravity(baseAlt: number, gFlat: number) {
    const m = this.body.mass;
    if (baseAlt < Ship.GRAVITY_BLEND_LO) {
      // Pure flat-Earth gravity — identical to the booster's model.
      _F.set(0, -gFlat * m, 0);
      this.body.applyForce(_F);
      return;
    }
    // Point-mass gravity toward Earth center (placed at world (0, -EARTH_RADIUS, 0)).
    _C.set(0, -Ship.EARTH_RADIUS, 0);
    _F.copy(this.body.position).sub(_C);            // r vector ship → Earth-center origin → ship
    const r = _F.length();
    if (r < 1) { _F.set(0, -gFlat * m, 0); this.body.applyForce(_F); return; }
    // gravity magnitude at radius r
    const gMag = Ship.EARTH_MU / (r * r);
    _F.multiplyScalar(-gMag * m / r); // unit vector toward center × force magnitude

    if (baseAlt < Ship.GRAVITY_BLEND_HI) {
      // Lerp between flat and point-mass to avoid a discontinuity in force.
      const t = (baseAlt - Ship.GRAVITY_BLEND_LO) / (Ship.GRAVITY_BLEND_HI - Ship.GRAVITY_BLEND_LO);
      const fy = -gFlat * m * (1 - t) + _F.y * t;
      const fx = _F.x * t;
      const fz = _F.z * t;
      _F.set(fx, fy, fz);
    }
    this.body.applyForce(_F);
  }

  /**
   * BOOST phase. Pitch program tilts thrust eastward (+X) as altitude climbs,
   * reproducing a real gravity turn. Below 60 km we mostly burn vertical to
   * clear the dense atmosphere; from 60–150 km we tilt aggressively; above
   * 150 km we're nearly horizontal (gaining orbital speed). Engines cut off
   * when we hit the orbital insertion criteria.
   */
  private stepBoost(dt: number, _sim: Sim, baseAlt: number, rho: number, rho0: number) {
    this.engines.stepIgnition(dt);

    if (!this.ignited || this.fuel <= 0) {
      this.engines.setActive(0);
      this.engines.throttle = 0;
      return;
    }

    // Pitch fraction — 0 = vertical, 1 = horizontal.
    // Real Starship starts pitching ~60 km. We blend smoothly across 60→180 km.
    const t = clamp((baseAlt - 60_000) / (180_000 - 60_000), 0, 1);
    // alpha is angle from vertical; lerp 0.05 (slight east bias) to ~88° (almost
    // horizontal) so the ship is firing nearly along velocity by orbit insertion.
    const alpha = lerp(0.05, Math.PI * 0.49, t);

    // Build a body-frame command: target nose direction = (sin α, cos α, 0).
    // We don't run a real attitude controller for the ship here — set orientation
    // directly to the desired pitch. Cheap and stable, and matches the
    // simplified guidance everywhere else in the ship code.
    _DIR.set(Math.sin(alpha), Math.cos(alpha), 0);
    // Smoothly lerp the body orientation toward the desired direction. Going
    // straight to the target attitude per frame would be jerky.
    setOrientationFromForward(this.body, _DIR, dt);

    // Apply thrust along body +Y (which now points along _DIR after orientation update)
    const mdot = this.engines.applyTo(this.body, rho, rho0, this.fuel > 0);
    this.fuel = Math.max(0, this.fuel - mdot * dt);
    if (this.fuel <= 0) { this.engines.setActive(0); this.engines.throttle = 0; }

    // Orbital insertion criterion
    const vHoriz = this.horizontalSpeed();
    if (baseAlt > Ship.TARGET_ORBIT_ALT && vHoriz > Ship.TARGET_ORBIT_VEL) {
      this.cutoffAndCoast();
    }
    // Or out of fuel — coast on whatever trajectory we have.
    if (this.fuel <= 0) this.cutoffAndCoast();
  }

  private cutoffAndCoast() {
    this.phase = 'ORBIT_COAST';
    this.engines.setActive(0);
    this.engines.throttle = 0;
  }
}

/**
 * Slerp the rigid-body orientation toward the orientation that puts body +Y
 * along `target`. Rate-limited so sudden phase changes don't snap the ship.
 */
function setOrientationFromForward(body: RigidBody, target: Vector3, dt: number) {
  // Build target quaternion: rotation that maps (0,1,0) → target.
  const t = _T.copy(target).normalize();
  const up = _UP.set(0, 1, 0);
  const dot = up.dot(t);
  if (dot > 0.9999) {
    body.orientation.identity();
    return;
  }
  // axis = up × t, angle = acos(dot)
  _AX.crossVectors(up, t).normalize();
  const ang = Math.acos(clamp(dot, -1, 1));
  _Q.setFromAxisAngle(_AX, ang);
  // Lerp current → target over a short time so it's not instant
  const rate = clamp(dt * 0.6, 0, 1);
  body.orientation.slerp(_Q, rate);
  body.angularVelocity.set(0, 0, 0);
}

function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }

const _F = new Vector3();
const _C = new Vector3();
const _DIR = new Vector3();
const _T = new Vector3();
const _UP = new Vector3();
const _AX = new Vector3();
const _Q = new Quaternion();
