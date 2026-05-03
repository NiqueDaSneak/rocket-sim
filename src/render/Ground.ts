import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, mix, smoothstep, length,
  positionLocal, mx_noise_float, Loop, sign, step, dot, cross,
  transformNormalToView, varying, uniform, mul, sub, add, abs as tslAbs,
  uv, texture as tslTexture,
} from 'three/tsl';
import { loadPBRSet } from './PBRTextureLoader';

/**
 * Boca-Chica-style terrain. Procedural heightmap displaced PlaneGeometry with
 * domain-warped fBm — flat near the pad, gentle dunes outward, scrub + sand +
 * mud biomes blended by height and slope. Analytic normals via finite
 * difference so lighting actually responds to the terrain.
 *
 * Pattern adapted from three.js webgpu_tsl_procedural_terrain example.
 */
export function buildGround(scene: THREE.Scene) {
  // 80 km × 80 km terrain disc — large enough that the edge isn't visible
  // from camera altitudes up to ~100 km. Beyond that the Earth sphere takes
  // over (its surface near the launch pad is color-matched to this terrain
  // palette so the disc edge blends in seamlessly).
  // 384² grid keeps tri count proportional to the larger area; ~150k tris
  // total. Performance budget is fine with this geometry-only cost — no
  // additional draw passes.
  const geo = new THREE.PlaneGeometry(80_000, 80_000, 384, 384);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.93,
    metalness: 0,
    transparent: true,   // alpha-fade outer ring so Earth sphere shows through
  });

  // Frequency dropped so the noise wavelength stays the same in physical
  // units (was ~700m wavelength on 16km plane → keeps it on 80km plane).
  const positionFrequency = uniform(0.00028);
  const warpFrequency = uniform(2.0);
  const warpStrength = uniform(0.8);
  const strength = uniform(28.0);
  const noiseIterations = uniform(4);
  const padRadius = uniform(150);
  const padFlatten = uniform(380);

  // Biome colors — desaturated South-Texas coast.
  const colorSand = vec3(0.62, 0.55, 0.42);
  const colorWetSand = vec3(0.46, 0.42, 0.34);
  const colorScrub = vec3(0.38, 0.38, 0.24);
  const colorMud = vec3(0.30, 0.26, 0.20);
  const colorRock = vec3(0.42, 0.40, 0.36);
  const colorPad = vec3(0.30, 0.30, 0.31);

  /**
   * Elevation in meters. Three octaves of mx_noise summed in JS-side loop so
   * we don't fight the TSL Loop type weirdness. Pad-flatten mask zeroes the
   * elevation under the rocket. Adapted from procedural_terrain example.
   */
  function terrainElevation(xz: any): any {
    const base = xz.mul(positionFrequency);
    const n1 = mx_noise_float(base.xyy, 1, 0);
    const n2 = mx_noise_float(base.mul(2.3).add(17).xyy, 1, 0).mul(0.5);
    const n3 = mx_noise_float(base.mul(5.1).add(91).xyy, 1, 0).mul(0.25);
    const n4 = mx_noise_float(base.mul(11.7).add(31).xyy, 1, 0).mul(0.125);
    const summed = n1.add(n2).add(n3).add(n4);
    // Ridged: abs + reverse so peaks are sharper than valleys
    const e = summed.mul(strength);
    const r = length(xz);
    const padMask = smoothstep(padRadius, padFlatten, r);
    return e.mul(padMask);
  }
  void Fn; void Loop; void sign; void warpFrequency; void warpStrength; void noiseIterations;

  const vNormal = varying(vec3(0, 1, 0));
  const vPosition = varying(vec3(0, 0, 0));
  const vElevation = varying(float(0));

  // Satellite-imagery base. Loaded from
  // public/assets/textures/boca_chica_satellite/albedo.png (ComfyUI-generated
  // overhead view). When the texture finishes loading, `uSatBlend` is ramped
  // to 1 so the procedural biome palette is replaced with real-looking
  // geography. Pre-load (and on failure) it stays at 0 and we fall back to
  // the procedural composition below.
  const uSatBlend = uniform(0.0);
  const satTex = new THREE.TextureLoader().load(
    '/assets/textures/boca_chica_satellite/albedo.png',
    (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.anisotropy = 8;
      uSatBlend.value = 1.0;
    },
    undefined,
    () => { /* keep blend at 0 — fall back to procedural */ },
  );
  satTex.colorSpace = THREE.SRGBColorSpace;

  mat.positionNode = Fn(() => {
    const shift = float(4.0);
    const p = positionLocal.toVar();
    const elev = terrainElevation(p.xz);
    p.y.addAssign(elev);

    const pa = positionLocal.add(vec3(shift, 0, 0)).toVar();
    pa.y.addAssign(terrainElevation(pa.xz));
    const pb = positionLocal.add(vec3(0, 0, shift.negate())).toVar();
    pb.y.addAssign(terrainElevation(pb.xz));

    const toA = pa.sub(p).normalize();
    const toB = pb.sub(p).normalize();
    vNormal.assign(cross(toA, toB).normalize());
    vPosition.assign(p);
    vElevation.assign(elev);
    return p;
  })();

  mat.normalNode = transformNormalToView(vNormal);

  mat.colorNode = Fn(() => {
    const slope = dot(vNormal, vec3(0, 1, 0));
    const elev = vElevation;
    const r = length(vPosition.xz);

    // Per-fragment noise breaks up biome boundaries.
    const detail = mx_noise_float(vPosition.xz.mul(0.05).xyy, 1, 0).mul(0.5).add(0.5);
    const grit = mx_noise_float(vPosition.xz.mul(0.4).xyy, 1, 0).mul(0.5).add(0.5);

    // ----- Procedural base (fallback / blended in when satellite is absent)
    const procBase = colorSand.mul(mix(float(0.85), float(1.05), grit)).toVar();
    const wetMask = smoothstep(float(220), float(80), r);
    procBase.assign(mix(procBase, colorWetSand, wetMask.mul(0.5)));
    const scrubMask = smoothstep(float(0.0), float(2.5), elev)
      .mul(smoothstep(float(0.92), float(0.98), slope))
      .mul(smoothstep(float(600), float(1500), r))
      .mul(detail);
    procBase.assign(mix(procBase, colorScrub, scrubMask));
    const mudMask = smoothstep(float(0), float(-2), elev)
      .mul(smoothstep(float(1200), float(2200), r))
      .mul(mix(float(0.5), float(1.0), detail));
    procBase.assign(mix(procBase, colorMud, mudMask));
    const rockMask = smoothstep(float(0.93), float(0.78), slope);
    procBase.assign(mix(procBase, colorRock, rockMask));

    // ----- Satellite imagery (single 80km projected texture)
    // The plane's built-in UVs span (0,0)→(1,1). Pad sits at world (0,0,0) →
    // UV (0.5, 0.5). The generated satellite image has solid land in its
    // upper portion and coast/Gulf in its lower portion, so we shift UV down
    // (sample higher up in the texture) to put the pad on land with the Gulf
    // visible to the viewer's south-east.
    const PAD_UV_OFFSET = vec2(0.0, -0.18);
    const sampledUV = uv().add(PAD_UV_OFFSET);
    const satSample = tslTexture(satTex, sampledUV).rgb;
    // Multi-octave high-freq detail so close-up doesn't read as painted-flat.
    // Tiny color modulation only — doesn't shift the underlying geography.
    const detailA = mx_noise_float(vPosition.xz.mul(0.8).xyy, 1, 0).mul(0.06);
    const detailB = mx_noise_float(vPosition.xz.mul(3.5).xyy, 1, 0).mul(0.03);
    const closeUpGrit = detailA.add(detailB);
    const satWithGrit = satSample.mul(float(1.0).add(closeUpGrit));

    // Crossfade procedural ↔ satellite. uSatBlend = 0 before texture load,
    // 1 once it's ready.
    const base = mix(procBase, satWithGrit, uSatBlend).toVar();

    // Pad apron — solid concrete inside the flatten zone.
    const padMask = smoothstep(float(180), float(40), r);
    base.assign(mix(base, colorPad, padMask));

    return vec4(base, 1.0);
  })();

  // Alpha fade at outer 25% of the disc so the Earth sphere shows through
  // naturally, eliminating the disc-edge / Earth-surface seam visible from
  // mid-altitudes. Inside r=20km the disc is fully opaque; from r=20km→38km
  // it ramps to transparent, beyond that the Earth sphere is what you see.
  mat.opacityNode = Fn(() => {
    const r = length(vPosition.xz);
    return float(1.0).sub(smoothstep(float(20_000), float(38_000), r));
  })();

  mat.roughnessNode = Fn(() => {
    const slope = dot(vNormal, vec3(0, 1, 0));
    const r = length(vPosition.xz);
    const padMask = smoothstep(float(180), float(40), r);
    const sandRough = mix(float(0.93), float(0.98),
      mx_noise_float(vPosition.xz.mul(0.02).xyy, 1, 0).mul(0.5).add(0.5));
    const rockRough = float(0.85);
    const rockMask = smoothstep(float(0.93), float(0.78), slope);
    const padRough = float(0.78);
    return mix(mix(sandRough, rockRough, rockMask), padRough, padMask);
  })();

  // Suppress unused-import warnings for utilities pulled in for future tweaks.
  void mul; void sub; void add; void step; void mix; void smoothstep; void tslAbs;

  const ground = new THREE.Mesh(geo, mat);
  ground.position.y = 0;
  ground.receiveShadow = true;
  scene.add(ground);

  // Async-load the ComfyUI-generated boca_chica_ground PBR set and bind to the
  // material once available. Albedo + roughness only — the generated "normal"
  // map isn't tangent-space encoded and would shade incorrectly.
  void loadPBRSet('boca_chica_ground').then((pbr) => {
    if (pbr.albedo) {
      pbr.albedo.wrapS = pbr.albedo.wrapT = THREE.RepeatWrapping;
      // Tile across the 16km plane at ~10m intervals so the ground reads as
      // sand-textured rather than a single huge stretched image.
      pbr.albedo.repeat.set(1600, 1600);
      mat.map = pbr.albedo;
    }
    if (pbr.roughness) {
      pbr.roughness.wrapS = pbr.roughness.wrapT = THREE.RepeatWrapping;
      pbr.roughness.repeat.set(1600, 1600);
      mat.roughnessMap = pbr.roughness;
    }
    mat.needsUpdate = true;
  });

  // Pad slab + apron remain explicit meshes for definition.
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(35, 38, 2, 48),
    new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#46474a'), roughness: 0.78 }),
  );
  pad.position.y = 1;
  pad.receiveShadow = true;
  pad.castShadow = true;
  scene.add(pad);

  const apron = new THREE.Mesh(
    new THREE.CylinderGeometry(95, 100, 0.5, 64),
    new THREE.MeshStandardNodeMaterial({ color: new THREE.Color('#3a3835'), roughness: 0.92 }),
  );
  apron.position.y = 0.25;
  apron.receiveShadow = true;
  scene.add(apron);
}
