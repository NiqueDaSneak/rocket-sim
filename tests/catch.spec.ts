import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('forced perfect catch latches the booster', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  // Set up a contrived catch: place the booster directly at the catch point with low velocity,
  // attitude vertical, and force the phase. This isolates the catch detector from the full mission.
  await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    s.launch();
    s.stage(); // give us a staged booster
    const v = s.vehicle;
    const m = s.mechazilla;
    const cp = m.catchPoint();
    // Put the catch pin at the catch point: pin world Y = body.y + (BOOSTER/2 - 4)
    // Vehicle.BOOSTER_HEIGHT = 71 → halfB = 35.5 → pin offset 31.5
    const pinOffset = 31.5;
    v.body.position.set(cp.x, cp.y - pinOffset, cp.z);
    v.body.velocity.set(0, -3, 0);
    v.body.angularVelocity.set(0, 0, 0);
    v.body.orientation.identity();
    v.fuelBooster = 200_000;  // some fuel
    s.phase = 'CATCH_APPROACH';
  });

  // Step a few frames and check
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'CAUGHT', null, { timeout: 4000 });

  const final = await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    return {
      phase: s.phase,
      latched: s.vehicle.latched,
      vy: s.vehicle.body.velocity.y,
      crashed: s.vehicle.crashed,
    };
  });
  expect(final.phase).toBe('CAUGHT');
  expect(final.latched).toBe(true);
  expect(final.vy).toBe(0);
  expect(final.crashed).toBe(false);

  await page.screenshot({ path: path.join(ART, '09-caught.png') });
});

test('off-target booster crashes (not caught)', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    s.launch();
    s.stage();
    const v = s.vehicle;
    const m = s.mechazilla;
    const cp = m.catchPoint();
    // Put booster off-target: 50m laterally off and falling fast
    v.body.position.set(cp.x + 50, cp.y - 31.5 + 5, cp.z);
    v.body.velocity.set(0, -25, 0);
    v.body.orientation.identity();
    v.fuelBooster = 0; // no fuel — can't recover
    s.phase = 'LANDING_BURN';
  });

  await page.waitForFunction(() => {
    const s = (window as any).__sim.sim;
    return s.phase === 'CRASHED' || s.vehicle.crashed;
  }, null, { timeout: 8000 });

  const final = await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    return { phase: s.phase, crashed: s.vehicle.crashed, latched: s.vehicle.latched };
  });
  expect(final.crashed).toBe(true);
  expect(final.latched).toBe(false);

  await page.screenshot({ path: path.join(ART, '10-crashed.png') });
});
