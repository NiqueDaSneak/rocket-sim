import { test } from '@playwright/test';
import path from 'node:path';

const ART = path.resolve('tests/_artifacts/fidelity');

/**
 * Phase-by-phase visual capture for the fine-tooth pass. Each shot is named
 * after the phase + camera angle so we can sit with them and call out
 * anything that reads wrong.
 */

async function snapAt(page: any, name: string) {
  await page.screenshot({ path: path.join(ART, `${name}.png`) });
}

test('fidelity capture — all phases', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__sim?.sim, null, { timeout: 8000 });

  // Pre-launch: confirm tower mesh + countdown overlay. Wait for the textured
  // glTFs to load + decode (booster + ship + tower are async — first frame
  // after sim ready can show empty groups).
  await page.evaluate(() => {
    const v = (window as any).__sim.view;
    v.cameraMode = 1;
    v.setOrbit(0.6, 0.05, 320);
  });
  await page.waitForFunction(() => {
    const v = (window as any).__sim.view;
    return v.vehicleView?.ready && v.shipView?.ready && v.towerView?.ready;
  }, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(600);
  await snapAt(page, '01-prelaunch');

  // T-3: deluge pre-ignition water sheets should be firing.
  // Approximate by skipping toward T-3 via launching then quickly setting tPlus.
  await page.evaluate(() => {
    const sim = (window as any).__sim.sim;
    sim.tPlus = -2.5;
    sim.timeScale = 0.1;
  });
  await page.waitForTimeout(400);
  await snapAt(page, '02-deluge-preignition');

  // Launch + capture LIFTOFF moment with deluge steam blooming
  await page.evaluate(() => {
    const sim = (window as any).__sim.sim;
    sim.timeScale = 1;
  });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'LIFTOFF', null, { timeout: 4000 });
  await page.waitForTimeout(600);
  await snapAt(page, '03-liftoff-steam');

  // Director cam (5) for the rest of the mission
  await page.evaluate(() => { (window as any).__sim.view.cameraMode = 5; });

  // MAXQ
  await page.evaluate(() => { (window as any).__sim.sim.timeScale = 8; });
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'MAXQ', null, { timeout: 30_000 });
  await page.waitForTimeout(400);
  await snapAt(page, '04-maxq');

  // STAGE_SEP — should show RCS jets firing as booster begins flip
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'STAGE_SEP', null, { timeout: 30_000 });
  await page.waitForTimeout(400);
  await snapAt(page, '05-stage-sep');

  // BOOSTBACK — engines on, gimbal flipping booster retrograde
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'BOOSTBACK', null, { timeout: 30_000 });
  await page.waitForTimeout(600);
  await snapAt(page, '06-boostback');

  // COAST — RCS owns attitude. Wait for ship to climb high so the Earth +
  // stars become visible (sky fades transparent above ~30 km).
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'COAST', null, { timeout: 30_000 });
  await page.waitForFunction(
    () => ((window as any).__sim.sim.ship?.altitude() ?? 0) > 60_000,
    null,
    { timeout: 30_000 },
  );
  await snapAt(page, '07-coast');

  // ENTRY_BURN — grid fins should be deflecting visibly
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'ENTRY_BURN', null, { timeout: 60_000 });
  await page.waitForTimeout(600);
  await snapAt(page, '08-entry-burn');

  // LANDING_BURN
  await page.waitForFunction(() => (window as any).__sim.sim.phase === 'LANDING_BURN', null, { timeout: 60_000 });
  await page.waitForTimeout(400);
  await snapAt(page, '09-landing-burn');

  // CATCH or CRASH
  await page.waitForFunction(() => {
    const p = (window as any).__sim.sim.phase;
    return p === 'CAUGHT' || p === 'CRASHED';
  }, null, { timeout: 60_000 });
  await page.waitForTimeout(2000);
  await snapAt(page, '10-final');
});
