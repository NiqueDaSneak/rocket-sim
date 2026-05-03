import type { Sim } from '../sim/Sim';
import type { Scorer } from '../sim/Scorer';

/**
 * Post-mission scorecard overlay. Pops up when the Scorer resolves (sim phase
 * becomes CAUGHT or CRASHED). Shows the letter grade + per-component bars +
 * a "[Y] Save replay" + "[R] Restart" hint.
 */
export class Scoreboard {
  private el: HTMLElement;
  private shown = false;

  constructor(public sim: Sim, public scorer: Scorer) {
    let el = document.getElementById('scoreboard');
    if (!el) {
      el = document.createElement('div');
      el.id = 'scoreboard';
      document.body.appendChild(el);
      const style = document.createElement('style');
      style.textContent = `
        #scoreboard {
          position: fixed; inset: 0; display: none; align-items: center;
          justify-content: center; pointer-events: none; z-index: 9;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        #scoreboard.show { display: flex; }
        #scoreboard .sb-card {
          background: rgba(10, 14, 24, 0.92); border: 1px solid #333;
          border-radius: 8px; padding: 28px 36px; min-width: 380px;
          color: #ddd; box-shadow: 0 8px 28px rgba(0,0,0,0.5);
        }
        #scoreboard h2 { margin: 0 0 4px; font-size: 12pt; color: #79c0ff;
                         letter-spacing: 0.2em; text-transform: uppercase; }
        #scoreboard .sb-grade { font-size: 96pt; font-weight: 800;
                                line-height: 1; margin: 8px 0 16px; }
        #scoreboard .sb-grade.A { color: #7ee787; text-shadow: 0 0 24px rgba(126,231,135,0.5); }
        #scoreboard .sb-grade.B { color: #79c0ff; }
        #scoreboard .sb-grade.C { color: #ffa657; }
        #scoreboard .sb-grade.D { color: #ffa657; }
        #scoreboard .sb-grade.F { color: #ff7b72; }
        #scoreboard .sb-row { display: flex; justify-content: space-between;
                              gap: 24px; font-size: 10pt; padding: 4px 0; }
        #scoreboard .sb-bar { width: 160px; height: 8px; background: #222;
                              border-radius: 4px; overflow: hidden; align-self: center; }
        #scoreboard .sb-fill { height: 100%; background: #7ee787;
                               transition: width 600ms ease; }
        #scoreboard .sb-hints { margin-top: 16px; font-size: 9pt; opacity: 0.6;
                                color: #79c0ff; letter-spacing: 0.15em; }
      `;
      document.head.appendChild(style);
    }
    this.el = el;
  }

  update() {
    const breakdown = this.scorer.getBreakdown();
    if (breakdown && !this.shown) {
      this.show(breakdown);
    } else if (!breakdown && this.shown) {
      this.hide();
    }
  }

  private show(b: ReturnType<Scorer['getBreakdown']>) {
    if (!b) return;
    this.shown = true;
    this.el.classList.add('show');
    const bar = (label: string, v: number) => {
      const pct = (v * 100).toFixed(0);
      return `<div class="sb-row"><span>${label}</span>
              <div class="sb-bar"><div class="sb-fill" style="width:${pct}%"></div></div>
              <span>${pct}%</span></div>`;
    };
    this.el.innerHTML = `
      <div class="sb-card">
        <h2>Mission Complete</h2>
        <div class="sb-grade ${b.grade}">${b.grade}</div>
        ${bar('Landing accuracy', b.landingAccuracy)}
        ${bar('Fuel margin',     b.fuelMargin)}
        ${bar('Max-Q stability', b.maxQ)}
        ${bar('Smooth attitude', b.smoothAttitude)}
        ${bar('G-load',          b.gLoad)}
        <div class="sb-hints">[R] RESTART · [Y] SAVE REPLAY</div>
      </div>
    `;
  }

  private hide() {
    this.shown = false;
    this.el.classList.remove('show');
  }
}
