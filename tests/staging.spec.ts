import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('manual stage spawns independent ship body', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 8; });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.altitude() > 1000, null, { timeout: 10000 });

  // Force-stage manually for a deterministic test (autoEvent may not have fired yet)
  // Pause the sim immediately after staging so we can read STAGE_SEP cleanly
  // before the phase machine ticks into COAST.
  await page.evaluate(() => {
    const sim = (window as any).__sim.sim;
    sim.stage();
    sim.timeScale = 0;
  });

  const after = await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    return {
      staged: s.vehicle.staged,
      hasShip: !!s.ship,
      shipAlt: s.ship ? s.ship.altitude() : 0,
      shipFuel: s.ship ? s.ship.fuel : 0,
      shipIgnited: s.ship ? s.ship.ignited : false,
      shipMass: s.ship ? s.ship.body.mass : 0,
      boosterMass: s.vehicle.body.mass,
      shipVy: s.ship ? s.ship.body.velocity.y : 0,
      boosterVy: s.vehicle.body.velocity.y,
      phase: s.phase,
    };
  });

  expect(after.staged).toBe(true);
  expect(after.hasShip).toBe(true);
  expect(after.shipIgnited).toBe(true);
  expect(after.phase).toBe('STAGE_SEP');
  // ship should be above and moving up faster than booster (separation kick)
  expect(after.shipVy).toBeGreaterThan(after.boosterVy);
  // booster should have lost mass close to ship's full mass
  expect(after.boosterMass).toBeLessThan(4_000_000); // started ~4.9Mt, dropped ~1.3Mt
  expect(after.shipMass).toBeGreaterThan(1_000_000);

  await page.screenshot({ path: path.join(ART, '04-staged.png') });

  // Run a bit more sim time and confirm bodies move independently
  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 8; });
  await page.waitForFunction(() => {
    const s = (window as any).__sim.sim;
    return s.ship && (s.ship.body.position.y - s.vehicle.body.position.y) > 200;
  }, null, { timeout: 8000 });

  await page.screenshot({ path: path.join(ART, '05-separating.png') });
});
