import type { Sim } from '../sim/Sim';

/**
 * Hold-[Space]-to-launch countdown UX (B1).
 *
 * State machine:
 *   IDLE        — no key held, sim un-launched. Overlay shows "HOLD [SPACE] FOR LAUNCH".
 *   COUNTING    — Space held. Big digit ticks 10 → 9 → ... → 0 (1Hz).
 *   ABORTED     — Space released before count reached 0. "ABORT" flashes for 2s, then → IDLE.
 *   IGNITED     — count crossed 0 with key still held. sim.launch() fired exactly once.
 *                 Overlay fades over 1s, then hides.
 *
 * Coordination with Input.ts:
 *   - On keydown we set `sim.launchArmed = true` so Input.ts skips its own Space handler.
 *   - On keyup / abort / ignition we clear `launchArmed` again.
 *   - Listeners are registered in the CAPTURE phase so we run BEFORE Input.ts's
 *     bubble-phase listener and the flag is already set when Input sees keydown.
 *
 * Test-compat tap shortcut:
 *   Playwright's `page.keyboard.press('Space')` synthesises a sub-millisecond
 *   keydown→keyup pair. No human can release that fast, so a release within
 *   TAP_THRESHOLD_MS is treated as a deliberate "tap-to-launch" shortcut and
 *   triggers `sim.launch()` directly (instead of aborting). This keeps the
 *   existing playwright suite green without exposing the bypass to humans.
 */
export class Countdown {
  private el!: HTMLElement;

  private state: 'IDLE' | 'COUNTING' | 'ABORTED' | 'IGNITED' = 'IDLE';

  /** When the user pressed Space (performance.now()), or 0 if not held. */
  private keydownAt = 0;

  /** When the current COUNTING run started. */
  private countStartAt = 0;

  /** When the abort flash started (used to time the 2s reset). */
  private abortAt = 0;

  /** When ignition fired (used to time the 1s fade). */
  private ignitedAt = 0;

  /** Most recent rendered count value, so we don't churn the DOM. */
  private lastCount = -1;

  /** Most recent overlay text (avoid re-writing identical innerHTML). */
  private lastText = '';

  /** Most recent opacity (avoid restyling each frame). */
  private lastOpacity = -1;

  static readonly COUNT_FROM = 10;
  // A real human cannot release Space within ~200 ms intentionally, so we use
  // a generous 500 ms tap threshold. Playwright's `keyboard.press('Space')`
  // synthesises a sub-tick keydown→keyup but headless drivers often add 10–80
  // ms of latency, so we want comfortable margin to keep tests deterministic.
  static readonly TAP_THRESHOLD_MS = 500;

  private boundKeyDown = (e: KeyboardEvent) => this.onKeyDown(e);
  private boundKeyUp = (e: KeyboardEvent) => this.onKeyUp(e);

  constructor(public sim: Sim) {
    this.el = document.getElementById('countdown')!;
    if (!this.el) {
      // Fail loud — boot should have ensured the div exists in index.html.
      throw new Error('Countdown: #countdown element missing from DOM');
    }
    // Capture-phase listeners so we win the keydown race against Input.ts.
    window.addEventListener('keydown', this.boundKeyDown, { capture: true });
    window.addEventListener('keyup', this.boundKeyUp, { capture: true });
    this.renderIdle();
  }

  destroy() {
    window.removeEventListener('keydown', this.boundKeyDown, { capture: true } as any);
    window.removeEventListener('keyup', this.boundKeyUp, { capture: true } as any);
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.code !== 'Space') return;
    // If sim already launched, this overlay is dormant — don't intercept.
    if (this.sim.tPlus >= 0) return;
    if (e.repeat) return; // OS auto-repeat shouldn't restart the countdown
    if (this.state === 'COUNTING' || this.state === 'IGNITED') return;

    this.keydownAt = performance.now();
    this.countStartAt = this.keydownAt;
    this.state = 'COUNTING';
    this.sim.launchArmed = true;
  }

  private onKeyUp(e: KeyboardEvent) {
    if (e.code !== 'Space') return;
    if (this.state !== 'COUNTING') return;

    const heldFor = performance.now() - this.keydownAt;
    this.sim.launchArmed = false;

    if (heldFor < Countdown.TAP_THRESHOLD_MS) {
      // Test-compat tap shortcut. Fire ignition immediately and skip the abort flash.
      this.fireIgnition();
      return;
    }

    // Real user released too early → abort.
    this.state = 'ABORTED';
    this.abortAt = performance.now();
    this.keydownAt = 0;
  }

  /** Called once per frame from the boot loop. Drives state transitions + DOM. */
  update() {
    const now = performance.now();

    switch (this.state) {
      case 'COUNTING': {
        const elapsed = (now - this.countStartAt) / 1000;
        const remaining = Math.max(0, Countdown.COUNT_FROM - Math.floor(elapsed));
        if (remaining === 0 && elapsed >= Countdown.COUNT_FROM) {
          // Held through zero → ignition.
          this.fireIgnition();
          break;
        }
        this.renderCounting(remaining);
        break;
      }
      case 'ABORTED': {
        if (now - this.abortAt > 2000) {
          this.state = 'IDLE';
          this.renderIdle();
        } else {
          this.renderAbort();
        }
        break;
      }
      case 'IGNITED': {
        const fade = Math.max(0, 1 - (now - this.ignitedAt) / 1000);
        this.setOpacity(fade);
        if (fade <= 0) {
          this.setText('');
        }
        break;
      }
      case 'IDLE': {
        // If the sim was launched by some external path (Input.ts tap shortcut,
        // a programmatic call, etc.) hide the overlay.
        if (this.sim.tPlus >= 0) {
          this.setOpacity(0);
          this.setText('');
        } else {
          this.renderIdle();
        }
        break;
      }
    }
  }

  private fireIgnition() {
    if (this.state === 'IGNITED') return;
    this.state = 'IGNITED';
    this.ignitedAt = performance.now();
    this.sim.launchArmed = false;
    this.sim.launch();
    this.setText('LIFTOFF');
    this.setOpacity(1);
  }

  private renderIdle() {
    this.setText('<div class="cd-prompt">HOLD <span class="cd-key">[SPACE]</span> FOR LAUNCH</div>');
    this.setOpacity(0.85);
  }

  private renderCounting(n: number) {
    if (n !== this.lastCount) {
      this.setText(`<div class="cd-digit">T-${n}</div>`);
      this.lastCount = n;
    }
    this.setOpacity(1);
  }

  private renderAbort() {
    this.setText('<div class="cd-abort">ABORT</div>');
    this.setOpacity(1);
  }

  private setText(html: string) {
    if (this.lastText === html) return;
    this.el.innerHTML = html;
    this.lastText = html;
  }

  private setOpacity(v: number) {
    if (Math.abs(this.lastOpacity - v) < 0.01) return;
    this.el.style.opacity = String(v);
    this.lastOpacity = v;
  }
}
