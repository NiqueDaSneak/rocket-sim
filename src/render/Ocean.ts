import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, float, uniform, time, mx_noise_float, sin, mul, mix,
  positionLocal, transformNormalToView, varying, Loop, color,
} from 'three/tsl';

export interface OceanHandle {
  water: THREE.Mesh;
  setSun(direction: THREE.Vector3): void;
}

/**
 * Gulf-coast water adapted from webgpu_tsl_raging_sea: vertex-displaced sin
 * layers + noise iterations, analytic normals from finite-difference, foam
 * emissive that lights up wave crests. Quieter than the example (Boca-Chica
 * is calm chop, not stormy seas).
 */
export function buildOcean(scene: THREE.Scene, sunDirection: THREE.Vector3): OceanHandle {
  const geo = new THREE.PlaneGeometry(40_000, 40_000, 256, 256);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#0e2738'),
    roughness: 0.18,
    metalness: 0.0,
  });

  const largeWavesFreq = uniform(vec2(0.012, 0.008));
  const largeWavesSpeed = uniform(0.4);
  const largeWavesAmp = uniform(0.45);
  const smallWavesIters = uniform(3);
  const smallWavesFreq = uniform(0.08);
  const smallWavesSpeed = uniform(0.5);
  const smallWavesAmp = uniform(0.18);
  const normalShift = uniform(2.5);
  const foamColor = uniform(color(new THREE.Color('#aabfc6')));

  function wavesElevation(p: any): any {
    const big = mul(
      sin(p.x.mul(largeWavesFreq.x).add(time.mul(largeWavesSpeed))),
      sin(p.z.mul(largeWavesFreq.y).add(time.mul(largeWavesSpeed.mul(0.85)))),
      largeWavesAmp,
    ).toVar();

    Loop({ start: float(1), end: smallWavesIters.add(1) }, ({ i }: any) => {
      const ni = vec3(
        p.xz.add(2).mul(smallWavesFreq).mul(i),
        time.mul(smallWavesSpeed),
      );
      const w = mx_noise_float(ni, 1, 0).mul(smallWavesAmp).div(i).abs();
      big.subAssign(w);
    });

    return big;
  }

  const vNormal = varying(vec3(0, 1, 0));
  const vElevation = varying(float(0));

  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const e = wavesElevation(p);
    p.y.addAssign(e);

    const pa = positionLocal.add(vec3(normalShift, 0, 0)).toVar();
    pa.y.addAssign(wavesElevation(pa));
    const pb = positionLocal.add(vec3(0, 0, normalShift.negate())).toVar();
    pb.y.addAssign(wavesElevation(pb));

    const toA = pa.sub(p).normalize();
    const toB = pb.sub(p).normalize();
    vNormal.assign(toA.cross(toB).normalize());
    vElevation.assign(e);
    return p;
  })();

  mat.normalNode = transformNormalToView(vNormal);

  // Foam emissive: lights up only on the highest crests. Picked up by global
  // bloom node so we get glow on the breakers.
  mat.emissiveNode = Fn(() => {
    const remap = vElevation.sub(float(0.05)).div(float(0.45)).clamp(0, 1);
    const foam = remap.pow(6.0);
    return foamColor.mul(foam).mul(0.7);
  })();

  // Slight color modulation toward turquoise on the wave faces, deeper blue in troughs.
  mat.colorNode = Fn(() => {
    const surface = mix(
      vec3(0.04, 0.13, 0.18),
      vec3(0.10, 0.30, 0.34),
      vElevation.add(0.5).clamp(0, 1),
    );
    return surface;
  })();

  const water = new THREE.Mesh(geo, mat);
  // Offset east of the pad — Boca Chica peninsula geometry. Water y just below
  // ground baseline so wave troughs near the coast can dip the surface below
  // the local terrain edge without z-fighting with the pad.
  water.position.set(14_000, -0.6, 0);
  scene.add(water);

  function setSun(_dir: THREE.Vector3) {
    // Reserved: future wave-foam direction or sun reflection adjustment.
  }

  return { water, setSun };
}
