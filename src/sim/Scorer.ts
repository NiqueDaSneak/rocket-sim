import type { Sim } from './Sim';

/**
 * Continuous mission scorer. Reads sim state each frame and accumulates the
 * metrics needed for a post-mission letter grade. Five components:
 *
 *   - Landing accuracy: lateral distance from catch volume at catch (or impact)
 *   - Fuel margin: residual booster fuel at end of mission
 *   - Max-Q: peak dynamic pressure during ascent (penalty if over structural limit)
 *   - Smooth attitude: integral of |angular acceleration| (rewards gentle hands)
 *   - G-load: integral of seconds spent above 6 g
 *
 * Score is a weighted sum of normalized components in [0,1]. Final letter grade
 * is mapped from total. Computed live; finalized on CAUGHT or CRASHED.
 */
export interface ScoreBreakdown {
  landingAccuracy: number;   // 0..1
  fuelMargin: number;        // 0..1
  maxQ: number;              // 0..1 (1 = under threshold, 0 = blew limit)
  smoothAttitude: number;    // 0..1
  gLoad: number;             // 0..1
  total: number;             // 0..1
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
}

export class Scorer {
  /** Peak dynamic pressure (Pa) during ascent. */
  private peakQ = 0;
  /** Structural Q limit (Pa). Real Falcon 9 ~35 kPa. */
  static readonly Q_LIMIT_PA = 35_000;

  /** Time-integral of |angular acceleration| in body frame (rad/s). */
  private attitudeIntegral = 0;
  private prevOmega = { x: 0, y: 0, z: 0 };

  /** Time-integral of (g - 6) seconds above 6g threshold. */
  private gLoadIntegral = 0;

  /** Final accuracy snapshot (set when phase becomes CAUGHT or CRASHED). */
  private finalLateralErr = 0;
  /** Final fuel margin (kg). Booster + ship combined at end. */
  private finalFuelKg = 0;
  /** Set once when mission resolves. */
  private resolved = false;
  /** Cached breakdown after resolve. */
  private breakdown: ScoreBreakdown | null = null;

  /** Tower x-offset that defines the catch volume center (matches Guidance). */
  static readonly CATCH_X_OFFSET = 22;

  reset() {
    this.peakQ = 0;
    this.attitudeIntegral = 0;
    this.gLoadIntegral = 0;
    this.finalLateralErr = 0;
    this.finalFuelKg = 0;
    this.resolved = false;
    this.breakdown = null;
    this.prevOmega = { x: 0, y: 0, z: 0 };
  }

  /** Per-frame update. dt is sim seconds (post-timeScale). */
  update(sim: Sim, dt: number) {
    if (this.resolved) return;
    const v = sim.vehicle;
    const w = sim.world;

    // Dynamic pressure: ½·ρ·v²
    const speed = v.body.velocity.length();
    const rho = w.density(Math.max(0, v.altitude()));
    const q = 0.5 * rho * speed * speed;
    if (q > this.peakQ) this.peakQ = q;

    // Angular acceleration magnitude (numeric derivative of body angular velocity)
    const omega = v.body.angularVelocity;
    const dαx = (omega.x - this.prevOmega.x) / Math.max(dt, 1e-6);
    const dαy = (omega.y - this.prevOmega.y) / Math.max(dt, 1e-6);
    const dαz = (omega.z - this.prevOmega.z) / Math.max(dt, 1e-6);
    const alphaMag = Math.hypot(dαx, dαy, dαz);
    this.attitudeIntegral += alphaMag * dt;
    this.prevOmega.x = omega.x;
    this.prevOmega.y = omega.y;
    this.prevOmega.z = omega.z;

    // G-load: |a| / g. Use thrust + gravity acceleration as a proxy. Compare
    // body acceleration via Δvelocity per dt — same as alpha but linear.
    // Cheaper proxy: |body.lastThrust / mass + g| (forces felt by crew).
    const thrustAccel = v.lastThrust / Math.max(v.body.mass, 1);
    const totalG = (thrustAccel + w.g) / w.g; // rough approximation
    if (totalG > 6) this.gLoadIntegral += (totalG - 6) * dt;

    // Resolve final metrics on terminal phase
    if (sim.phase === 'CAUGHT' || sim.phase === 'CRASHED') {
      const cp = sim.mechazilla.catchPoint();
      this.finalLateralErr = Math.hypot(
        v.body.position.x - cp.x,
        v.body.position.z - cp.z,
      );
      this.finalFuelKg = v.fuelBooster + (sim.ship?.fuel ?? 0);
      this.resolved = true;
      this.breakdown = this.computeBreakdown(sim);
    }
  }

  /** Get the final breakdown if mission has resolved. */
  getBreakdown(): ScoreBreakdown | null { return this.breakdown; }

  isResolved(): boolean { return this.resolved; }

  /** Snapshot of live state for HUD display before resolution. */
  liveSnapshot() {
    return {
      peakQ: this.peakQ,
      attitudeIntegral: this.attitudeIntegral,
      gLoadIntegral: this.gLoadIntegral,
    };
  }

  private computeBreakdown(sim: Sim): ScoreBreakdown {
    // Landing accuracy: 1.0 if caught, otherwise 1 - clamp(lateralErr/100, 0, 1)
    const caught = sim.phase === 'CAUGHT';
    const landingAccuracy = caught
      ? 1.0
      : Math.max(0, 1 - this.finalLateralErr / 100);

    // Fuel margin: 1.0 if 200t+ residual, scales linearly down to 0 at empty.
    // Real F9 lands with 1-3% reserve, more = pilot used less correction.
    const fuelMargin = Math.min(1, this.finalFuelKg / 250_000);

    // Max-Q: 1.0 if under limit, 0 if over by 50%, linear between
    const qOver = this.peakQ / Scorer.Q_LIMIT_PA;
    const maxQ = qOver < 1 ? 1 : Math.max(0, 1 - (qOver - 1) * 2);

    // Smooth attitude: lower integral = better. Typical values 30-300.
    // 30 = perfect, 300 = wild ride. Map exponentially.
    const smoothAttitude = Math.max(0, 1 - (this.attitudeIntegral - 30) / 270);

    // G-load: 0 seconds over 6g = 1.0; >5 seconds = 0.
    const gLoad = Math.max(0, 1 - this.gLoadIntegral / 5);

    // Weighted total
    const total =
      0.35 * landingAccuracy +
      0.20 * fuelMargin +
      0.15 * maxQ +
      0.20 * smoothAttitude +
      0.10 * gLoad;

    let grade: ScoreBreakdown['grade'];
    if (!caught) grade = 'F';
    else if (total > 0.9) grade = 'A';
    else if (total > 0.75) grade = 'B';
    else if (total > 0.6) grade = 'C';
    else grade = 'D';

    return { landingAccuracy, fuelMargin, maxQ, smoothAttitude, gLoad, total, grade };
  }
}
