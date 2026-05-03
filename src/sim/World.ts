/**
 * Physical constants + atmosphere. Flat-Earth approximation (good for sub-orbital).
 * Distances in meters, time in seconds, mass in kg.
 */
export class World {
  /** Surface gravity m/s² (constant — the sim never gets high enough for 1/r² to matter much). */
  readonly g = 9.80665;

  /** Sea-level air density kg/m³. */
  readonly rho0 = 1.225;

  /** Scale height m (exponential atmosphere). */
  readonly H = 8500;

  /** Density at altitude (m above pad). */
  density(altitude: number): number {
    if (altitude <= 0) return this.rho0;
    return this.rho0 * Math.exp(-altitude / this.H);
  }

  /** Pad ground level (Y=0 plane). */
  readonly groundY = 0;

  /** Tower position (origin offset for visuals). */
  readonly towerX = -65;
  readonly towerZ = 0;
}
