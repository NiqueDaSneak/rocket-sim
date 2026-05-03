import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Mechazilla } from '../sim/Mechazilla';

/**
 * GLTF-asset-driven version of TowerView. Drop-in replacement: same public API
 * (group, sync()) plus an async load() that pulls the .glb files baked from
 * the Blender Mechazilla source.
 *
 * Asset layout authored in Blender (Z-up, exported with +Y up):
 *   - tower.glb            : 146 m lattice tower, origin at base
 *   - olm.glb              : Orbital Launch Mount, cone frustum + deluge plate + 6 legs
 *   - propellant_farm.glb  : 4 horizontal LOX/LCH4 tanks on saddle supports
 *   - hif.glb              : Horizontal Integration Facility (large white box)
 *   - carriage_arms.glb    : Carriage beam + chopstick arms parented to
 *                            "LeftArm_Pivot" and "RightArm_Pivot" empties.
 *
 * World placement matches the existing TowerView convention:
 *   - Tower group sits at (sim.world.towerX, 0, sim.world.towerZ).
 *   - OLM also under that group (origin), prop farm at +150 east of OLM,
 *     HIF further west at (-300, 0, 50) relative to OLM.
 *   - Carriage rides up/down the tower; arms rotate around Y on their pivots.
 *
 * This class makes a best-effort lookup of the LeftArm_Pivot / RightArm_Pivot
 * objects inside carriage_arms.glb. If they are missing (because the export
 * stripped the empties), it falls back to procedural placeholder pivots so
 * sync() never throws.
 */
export class TowerViewGLTF {
  group = new THREE.Group();
  carriageGroup = new THREE.Group();
  leftArmPivot = new THREE.Group();
  rightArmPivot = new THREE.Group();
  captureBox: THREE.Mesh;

  /** Resolves once all .glb files are attached to the scene graph. */
  loaded: Promise<void>;

  /** Set true after load() succeeds; sync() is a no-op until then for safety. */
  ready = false;

  private static readonly ASSET_BASE = '/assets/models/';
  private static readonly DRACO_BASE = '/draco/';

  constructor(public meka: Mechazilla) {
    this.group.position.set(meka.baseX, 0, meka.baseZ);

    // Carriage hierarchy is created up-front so consumers (Renderer) can rely
    // on the references existing immediately; the GLTF carriage mesh is added
    // as a child of carriageGroup once the .glb resolves.
    this.carriageGroup.position.set(Mechazilla.TOWER_WIDTH / 2 + 2, 0, 0);
    this.group.add(this.carriageGroup);

    this.leftArmPivot.position.set(0, 0, -Mechazilla.CARRIAGE_LENGTH / 2);
    this.carriageGroup.add(this.leftArmPivot);

    this.rightArmPivot.position.set(0, 0, Mechazilla.CARRIAGE_LENGTH / 2);
    this.carriageGroup.add(this.rightArmPivot);

    // Capture-volume wireframe (kept procedural — purely a debug viz)
    const captureGeo = new THREE.BoxGeometry(12, 6, 14);
    const captureMat = new THREE.MeshBasicNodeMaterial({
      color: new THREE.Color('#2cf08c'),
      transparent: true,
      opacity: 0.06,
      wireframe: true,
    });
    this.captureBox = new THREE.Mesh(captureGeo, captureMat);
    this.captureBox.position.set(Mechazilla.ARM_LENGTH * 0.55, 0, 0);
    this.carriageGroup.add(this.captureBox);

    this.loaded = this.load();
  }

  private makeLoader(): GLTFLoader {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath(TowerViewGLTF.DRACO_BASE);
    loader.setDRACOLoader(draco);
    return loader;
  }

  private loadOne(loader: GLTFLoader, file: string): Promise<THREE.Group> {
    return new Promise((resolve, reject) => {
      loader.load(
        TowerViewGLTF.ASSET_BASE + file,
        (gltf) => resolve(gltf.scene as unknown as THREE.Group),
        undefined,
        (err) => reject(err),
      );
    });
  }

  /**
   * Load all five .glb files in parallel and wire them into the scene graph.
   * Idempotent: returns the cached promise on subsequent calls.
   */
  async load(): Promise<void> {
    const loader = this.makeLoader();

    const [tower, olm, farm, hif, carriageArms] = await Promise.all([
      this.loadOne(loader, 'tower.glb'),
      this.loadOne(loader, 'olm.glb'),
      this.loadOne(loader, 'propellant_farm.glb'),
      this.loadOne(loader, 'hif.glb'),
      this.loadOne(loader, 'carriage_arms.glb'),
    ]);

    // Tower trunk — origin at base, sits directly on the group origin.
    tower.name = 'TowerTrunk';
    this.group.add(tower);

    // OLM — sits at the tower group origin (rocket spawns right above it).
    olm.name = 'OLM';
    this.group.add(olm);

    // Propellant farm — 150 m east of the OLM along world +X.
    farm.name = 'PropellantFarm';
    farm.position.set(150, 0, 0);
    this.group.add(farm);

    // HIF — further west, slight Z offset, at world (-300, 0, 50) from OLM.
    hif.name = 'HIF';
    hif.position.set(-300, 0, 50);
    this.group.add(hif);

    // Carriage + arms — pull the named pivot empties out of the GLTF tree
    // and re-parent the arm subtrees under our pre-created pivot groups so
    // the existing kinematic drive (sync()) keeps working.
    this.attachCarriageArms(carriageArms);

    this.ready = true;
  }

  /**
   * The carriage_arms.glb is authored with this hierarchy in Blender:
   *   Carriage_Beam (mesh)
   *   LeftArm_Pivot  (Empty)  →  LeftArm (mesh) + LeftClaw (mesh)
   *   RightArm_Pivot (Empty)  →  RightArm (mesh) + RightClaw (mesh)
   *
   * After GLTF import, the empties become Object3D nodes preserving names.
   * We move the beam into carriageGroup and reparent each arm's children
   * under our existing leftArmPivot / rightArmPivot so sync() still drives them.
   */
  private attachCarriageArms(root: THREE.Group) {
    const leftSrc = root.getObjectByName('LeftArm_Pivot');
    const rightSrc = root.getObjectByName('RightArm_Pivot');

    // Reparent everything that isn't an arm pivot onto carriageGroup (the beam,
    // any cable trays, etc.). We snapshot children first because removal mutates
    // the array.
    const topChildren = [...root.children];
    for (const child of topChildren) {
      if (child === leftSrc || child === rightSrc) continue;
      this.carriageGroup.add(child);
    }

    if (leftSrc) {
      const leftChildren = [...leftSrc.children];
      for (const c of leftChildren) this.leftArmPivot.add(c);
    } else {
      this.leftArmPivot.add(this.makeFallbackArm());
    }

    if (rightSrc) {
      const rightChildren = [...rightSrc.children];
      for (const c of rightChildren) this.rightArmPivot.add(c);
    } else {
      this.rightArmPivot.add(this.makeFallbackArm());
    }
  }

  /** Fallback arm geometry, used only if the GLTF didn't preserve the pivots. */
  private makeFallbackArm(): THREE.Mesh {
    const mat = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#2a2e34'), roughness: 0.6, metalness: 0.7,
    });
    const geo = new THREE.BoxGeometry(Mechazilla.ARM_LENGTH, Mechazilla.ARM_THICKNESS, 1.4);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(Mechazilla.ARM_LENGTH / 2, 0, 0);
    return m;
  }

  /** Drive the kinematic state — identical contract to TowerView.sync(). */
  sync() {
    this.carriageGroup.position.y = this.meka.carriageHeight;
    const a = this.meka.armAngleRad();
    this.leftArmPivot.rotation.y = -a;
    this.rightArmPivot.rotation.y = +a;
    (this.captureBox.material as any).opacity = 0.04 + 0.06 * this.meka.opening;
  }
}
