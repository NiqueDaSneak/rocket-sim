import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts');
fs.mkdirSync(ART, { recursive: true });

test('tower + arms render and respond to opening control', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  // Pull camera to a wide framing so we see the tower next to the rocket
  await page.evaluate(() => {
    const view = (window as any).__sim.view;
    view.setOrbit(0.9, 0.18, 320);
  });

  // Default opening = 1 (open)
  const initial = await page.evaluate(() => {
    const m = (window as any).__sim.sim.mechazilla;
    return { opening: m.opening, height: m.carriageHeight };
  });
  expect(initial.opening).toBeCloseTo(1, 1);
  expect(initial.height).toBeGreaterThan(80);

  await page.screenshot({ path: path.join(ART, '06-tower-open.png') });

  // Toggle closed. Pause the sim first so PRELAUNCH driveOpening can't tick the
  // value back upward between the keypress and the readback (test was flaky
  // under parallel CPU load when the sim kept advancing).
  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 0; });
  await page.keyboard.press('KeyO');
  await page.waitForFunction(
    () => (window as any).__sim.sim.mechazilla.opening < 0.1,
    null,
    { timeout: 2000 },
  );
  await page.screenshot({ path: path.join(ART, '07-tower-closed.png') });

  const closed = await page.evaluate(() => (window as any).__sim.sim.mechazilla.opening);
  expect(closed).toBeLessThan(0.1);
});
