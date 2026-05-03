import type { Sim } from '../sim/Sim';
import { MISSION_PRESETS, findPreset } from '../sim/MissionPresets';

/**
 * Mission Planner overlay. Tab opens it (only in PRELAUNCH phase). Shows
 * preset cards. Clicking a preset applies it and closes the modal. v1: just
 * presets. Sliders for fuel/payload/weather are deferred to v2.
 */
export class MissionPlanner {
  private el: HTMLElement;
  private isOpen = false;

  constructor(public sim: Sim) {
    let el = document.getElementById('mission-planner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'mission-planner';
      document.body.appendChild(el);
      const style = document.createElement('style');
      style.textContent = `
        #mission-planner {
          position: fixed; inset: 0; display: none; align-items: center;
          justify-content: center; background: rgba(0,0,0,0.7); z-index: 8;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          pointer-events: auto;
        }
        #mission-planner.show { display: flex; }
        #mission-planner .mp-card {
          background: rgba(10, 14, 24, 0.96); border: 1px solid #333;
          border-radius: 8px; padding: 24px 28px; min-width: 480px;
          max-width: 720px; color: #ddd;
        }
        #mission-planner h2 { margin: 0 0 14px; font-size: 14pt; color: #79c0ff;
                              letter-spacing: 0.15em; text-transform: uppercase; }
        #mission-planner .mp-grid { display: grid; gap: 8px;
                                    grid-template-columns: 1fr 1fr; }
        #mission-planner .mp-preset {
          background: rgba(40, 50, 70, 0.5); border: 1px solid #333;
          border-radius: 4px; padding: 12px 14px; cursor: pointer;
          transition: border-color 200ms, background 200ms;
        }
        #mission-planner .mp-preset:hover {
          border-color: #79c0ff; background: rgba(60, 80, 110, 0.4);
        }
        #mission-planner .mp-name { font-weight: 600; color: #7ee787;
                                    margin-bottom: 4px; }
        #mission-planner .mp-desc { font-size: 9.5pt; opacity: 0.75;
                                    line-height: 1.35; }
        #mission-planner .mp-foot { margin-top: 14px; font-size: 9pt;
                                    opacity: 0.55; color: #79c0ff;
                                    letter-spacing: 0.15em; }
      `;
      document.head.appendChild(style);
    }
    this.el = el;
    this.render();

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab' && this.sim.phase === 'PRELAUNCH') {
        e.preventDefault();
        this.toggle();
      } else if (e.code === 'Escape' && this.isOpen) {
        this.close();
      }
    });
  }

  toggle() { this.isOpen ? this.close() : this.open(); }

  open() {
    this.isOpen = true;
    this.el.classList.add('show');
    this.render();
  }

  close() {
    this.isOpen = false;
    this.el.classList.remove('show');
  }

  update() {
    // Auto-close if phase advances past PRELAUNCH
    if (this.isOpen && this.sim.phase !== 'PRELAUNCH') this.close();
  }

  private render() {
    const cards = MISSION_PRESETS.map((p) => `
      <div class="mp-preset" data-id="${p.id}">
        <div class="mp-name">${p.name}</div>
        <div class="mp-desc">${p.description}</div>
      </div>
    `).join('');

    this.el.innerHTML = `
      <div class="mp-card">
        <h2>Mission Planner</h2>
        <div class="mp-grid">${cards}</div>
        <div class="mp-foot">[CLICK] APPLY · [ESC] CANCEL · [TAB] TOGGLE</div>
      </div>
    `;

    this.el.querySelectorAll('.mp-preset').forEach((node) => {
      node.addEventListener('click', () => {
        const id = (node as HTMLElement).dataset.id;
        if (!id) return;
        const preset = findPreset(id);
        if (preset) preset.apply(this.sim);
        this.close();
      });
    });
  }
}
