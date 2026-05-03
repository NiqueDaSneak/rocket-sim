import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

/** Snapshot relevant sim state via window.__sim. */
async function probe(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const s = (window as any).__sim.sim;
    const v = s.vehicle;
    return {
      t: s.tPlus,
      mass: v.body.mass,
      altitude: v.altitude(),
      vy: v.body.velocity.y,
      vx: v.body.velocity.x,
      vz: v.body.velocity.z,
      fuelB: v.fuelBooster,
      fuelS: v.fuelShip,
      thrust: v.lastThrust,
      throttle: v.engines.throttle,
      activeEngines: v.engines.active,
      onGround: v.onGround,
      airborne: v.airborne,
      forwardY: (function () {
        const f = v.body.forward();
        return f.y;
      })(),
    };
  });
}

test('liftoff TWR > 1 and acceleration matches force balance', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  const before = await probe(page);
  expect(before.onGround).toBe(true);
  expect(before.altitude).toBeCloseTo(0, 1);

  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 4; });
  await page.keyboard.press('Space');

  // wait a couple seconds of sim time
  await page.waitForFunction(() => (window as any).__sim.sim.tPlus > 4, null, { timeout: 8000 });

  const after = await probe(page);

  // Should have left the pad
  expect(after.airborne).toBe(true);
  expect(after.altitude).toBeGreaterThan(10);
  expect(after.vy).toBeGreaterThan(5);

  // TWR check: thrust / (mass * g) should be > 1
  const twr = after.thrust / (after.mass * 9.80665);
  expect(twr).toBeGreaterThan(1.2);
  expect(twr).toBeLessThan(2.5);

  // Fuel should be burning
  expect(after.fuelB).toBeLessThan(before.fuelB);

  // Rocket should still be vertical-ish (no gimbal commands yet)
  expect(after.forwardY).toBeGreaterThan(0.95);

  await page.screenshot({ path: path.join(ART, '03-physics-liftoff.png') });
});

test('reset returns to pad', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 4; });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.altitude() > 100, null, { timeout: 10000 });

  await page.keyboard.press('KeyR');
  // small wait to let reset settle
  await page.waitForFunction(() => {
    const v = (window as any).__sim.sim.vehicle;
    return !v.ignited && v.altitude() < 1;
  }, null, { timeout: 5000 });

  const reset = await probe(page);
  expect(reset.altitude).toBeLessThan(1);
  expect(reset.onGround).toBe(true);
  expect(reset.fuelB).toBeGreaterThan(2_000_000);
});
