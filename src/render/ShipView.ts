import * as THREE from 'three/webgpu';
import { Ship } from '../sim/Ship';
import { Vehicle } from '../sim/Vehicle';

/**
 * Standalone ship visualization (post-separation).
 * Body origin = ship CoM (geometric center). +Y is nose direction.
 */
export class ShipView {
  group = new THREE.Group();
  private mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#dadce0'), roughness: 0.5, metalness: 0.7,
  });

  constructor() {
    const r = Vehicle.RADIUS;
    const halfH = Ship.HEIGHT / 2;
    const bodyHeight = Ship.HEIGHT - 14;

    // Hull cylinder
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyHeight, 32, 1, false), this.mat);
    hull.position.y = -halfH + bodyHeight / 2;
    this.group.add(hull);

    // Nose cone
    const nose = new THREE.Mesh(new THREE.ConeGeometry(r, 14, 32), this.mat);
    nose.position.y = -halfH + bodyHeight + 7;
    this.group.add(nose);

    // 4 flaps (forward + aft pairs) – simple boxes
    const flapMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#1a1a1a'), roughness: 0.85 });
    const fwdFlap = (s: number) => {
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.4, 4, 5), flapMat);
      f.position.set(s * (r + 0.2), -halfH + bodyHeight - 4, 0);
      this.group.add(f);
    };
    const aftFlap = (s: number) => {
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.4, 5, 6), flapMat);
      f.position.set(s * (r + 0.2), -halfH + 6, 0);
      this.group.add(f);
    };
    fwdFlap(-1); fwdFlap(1); aftFlap(-1); aftFlap(1);

    // 6 engine bells at base
    const bellMat = new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#222'), roughness: 0.5, metalness: 0.85 });
    const bellGeo = new THREE.CylinderGeometry(0.6, 1.0, 1.6, 16, 1, true);
    const inner = 1.6, outer = 2.6;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const r2 = i < 3 ? inner : outer;
      const b = new THREE.Mesh(bellGeo, bellMat);
      b.position.set(Math.cos(a) * r2, -halfH - 0.8, Math.sin(a) * r2);
      this.group.add(b);
    }
  }

  sync(ship: Ship) {
    this.group.position.copy(ship.body.position);
    this.group.quaternion.copy(ship.body.orientation);
  }
}
