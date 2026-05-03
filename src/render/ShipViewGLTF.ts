import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Ship } from '../sim/Ship';

/**
 * GLTF-asset-driven Starship view. Drop-in replacement for the procedural
 * ShipView. Same public API:
 *   - .group: root Object3D added to the scene by Renderer
 *   - .sync(ship): per-frame pose update from sim.ship
 *
 * The .glb is authored in Blender (Z-up there, exported with +Y up so it lands
 * directly in the ship body frame: Y = ±SHIP_HEIGHT/2, body origin = CoM).
 *
 * Asset layout:
 *   - Ship_BodyLower, Ship_BodyUpper, Ship_Nosecone, Ship_HeatShield,
 *     Ship_HeaderTank_0/1 (static meshes).
 *   - Flap_FwdL_Pivot, Flap_FwdR_Pivot, Flap_AftL_Pivot, Flap_AftR_Pivot
 *     (Empty pivots). Each has a child flap mesh (Flap_*_Mesh). Local Y
 *     rotation deflects the flap.
 *   - Engine_00_Pivot..Engine_05_Pivot. 00–02 are RSL (sea-level), 03–05 are
 *     RVac (vacuum, characteristically larger bells). Rotating the pivot
 *     gimbals the bell.
 *
 * The ship today doesn't model independent flap deflection in the sim, so
 * sync() leaves the flap pivots in their authored zero pose. They are still
 * looked up so future control code can drive them without another reload.
 */
export class ShipViewGLTF {
  group = new THREE.Group();
  loaded: Promise<void>;
  ready = false;

  private flapPivots: { [key: string]: THREE.Object3D } = {};
  private enginePivots: THREE.Object3D[] = [];

  private static readonly ASSET_PATH = '/assets/models/ship.glb';
  private static readonly DRACO_BASE = '/draco/';

  constructor() {
    this.loaded = this.load();
  }

  private async load(): Promise<void> {
    const draco = new DRACOLoader();
    draco.setDecoderPath(ShipViewGLTF.DRACO_BASE);
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);

    const gltf = await loader.loadAsync(ShipViewGLTF.ASSET_PATH);
    this.group.add(gltf.scene);

    for (const key of ['Flap_FwdL_Pivot', 'Flap_FwdR_Pivot', 'Flap_AftL_Pivot', 'Flap_AftR_Pivot']) {
      const p = gltf.scene.getObjectByName(key);
      if (p) this.flapPivots[key] = p;
    }
    for (let i = 0; i < 6; i++) {
      const n = i.toString().padStart(2, '0');
      const p = gltf.scene.getObjectByName(`Engine_${n}_Pivot`);
      if (p) this.enginePivots.push(p);
    }

    this.ready = true;
  }

  sync(ship: Ship) {
    // Match world pose unconditionally so the (initially empty) group still
    // follows the ship until the .glb pops in.
    this.group.position.copy(ship.body.position);
    this.group.quaternion.copy(ship.body.orientation);

    if (!this.ready) return;

    // Engines: ship has a single lumped gimbal command in the sim. Apply
    // identical gimbal to all six bells. Ignition flag is reflected purely
    // by the existing Plume system, so we don't toggle bell visibility here.
    const nActive = ship.engines.active;
    for (let i = 0; i < this.enginePivots.length; i++) {
      const p = this.enginePivots[i];
      if (!p) continue;
      p.rotation.set(ship.engines.gimbalPitch, 0, ship.engines.gimbalYaw);
    }
    void nActive;

    // Flaps: no per-flap demand in the current sim, so leave them at zero.
    // Future ship-control work would drive flapPivots[key].rotation.y here.
  }
}
