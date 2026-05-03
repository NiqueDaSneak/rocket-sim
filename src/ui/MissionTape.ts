import type { Sim } from '../sim/Sim';

/**
 * Scrolling mission ribbon (B2).
 *
 * Shows the upcoming flight events as a horizontal timeline anchored at "now".
 * Each event has a nominal T+ time, a label, and an action mode:
 *   - 'auto'   — fires automatically when the sim transitions into the matching phase
 *   - 'prompt' — user is prompted to press a key inside a 3s window; if they miss it,
 *                the autopilot fires it on schedule and we annotate "AUTO"
 *
 * The ribbon also displays late/early offsets for events whose actual phase time
 * diverged from the nominal prediction (e.g. "+12s late").
 *
 * Today only STAGE_SEP is a user-prompt event (key: X).
 */

type ActionMode = 'auto' | 'prompt';

interface MissionEvent {
  /** Nominal T+ time in seconds when this event is expected. */
  nominalT: number;
  /** Human label shown on the ribbon. */
  label: string;
  /** Auto-fire vs user-prompt. */
  mode: ActionMode;
  /** For user-prompt events: the keyboard key to advertise + listen for. */
  promptKey?: string;
  /** For user-prompt events: short description shown on the prompt badge. */
  promptHint?: string;
  /** Sim phase that means "this event happened". Used to record actualT. */
  matchPhase: string;
  /** Optional helper to pull the trigger when prompt is hit. */
  fire?: (sim: Sim) => void;
  /** Filled when the matching phase is observed (sim.tPlus when it transitioned). */
  actualT?: number;
  /** Marked true when fire() ran (for prompt events) so we don't double-fire. */
  fired?: boolean;
  /** Marked true once the prompt window has elapsed and the autopilot took over. */
  autoTaken?: boolean;
}

const NOMINAL_EVENTS = (): MissionEvent[] => [
  { nominalT:   0, label: 'LIFTOFF',         mode: 'auto',   matchPhase: 'LIFTOFF' },
  { nominalT:  30, label: 'PITCHOVER',       mode: 'auto',   matchPhase: 'PITCHOVER' },
  { nominalT:  60, label: 'MAX-Q',           mode: 'auto',   matchPhase: 'MAXQ' },
  { nominalT: 150, label: 'MECO',            mode: 'auto',   matchPhase: 'MECO' },
  {
    nominalT: 152,
    label: 'STAGE SEP',
    mode: 'prompt',
    promptKey: 'X',
    promptHint: '[X] STAGE',
    matchPhase: 'STAGE_SEP',
    fire: (sim) => sim.stage(),
  },
  { nominalT: 170, label: 'BOOSTBACK',       mode: 'auto',   matchPhase: 'BOOSTBACK' },
  { nominalT: 240, label: 'ENTRY BURN',      mode: 'auto',   matchPhase: 'ENTRY_BURN' },
  { nominalT: 285, label: 'LANDING BURN',    mode: 'auto',   matchPhase: 'LANDING_BURN' },
  { nominalT: 300, label: 'CATCH',           mode: 'auto',   matchPhase: 'CAUGHT' },
];

/** Color per phase, mirrored loosely from Hud.ts so the two read consistently. */
function colorFor(label: string): string {
  switch (label) {
    case 'LIFTOFF':
    case 'PITCHOVER':
    case 'MAX-Q':
    case 'MECO':
    case 'STAGE SEP':       return '#7ee787';
    case 'BOOSTBACK':       return '#79c0ff';
    case 'ENTRY BURN':
    case 'LANDING BURN':    return '#ffa657';
    case 'CATCH':           return '#d2a8ff';
    default:                return '#bbb';
  }
}

const PROMPT_LEAD_SEC = 3;          // how early we throb the [X] glyph before nominal time
const PROMPT_LATE_TOLERANCE = 1.5;  // how late after nominal before we declare "AUTO took over"
const RIBBON_SECONDS_VISIBLE = 30;  // how much T+ time fits in the ribbon viewport

export class MissionTape {
  private el!: HTMLElement;
  private events: MissionEvent[] = NOMINAL_EVENTS();
  private prevPhase = '';
  private boundKey = (e: KeyboardEvent) => this.onKey(e);

  /** Last rendered string — skips DOM writes when nothing changed. */
  private lastRender = '';

  constructor(public sim: Sim) {
    this.el = document.getElementById('mission-tape')!;
    if (!this.el) {
      throw new Error('MissionTape: #mission-tape element missing from DOM');
    }
    window.addEventListener('keydown', this.boundKey);
  }

  destroy() {
    window.removeEventListener('keydown', this.boundKey);
  }

  private onKey(e: KeyboardEvent) {
    // Look for an unfired prompt event whose window is open and whose key matches.
    for (const ev of this.events) {
      if (ev.mode !== 'prompt') continue;
      if (ev.fired) continue;
      if (!ev.promptKey) continue;
      const matches = (e.code === `Key${ev.promptKey.toUpperCase()}`)
        || (e.key.toUpperCase() === ev.promptKey.toUpperCase());
      if (!matches) continue;
      const t = this.sim.tPlus;
      const open = t >= ev.nominalT - PROMPT_LEAD_SEC && t <= ev.nominalT + PROMPT_LATE_TOLERANCE;
      if (!open) continue;
      ev.fire?.(this.sim);
      ev.fired = true;
      return;
    }
  }

  update() {
    this.recordPhaseTransitions();
    this.markAutoTakenWhereNeeded();
    this.draw();
  }

  /** Watch for phase changes and snapshot the actual T+ when each event fires. */
  private recordPhaseTransitions() {
    const phase = this.sim.phase;
    if (phase === this.prevPhase) return;
    this.prevPhase = phase;
    for (const ev of this.events) {
      if (ev.matchPhase === phase && ev.actualT === undefined) {
        ev.actualT = this.sim.tPlus;
        // If a prompt event fired automatically (autopilot stage at MECO) and we
        // never caught a user keypress, treat the prompt as auto-taken.
        if (ev.mode === 'prompt' && !ev.fired) {
          ev.autoTaken = true;
          ev.fired = true;
        }
      }
    }
  }

  /** If a prompt window slipped past without action, mark it auto-taken. */
  private markAutoTakenWhereNeeded() {
    const t = this.sim.tPlus;
    for (const ev of this.events) {
      if (ev.mode !== 'prompt' || ev.fired || ev.autoTaken) continue;
      if (t > ev.nominalT + PROMPT_LATE_TOLERANCE) {
        ev.autoTaken = true;
      }
    }
  }

  private draw() {
    const t = this.sim.tPlus;

    // Ribbon viewport: window centered ~5s ahead of "now". Project each event's
    // nominalT to a percentage along the ribbon.
    const winStart = t - 5;
    const winEnd = winStart + RIBBON_SECONDS_VISIBLE;
    const project = (sec: number) => ((sec - winStart) / (winEnd - winStart)) * 100;

    const markers: string[] = [];
    for (const ev of this.events) {
      const xPct = project(ev.nominalT);
      // Off-screen events are still rendered but clipped via overflow hidden,
      // and we skip far-off ones to keep the DOM tidy.
      if (xPct < -10 || xPct > 110) continue;

      const promptOpen =
        ev.mode === 'prompt' &&
        !ev.fired &&
        t >= ev.nominalT - PROMPT_LEAD_SEC &&
        t <= ev.nominalT + PROMPT_LATE_TOLERANCE;

      const past = ev.actualT !== undefined;
      const slip = past ? (ev.actualT! - ev.nominalT) : null;

      const classes = ['mt-event'];
      if (past) classes.push('past');
      if (promptOpen) classes.push('prompt-open');
      if (ev.autoTaken) classes.push('auto-taken');

      const color = colorFor(ev.label);

      let badge = '';
      if (slip !== null && Math.abs(slip) >= 1) {
        const sign = slip > 0 ? '+' : '';
        badge = `<div class="mt-slip">${sign}${slip.toFixed(0)}s ${slip > 0 ? 'late' : 'early'}</div>`;
      } else if (ev.autoTaken) {
        badge = `<div class="mt-auto">AUTO</div>`;
      } else if (promptOpen && ev.promptHint) {
        badge = `<div class="mt-key">${escapeHtml(ev.promptHint)}</div>`;
      }

      const tLabel = formatTLabel(ev.nominalT);

      markers.push(
        `<div class="${classes.join(' ')}" style="left:${xPct.toFixed(2)}%; --c:${color};">
          <div class="mt-dot"></div>
          <div class="mt-label">${escapeHtml(ev.label)}</div>
          <div class="mt-time">T+${tLabel}</div>
          ${badge}
        </div>`,
      );
    }

    // Vertical "now" indicator.
    const nowPct = project(t);
    const nowMark = `<div class="mt-now" style="left:${nowPct.toFixed(2)}%;"></div>`;

    const html = `
      <div class="mt-track">
        ${nowMark}
        ${markers.join('')}
      </div>
    `;
    if (html === this.lastRender) return;
    this.el.innerHTML = html;
    this.lastRender = html;
  }
}

function formatTLabel(sec: number): string {
  const m = Math.floor(sec / 60).toString().padStart(1, '0');
  const s = (sec % 60).toFixed(0).padStart(2, '0');
  return `${m}:${s}`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
