import * as THREE from 'three/webgpu';
import { Fn, vec3, vec4, float, uniform, mix, smoothstep, time, sin, cos, mx_noise_float, length, abs } from 'three/tsl';
import type { Vehicle } from '../sim/Vehicle';

/**
 * Liftoff dust ring — TSL animated radial billboard. Expands outward from the pad
 * when the booster fires within ~80 m of the ground.
 *
 * Implementation: a flat disc (XZ plane) with a radially-expanding noisy alpha
 * pattern. Animation is driven by a uTrigger uniform that ramps 0→1 over a few
 * seconds when ignition starts, then fades.
 */
export class Dust {
  group = new THREE.Group();
  mesh: THREE.Mesh;
  private uPhase = uniform(0); // 0=just triggered, 1=fully expanded/dispersed
  private uIntensity = uniform(0); // gates the whole effect

  constructor() {
    const geo = new THREE.CircleGeometry(120, 96);
    geo.rotateX(-Math.PI / 2); // lay flat in XZ

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });

    const phase = this.uPhase;
    const intensity = this.uIntensity;
    const t = time;

    // Position in plane normalized 0..1 (radius / max radius)
    const r = length(vec3(positionWithoutY())).div(float(120));

    // Expanding ring: bright at the leading edge of the wave
    const wave = phase; // 0..1 expansion progress
    const ringPos = wave; // ring leading edge at this normalized radius
    // Bright on a ring of width ~0.15 around ringPos, falling off behind
    const distToRing = r.sub(ringPos);
    // strong forward edge, soft tail
    const ringFront = smoothstep(float(0.0), float(-0.05), distToRing); // bright when r < ringPos slightly
    const ringTail = smoothstep(float(0.4), float(0.0), abs(distToRing));
    const ringBrightness = ringFront.mul(ringTail);

    // Noise breaks up the ring into clumps
    const np = vec3(positionWithoutY().mul(0.06).x, time.mul(0.4), positionWithoutY().mul(0.06).z);
    const n = mx_noise_float(np).abs();
    const cloud = mix(float(0.5), float(1.0), n);

    // Color: warm dust (light tan / gray-orange)
    const dustColor = vec3(0.65, 0.55, 0.45);
    // fade with phase (fully gone at phase=1)
    const lifetime = smoothstep(float(1.0), float(0.6), phase);

    const alpha = ringBrightness.mul(cloud).mul(intensity).mul(lifetime).mul(0.85);

    mat.fragmentNode = vec4(dustColor.mul(mix(float(0.7), float(1.2), n)), alpha);
    // Suppress unused
    void sin; void cos; void t;

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.position.y = 0.5; // just above ground
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
  }

  /** Sync to vehicle: dust appears when engines are running near the ground. */
  sync(v: Vehicle, dt: number) {
    const baseY = v.body.position.y - 35.5; // booster base
    const enginesOn = v.engines.active > 0 && v.engines.throttle > 0.1 && v.fuelBooster > 0;
    const closeToGround = baseY < 80;
    const triggered = enginesOn && closeToGround;

    if (triggered) {
      // ramp uPhase 0..1 over 4 seconds
      this.uPhase.value = Math.min(1, this.uPhase.value + dt / 4);
      this.uIntensity.value = Math.min(1, this.uIntensity.value + dt * 3);
    } else {
      // Fade out
      this.uIntensity.value = Math.max(0, this.uIntensity.value - dt * 0.5);
      if (this.uIntensity.value <= 0.01) {
        this.uPhase.value = 0; // reset for next launch
      }
    }
    this.mesh.visible = this.uIntensity.value > 0.02;
  }
}

// Helper: positionLocal but ignoring Y (since the disc lives in XZ).
// We just use positionLocal and rely on the geometry being flat.
import { positionLocal } from 'three/tsl';
function positionWithoutY() {
  return positionLocal;
}
