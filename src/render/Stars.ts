import * as THREE from 'three/webgpu';
import {
  Fn, vec3, vec4, float, mix, smoothstep,
  positionLocal, mx_noise_float, abs as tslAbs,
} from 'three/tsl';

/**
 * Background star field. Giant inside-out sphere, rendered with TSL noise
 * thresholding so we get scattered bright dots without a texture asset.
 *
 * Sized large enough (1e8) that everything in the scene — Earth, ship, the
 * launch pad — sits inside it. The stars are only visible where the SkyMesh
 * + atmosphere haze fade out (high altitude, looking up or out).
 *
 * Same noise-based starfield pattern as `EarthView.ts` originally used in
 * the PIP, just relocated to the main scene.
 */
export class Stars {
  mesh: THREE.Mesh;

  static readonly RADIUS = 1e8;

  constructor() {
    const geo = new THREE.SphereGeometry(Stars.RADIUS, 32, 24);
    const mat = new THREE.MeshBasicNodeMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    mat.colorNode = Fn(() => {
      const p = positionLocal.div(Stars.RADIUS);
      // Looser thresholds so more stars are visible — they should pepper the
      // night sky, not be a few rare dots. Two layers at different frequencies
      // for variation in apparent star size.
      const small = mx_noise_float(p.mul(220).xyz, 1, 0).add(0.5);
      const big = mx_noise_float(p.mul(80).add(13).xyz, 1, 0).add(0.5);
      const starsSmall = smoothstep(float(0.85), float(0.95), small);
      const starsBig = smoothstep(float(0.92), float(0.98), big).mul(1.2);
      const intensity = tslAbs(starsSmall).add(tslAbs(starsBig));
      // Very faint blue-tinted nebula. Kept dark so the deep-space backdrop
      // reads as black rather than illuminated.
      const nebula = mx_noise_float(p.mul(7).add(99).xyz, 1, 0).add(0.5);
      const nebulaTint = mix(vec3(0.002, 0.002, 0.006), vec3(0.008, 0.006, 0.014),
                             smoothstep(float(0.4), float(0.7), nebula));

      const starColor = vec3(1.0, 1.0, 1.0).mul(intensity);
      return vec4(nebulaTint.add(starColor), 1.0);
    })();

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    // Always rendered first; SkyMesh and Earth draw on top during the day.
    this.mesh.renderOrder = -10;
  }
}
