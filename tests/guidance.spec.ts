import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

async function snap(page: import('@playwright/test').Page, name: string) {
  await page.screenshot({ path: path.join(ART, name) });
}

test('phase progression: liftoff → pitchover → maxq → meco → stage_sep', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.6, 0.15, 800);
    (window as any).__sim.sim.timeScale = 16;
  });
  await page.keyboard.press('Space');

  const seen = new Set<string>();
  let preBoostbackVx = 0;
  for (let i = 0; i < 60; i++) {
    const probe = await page.evaluate(() => {
      const s = (window as any).__sim.sim;
      return { phase: s.phase, vx: s.vehicle.body.velocity.x, alt: s.vehicle.altitude() };
    });
    seen.add(probe.phase);
    // capture the peak downrange speed before boostback kills it
    if (!seen.has('BOOSTBACK')) preBoostbackVx = Math.max(preBoostbackVx, probe.vx);
    if (probe.phase === 'COAST' || probe.phase === 'CRASHED') break;
    await page.waitForTimeout(400);
  }

  await snap(page, '08-guidance-staged.png');
  expect(seen.has('LIFTOFF')).toBe(true);
  expect(seen.has('PITCHOVER')).toBe(true);
  expect(seen.has('STAGE_SEP') || seen.has('BOOSTBACK')).toBe(true);

  // Pre-boostback the booster should have built up real downrange velocity
  expect(preBoostbackVx).toBeGreaterThan(100);
});

test('PID keeps booster pointed near vertical during liftoff', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 4; });
  await page.keyboard.press('Space');

  // Wait until we're airborne but before pitchover
  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.altitude() > 100, null, { timeout: 8000 });

  const sample = await page.evaluate(() => {
    const v = (window as any).__sim.sim.vehicle;
    const f = v.body.forward();
    return { fy: f.y, fx: f.x, fz: f.z };
  });
  // Nose should be very near vertical
  expect(sample.fy).toBeGreaterThan(0.99);
});
