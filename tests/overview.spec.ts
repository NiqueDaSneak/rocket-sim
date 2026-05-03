import { test } from '@playwright/test';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');

test('hero shot — pad with rocket and tower', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });
  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.5, 0.08, 240);
  });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(ART, '14-hero.png') });
});

test('hero shot — liftoff with plume + dust', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });
  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.7, -0.05, 260);
    (window as any).__sim.sim.timeScale = 1;
  });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => (window as any).__sim.sim.vehicle.altitude() > 25, null, { timeout: 8000 });
  await page.screenshot({ path: path.join(ART, '15-liftoff-hero.png') });
});
