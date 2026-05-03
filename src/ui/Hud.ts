import type { Sim } from '../sim/Sim';
import type { Renderer } from '../render/Renderer';

export class Hud {
  private el: HTMLElement;
  private lastUpdate = 0;
  private view?: Renderer;

  constructor(public sim: Sim, view?: Renderer) {
    this.el = document.getElementById('hud')!;
    this.view = view;
  }

  update() {
    const now = performance.now();
    if (now - this.lastUpdate < 50) return;
    this.lastUpdate = now;

    const v = this.sim.vehicle;
    const tFmt = formatT(this.sim.tPlus);
    const altM = v.altitude();
    const altKm = (altM / 1000).toFixed(2);
    const speedKms = (v.speed() / 1000).toFixed(3);
    const fuelB = (v.fuelBooster / 1000).toFixed(0);
    const fuelS = (v.fuelShip / 1000).toFixed(0);
    const massT = (v.mass() / 1000).toFixed(1);
    const thr = (v.throttle * 100).toFixed(0);

    // Horizon distance: √(2·R·h) where R = Earth radius and h = altitude.
    // This is "how far you can see" before the curve drops below the horizon.
    // At ISS altitude (~408 km) it's ~2,300 km. ISS-altitude tag shows when
    // the booster/ship reaches comparable orbital territory.
    const horizonKm = altM > 100
      ? Math.sqrt(2 * 6_378_000 * altM) / 1000
      : 0;
    const horizonRow = horizonKm > 1
      ? `<div class="row"><span>horizon</span><span>${horizonKm.toFixed(0)} km</span></div>`
      : '';
    const altReference = altM > 50_000
      ? altReferenceLabel(altM)
      : '';
    const altRefRow = altReference
      ? `<div class="row" style="color:#79c0ff;opacity:0.7"><span>≈</span><span>${altReference}</span></div>`
      : '';

    const phaseColor = this.colorForPhase(this.sim.phase);
    const camLabel = ['ext', 'chase', 'tower', 'free', 'director'][(this.view?.cameraMode ?? 1) - 1] ?? 'ext';

    const tBias = this.sim.throttleBias;
    const eBias = this.sim.enginesBias;
    const overrideRow = (tBias !== 0 || eBias !== 0)
      ? `<div class="row" style="color:#ffa657"><span>override</span><span>${tBias >= 0 ? '+' : ''}${(tBias * 100).toFixed(0)}% · ${eBias >= 0 ? '+' : ''}${eBias} eng</span></div>`
      : '';

    this.el.innerHTML = `
      <div class="phase" style="color:${phaseColor}">${this.sim.phase}  T${tFmt}  ×${this.sim.timeScale.toFixed(2)}</div>
      <div class="row"><span>alt</span><span>${altKm} km</span></div>
      ${horizonRow}
      ${altRefRow}
      <div class="row"><span>speed</span><span>${speedKms} km/s</span></div>
      <div class="row"><span>mass</span><span>${massT} t</span></div>
      <div class="row"><span>throttle</span><span>${thr}%</span></div>
      <div class="row"><span>fuel B/S</span><span>${fuelB} / ${fuelS} t</span></div>
      <div class="row"><span>engines</span><span>${v.engines.active}/33</span></div>
      <div class="row"><span>staged</span><span>${v.staged ? 'yes' : 'no'}</span></div>
      <div class="row"><span>cam · time</span><span>${camLabel} · ×${this.sim.timeScale.toFixed(2)}</span></div>
      ${overrideRow}
    `;
  }

  private colorForPhase(p: string): string {
    switch (p) {
      case 'PRELAUNCH': return '#7ee787';
      case 'LIFTOFF':
      case 'PITCHOVER':
      case 'MAXQ':
      case 'MECO':
      case 'STAGE_SEP': return '#7ee787';
      case 'BOOSTBACK':
      case 'COAST': return '#79c0ff';
      case 'ENTRY_BURN':
      case 'LANDING_BURN': return '#ffa657';
      case 'CATCH_APPROACH': return '#d2a8ff';
      case 'CAUGHT': return '#7ee787';
      case 'CRASHED': return '#ff7b72';
      default: return '#bbb';
    }
  }
}

function formatT(t: number): string {
  const sign = t < 0 ? '-' : '+';
  const a = Math.abs(t);
  const m = Math.floor(a / 60).toString().padStart(2, '0');
  const s = (a % 60).toFixed(1).padStart(4, '0');
  return `${sign}${m}:${s}`;
}

/** "You're at this altitude — that's roughly X." Real-world reference points. */
function altReferenceLabel(altM: number): string {
  if (altM > 350_000) return 'ISS orbit';
  if (altM > 200_000) return 'low-orbit insertion';
  if (altM > 100_000) return 'Karman line';
  if (altM > 80_000) return 'mesopause';
  if (altM > 50_000) return 'stratopause';
  return '';
}
