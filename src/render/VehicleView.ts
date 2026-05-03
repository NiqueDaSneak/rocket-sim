import * as THREE from 'three/webgpu';
import { Vehicle } from '../sim/Vehicle';

/**
 * Stack visualization. Body origin = booster CoM.
 *
 *   y range, body frame:
 *     booster:   [-BOOSTER/2, +BOOSTER/2]    (pre and post sep)
 *     ring:      +BOOSTER/2
 *     ship:      [+BOOSTER/2, +BOOSTER/2 + SHIP]   (pre-sep only)
 */
export class VehicleView {
  group = new THREE.Group();
  boosterGroup = new THREE.Group();
  shipGroup = new THREE.Group();
  gridFins: THREE.Mesh[] = [];
  /**
   * One pivot per grid fin. Each pivot is positioned/oriented at the fin's
   * mounting point on the booster; the fin mesh is parented to it so rotating
   * the pivot rotates the fin around its hinge axis. We populate this in the
   * constructor and rotate them in sync() based on Vehicle.gridFins state.
   *
   * Index layout matches the build loop below: i=0 → +X side, i=1 → +Z side,
   * i=2 → -X side, i=3 → -Z side. The X-side fins (0, 2) react to pitch; the
   * Z-side fins (1, 3) react to yaw. Opposite-side fins deflect with opposite
   * sign so they produce a consistent torque (like a real grid-fin pair).
   */
  gridFinPivots: THREE.Object3D[] = [];
  catchPins: THREE.Mesh[] = [];

  constructor() {
    const r = Vehicle.RADIUS;
    const halfB = Vehicle.BOOSTER_HEIGHT / 2;

    const stainless = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#cfd2d6'), roughness: 0.55, metalness: 0.7,
    });
    const dark = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#1c1c1c'), roughness: 0.85, metalness: 0.2,
    });
    const metal = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#888'), roughness: 0.5, metalness: 0.85,
    });

    // Booster body (centered at y=0)
    const boosterMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, Vehicle.BOOSTER_HEIGHT, 32, 1, false),
      stainless,
    );
    this.boosterGroup.add(boosterMesh);

    // Hot-stage ring
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 1.5, 32, 1, true), dark);
    ring.position.y = halfB;
    this.boosterGroup.add(ring);

    // Catch pins
    for (const sign of [-1, 1]) {
      const pin = new THREE.Mesh(new THREE.BoxGeometry(2, 1.5, 4), metal);
      pin.position.set(sign * (r + 0.5), halfB - 4, 0);
      pin.name = `catchPin${sign > 0 ? 'R' : 'L'}`;
      this.catchPins.push(pin);
      this.boosterGroup.add(pin);
    }

    // 4 grid fins near top of booster.
    // Each fin gets a pivot Object3D placed at its hinge point on the booster
    // surface. The fin mesh is offset from the pivot by half its length so the
    // hinge axis sits at the booster surface; rotating the pivot tilts the fin
    // about that hinge. The fin's body extends outward in the pivot's local +X.
    //
    // Spec: ~3m × 1m × 0.3m. We use 3.2m × 1.0m × 0.35m for visual presence.
    const finLen = 3.2;     // outward dimension
    const finWide = 1.0;    // along-axis (vertical when un-deflected)
    const finThick = 0.35;
    const finGeo = new THREE.BoxGeometry(finLen, finWide, finThick);
    // Recenter so the hinge (mounting end) sits at local origin: shift mesh +X.
    finGeo.translate(finLen / 2, 0, 0);
    const finMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#2a2a2a'), roughness: 0.7, metalness: 0.6 });
    // Body-Y of fin cluster: spec says +35.5 (booster top). halfB == 35.5.
    const finY = halfB - 0.5; // just below the hot-stage ring
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI / 2);
      const pivot = new THREE.Object3D();
      // Place pivot on booster surface at angle a, height finY.
      pivot.position.set(Math.cos(a) * r, finY, Math.sin(a) * r);
      // Pivot's local +X points outward radially (rotation about Y by -a so
      // local +X maps to (cos a, 0, sin a) in body frame). Fin deflection is a
      // rotation about the pivot's local Y axis (the hinge axis tangent to the
      // booster surface).
      pivot.rotation.y = -a;
      const fin = new THREE.Mesh(finGeo, finMat);
      pivot.add(fin);
      this.gridFins.push(fin);
      this.gridFinPivots.push(pivot);
      this.boosterGroup.add(pivot);
    }

    // 33 engine bells at booster base
    const bellGeo = new THREE.CylinderGeometry(0.55, 0.95, 1.4, 14, 1, true);
    const bellMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#1a1a1a'), roughness: 0.5, metalness: 0.85 });
    const ringRadii = [0.9, 2.2, 3.6];
    const ringCounts = [3, 10, 20];
    for (let ri = 0; ri < 3; ri++) {
      const radius = ringRadii[ri];
      const count = ringCounts[ri];
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + (ri === 1 ? Math.PI / 10 : 0);
        const bell = new THREE.Mesh(bellGeo, bellMat);
        bell.position.set(Math.cos(a) * radius, -halfB - 0.7, Math.sin(a) * radius);
        this.boosterGroup.add(bell);
      }
    }

    // --- Ship (pre-sep) sits above the ring ---
    const shipBodyHeight = Vehicle.SHIP_HEIGHT - 12;
    const shipBody = new THREE.Mesh(new THREE.CylinderGeometry(r, r, shipBodyHeight, 32, 1, false), stainless);
    shipBody.position.y = halfB + shipBodyHeight / 2 + 1.5;
    this.shipGroup.add(shipBody);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(r, 12, 32), stainless);
    nose.position.y = halfB + shipBodyHeight + 1.5 + 6;
    this.shipGroup.add(nose);

    const flapMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#1a1a1a'), roughness: 0.85 });
    for (const sign of [-1, 1]) {
      const fwd = new THREE.Mesh(new THREE.BoxGeometry(0.4, 4, 5), flapMat);
      fwd.position.set(sign * (r + 0.2), halfB + shipBodyHeight - 2, 0);
      this.shipGroup.add(fwd);
      const aft = new THREE.Mesh(new THREE.BoxGeometry(0.4, 5, 6), flapMat);
      aft.position.set(sign * (r + 0.2), halfB + 8, 0);
      this.shipGroup.add(aft);
    }

    this.group.add(this.boosterGroup);
    this.group.add(this.shipGroup);
  }

  sync(v: Vehicle) {
    this.group.position.copy(v.position);
    this.group.quaternion.copy(v.orientation);
    this.shipGroup.visible = !v.staged;

    // Animate grid fin deflections. Pivot index layout:
    //   0 → +X side (cos 0°)         pitch fin
    //   1 → +Z side (cos 90°)        yaw fin
    //   2 → -X side (cos 180°)       pitch fin (mirrored)
    //   3 → -Z side (cos 270°)       yaw fin  (mirrored)
    // Each pivot's local Y is the hinge axis (tangent to booster surface).
    // Rotating the pivot about its local Z = pitching the fin's leading edge
    // up/down → that's the deflection angle.
    const pitchDef = v.gridFins.pitchDeflection;
    const yawDef = v.gridFins.yawDeflection;
    if (this.gridFinPivots.length === 4) {
      // Opposing pairs deflect with opposite sign so the resulting aero force
      // pair generates a clean torque, mirroring how a real grid-fin pair flies.
      this.gridFinPivots[0].rotation.z = pitchDef;
      this.gridFinPivots[2].rotation.z = -pitchDef;
      this.gridFinPivots[1].rotation.z = yawDef;
      this.gridFinPivots[3].rotation.z = -yawDef;
    }
  }
}
