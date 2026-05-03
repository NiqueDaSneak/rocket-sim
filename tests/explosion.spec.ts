import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('explosion fires on crash', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  // Force a crash near the pad
  await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    s.launch();
    s.stage();
    const v = s.vehicle;
    v.body.position.set(20, 50, 0);
    v.body.velocity.set(0, -40, 0);
    v.fuelBooster = 0;
    s.phase = 'LANDING_BURN';
  });

  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.crashed, null, { timeout: 8000 });

  // Capture mid-explosion
  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 0.5; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(ART, '13-explosion.png') });

  const probe = await page.evaluate(() => {
    const r = (window as any).__sim.view;
    return { active: r.explosion['uActive'].value, visible: r.explosion.mesh.visible };
  });
  expect(probe.active).toBeGreaterThan(0);
  expect(probe.visible).toBe(true);
});
