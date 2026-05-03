import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, uniform, mix, smoothstep, time,
  uv, length, mx_noise_float, max,
} from 'three/tsl';
import { Vehicle } from '../sim/Vehicle';

/**
 * Cold-gas RCS thruster visuals.
 *
 * Real Superheavy clusters its N₂ thrusters at the top of the booster (the
 * interstage). We render four billboarded jet sprites just above the booster
 * top — at body-frame angles 0°, 90°, 180°, 270° around the +Y axis. Each
 * sprite is a tight conical white-blue puff, additively blended.
 *
 * Visibility is driven by Vehicle.rcs.{pitchDemand,yawDemand,rollDemand}:
 *
 *   pitch torque around body +X is produced by firing a thruster on the +Z or
 *   -Z side (lever arm in Z), so:
 *     pitchDemand > 0 → fire +Z side jet (idx 1)
 *     pitchDemand < 0 → fire -Z side jet (idx 3)
 *   yaw torque around body +Z is produced by firing a thruster on the +X or
 *   -X side, so:
 *     yawDemand > 0   → fire +X side jet (idx 0)
 *     yawDemand < 0   → fire -X side jet (idx 2)
 *   rollDemand fires opposing pairs tangentially (small visible contribution
 *   on all four).
 *
 * Each jet has a smoothed `intensity` uniform that lerps toward its target so
 * jets fade in/out rather than snap. Sprites billboard toward the camera in
 * sync().
 *
 * Triangle budget: 4 PlaneGeometry × 2 tris = 8 tris. Negligible.
 */
export class RCSJets {
  group = new THREE.Group();

  // Each jet has an own intensity uniform (smoothed) and a body-frame anchor.
  // jetSide: which side of the booster (unit XZ vector in body frame).
  private jets: {
    mesh: THREE.Mesh;
    uIntensity: ReturnType<typeof uniform>;
    side: THREE.Vector3;          // body-frame unit XZ direction
    smoothed: number;             // current intensity (smoothed toward target)
  }[] = [];

  // Body-frame Y position of the RCS cluster (top of booster, just below the
  // hot-stage ring). Vehicle has BOOSTER_HEIGHT = 71, half = 35.5; we push the
  // jets up to halfB / 2 above origin per spec ("body-frame +Y/2"), and slot
  // them at 0°, 90°, 180°, 270° around the booster.
  private static readonly BODY_Y = Vehicle.BOOSTER_HEIGHT / 2 - 8;
  // How far out the jet sprite center sits from booster surface.
  private static readonly OUTSET = Vehicle.RADIUS + 1.5;

  constructor() {
    for (let i = 0; i < 4; i++) {
      const ang = i * (Math.PI / 2);
      const side = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang));
      const { mesh, uIntensity } = this.makeJetSprite();
      mesh.visible = false;
      this.jets.push({ mesh, uIntensity, side, smoothed: 0 });
      this.group.add(mesh);
    }
  }

  /**
   * One billboarded plane that draws a conical white-blue puff. The cone
   * direction (its long axis) lies along the sprite's local +X — the sprite
   * is rotated in sync() so this points outward radially from the booster.
   * The fragment maps UV to a conical mask: tight near origin, flaring outward.
   */
  private makeJetSprite(): { mesh: THREE.Mesh; uIntensity: ReturnType<typeof uniform> } {
    // Plane with the long axis along +X (so the cone fires outward)
    const geo = new THREE.PlaneGeometry(6, 3);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const uIntensity = uniform(0);
    const t = time;

    // UV-space cone: u ∈ [0,1] runs along the cone axis (0 at nozzle, 1 at tip),
    // v ∈ [0,1] is the perpendicular axis. Translate v to be centered at 0.
    mat.fragmentNode = Fn(() => {
      const u = uv().x;
      const v = uv().y.sub(float(0.5)).mul(float(2.0)); // -1..1

      // Cone radius widens with u: tight nozzle (u≈0) to flaring tip (u≈1).
      // Half-width at distance u ≈ 0.05 + 0.45·u.
      const halfW = float(0.05).add(u.mul(float(0.45)));
      // Distance from cone centerline as a fraction of the cone half-width
      const radial = length(vec2(v, float(0))).div(max(halfW, float(0.001)));

      // Soft conical falloff (1 inside cone, 0 outside)
      const coneMask = smoothstep(float(1.0), float(0.0), radial);

      // Axial fade — bright at nozzle, decay along the cone axis
      const axialFade = smoothstep(float(1.05), float(0.0), u).mul(
        smoothstep(float(-0.05), float(0.08), u),
      );

      // Animated noise across the cone for puffy structure
      const np = vec3(u.mul(float(6.0)).sub(t.mul(float(8.0))), v.mul(float(3.0)), t.mul(float(2.0)));
      const n = mx_noise_float(np, 1, 0).abs();
      const noiseMod = mix(float(0.55), float(1.25), n);

      // Color: bright white core fading to pale blue at the cone edges and tip
      const cCore = vec3(2.0, 2.2, 2.6);    // HDR for bloom pickup at nozzle
      const cBlue = vec3(0.7, 0.85, 1.05);  // pale blue tip
      // Mix from core (low u, low radial) to blue (high u or high radial)
      const towardEdge = max(u, radial.mul(float(0.6)));
      const col = mix(cCore, cBlue, smoothstep(float(0.0), float(0.7), towardEdge));

      const intensity = coneMask.mul(axialFade).mul(noiseMod).mul(uIntensity);
      const alpha = max(intensity, float(0.0));

      return vec4(col.mul(intensity), alpha);
    })();

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return { mesh, uIntensity };
  }

  /**
   * Sync visuals to vehicle state. Pose follows vehicle.body. RCS demand is
   * mapped to per-jet target intensities and smoothed toward over ~150 ms.
   */
  sync(vehicle: Vehicle, dt: number = 1 / 60, camera?: THREE.Camera): void {
    // Don't fire RCS visually pre-staging — same as physics gate.
    const enabled = vehicle.staged && !vehicle.crashed && !vehicle.latched;

    // Compute per-jet target intensities from demand axes.
    // Jet index/angle: 0 → +X (cos 0°), 1 → +Z (cos 90°), 2 → -X, 3 → -Z.
    //
    // Pitch torque around body +X comes from a force on the ±Z side at the top
    // of the booster. By the right-hand rule, +X torque from a top-mounted
    // thruster requires force pointing in -Y (downward) on the +Z side, which
    // means the *gas exits* in +Z (jet on the +Z face fires outward).
    // pitchDemand > 0 → fire jet 1 (+Z), demand < 0 → fire jet 3 (-Z).
    //
    // Yaw torque around body +Z comes from force on the ±X side. yawDemand > 0
    // (positive Z torque) → fire jet 0 (+X side), demand < 0 → fire jet 2 (-X).
    //
    // rollDemand is body Y torque — generated by tangential firing at the top.
    // We light all four jets weakly when rolling (the actual pair geometry is
    // hidden in the lever arms; visualizing a roll burst on every jet reads OK).
    const rcs = vehicle.rcs;
    const pitch = enabled ? rcs.pitchDemand : 0;
    const yaw = enabled ? rcs.yawDemand : 0;
    const roll = enabled ? rcs.rollDemand : 0;

    const targets = [0, 0, 0, 0];
    // pitch
    if (pitch > 0) targets[1] = Math.max(targets[1], Math.min(1, pitch));
    else if (pitch < 0) targets[3] = Math.max(targets[3], Math.min(1, -pitch));
    // yaw
    if (yaw > 0) targets[0] = Math.max(targets[0], Math.min(1, yaw));
    else if (yaw < 0) targets[2] = Math.max(targets[2], Math.min(1, -yaw));
    // roll: small contribution to all jets
    const rollAbs = Math.min(1, Math.abs(roll)) * 0.5;
    if (rollAbs > 0) {
      for (let i = 0; i < 4; i++) targets[i] = Math.max(targets[i], rollAbs);
    }

    // Out-of-cold-gas → all targets snap to zero (still fade smoothly).
    if (rcs.gasMass <= 0) {
      for (let i = 0; i < 4; i++) targets[i] = 0;
    }

    // Smoothing time constant — ~120 ms feels crisp but not snappy.
    const tau = 0.12;
    const k = Math.min(1, dt / tau);

    // Compose the booster body transform: position + orientation.
    const bodyPos = vehicle.body.position;
    const bodyQuat = vehicle.body.orientation;

    for (let i = 0; i < 4; i++) {
      const jet = this.jets[i];
      // Smooth toward target.
      jet.smoothed += (targets[i] - jet.smoothed) * k;
      const visible = jet.smoothed > 0.01;
      jet.mesh.visible = visible;
      jet.uIntensity.value = jet.smoothed;

      if (!visible) continue;

      // Position jet sprite center: body-frame anchor → world frame.
      // anchor = side * (RADIUS + outset) + Y * BODY_Y, transformed by body quat.
      _ANCHOR.copy(jet.side).multiplyScalar(RCSJets.OUTSET);
      _ANCHOR.y = RCSJets.BODY_Y;
      _ANCHOR.applyQuaternion(bodyQuat).add(bodyPos);
      jet.mesh.position.copy(_ANCHOR);

      // Orient sprite so its local +X points outward radially from the booster
      // in world frame, then billboard yaw toward camera around that axis. We
      // simplify: just look at camera but constrain so the cone axis points
      // outward. Easier: lookAt camera, then rotate so the long axis aligns
      // with the outward direction.
      if (camera) {
        // Outward direction in world frame
        _OUTWARD.copy(jet.side).applyQuaternion(bodyQuat).normalize();
        // Build a basis: x = outward, then face the plane toward camera.
        _CAMDIR.copy(camera.position).sub(jet.mesh.position).normalize();
        // Normal of the sprite plane = cross(outward, up_screen). To make the
        // sprite face camera while keeping its +X along outward, take Y as the
        // component of camDir orthogonal to outward.
        _UP.copy(_CAMDIR).addScaledVector(_OUTWARD, -_CAMDIR.dot(_OUTWARD)).normalize();
        if (_UP.lengthSq() < 1e-6) _UP.set(0, 1, 0);
        _NORMAL.crossVectors(_OUTWARD, _UP).normalize();
        // Build rotation matrix from basis: columns = (outward, up, normal).
        _MAT.makeBasis(_OUTWARD, _UP, _NORMAL);
        jet.mesh.quaternion.setFromRotationMatrix(_MAT);
      } else {
        // No camera: just align outward in world frame.
        _OUTWARD.copy(jet.side).applyQuaternion(bodyQuat).normalize();
        _UP.set(0, 1, 0);
        if (Math.abs(_OUTWARD.dot(_UP)) > 0.99) _UP.set(1, 0, 0);
        _NORMAL.crossVectors(_OUTWARD, _UP).normalize();
        _UP.crossVectors(_NORMAL, _OUTWARD).normalize();
        _MAT.makeBasis(_OUTWARD, _UP, _NORMAL);
        jet.mesh.quaternion.setFromRotationMatrix(_MAT);
      }
    }
  }
}

const _ANCHOR = new THREE.Vector3();
const _OUTWARD = new THREE.Vector3();
const _UP = new THREE.Vector3();
const _NORMAL = new THREE.Vector3();
const _CAMDIR = new THREE.Vector3();
const _MAT = new THREE.Matrix4();
