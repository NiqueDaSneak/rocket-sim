import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('TSL plume renders during liftoff', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.7, 0.0, 280);
    (window as any).__sim.sim.timeScale = 1;
  });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.altitude() > 30, null, { timeout: 8000 });

  await page.screenshot({ path: path.join(ART, '12-plume-liftoff.png') });

  const probe = await page.evaluate(() => {
    const r = (window as any).__sim.view;
    return {
      plumeVisible: r.plume.meshBooster.visible,
      throttle: r.plume['uThrottle'].value,
    };
  });
  expect(probe.plumeVisible).toBe(true);
  expect(probe.throttle).toBeGreaterThan(0.5);
});
