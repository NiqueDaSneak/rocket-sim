import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Vehicle } from '../sim/Vehicle';

/**
 * GLTF-asset-driven booster view. Drop-in replacement for the procedural
 * VehicleView. Same public API:
 *   - .group: root Object3D added to the scene
 *   - .sync(vehicle): per-frame pose + control surface update
 *
 * The .glb is authored in Blender (Z-up there, exported with +Y up so it
 * lands directly in the booster body frame: Y = ±BOOSTER_HEIGHT/2).
 *
 * Asset layout:
 *   - Booster_Body, Booster_FrostBand, Booster_HotStageRing, Booster_Vent_*,
 *     Booster_CatchPin_Left/Right (static meshes).
 *   - GridFin_0_Pivot..GridFin_3_Pivot (Empty objects). Each has a child mesh
 *     (GridFin_N_Mesh). Pivot's local Y axis is the deflection axis.
 *   - Engine_00_Pivot..Engine_32_Pivot (Empty objects, 33 total). Each has a
 *     child engine bell mesh. Rotating the pivot gimbals the bell.
 *
 * Group/sync are created up front so Renderer.scene.add(view.group) works
 * before the .glb finishes loading. sync() guards on `ready` until then.
 */
export class VehicleViewGLTF {
  group = new THREE.Group();
  /** Sub-group that mirrors the old VehicleView.boosterGroup. */
  boosterGroup = new THREE.Group();
  /** Sub-group for the pre-sep ship (kept empty here — pre-sep ship is
   *  rendered via the procedural placeholder for now; the .glb only contains
   *  the booster). Visibility flag is still toggled in sync() so the rest of
   *  the call sites don't need to change. */
  shipGroup = new THREE.Group();

  /** Resolved once load() finishes. */
  loaded: Promise<void>;
  /** Set true after loading; sync() is a no-op until then. */
  ready = false;

  /** Indexed 0..3 → GridFin_0_Pivot..GridFin_3_Pivot. */
  private gridFinPivots: THREE.Object3D[] = [];
  /** Indexed 0..32 → Engine_00_Pivot..Engine_32_Pivot. */
  private enginePivots: THREE.Object3D[] = [];

  private static readonly ASSET_PATH = '/assets/models/booster.glb';
  private static readonly DRACO_BASE = '/draco/';

  constructor() {
    this.group.add(this.boosterGroup);
    this.group.add(this.shipGroup);
    this.loaded = this.load();
  }

  private async load(): Promise<void> {
    const draco = new DRACOLoader();
    draco.setDecoderPath(VehicleViewGLTF.DRACO_BASE);
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);

    const gltf = await loader.loadAsync(VehicleViewGLTF.ASSET_PATH);
    this.boosterGroup.add(gltf.scene);

    // Resolve the named pivot empties.
    for (let i = 0; i < 4; i++) {
      const p = gltf.scene.getObjectByName(`GridFin_${i}_Pivot`);
      if (p) this.gridFinPivots.push(p);
    }
    for (let i = 0; i < 33; i++) {
      const n = i.toString().padStart(2, '0');
      const p = gltf.scene.getObjectByName(`Engine_${n}_Pivot`);
      if (p) this.enginePivots.push(p);
    }

    this.ready = true;
  }

  sync(v: Vehicle) {
    // Match the booster's world pose every frame regardless of load state so
    // the empty group still tracks (and the renderer doesn't see a hitch when
    // the .glb pops in).
    this.group.position.copy(v.position);
    this.group.quaternion.copy(v.orientation);
    this.shipGroup.visible = !v.staged;

    if (!this.ready) return;

    // Grid fins. The old procedural code rotated each pivot around its local
    // +Z axis (the hinge tangent) by ±deflection. Our Blender pivots are
    // authored so local +Y is the deflection axis (as documented in the spec),
    // so we rotate around Y here. Opposite-side fins flip sign so the pair
    // produces a consistent control torque.
    if (this.gridFinPivots.length === 4) {
      const pitch = v.gridFins.pitchDeflection;
      const yaw = v.gridFins.yawDeflection;
      this.gridFinPivots[0]?.rotation.set(0,  pitch, 0);
      this.gridFinPivots[2]?.rotation.set(0, -pitch, 0);
      this.gridFinPivots[1]?.rotation.set(0,  yaw,   0);
      this.gridFinPivots[3]?.rotation.set(0, -yaw,   0);
    }

    // Engines. The lumped engine model in EngineCluster has a single
    // gimbalPitch/gimbalYaw, so all visible engines gimbal in unison.
    // We also hide bells whose index ≥ active count so the ring lights up
    // visually as the cluster spins up / shuts down.
    const nActive = v.engines.active;
    for (let i = 0; i < this.enginePivots.length; i++) {
      const p = this.enginePivots[i];
      if (!p) continue;
      // All engines stay visible (the plume system handles "lit" cues
      // separately). Gimbal applied to every pivot equally.
      p.rotation.set(v.engines.gimbalPitch, 0, v.engines.gimbalYaw);
      p.visible = i < nActive ? true : true; // keep bell geometry visible always
    }
    void nActive;
  }
}
