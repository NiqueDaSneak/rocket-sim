import type { Sim } from '../sim/Sim';
import type { Replay, ReplaySnapshot } from '../sim/Replay';

/**
 * Replay scrub-bar overlay (YouTube-style scrubber pinned to the bottom of
 * the screen). Hidden by default. The K key toggles scrub mode:
 *
 *   - On entering scrub mode: snapshot the live timeScale, freeze sim, show bar.
 *   - On exiting scrub mode:  restore the live timeScale, hide bar.
 *
 * Phase color stripes paint the timeline so the user can visually pick out
 * MAXQ / MECO / LANDING_BURN / etc. Phase-transition dots add discrete
 * markers on top of the stripes.
 *
 * IMPORTANT: this listens for K via `keydown` in the capture phase.
 * `Input.ts` does NOT bind K, so there's no conflict — but if a future
 * change adds a K handler in `Input.ts`, scrub mode will fight with it.
 * Keep K reserved for this overlay.
 */
export class ScrubBar {
  private el!: HTMLElement;
  private trackEl!: HTMLElement;
  private stripesEl!: HTMLElement;
  private markersEl!: HTMLElement;
  private handleEl!: HTMLElement;
  private labelEl!: HTMLElement;

  private active = false;
  /** Cached pre-scrub timeScale so we can restore it on exit. */
  private savedTimeScale = 1;
  /** Current scrub position as a normalized [0, 1] over the recorded window. */
  private cursor = 1;
  private dragging = false;

  /** Last styled HTML for stripes/markers — skip DOM writes when unchanged. */
  private lastStyleSig = '';

  constructor(public sim: Sim, public replay: Replay) {
    this.ensureStyle();
    this.ensureDom();
    window.addEventListener('keydown', (e) => this.onKey(e), true /* capture */);
  }

  /** Step the bar's display. Call from rAF loop. */
  update(): void {
    if (!this.active) return;
    this.draw();
  }

  show(): void {
    if (this.active) return;
    this.active = true;
    this.savedTimeScale = this.sim.timeScale || 1;
    this.sim.timeScale = 0;
    this.el.style.display = 'block';
    // Default cursor at the latest sample.
    this.cursor = 1;
    this.applyCursor();
  }

  hide(): void {
    if (!this.active) return;
    this.active = false;
    this.dragging = false;
    this.el.style.display = 'none';
    // Restore live sim — but never restore to 0 (would freeze forever).
    this.sim.timeScale = this.savedTimeScale > 0 ? this.savedTimeScale : 1;
  }

  // ---------- internals ----------

  private onKey(e: KeyboardEvent): void {
    if (e.code !== 'KeyK') return;
    e.stopPropagation();
    if (this.active) this.hide();
    else this.show();
  }

  private ensureStyle(): void {
    if (document.getElementById('scrubbar-style')) return;
    const style = document.createElement('style');
    style.id = 'scrubbar-style';
    style.textContent = `
      #scrubbar { position: fixed; left: 24px; right: 24px; bottom: 56px;
                  height: 80px; background: rgba(0,0,0,0.78);
                  border: 1px solid #222; border-radius: 6px;
                  padding: 10px 14px; box-sizing: border-box;
                  display: none; z-index: 8;
                  font-size: 11px; color: #ddd;
                  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
      #scrubbar .sb-label { display: flex; justify-content: space-between;
                            margin-bottom: 6px; opacity: 0.75; letter-spacing: 0.04em; }
      #scrubbar .sb-label .sb-tag { color: #7ee787; font-weight: 600; }
      #scrubbar .sb-track { position: relative; height: 36px; cursor: pointer;
                            background: #111; border-radius: 3px;
                            overflow: hidden; user-select: none; }
      #scrubbar .sb-stripes { position: absolute; inset: 0; }
      #scrubbar .sb-stripe { position: absolute; top: 0; bottom: 0; }
      #scrubbar .sb-markers { position: absolute; inset: 0; pointer-events: none; }
      #scrubbar .sb-marker { position: absolute; top: 4px; bottom: 4px; width: 2px;
                             background: #fff; opacity: 0.55;
                             box-shadow: 0 0 4px rgba(255,255,255,0.5); }
      #scrubbar .sb-marker .sb-marker-label { position: absolute; top: -10px;
                                              left: 4px; font-size: 9px;
                                              color: #ddd; white-space: nowrap;
                                              opacity: 0.65; }
      #scrubbar .sb-handle { position: absolute; top: -4px; bottom: -4px;
                             width: 4px; background: #79c0ff;
                             box-shadow: 0 0 8px rgba(121,192,255,0.8);
                             transform: translateX(-50%); pointer-events: none; }
    `;
    document.head.appendChild(style);
  }

  private ensureDom(): void {
    let root = document.getElementById('scrubbar');
    if (!root) {
      root = document.createElement('div');
      root.id = 'scrubbar';
      root.innerHTML = `
        <div class="sb-label">
          <span class="sb-tag">REPLAY [K] EXIT</span>
          <span class="sb-info">--</span>
        </div>
        <div class="sb-track">
          <div class="sb-stripes"></div>
          <div class="sb-markers"></div>
          <div class="sb-handle" style="left: 100%"></div>
        </div>
      `;
      document.body.appendChild(root);
    }
    this.el = root;
    this.trackEl = root.querySelector('.sb-track') as HTMLElement;
    this.stripesEl = root.querySelector('.sb-stripes') as HTMLElement;
    this.markersEl = root.querySelector('.sb-markers') as HTMLElement;
    this.handleEl = root.querySelector('.sb-handle') as HTMLElement;
    this.labelEl = root.querySelector('.sb-info') as HTMLElement;

    const onPos = (clientX: number) => {
      const r = this.trackEl.getBoundingClientRect();
      const u = (clientX - r.left) / Math.max(1, r.width);
      this.cursor = Math.min(1, Math.max(0, u));
      this.applyCursor();
    };
    this.trackEl.addEventListener('mousedown', (e) => {
      this.dragging = true;
      onPos(e.clientX);
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      onPos(e.clientX);
    });
    window.addEventListener('mouseup', () => {
      this.dragging = false;
    });
  }

  /** Convert the current cursor position into a snapshot and apply it. */
  private applyCursor(): void {
    const info = this.replay.getInfo();
    if (info.count === 0) return;
    const t = info.firstT + this.cursor * info.durationS;
    const snap = this.replay.sampleAt(t);
    if (snap) this.replay.apply(snap);
  }

  private draw(): void {
    const info = this.replay.getInfo();
    if (info.count === 0) {
      this.labelEl.textContent = 'no replay data';
      this.handleEl.style.left = `${this.cursor * 100}%`;
      return;
    }

    const t = info.firstT + this.cursor * info.durationS;
    this.labelEl.textContent = `T+${formatT(t)}  (${info.durationS.toFixed(0)}s recorded)`;
    this.handleEl.style.left = `${this.cursor * 100}%`;

    // Re-render stripes only when the recording grew. Cheap signature: count + duration.
    const sig = `${info.count}|${info.firstT.toFixed(1)}|${info.lastT.toFixed(1)}`;
    if (sig === this.lastStyleSig) return;
    this.lastStyleSig = sig;

    this.renderStripesAndMarkers(info);
  }

  /** Walk the buffer once to build phase-color stripes and transition dots. */
  private renderStripesAndMarkers(info: { firstT: number; lastT: number; count: number }): void {
    const span = Math.max(0.01, info.lastT - info.firstT);
    const stripes: string[] = [];
    const markers: string[] = [];

    let prevPhase = '';
    let segStartU = 0;
    let lastSnapU = 0;

    // Walk samples in oldest→newest order. Read them via `sampleAt` would
    // be O(N log N); we sample at fixed intervals instead so the stripe
    // generation is O(N).
    const STEP = Math.max(1, Math.floor(info.count / 600)); // cap stripes ~600
    let prevSnap: ReplaySnapshot | null = null;
    for (let i = 0; i < info.count; i += STEP) {
      const t = info.firstT + (i / Math.max(1, info.count - 1)) * span;
      const snap = this.replay.sampleAt(t);
      if (!snap) continue;
      const u = (snap.tPlus - info.firstT) / span;
      if (snap.phase !== prevPhase) {
        if (prevPhase !== '') {
          stripes.push(stripeHtml(prevPhase, segStartU, u));
          markers.push(markerHtml(prevPhase, snap.phase, u));
        }
        prevPhase = snap.phase;
        segStartU = u;
      }
      prevSnap = snap;
      lastSnapU = u;
    }
    // Final segment up to lastSnapU.
    if (prevPhase !== '' && prevSnap) {
      stripes.push(stripeHtml(prevPhase, segStartU, Math.max(lastSnapU, segStartU)));
    }

    this.stripesEl.innerHTML = stripes.join('');
    this.markersEl.innerHTML = markers.join('');
  }
}

function colorForPhase(phase: string): string {
  switch (phase) {
    case 'PRELAUNCH':       return '#444';
    case 'LIFTOFF':         return '#7ee787';
    case 'PITCHOVER':       return '#84e08c';
    case 'MAXQ':            return '#ffa657';
    case 'MECO':            return '#d2a8ff';
    case 'STAGE_SEP':       return '#79c0ff';
    case 'BOOSTBACK':       return '#79c0ff';
    case 'COAST':           return '#666';
    case 'ENTRY_BURN':      return '#ffa657';
    case 'LANDING_BURN':    return '#ff7b72';
    case 'CATCH_APPROACH':  return '#d2a8ff';
    case 'CAUGHT':          return '#7ee787';
    case 'CRASHED':         return '#ff5e5e';
    default:                return '#555';
  }
}

function stripeHtml(phase: string, u0: number, u1: number): string {
  const left = (u0 * 100).toFixed(2);
  const w = Math.max(0, (u1 - u0) * 100).toFixed(2);
  return `<div class="sb-stripe" style="left:${left}%; width:${w}%; background:${colorForPhase(phase)}; opacity:0.55;"></div>`;
}

function markerHtml(prev: string, next: string, u: number): string {
  const left = (u * 100).toFixed(2);
  const label = next.replace('_', ' ');
  return `<div class="sb-marker" style="left:${left}%;"><span class="sb-marker-label">${escapeHtml(label)}</span></div>`;
}

function formatT(sec: number): string {
  const sign = sec < 0 ? '-' : '';
  const a = Math.abs(sec);
  const m = Math.floor(a / 60);
  const s = (a - m * 60).toFixed(0).padStart(2, '0');
  return `${sign}${m}:${s}`;
}

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
