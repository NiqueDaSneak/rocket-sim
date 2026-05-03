import * as THREE from 'three/webgpu';
import { Vector3 } from 'three';
import {
  Fn, vec3, vec4, float, uniform, mix, smoothstep, dot, normalize,
  positionLocal, normalLocal, normalWorld, normalView, varying,
  mx_noise_float, max as tslMax, abs as tslAbs,
} from 'three/tsl';

import { Ship } from '../sim/Ship';

/**
 * Self-contained orbital view scene used as a picture-in-picture render. Lives
 * in its own coordinate space so we can render Earth at a tractable scale
 * (radius ≈ 6.4 units) with the ship marker placed proportionally
 * (1 unit ≈ 1 000 km of real distance). This decouples the orbital framing
 * from the launch-site scale (where the booster is 71 m and Earth is, well,
 * far too big to render alongside it).
 *
 * Materials are pure procedural TSL — no texture file dependencies. The look
 * is loosely after the threejs `webgpu_tsl_earth` example: day/night blend by
 * sun angle, scattered city lights on the night side, advected cloud layer,
 * fresnel atmosphere rim, scattered stars in the background.
 */
export class EarthView {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  earth: THREE.Mesh;
  clouds: THREE.Mesh;
  atmosphere: THREE.Mesh;
  shipMarker: THREE.Mesh;
  stars: THREE.Mesh;
  sun: THREE.DirectionalLight;

  private uSunDir = uniform(vec3(1, 0, 0));
  private uTime = uniform(0);

  /** Visual radius of the Earth in this scene's units (≈ 1 unit / 1 000 km). */
  static readonly EARTH_VIEW_RADIUS = 6.378;

  constructor() {
    this.camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 1000);
    // Default camera placement: look at Earth from the side, slightly above the equator.
    this.camera.position.set(0, 2.0, 18);
    this.camera.lookAt(0, 0, 0);

    // Sun light — orientation slaved to setSunDirection(). Earth materials use
    // their own TSL lambertian against `uSunDir` rather than the scene's
    // directional light, so this is mostly cosmetic / for the marker's
    // standard material.
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.position.set(50, 0, 0);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.scene.add(new THREE.AmbientLight(0x223344, 0.25));

    this.earth = this.buildEarth();
    this.clouds = this.buildClouds();
    this.atmosphere = this.buildAtmosphere();
    this.stars = this.buildStars();
    this.shipMarker = this.buildShipMarker();

    this.scene.add(this.stars);
    this.scene.add(this.earth);
    this.scene.add(this.clouds);
    this.scene.add(this.atmosphere);
    this.scene.add(this.shipMarker);
  }

  // ─── Materials ────────────────────────────────────────────────────────────

  private buildEarth(): THREE.Mesh {
    // 64×48 segments — ~6k tris. Cheap and round enough at PIP resolution.
    const geo = new THREE.SphereGeometry(EarthView.EARTH_VIEW_RADIUS, 64, 48);
    const mat = new THREE.MeshBasicNodeMaterial();

    const sunDir = this.uSunDir;

    const vNormal = varying(vec3(0, 1, 0));
    const vPosLocal = varying(vec3(0, 0, 0));

    mat.positionNode = Fn(() => {
      vNormal.assign(normalize(normalLocal));
      vPosLocal.assign(positionLocal);
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const n = normalize(vNormal);
      const p = vPosLocal;

      // Continent / ocean mask via layered noise on the sphere position.
      const c1 = mx_noise_float(p.mul(0.55).xyz, 1, 0);
      const c2 = mx_noise_float(p.mul(1.4).add(11).xyz, 1, 0).mul(0.5);
      const c3 = mx_noise_float(p.mul(3.1).add(31).xyz, 1, 0).mul(0.25);
      const continentField = c1.add(c2).add(c3);
      const land = smoothstep(float(-0.05), float(0.25), continentField);

      // Day surface: deep ocean blue → coastal green → continental tan
      const ocean = vec3(0.04, 0.18, 0.36);
      const shoal = vec3(0.10, 0.34, 0.48);
      const grass = vec3(0.18, 0.40, 0.18);
      const tan = vec3(0.50, 0.42, 0.28);
      const oceanColor = mix(ocean, shoal, smoothstep(float(-0.10), float(0.05), continentField));
      const landColor = mix(grass, tan,
        smoothstep(float(0.25), float(0.75),
          mx_noise_float(p.mul(2.2).add(7).xyz, 1, 0).add(0.5)));
      const dayColor = mix(oceanColor, landColor, land);

      // Polar ice caps — high |y| in local space (sphere y) gets whitened.
      const polar = smoothstep(float(0.78), float(0.92), tslAbs(n.y));
      const dayWithIce = mix(dayColor, vec3(0.92, 0.94, 0.97), polar);

      // Lambertian sun term. Sharpened terminator via smoothstep.
      const lambert = dot(n, normalize(sunDir));
      const dayMix = smoothstep(float(-0.10), float(0.20), lambert);

      // Night side: dark continents with scattered city-light dots.
      // Threshold a higher-frequency noise on the LAND mask so cities only
      // appear on continents, not in the ocean.
      const cityNoise = mx_noise_float(p.mul(20.0).xyz, 1, 0).add(0.5);
      const cityMask = smoothstep(float(0.78), float(0.86), cityNoise).mul(land);
      const nightBase = mix(vec3(0.005, 0.008, 0.015), vec3(0.02, 0.03, 0.04), land);
      const cityGlow = vec3(2.4, 1.8, 0.9).mul(cityMask).mul(0.65);
      const nightColor = nightBase.add(cityGlow);

      // Day-side direct light contribution + ambient on the dark side
      const lit = dayWithIce.mul(tslMax(lambert, float(0.0)));
      const ambient = dayWithIce.mul(0.05);
      const dayLit = lit.add(ambient);

      return vec4(mix(nightColor, dayLit, dayMix), 1.0);
    })();

    const mesh = new THREE.Mesh(geo, mat);
    return mesh;
  }

  private buildClouds(): THREE.Mesh {
    const r = EarthView.EARTH_VIEW_RADIUS * 1.012;
    const geo = new THREE.SphereGeometry(r, 64, 48);
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
    });

    const sunDir = this.uSunDir;
    const t = this.uTime;

    const vNormal = varying(vec3(0, 1, 0));
    const vPosLocal = varying(vec3(0, 0, 0));

    mat.positionNode = Fn(() => {
      vNormal.assign(normalize(normalLocal));
      vPosLocal.assign(positionLocal);
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const n = normalize(vNormal);
      const p = vPosLocal;

      // Multi-octave noise advected over time around the sphere — fakes
      // rotating cloud bands. The advection axis is X so clouds flow
      // east → west like prevailing winds.
      const drift = vec3(t.mul(0.05), 0, 0);
      const c1 = mx_noise_float(p.mul(1.3).add(drift).xyz, 1, 0);
      const c2 = mx_noise_float(p.mul(3.1).add(drift.mul(2.3)).add(7).xyz, 1, 0).mul(0.5);
      const c3 = mx_noise_float(p.mul(6.7).add(drift.mul(4.1)).add(31).xyz, 1, 0).mul(0.25);
      const clouds = c1.add(c2).add(c3);

      // Threshold so we get distinct cloud islands rather than uniform fog
      const alpha = smoothstep(float(0.10), float(0.55), clouds).mul(0.65);

      // Lit by sun; faint blue rim from rayleigh
      const lambert = tslMax(dot(n, normalize(sunDir)), float(0.0));
      const lit = float(0.35).add(lambert.mul(0.85));
      const cloudColor = vec3(1.0, 1.0, 1.0).mul(lit);

      return vec4(cloudColor, alpha);
    })();

    return new THREE.Mesh(geo, mat);
  }

  /**
   * Soft fresnel halo. Larger sphere with back-side rendering and additive
   * blending so the edge picks up a sky-blue glow that fades into the void.
   */
  private buildAtmosphere(): THREE.Mesh {
    const r = EarthView.EARTH_VIEW_RADIUS * 1.06;
    const geo = new THREE.SphereGeometry(r, 64, 48);
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });

    const sunDir = this.uSunDir;
    const vNormalView = varying(vec3(0, 0, 1));
    const vNormalWorld = varying(vec3(0, 1, 0));

    mat.positionNode = Fn(() => {
      vNormalView.assign(normalize(normalView));
      vNormalWorld.assign(normalize(normalWorld));
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const nv = normalize(vNormalView);
      // For backside geometry, viewDir is +Z in view space → fresnel = 1 - |n·v|.
      // Power it up so the rim is sharp.
      const fresnel = float(1.0).sub(tslAbs(nv.z)).clamp(0, 1);
      const rim = fresnel.pow(2.0);

      // Sun-side glow shifts cyan; night-side glow fades to indigo.
      const sunFacing = dot(normalize(vNormalWorld), normalize(sunDir));
      const sunMix = smoothstep(float(-0.4), float(0.5), sunFacing);
      const dayHalo = vec3(0.35, 0.65, 1.05);
      const nightHalo = vec3(0.05, 0.08, 0.18);
      const haloColor = mix(nightHalo, dayHalo, sunMix);

      const intensity = rim.mul(0.9);
      return vec4(haloColor.mul(intensity), intensity);
    })();

    return new THREE.Mesh(geo, mat);
  }

  /**
   * Big inside-out sphere with procedural stars. Threshold of high-frequency
   * noise gives sparse white dots; dim background nebula via low-freq noise.
   */
  private buildStars(): THREE.Mesh {
    const geo = new THREE.SphereGeometry(500, 32, 16);
    const mat = new THREE.MeshBasicNodeMaterial({
      side: THREE.BackSide,
      depthWrite: false,
    });

    const vDir = varying(vec3(0, 0, 1));
    mat.positionNode = Fn(() => {
      vDir.assign(normalize(positionLocal));
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const p = vDir;
      const hi = mx_noise_float(p.mul(180).xyz, 1, 0).add(0.5);
      const star = smoothstep(float(0.94), float(0.99), hi);
      // Faint nebula tint
      const lo = mx_noise_float(p.mul(2.0).xyz, 1, 0).add(0.5).mul(0.05);
      const tint = vec3(0.10, 0.05, 0.20).mul(lo);
      const col = vec3(1.0, 1.0, 1.0).mul(star).add(tint);
      return vec4(col, 1.0);
    })();

    return new THREE.Mesh(geo, mat);
  }

  private buildShipMarker(): THREE.Mesh {
    // Tiny glowing capsule. Visible at PIP scale even when the ship is just
    // 0.2 units off the surface. Emissive so the bloom (if applied) catches it.
    const geo = new THREE.CapsuleGeometry(0.04, 0.10, 4, 8);
    const mat = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xfff1c2) });
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    return m;
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  /**
   * Maps real-world ship position (in main-sim coordinates, where the pad is
   * at world origin and Earth is implicit at (0, -EARTH_RADIUS, 0)) into the
   * orbital view's scaled coordinate system.
   *
   * The transform: take the geocentric position vector (ship - earthCenter),
   * scale by 1/METERS_PER_UNIT, place in scene. The scene's Earth center is
   * at scene origin, so the marker sits at radius ≈ 6.378 + altitudeUnits.
   */
  setShipPosition(realPos: Vector3): void {
    // Geocentric position vector. In main sim coords, the pad sits at world
    // origin and Earth's center is implicitly at (0, -EARTH_RADIUS, 0). So
    // adding EARTH_RADIUS to y gives the geocentric position in real meters.
    const gx = realPos.x;
    const gy = realPos.y + Ship.EARTH_RADIUS;
    const gz = realPos.z;
    const gMag = Math.hypot(gx, gy, gz);
    if (gMag < 1) return;

    // Scale geocentric radius to scene radius (so surface = EARTH_VIEW_RADIUS).
    const sceneR = (gMag / Ship.EARTH_RADIUS) * EarthView.EARTH_VIEW_RADIUS;
    const ux = gx / gMag;
    const uy = gy / gMag;
    const uz = gz / gMag;
    this.shipMarker.position.set(ux * sceneR, uy * sceneR, uz * sceneR);

    // Aim the camera so the ship + Earth limb compose nicely. Pull back along
    // the ship→Earth vector (so Earth fills most of the frame and the ship
    // sits on the limb).
    const camDist = EarthView.EARTH_VIEW_RADIUS * 2.4;
    const cx = ux * (sceneR + camDist * 0.7);
    const cy = uy * (sceneR + camDist * 0.7) + 1.5;
    const cz = uz * (sceneR + camDist * 0.7);
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(0, 0, 0);
  }

  /** Set sun direction (matches main scene). Drives day/night terminator. */
  setSunDirection(dir: Vector3): void {
    const d = _D.copy(dir).normalize();
    this.uSunDir.value.set(d.x, d.y, d.z);
    this.sun.position.set(d.x * 100, d.y * 100, d.z * 100);
    this.sun.target.position.set(0, 0, 0);
  }

  /** Advance time uniform (for cloud advection). */
  update(dt: number): void {
    this.uTime.value += dt;
  }

  /** Render this scene with the given renderer. Caller must have set the desired
   *  viewport / scissor before invoking. */
  render(renderer: THREE.WebGPURenderer): void {
    renderer.render(this.scene, this.camera);
  }

  /** Update camera aspect when the PIP region changes shape. */
  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}

const _D = new Vector3();
