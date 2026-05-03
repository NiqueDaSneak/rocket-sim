import { Vector3 } from 'three';
import type { Sim } from './Sim';
import { RigidBody } from './RigidBody';
import { EngineCluster } from './Engines';
import { Aero } from './Aero';
import { RCS } from './RCS';
import { GridFins } from './GridFins';

/**
 * Vehicle = the booster.
 *
 * Body origin convention: body-frame y=0 is the booster's center of mass
 * (geometric center of booster). +Y is the nose direction.
 *
 *   y range, body frame:
 *     pre-sep stack: [-BOOSTER/2, +BOOSTER/2 + SHIP]
 *     post-sep:      [-BOOSTER/2, +BOOSTER/2]
 *
 * Pre-sep we lump ship mass into the booster body and inflate the aero/inertia
 * to reflect the combined stack. The combined CoM actually sits a bit above the
 * booster center but the error is small (~16 m on a ~120 m vehicle) and the
 * control loop deals with it. After staging, ship spawns as its own RigidBody.
 *
 * Engines are positioned at the booster base in body frame: (0, -BOOSTER/2, 0).
 */
export class Vehicle {
  static readonly DRY_BOOSTER = 200_000;
  static readonly PROP_BOOSTER = 2_400_000;   // tuned so a clean mission lands with ~150t residual
  static readonly DRY_SHIP = 100_000;
  static readonly PROP_SHIP = 1_200_000;

  static readonly BOOSTER_HEIGHT = 71;
  static readonly SHIP_HEIGHT = 50;
  static readonly STACK_HEIGHT = Vehicle.BOOSTER_HEIGHT + Vehicle.SHIP_HEIGHT;
  static readonly RADIUS = 4.5;

  body = new RigidBody();
  fuelBooster = Vehicle.PROP_BOOSTER;
  fuelShip = Vehicle.PROP_SHIP;          // tracked here pre-sep, transferred to Ship on stage
  staged = false;
  ignited = false;
  airborne = false;
  onGround = true;
  /** True once the catch arms have latched onto the catch pins. Physics frozen. */
  latched = false;
  /** True if the vehicle has crashed (high-speed surface impact or arm collision). */
  crashed = false;

  engines = new EngineCluster({
    thrustSL:  2_300_000,
    thrustVac: 2_500_000,
    ispSL: 330,
    ispVac: 350,
    count: 33,
    position: new Vector3(0, -Vehicle.BOOSTER_HEIGHT / 2, 0),
  });

  /** Cold-gas RCS at the booster nose. Owns attitude during engine-off coast. */
  rcs = new RCS();

  /** Aerodynamic grid fins at the interstage. Effective in atmosphere only. */
  gridFins = new GridFins();

  aeroStack = new Aero({
    radius: Vehicle.RADIUS,
    length: Vehicle.STACK_HEIGHT,
    // In stack body frame, CoP is ~stack center + 10% length above
    copOffsetY: Vehicle.SHIP_HEIGHT / 2 + Vehicle.STACK_HEIGHT * 0.10,
  });

  aeroBoosterOnly = new Aero({
    radius: Vehicle.RADIUS,
    length: Vehicle.BOOSTER_HEIGHT,
    copOffsetY: Vehicle.BOOSTER_HEIGHT * 0.05,
  });

  // diagnostics
  lastThrust = 0;

  constructor() { this.reset(); }

  reset() {
    // Place vehicle so booster base sits on pad at y = pad height (1m)
    this.body.position.set(0, Vehicle.BOOSTER_HEIGHT / 2 + 1, 0);
    this.body.velocity.set(0, 0, 0);
    this.body.orientation.identity();
    this.body.angularVelocity.set(0, 0, 0);
    this.fuelBooster = Vehicle.PROP_BOOSTER;
    this.fuelShip = Vehicle.PROP_SHIP;
    this.staged = false;
    this.ignited = false;
    this.airborne = false;
    this.onGround = true;
    this.engines.throttle = 0;
    this.engines.gimbalPitch = 0;
    this.engines.gimbalYaw = 0;
    this.engines.setActive(0);
    this.latched = false;
    this.crashed = false;
    this.rcs.reset();
    this.gridFins.reset();
    this.recomputeMassProps();
  }

  ignite() {
    this.ignited = true;
    this.engines.throttle = 1.0;
    this.engines.setActive(33);
  }

  recomputeMassProps() {
    const boosterMass = Vehicle.DRY_BOOSTER + this.fuelBooster;
    const shipMass = this.staged ? 0 : (Vehicle.DRY_SHIP + this.fuelShip);
    this.body.mass = boosterMass + shipMass;
    const len = this.staged ? Vehicle.BOOSTER_HEIGHT : Vehicle.STACK_HEIGHT;
    RigidBody.cylinderInertia(this.body.inertiaBody, this.body.mass, Vehicle.RADIUS, len);
  }

  step(dt: number, sim: Sim) {
    if (this.latched) {
      // Physics frozen by tower constraint. Position is set by catch logic in Sim.
      this.body.velocity.set(0, 0, 0);
      this.body.angularVelocity.set(0, 0, 0);
      return;
    }
    this.recomputeMassProps();
    const w = sim.world;
    const baseAlt = this.body.position.y - Vehicle.BOOSTER_HEIGHT / 2;
    const altitude = Math.max(0, baseAlt - 1);
    const rho = w.density(altitude);

    // gravity
    this.body.applyForce(_F.set(0, -w.g * this.body.mass, 0));

    // aero (body drag) + grid fins (control torque)
    (this.staged ? this.aeroBoosterOnly : this.aeroStack).apply(this.body, rho);
    if (this.staged) this.gridFins.apply(this.body, rho);

    // RCS — runs every step, demand is set by the Sim dispatcher
    if (this.staged) this.rcs.apply(this.body, dt);

    // thrust
    this.engines.stepIgnition(dt);
    if (this.ignited && this.fuelBooster > 0) {
      const mdot = this.engines.applyTo(this.body, rho, w.rho0, this.fuelBooster > 0);
      this.fuelBooster = Math.max(0, this.fuelBooster - mdot * dt);
      if (this.fuelBooster <= 0) { this.engines.setActive(0); this.engines.throttle = 0; }
    }
    this.lastThrust = (this.engines.active > 0)
      ? this.engines.thrustPerEngine(rho, w.rho0) * this.engines.active * Math.max(this.engines.minThrottle, this.engines.throttle)
      : 0;

    // ground constraint (pad surface)
    const baseY = this.body.position.y - Vehicle.BOOSTER_HEIGHT / 2;
    if (baseY <= 1 && this.body.velocity.y <= 0) {
      this.body.position.y = Vehicle.BOOSTER_HEIGHT / 2 + 1;
      if (this.body.velocity.y < 0) this.body.velocity.y = 0;
      if (!this.airborne) {
        this.body.velocity.x = 0;
        this.body.velocity.z = 0;
        this.body.angularVelocity.set(0, 0, 0);
        this.body.orientation.identity();
      }
      this.onGround = true;
    } else {
      this.onGround = false;
      this.airborne = true;
    }

    this.body.step(dt);
  }

  altitude(): number { return this.body.position.y - Vehicle.BOOSTER_HEIGHT / 2 - 1; }
  speed(): number { return this.body.velocity.length(); }
  mass(): number { return this.body.mass; }
  get position() { return this.body.position; }
  get velocity() { return this.body.velocity; }
  get orientation() { return this.body.orientation; }
  get throttle() { return this.engines.throttle; }
  set throttle(v: number) { this.engines.throttle = v; }
}

const _F = new Vector3();
