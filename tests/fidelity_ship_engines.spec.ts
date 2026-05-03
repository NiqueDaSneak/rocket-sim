import { test } from '@playwright/test';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts/fidelity');

/**
 * Targeted captures for the upgraded ship — focus on the engine bay so we can
 * verify the user's "second stage has no booster (engines invisible)" complaint
 * is addressed. Three angles after stage separation: low-rear, side, and bottom.
 */

async function snapAt(page: any, name: string) {
  await page.screenshot({ path: path.join(ART, `${name}.png`) });
}

test('fidelity capture — ship engine bay', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  // Wait for assets to load
  await page.waitForFunction(() => {
    const v = (window as any).__sim.view;
    return v.shipView?.ready && v.vehicleView?.ready;
  }, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(400);

  // Force-stage so we have ship in flight; pin throttle so engines stay lit
  await page.evaluate(() => {
    const w = (window as any).__sim;
    const sim = w.sim;
    sim.tPlus = 70; // way past liftoff
    sim.timeScale = 1;
  });
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  // Stage manually
  await page.keyboard.press('x');
  await page.waitForTimeout(800);

  // Camera mode 1 (orbit) so we can frame the ship
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.cameraMode = 1;
  });

  // ---- Shot A: low-rear angle showing engine cluster ----
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    // setOrbit(yaw, pitch, dist) — orbit centers on vehicle target.y+30
    v.setOrbit(0.4, -0.65, 80);
  });
  await page.waitForTimeout(400);
  await snapAt(page, '11-ship-engines-low-rear');

  // ---- Shot B: side profile of ship ----
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.setOrbit(1.5708, 0.0, 110);
  });
  await page.waitForTimeout(400);
  await snapAt(page, '12-ship-side');

  // ---- Shot C: extreme close on engine bay (small distance) ----
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.setOrbit(0.6, -0.85, 55);
  });
  await page.waitForTimeout(400);
  await snapAt(page, '13-ship-engine-bay-close');

  // ---- Shot D: booster body close — show flange seams and grid fins ----
  await page.evaluate(() => {
    const w = (window as any).__sim;
    const sim = w.sim;
    const v = w.view;
    // Recenter camera on booster vehicle
    if (sim.vehicle && v.setOrbit) {
      v.setOrbit(0.5, 0.0, 90);
    }
  });
  await page.waitForTimeout(400);
  await snapAt(page, '14-booster-body');

  // ---- Shot E: booster engine bay closeup ----
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.setOrbit(0.3, -0.75, 50);
  });
  await page.waitForTimeout(400);
  await snapAt(page, '15-booster-engines-close');

  // ---- Shot F: ship side view showing heat shield + flaps. ----
  // Center camera on ship by overriding the camera target manually.
  await page.evaluate(() => {
    const w = (window as any).__sim;
    const v = w.view;
    const ship = w.sim.ship;
    if (!ship) return;
    // Place camera at fixed world position relative to ship
    const cam = v.camera;
    const sp = ship.body.position;
    cam.position.set(sp.x + 90, sp.y, sp.z);
    cam.lookAt(sp.x, sp.y, sp.z);
    v.cameraMode = 0; // disable auto-update for one frame
  });
  await page.waitForTimeout(200);
  await snapAt(page, '16-ship-side-only');

  // ---- Shot G: ship from below (rear) showing engine bay clearly ----
  await page.evaluate(() => {
    const w = (window as any).__sim;
    const v = w.view;
    const ship = w.sim.ship;
    if (!ship) return;
    const cam = v.camera;
    const sp = ship.body.position;
    // From slightly behind and below
    cam.position.set(sp.x + 25, sp.y - 35, sp.z + 12);
    cam.lookAt(sp.x, sp.y - 5, sp.z);
    v.cameraMode = 0;
  });
  await page.waitForTimeout(200);
  await snapAt(page, '17-ship-engine-bay-direct');
});
