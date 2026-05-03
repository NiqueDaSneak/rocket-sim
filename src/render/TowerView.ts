import * as THREE from 'three/webgpu';
import { Mechazilla } from '../sim/Mechazilla';

/**
 * Procedural integration tower + chopstick arms. Body-frame "arm space" is rooted at the
 * carriage; the arms hinge there and rotate around Y per Mechazilla.opening.
 */
export class TowerView {
  group = new THREE.Group();
  carriageGroup = new THREE.Group();
  leftArmPivot = new THREE.Group();
  rightArmPivot = new THREE.Group();
  captureBox: THREE.Mesh;

  constructor(public meka: Mechazilla) {
    this.group.position.set(meka.baseX, 0, meka.baseZ);

    const w = Mechazilla.TOWER_WIDTH;
    const h = Mechazilla.TOWER_HEIGHT;

    const stainless = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#a9adb3'), roughness: 0.6, metalness: 0.6,
    });
    const dark = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#1c1c1c'), roughness: 0.85, metalness: 0.4,
    });
    const arm = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color('#2a2e34'), roughness: 0.6, metalness: 0.7,
    });

    // 4 vertical pillars (square corners)
    const pillarGeo = new THREE.BoxGeometry(0.9, h, 0.9);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(pillarGeo, stainless);
      p.position.set(sx * w / 2, h / 2, sz * w / 2);
      this.group.add(p);
    }

    // Horizontal cross-braces every 8m
    const braceGeo = new THREE.BoxGeometry(w + 0.4, 0.5, 0.4);
    const braceGeoZ = new THREE.BoxGeometry(0.4, 0.5, w + 0.4);
    for (let y = 8; y < h; y += 8) {
      for (const sz of [-1, 1]) {
        const b = new THREE.Mesh(braceGeo, stainless);
        b.position.set(0, y, sz * w / 2);
        this.group.add(b);
      }
      for (const sx of [-1, 1]) {
        const b = new THREE.Mesh(braceGeoZ, stainless);
        b.position.set(sx * w / 2, y, 0);
        this.group.add(b);
      }
    }

    // Diagonal braces — simple X every two stories
    const diagGeo = new THREE.BoxGeometry(0.3, Math.hypot(w, 16), 0.3);
    for (let y = 0; y + 16 <= h; y += 16) {
      for (const sz of [-1, 1]) {
        const a = new THREE.Mesh(diagGeo, stainless);
        a.position.set(0, y + 8, sz * w / 2);
        a.rotation.z = Math.atan2(w, 16);
        this.group.add(a);
        const b = new THREE.Mesh(diagGeo, stainless);
        b.position.set(0, y + 8, sz * w / 2);
        b.rotation.z = -Math.atan2(w, 16);
        this.group.add(b);
      }
      for (const sx of [-1, 1]) {
        const a = new THREE.Mesh(diagGeo, stainless);
        a.position.set(sx * w / 2, y + 8, 0);
        a.rotation.x = Math.atan2(w, 16);
        this.group.add(a);
        const b = new THREE.Mesh(diagGeo, stainless);
        b.position.set(sx * w / 2, y + 8, 0);
        b.rotation.x = -Math.atan2(w, 16);
        this.group.add(b);
      }
    }

    // Tower top cap
    const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 1, 1.5, w + 1), dark);
    cap.position.set(0, h + 0.75, 0);
    this.group.add(cap);
    const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 12, 12), stainless);
    stub.position.set(0, h + 7, 0);
    this.group.add(stub);

    // --- Carriage (slides up/down) ---
    const carriageBeam = new THREE.Mesh(
      new THREE.BoxGeometry(w + 4, 1.5, Mechazilla.CARRIAGE_LENGTH),
      dark,
    );
    this.carriageGroup.add(carriageBeam);
    // The carriage sits on the +X side (front face, facing the rocket at origin)
    this.carriageGroup.position.set(w / 2 + 2, 0, 0);
    this.group.add(this.carriageGroup);

    // --- Left arm (pivot at -Z end of carriage) ---
    this.leftArmPivot.position.set(0, 0, -Mechazilla.CARRIAGE_LENGTH / 2);
    this.carriageGroup.add(this.leftArmPivot);
    const leftArmMesh = new THREE.Mesh(
      new THREE.BoxGeometry(Mechazilla.ARM_LENGTH, Mechazilla.ARM_THICKNESS, 1.4),
      arm,
    );
    // Arm extends along +X from the pivot
    leftArmMesh.position.set(Mechazilla.ARM_LENGTH / 2, 0, 0);
    // Add a "claw" tip (a curved gripper jaw) at the end
    const leftClaw = new THREE.Mesh(
      new THREE.BoxGeometry(3, 2.5, 2.5),
      arm,
    );
    leftClaw.position.set(Mechazilla.ARM_LENGTH - 1, 0, 0);
    this.leftArmPivot.add(leftArmMesh);
    this.leftArmPivot.add(leftClaw);

    // --- Right arm (pivot at +Z end of carriage), mirrored ---
    this.rightArmPivot.position.set(0, 0, Mechazilla.CARRIAGE_LENGTH / 2);
    this.carriageGroup.add(this.rightArmPivot);
    const rightArmMesh = new THREE.Mesh(
      new THREE.BoxGeometry(Mechazilla.ARM_LENGTH, Mechazilla.ARM_THICKNESS, 1.4),
      arm,
    );
    rightArmMesh.position.set(Mechazilla.ARM_LENGTH / 2, 0, 0);
    const rightClaw = new THREE.Mesh(
      new THREE.BoxGeometry(3, 2.5, 2.5),
      arm,
    );
    rightClaw.position.set(Mechazilla.ARM_LENGTH - 1, 0, 0);
    this.rightArmPivot.add(rightArmMesh);
    this.rightArmPivot.add(rightClaw);

    // Capture-volume visualization (subtle wireframe between arms when open)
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
  }

  sync() {
    // carriage Y
    this.carriageGroup.position.y = this.meka.carriageHeight;
    // arm angles: opening 0 → arms straight forward (+X), opening 1 → arms swung outward
    // Left arm rotates around Y by +angle; right arm by -angle (mirror)
    const a = this.meka.armAngleRad();
    this.leftArmPivot.rotation.y = -a;
    this.rightArmPivot.rotation.y = +a;
    // Hide capture volume when arms are closed
    (this.captureBox.material as any).opacity = 0.04 + 0.06 * this.meka.opening;
  }
}
