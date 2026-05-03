import * as THREE from 'three/webgpu';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { cameraPosition, vec4, smoothstep, float } from 'three/tsl';

export interface SkyHandle {
  sky: SkyMesh;
  sunDirection: THREE.Vector3;
  setSun(elevationDeg: number, azimuthDeg: number): void;
}

export function buildSky(scene: THREE.Scene): SkyHandle {
  const sky = new SkyMesh();
  sky.scale.setScalar(500_000);
  // SkyMesh sits in the FAR pass (layer 1). The alpha-fades with camera
  // altitude so the far pass exposes Earth + stars at orbital altitudes.
  sky.layers.set(1);

  const baseFrag = sky.material.fragmentNode as any;
  if (baseFrag) {
    const altFade = float(1).sub(smoothstep(15_000, 45_000, cameraPosition.y));
    sky.material.fragmentNode = vec4(baseFrag.rgb, baseFrag.a.mul(altFade));
    sky.material.transparent = true;
    sky.material.depthWrite = false;
  }

  scene.add(sky);

  sky.turbidity.value = 4;
  sky.rayleigh.value = 1.8;
  sky.mieCoefficient.value = 0.006;
  sky.mieDirectionalG.value = 0.85;
  sky.cloudCoverage.value = 0.35;
  sky.cloudDensity.value = 0.55;
  sky.cloudElevation.value = 0.3;
  sky.cloudScale.value = 0.0002;
  sky.cloudSpeed.value = 0.00006;

  const sunDirection = new THREE.Vector3();

  function setSun(elevationDeg: number, azimuthDeg: number) {
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    sunDirection.setFromSphericalCoords(1, phi, theta);
    sky.sunPosition.value.copy(sunDirection);
  }

  setSun(22, 130);

  scene.background = null;

  return { sky, sunDirection, setSun };
}
