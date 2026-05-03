import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

/**
 * Full mission integration: launch → ... → catch attempt. We just check that
 * the sim runs through phases without locking up and ends in either CAUGHT or
 * CRASHED. Both are acceptable outcomes — what matters is the mission progresses.
 */
test('full mission runs end-to-end (CAUGHT or CRASHED)', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.6, 0.15, 600);
    (window as any).__sim.sim.timeScale = 32;
  });
  await page.keyboard.press('Space');

  const phases = new Set<string>();
  let last = 'PRELAUNCH';
  let resolved = false;
  for (let i = 0; i < 250; i++) {
    const p = await page.evaluate(() => {
      const s = (window as any).__sim.sim;
      return {
        phase: s.phase, t: s.tPlus, alt: s.vehicle.altitude(),
        x: s.vehicle.body.position.x, y: s.vehicle.body.position.y,
        vy: s.vehicle.body.velocity.y, fuel: s.vehicle.fuelBooster,
      };
    });
    phases.add(p.phase);
    if (p.phase !== last) {
      console.log(`[t=${p.t.toFixed(1)}] ${last} → ${p.phase} alt=${(p.alt/1000).toFixed(2)}km x=${p.x.toFixed(0)} vy=${p.vy.toFixed(1)} fuel=${(p.fuel/1000).toFixed(0)}t`);
      last = p.phase;
    }
    // Periodic logging within long phases
    if (p.phase === 'LANDING_BURN' && i % 8 === 0) {
      console.log(`  ... t=${p.t.toFixed(1)} alt=${p.alt.toFixed(0)}m x=${p.x.toFixed(1)} vy=${p.vy.toFixed(1)} fuel=${(p.fuel/1000).toFixed(0)}t`);
    }
    if (p.phase === 'CAUGHT' || p.phase === 'CRASHED') { resolved = true; break; }
    await page.waitForTimeout(150);
  }

  await page.screenshot({ path: path.join(ART, '11-mission-end.png') });
  expect(resolved).toBe(true);
  expect(phases.has('LIFTOFF')).toBe(true);
  expect(phases.has('STAGE_SEP') || phases.has('BOOSTBACK')).toBe(true);
});
