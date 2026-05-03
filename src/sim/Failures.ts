/**
 * Failure injection. Lightweight bag of fault modes that the player (or the
 * mission planner) can flip on. The Sim dispatcher reads these and biases
 * vehicle state accordingly each step.
 *
 * Modes are deliberately simple — the goal is emergent gameplay (autopilot
 * has to recover; or player has to compensate), not a full FMEA.
 */
export class Failures {
  /** Count of engines forcibly disabled. Subtracts from cmd.engines. */
  engineOut = 0;

  /** RCS gas leak rate (kg/s). Drains the cold-gas tank silently. */
  rcsLeakRate = 0;

  /** If !=0, pitch grid fin is stuck at this rad value (overrides PID demand). */
  gridFinStuckPitch = 0;
  /** Same for yaw. */
  gridFinStuckYaw = 0;

  /** When true, gimbal is frozen at last commanded angle. */
  gimbalStuck = false;

  /** Last-commanded gimbal pitch/yaw (cached when stuck = true). */
  lastGimbalPitch = 0;
  lastGimbalYaw = 0;

  reset() {
    this.engineOut = 0;
    this.rcsLeakRate = 0;
    this.gridFinStuckPitch = 0;
    this.gridFinStuckYaw = 0;
    this.gimbalStuck = false;
    this.lastGimbalPitch = 0;
    this.lastGimbalYaw = 0;
  }

  /** Pick a random failure scenario. Used by mission presets / "hard" difficulty. */
  randomize(rng: () => number = Math.random) {
    const r = rng();
    if (r < 0.35) this.engineOut = 1 + Math.floor(rng() * 2); // 1-2 engines out
    else if (r < 0.55) this.rcsLeakRate = 5 + rng() * 10;     // 5-15 kg/s leak
    else if (r < 0.75) {
      this.gridFinStuckPitch = (rng() - 0.5) * 0.3;
      this.gridFinStuckYaw = (rng() - 0.5) * 0.3;
    }
    // else: clean run
  }

  hasAny(): boolean {
    return this.engineOut > 0 || this.rcsLeakRate > 0 ||
           this.gridFinStuckPitch !== 0 || this.gridFinStuckYaw !== 0 ||
           this.gimbalStuck;
  }
}
