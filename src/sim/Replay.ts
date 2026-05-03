import type { Sim } from './Sim';

/**
 * Per-frame snapshot of every piece of sim state we care about replaying.
 *
 * Plain numeric tuples (no Vector3 / Quaternion) so snapshots are JSON-friendly,
 * cheap to allocate, and easy to interpolate later if we ever want sub-sample
 * smoothing during scrub.
 */
export interface ReplaySnapshot {
  tPlus: number;
  phase: string;
  vehicle: {
    position: [number, number, number];
    orientation: [number, number, number, number];
    velocity: [number, number, number];
    angularVelocity: [number, number, number];
    mass: number;
    fuel: number;
    throttle: number;
    activeEngines: number;
    gimbalPitch: number;
    gimbalYaw: number;
  };
  ship: {
    position: [number, number, number];
    orientation: [number, number, number, number];
  } | null;
  mechazilla: { carriageHeight: number; opening: number };
}

/**
 * Replay ring buffer.
 *
 * Records compact snapshots of the live sim at a fixed sample rate so the
 * player can scrub backward through a mission AFTER the fact. This is a
 * VISUAL-REVIEW system — apply() rewrites the sim's transforms but does not
 * rewind physics state perfectly. Pausing the sim while scrubbing
 * (`sim.timeScale = 0`) keeps the integrator from drifting away from the
 * frozen pose.
 *
 * Storage layout: a fixed-capacity array that we treat as a circular buffer.
 * Once we hit capacity we overwrite the oldest sample by advancing `head`,
 * which is O(1) — versus the O(N) cost of `shift()` on a plain array.
 */
export class Replay {
  /** Sample rate (Hz). 30 is enough for visual scrub; doesn't need 240. */
  static readonly SAMPLE_HZ = 30;
  /** Window length (seconds). 600s = 10 min — enough for full mission. */
  static readonly WINDOW_S = 600;
  /** Capacity of the ring buffer. */
  static readonly CAPACITY = Replay.SAMPLE_HZ * Replay.WINDOW_S;

  /** Backing array. Pre-allocated to avoid per-frame GC pressure. */
  private samples: ReplaySnapshot[] = [];
  /** Index of the OLDEST sample (only meaningful once `count == CAPACITY`). */
  private head = 0;
  /** Number of valid samples currently in the buffer (0..CAPACITY). */
  private count = 0;
  /** Time accumulator for sample-rate throttling. */
  private accum = 0;

  constructor(public sim: Sim) {}

  /**
   * Throttle to SAMPLE_HZ regardless of caller's framerate. Call from the
   * boot rAF loop with the wall-clock dt.
   */
  record(dt: number): void {
    this.accum += dt;
    const period = 1 / Replay.SAMPLE_HZ;
    if (this.accum < period) return;
    // Drop accumulated time but cap at one period to avoid the loop firing
    // many times after a long stall.
    this.accum = Math.min(this.accum - period, period);
    this.pushSnapshot();
  }

  /** Snapshot count + duration available. */
  getInfo(): { count: number; durationS: number; firstT: number; lastT: number } {
    if (this.count === 0) {
      return { count: 0, durationS: 0, firstT: 0, lastT: 0 };
    }
    const first = this.at(0)!;
    const last = this.at(this.count - 1)!;
    return {
      count: this.count,
      durationS: last.tPlus - first.tPlus,
      firstT: first.tPlus,
      lastT: last.tPlus,
    };
  }

  /**
   * Get the snapshot closest to a given tPlus. Binary search; returns null if
   * the buffer is empty.
   */
  sampleAt(tPlus: number): ReplaySnapshot | null {
    if (this.count === 0) return null;
    if (this.count === 1) return this.at(0);

    // Binary search by tPlus (samples are stored in time order).
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const t = this.at(mid)!.tPlus;
      if (t < tPlus) lo = mid + 1;
      else hi = mid;
    }
    // lo now points at first sample with tPlus >= target. Pick whichever
    // neighbor is actually closer.
    const a = this.at(lo)!;
    if (lo === 0) return a;
    const b = this.at(lo - 1)!;
    return Math.abs(a.tPlus - tPlus) < Math.abs(b.tPlus - tPlus) ? a : b;
  }

  /**
   * Apply a snapshot back to the live sim. Pauses the sim and rewrites
   * transform / kinematics state. Used during scrub.
   *
   * Note: this is a VISUAL rewind — we do not re-derive forces, accumulators,
   * or downstream phase machinery from the snapshot. The sim is frozen
   * (timeScale = 0) while scrubbing so nothing tries to integrate forward
   * from the rewritten pose.
   */
  apply(snapshot: ReplaySnapshot): void {
    const sim = this.sim;
    sim.timeScale = 0;
    sim.tPlus = snapshot.tPlus;
    sim.phase = snapshot.phase;

    // Vehicle pose + kinematics
    const vb = sim.vehicle.body;
    vb.position.fromArray(snapshot.vehicle.position);
    vb.orientation.set(
      snapshot.vehicle.orientation[0],
      snapshot.vehicle.orientation[1],
      snapshot.vehicle.orientation[2],
      snapshot.vehicle.orientation[3],
    );
    vb.velocity.fromArray(snapshot.vehicle.velocity);
    vb.angularVelocity.fromArray(snapshot.vehicle.angularVelocity);
    vb.mass = snapshot.vehicle.mass;

    sim.vehicle.fuelBooster = snapshot.vehicle.fuel;
    sim.vehicle.engines.throttle = snapshot.vehicle.throttle;
    sim.vehicle.engines.setActive(snapshot.vehicle.activeEngines);
    sim.vehicle.engines.gimbalPitch = snapshot.vehicle.gimbalPitch;
    sim.vehicle.engines.gimbalYaw = snapshot.vehicle.gimbalYaw;

    // Reverse crashed/latched flags from the snapshot's phase. The user might
    // be scrubbing back from after a crash to a moment before, and we want the
    // visualization to match.
    sim.vehicle.crashed = snapshot.phase === 'CRASHED';
    sim.vehicle.latched = snapshot.phase === 'CAUGHT';
    // staged is implied by whether the ship existed at this point in time.
    sim.vehicle.staged = snapshot.ship !== null;

    // Ship: only update if both the snapshot AND the live sim agree there's a
    // ship. We don't spawn or destroy the ship object here — that's a Sim-level
    // concern and visual-only scrub stays out of it.
    if (sim.ship && snapshot.ship) {
      sim.ship.body.position.fromArray(snapshot.ship.position);
      sim.ship.body.orientation.set(
        snapshot.ship.orientation[0],
        snapshot.ship.orientation[1],
        snapshot.ship.orientation[2],
        snapshot.ship.orientation[3],
      );
    }

    // Mechazilla
    sim.mechazilla.carriageHeight = snapshot.mechazilla.carriageHeight;
    sim.mechazilla.opening = snapshot.mechazilla.opening;
  }

  // ---------- internals ----------

  /**
   * Read a snapshot at a logical position [0, count). 0 = oldest.
   * Translates through the ring's head pointer.
   */
  private at(i: number): ReplaySnapshot | null {
    if (i < 0 || i >= this.count) return null;
    if (this.count < Replay.CAPACITY) {
      // Buffer hasn't wrapped yet; logical index == physical index.
      return this.samples[i] ?? null;
    }
    const physical = (this.head + i) % Replay.CAPACITY;
    return this.samples[physical] ?? null;
  }

  /** Capture current sim state into the buffer, reusing slots when possible. */
  private pushSnapshot(): void {
    let slot: ReplaySnapshot;
    if (this.count < Replay.CAPACITY) {
      // Still filling — append.
      slot = this.makeOrReuseSlot(this.count);
      this.count++;
    } else {
      // Full — overwrite oldest, advance head.
      slot = this.samples[this.head]!;
      this.head = (this.head + 1) % Replay.CAPACITY;
    }
    this.fill(slot);
  }

  /** Allocate or reuse a slot at `physical` index. */
  private makeOrReuseSlot(physical: number): ReplaySnapshot {
    const existing = this.samples[physical];
    if (existing) return existing;
    const fresh: ReplaySnapshot = {
      tPlus: 0,
      phase: '',
      vehicle: {
        position: [0, 0, 0],
        orientation: [0, 0, 0, 1],
        velocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        mass: 0,
        fuel: 0,
        throttle: 0,
        activeEngines: 0,
        gimbalPitch: 0,
        gimbalYaw: 0,
      },
      ship: null,
      mechazilla: { carriageHeight: 0, opening: 0 },
    };
    this.samples[physical] = fresh;
    return fresh;
  }

  /** Copy live sim state into the given slot, mutating in place. */
  private fill(slot: ReplaySnapshot): void {
    const sim = this.sim;
    const vb = sim.vehicle.body;

    slot.tPlus = sim.tPlus;
    slot.phase = sim.phase;

    const v = slot.vehicle;
    v.position[0] = vb.position.x; v.position[1] = vb.position.y; v.position[2] = vb.position.z;
    v.orientation[0] = vb.orientation.x; v.orientation[1] = vb.orientation.y;
    v.orientation[2] = vb.orientation.z; v.orientation[3] = vb.orientation.w;
    v.velocity[0] = vb.velocity.x; v.velocity[1] = vb.velocity.y; v.velocity[2] = vb.velocity.z;
    v.angularVelocity[0] = vb.angularVelocity.x;
    v.angularVelocity[1] = vb.angularVelocity.y;
    v.angularVelocity[2] = vb.angularVelocity.z;
    v.mass = vb.mass;
    v.fuel = sim.vehicle.fuelBooster;
    v.throttle = sim.vehicle.engines.throttle;
    v.activeEngines = sim.vehicle.engines.active;
    v.gimbalPitch = sim.vehicle.engines.gimbalPitch;
    v.gimbalYaw = sim.vehicle.engines.gimbalYaw;

    if (sim.ship) {
      const sb = sim.ship.body;
      // Reuse ship object if it already exists on the slot.
      const dst = slot.ship ?? {
        position: [0, 0, 0] as [number, number, number],
        orientation: [0, 0, 0, 1] as [number, number, number, number],
      };
      dst.position[0] = sb.position.x; dst.position[1] = sb.position.y; dst.position[2] = sb.position.z;
      dst.orientation[0] = sb.orientation.x; dst.orientation[1] = sb.orientation.y;
      dst.orientation[2] = sb.orientation.z; dst.orientation[3] = sb.orientation.w;
      slot.ship = dst;
    } else {
      slot.ship = null;
    }

    slot.mechazilla.carriageHeight = sim.mechazilla.carriageHeight;
    slot.mechazilla.opening = sim.mechazilla.opening;
  }
}
