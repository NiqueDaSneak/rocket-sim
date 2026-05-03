import type { Sim } from '../sim/Sim';

/**
 * Tactical assist prompts (B3).
 *
 * Active during CATCH_APPROACH and the last ~10 s of LANDING_BURN. Surfaces a
 * single hint at a time based on which axis looks most off-nominal:
 *
 *   - Lateral velocity too high           → "[SHIFT+↓] DAMP THROTTLE"
 *   - Sinking too fast vertically         → "[SHIFT+↑] LIFT"
 *   - Engine count clearly off-nominal    → "[-/=] ENGINES"
 *
 * These are HINTS only — the autopilot keeps flying and the bias keys merely
 * nudge its commands. We deliberately show ONE prompt at a time so the player
 * has a clear signal instead of a wall of advice.
 */

interface PromptItem {
  /** Short id, used purely for change-detection to avoid re-rendering DOM. */
  id: string;
  /** Color class — matches the rocket-sim palette. */
  level: 'info' | 'warn' | 'danger';
  /** Inner HTML content. */
  text: string;
}

const LANDING_BURN_TAIL_SEC = 10; // how late in LANDING_BURN we start hinting

export class TacticalPrompts {
  private el!: HTMLElement;
  private lastId = '';
  private lastVisible = false;

  constructor(public sim: Sim) {
    this.el = document.getElementById('tactical-prompts')!;
    if (!this.el) {
      throw new Error('TacticalPrompts: #tactical-prompts element missing from DOM');
    }
  }

  update() {
    const prompt = this.pickPrompt();
    if (!prompt) {
      if (this.lastVisible) {
        this.el.style.opacity = '0';
        this.el.innerHTML = '';
        this.lastVisible = false;
        this.lastId = '';
      }
      return;
    }
    if (prompt.id !== this.lastId) {
      this.el.innerHTML = `<div class="tp-card tp-${prompt.level}">${prompt.text}</div>`;
      this.lastId = prompt.id;
    }
    if (!this.lastVisible) {
      this.el.style.opacity = '1';
      this.lastVisible = true;
    }
  }

  /** Decide which (if any) prompt to surface this frame. */
  private pickPrompt(): PromptItem | null {
    const sim = this.sim;
    const phase = sim.phase;

    const inCatchApproach = phase === 'CATCH_APPROACH';
    const v = sim.vehicle;
    const baseAlt = v.altitude();
    const inLandingTail = phase === 'LANDING_BURN' && baseAlt < 800; // ~ last 10s of descent
    if (!inCatchApproach && !inLandingTail) return null;

    const vy = v.body.velocity.y;
    const vxz = Math.hypot(v.body.velocity.x, v.body.velocity.z);
    const activeEngines = v.engines.active;

    // Threshold tuning is heuristic — tied to the catch-window numbers in
    // Sim.checkCatch (lateral < 5, vy ∈ (-8, 0)). We trigger before those
    // get violated so the player has time to react.
    const LATERAL_DANGER = 4;
    const SINK_DANGER = -7;        // vy < SINK_DANGER → too fast down
    const ENGINES_NOMINAL_LO = 3;
    const ENGINES_NOMINAL_HI = 13;

    // Compute "severity" per candidate hint and surface the worst.
    type Cand = PromptItem & { severity: number };
    const cands: Cand[] = [];

    if (vxz > LATERAL_DANGER) {
      cands.push({
        id: 'lateral',
        level: 'warn',
        text: `<span class="tp-key">[SHIFT+↓]</span> DAMP THROTTLE — lateral ${vxz.toFixed(1)} m/s`,
        severity: vxz - LATERAL_DANGER,
      });
    }
    if (vy < SINK_DANGER) {
      cands.push({
        id: 'lift',
        level: 'danger',
        text: `<span class="tp-key">[SHIFT+↑]</span> LIFT — sinking ${(-vy).toFixed(1)} m/s`,
        severity: SINK_DANGER - vy,
      });
    }
    if (activeEngines > 0 && (activeEngines < ENGINES_NOMINAL_LO || activeEngines > ENGINES_NOMINAL_HI)) {
      const off = activeEngines < ENGINES_NOMINAL_LO
        ? `low (${activeEngines})`
        : `high (${activeEngines})`;
      cands.push({
        id: 'engines',
        level: 'info',
        text: `<span class="tp-key">[-/=]</span> ENGINES — ${off}`,
        severity: 0.5, // engine count drift is the lowest-priority hint
      });
    }

    if (cands.length === 0) return null;

    // Highest severity wins.
    cands.sort((a, b) => b.severity - a.severity);
    const top = cands[0]!;
    return { id: top.id, level: top.level, text: top.text };
  }
}
