import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('WebGPU boots and renders', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

  await page.goto('/');

  // Either WebGPU works (window.__sim exists) or the fatal banner shows.
  const ready = await Promise.race([
    page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 })
      .then(() => 'ok' as const).catch(() => 'timeout' as const),
    page.locator('#fatal.show').waitFor({ timeout: 8000 })
      .then(() => 'fatal' as const).catch(() => 'no-fatal' as const),
  ]);

  await page.screenshot({ path: path.join(ART, '01-boot.png'), fullPage: false });

  if (ready === 'fatal') {
    const msg = await page.locator('#fatal-msg').innerText();
    throw new Error(`WebGPU fatal: ${msg}`);
  }

  expect(ready, 'sim should boot').toBe('ok');

  // Sanity: no script errors
  expect(errors, 'no console errors during boot').toEqual([]);

  // HUD should populate
  const hudText = await page.locator('#hud').innerText();
  expect(hudText).toContain('PRELAUNCH');
});

test('launch produces motion', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  const initial = await page.evaluate(() => {
    const v = (window as any).__sim.sim.vehicle;
    return { y: v.position.y, ignited: v.ignited };
  });
  expect(initial.ignited).toBe(false);

  await page.keyboard.press('Space');

  // Speed up time so we don't wait forever
  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 8; });

  await page.waitForFunction(
    () => (window as any).__sim.sim.vehicle.position.y > 5,
    null,
    { timeout: 5000 },
  );

  const after = await page.evaluate(() => {
    const s = (window as any).__sim.sim;
    return { y: s.vehicle.position.y, t: s.tPlus, phase: s.phase };
  });

  await page.screenshot({ path: path.join(ART, '02-launched.png') });

  expect(after.y).toBeGreaterThan(5);
  expect(after.phase).toBe('LIFTOFF');
});
