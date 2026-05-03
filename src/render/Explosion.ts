import * as THREE from 'three/webgpu';
import {
  vec3, vec4, float, uniform, mix, smoothstep, time,
  uv, length, mx_noise_float, max, vec2,
} from 'three/tsl';

/**
 * Crash explosion fireball — TSL billboarded sprite. Always faces the camera so we
 * get a proper screen-space soft circle. The fragment uses UV-space radial distance
 * (where r=0 at center, r=1 at corners) — that's the right gradient for a fireball.
 *
 * Animation:
 *   - phase 0..0.1: rapid bloom (size + brightness peak)
 *   - phase 0.1..1: slow fade with cooling color (yellow → orange → red)
 *   - 3 second total lifetime
 */
export class Explosion {
  group = new THREE.Group();
  mesh: THREE.Mesh;
  private uPhase = uniform(1);   // 0 just triggered, 1 fully dispersed
  private uActive = uniform(0);

  constructor() {
    // Plane facing +Z; we'll set sprite-style billboarding in sync()
    const geo = new THREE.PlaneGeometry(80, 80);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const phase = this.uPhase;
    const active = this.uActive;
    const t = time;

    // UV space: distance from plane center (0..~0.7 at corners)
    const uvCentered = uv().sub(vec2(0.5, 0.5));
    const r = length(uvCentered).mul(2.0); // 0 at center, 1 at edge of unit square

    // Noise field on UV, advected over time
    const np = vec3(uvCentered.x.mul(6).add(t.mul(1.5)), uvCentered.y.mul(6).sub(t.mul(0.7)), t.mul(0.5));
    const n = mx_noise_float(np).abs();

    // Lifetime curves
    const peak = smoothstep(float(0.0), float(0.08), phase);     // ramp up
    const decay = smoothstep(float(1.0), float(0.1), phase);     // ramp down
    const brightness = peak.mul(decay);

    // Visible disc grows in early phase, holds, then fades
    const discRadius = mix(float(0.6), float(1.0), smoothstep(float(0.0), float(0.3), phase));
    // Soft falloff from center to disc edge, with noise breaking up the boundary
    const noiseDistort = mix(float(-0.15), float(0.15), n);
    const rWithNoise = r.add(noiseDistort);
    const radialMask = smoothstep(discRadius, float(0.0), rWithNoise);

    // Color: white-yellow center → orange → dark red edge, plus age-driven cooling
    const cWhite = vec3(2.5, 2.0, 1.0);
    const cYellow = vec3(2.0, 1.4, 0.4);
    const cOrange = vec3(1.7, 0.55, 0.15);
    const cDarkRed = vec3(0.7, 0.18, 0.06);
    const c1 = mix(cWhite, cYellow, smoothstep(float(0.0), float(0.25), r));
    const c2 = mix(c1, cOrange, smoothstep(float(0.25), float(0.55), r));
    const flame = mix(c2, cDarkRed, smoothstep(float(0.55), float(0.95), r));
    const cooled = mix(flame, cDarkRed, smoothstep(float(0.15), float(0.7), phase));

    const intensity = radialMask.mul(brightness).mul(active).mul(mix(float(0.6), float(1.3), n));

    mat.fragmentNode = vec4(cooled.mul(intensity), max(intensity, float(0.0)));

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  /** Trigger an explosion at the given world position. Sprite billboards to camera in sync. */
  trigger(x: number, y: number, z: number) {
    this.mesh.position.set(x, y, z);
    this.uActive.value = 1;
    this.uPhase.value = 0;
    this.mesh.visible = true;
  }

  clear() {
    this.uActive.value = 0;
    this.uPhase.value = 1;
    this.mesh.visible = false;
  }

  /** Advance lifecycle and billboard to camera. */
  update(dt: number, camera?: THREE.Camera) {
    if (this.uActive.value > 0) {
      this.uPhase.value = Math.min(1, this.uPhase.value + dt / 3);
      if (this.uPhase.value >= 1) {
        this.uActive.value = 0;
        this.mesh.visible = false;
      }
    }
    if (camera && this.mesh.visible) {
      this.mesh.lookAt(camera.position);
    }
  }
}
