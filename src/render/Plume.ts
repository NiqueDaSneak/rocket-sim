import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, mix, smoothstep, length, atan, cos, sin,
  positionLocal, time, max, min, abs, uniform, mx_noise_float, step, oneMinus,
} from 'three/tsl';
import { Vehicle } from '../sim/Vehicle';

/**
 * Engine plume — vertex-deformed cylinder with a parabolic flare (tornado-style)
 * and cellular-noise advection on the fragment (flames-style). Three nested
 * tiers (outer red, middle orange, inner white core) build a fake-volumetric
 * fire column without ray-marching. Additive blending + bright colors push
 * the fragment into the bloom threshold.
 */
export class Plume {
  group = new THREE.Group();
  meshBooster: THREE.Mesh;
  private uThrottle = uniform(0);
  private uAtm = uniform(1.0);
  private layers: THREE.Mesh[] = [];

  constructor() {
    const outer = this.makeLayer({
      baseR: 8.5, length0: 95, tier: 'outer',
      flare: 0.0028, swirl: 0.04, hueLow: vec3(1.5, 0.32, 0.10), hueHigh: vec3(1.7, 0.6, 0.18),
      brightness: 0.85,
    });
    const middle = this.makeLayer({
      baseR: 5.0, length0: 80, tier: 'middle',
      flare: 0.0022, swirl: 0.03, hueLow: vec3(1.7, 0.7, 0.22), hueHigh: vec3(2.0, 1.0, 0.45),
      brightness: 1.20,
    });
    const core = this.makeLayer({
      baseR: 2.4, length0: 60, tier: 'core',
      flare: 0.0012, swirl: 0.02, hueLow: vec3(2.0, 1.4, 0.85), hueHigh: vec3(2.6, 2.0, 1.4),
      brightness: 1.6,
    });
    this.meshBooster = outer;
    this.group.add(outer, middle, core);
    this.layers = [outer, middle, core];
  }

  private makeLayer(opts: {
    baseR: number; length0: number; tier: 'outer' | 'middle' | 'core';
    flare: number; swirl: number; hueLow: any; hueHigh: any; brightness: number;
  }): THREE.Mesh {
    const { baseR, length0, tier, flare, swirl, hueLow, hueHigh, brightness } = opts;

    // Tall thin cylinder; vertex shader will flare the radius parabolically.
    const geo = new THREE.CylinderGeometry(baseR, baseR, length0, 28, 64, true);
    geo.translate(0, -length0 / 2, 0);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const throttle = this.uThrottle;
    const atm = this.uAtm;
    const t = time;

    // Position node — tornado-style parabolic-spiral radius warp.
    mat.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      // Cylindrical decomposition
      const angle = atan(p.z, p.x);
      const elev = p.y; // negative downward (geometry was translated down)
      // Distance from engine plane, normalized
      const yNorm = elev.negate().div(length0); // 0 at throat, 1 at tip
      // Throttle scales effective length
      const lengthScale = mix(float(0.55), float(1.45), throttle);
      const yScaled = yNorm.div(lengthScale);

      // Parabolic flare: r = baseR * (1 + flare * y²)
      const radiusMul = float(1).add(yScaled.pow(1.6).mul(flare * length0 * length0 * 0.0008));
      // Twist: rotate angle proportionally to depth + small temporal swirl
      const twist = yScaled.mul(0.6).add(t.mul(swirl));
      const a2 = angle.add(twist);

      // Recompose with new radius. Keep sign of original radial direction.
      const r = float(baseR).mul(radiusMul);
      // Pinch toward the tip (for a flame shape), mix from r at base to 0.15·r at tip
      const tipPinch = mix(float(1), float(0.15), smoothstep(float(0.6), float(1.05), yScaled));
      const rFinal = r.mul(tipPinch);

      // Add wobble from noise so the shape isn't a perfect spiral
      const wobble = mx_noise_float(vec3(angle.mul(2.5), elev.mul(0.05).add(t.mul(2.0)), float(tier === 'core' ? 7 : tier === 'middle' ? 3 : 1)), 1, 0).mul(yScaled.mul(0.5));
      const rWobble = rFinal.mul(float(1).add(wobble.mul(0.18)));

      return vec3(cos(a2).mul(rWobble), elev, sin(a2).mul(rWobble));
    })();

    // Fragment node — flames-style cellular noise advected over the surface.
    mat.fragmentNode = Fn(() => {
      const p = positionLocal;
      const angle = atan(p.z, p.x);
      const yNorm = p.y.negate().div(length0); // 0 at throat → 1 at tip
      const lengthScale = mix(float(0.55), float(1.45), throttle);
      const yScaled = yNorm.div(lengthScale);

      // Two-layer cellular advection: feature noise + detail noise scrolling upward
      const feat = mx_noise_float(vec3(angle.mul(1.6), yScaled.mul(2.0).sub(t.mul(2.4)), float(tier === 'core' ? 11 : tier === 'middle' ? 5 : 2)), 1, 0).abs();
      const detail = mx_noise_float(vec3(angle.mul(4.0), yScaled.mul(5.0).sub(t.mul(4.0)), float(tier === 'core' ? 13 : tier === 'middle' ? 7 : 3)), 1, 0).abs();

      // Mach diamonds: sin bands along axis, brighter in low atm
      const diamondPhase = sin(yScaled.mul(7.0).sub(t.mul(3.5)));
      const diamonds = max(float(0), diamondPhase).mul(oneMinus(atm)).mul(0.7);

      // Axial fade: rises near throat, fades by tip
      const axialFade = smoothstep(float(0), float(0.05), yScaled)
        .mul(smoothstep(float(1.05), float(0.35), yScaled));

      // Combine into intensity. Cellular structures break up the smooth gradient.
      const cellular = feat.mul(0.65).add(detail.mul(0.35));
      const turbMod = float(0.55).add(cellular.mul(0.85));
      const intensity = axialFade.mul(throttle).mul(brightness).mul(turbMod).add(diamonds.mul(throttle));

      // Color ramp: hueLow near throat → hueHigh in mid → cool red at tip
      const cTip = vec3(0.9, 0.18, 0.06);
      const lowToHigh = mix(hueLow, hueHigh, smoothstep(float(0), float(0.35), cellular));
      const ramped = mix(lowToHigh, cTip, smoothstep(float(0.55), float(1.0), yScaled));

      // Alpha: gated by axial fade so we don't see hard edges
      const alpha = min(intensity.mul(0.85), float(0.92));

      return vec4(ramped.mul(intensity), alpha);
    })();

    void step; void abs; void length;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  syncBooster(v: Vehicle, atm: number) {
    const enginePlane = _TMP_V.set(0, -Vehicle.BOOSTER_HEIGHT / 2, 0).applyQuaternion(v.body.orientation);
    this.meshBooster.position.copy(v.body.position).add(enginePlane);
    this.meshBooster.quaternion.copy(v.body.orientation);
    // Also sync the other layers since they share the group but need same transform
    for (const m of this.layers) {
      m.position.copy(this.meshBooster.position);
      m.quaternion.copy(this.meshBooster.quaternion);
    }
    const fraction = v.engines.active / 33;
    // Ignition ramp scales the visual plume so the flame grows from nothing
    // when engines first light, matching the actual thrust ramp.
    const t = v.engines.throttle * fraction * v.engines.ignitionProgress;
    this.uThrottle.value = t;
    this.uAtm.value = atm;
    const visible = t > 0.01 && v.fuelBooster > 0;
    for (const m of this.layers) m.visible = visible;
  }
}

const _TMP_V = new THREE.Vector3();
