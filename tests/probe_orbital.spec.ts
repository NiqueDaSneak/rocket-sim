import { test } from '@playwright/test';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts/fidelity');

/**
 * One-off probe: park the camera at orbital altitude and look down at the
 * launch site. Confirms whether the EarthSphere day texture is loading and
 * whether the BC→pole rotation is putting actual North-American geography
 * in view (vs uniform Pacific ocean).
 */
test('probe — orbital overhead', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });
  await page.waitForTimeout(800);

  // 500 km straight up, looking straight down at the pad.
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.cameraMode = 1;
    v.setOrbit(0, Math.PI / 2 - 0.001, 500_000);
  });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(ART, 'probe-overhead-500km.png') });

  // 200 km, looking down at a moderate angle (so we see horizon + surface)
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.setOrbit(0, 0.4, 200_000);
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(ART, 'probe-200km-oblique.png') });

  // 50 km looking sideways (typical mid-flight camera POV)
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.setOrbit(0, 0.0, 50_000);
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(ART, 'probe-50km-side.png') });
});
