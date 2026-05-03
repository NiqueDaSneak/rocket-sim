import * as THREE from 'three/webgpu';
import { Vector3, Quaternion } from 'three';
import {
  Fn, vec2, vec3, vec4, float, uniform, mix, smoothstep, dot, normalize,
  positionLocal, normalLocal, varying, mx_noise_float, time, uv,
  texture as tslTexture,
  max as tslMax,
} from 'three/tsl';

/**
 * Real-scale Earth, lives in the main scene. Centered at world (0, -EARTH_R, 0)
 * so the launch pad at world y=0 sits on the planet's surface — we rotate the
 * sphere so that Boca Chica's geographic position ends up at the local north
 * pole (the surface point at world (0,0,0)).
 *
 * Surface uses the solarsystemscope.com 2K Earth daymap / nightmap / cloudmap
 * (NASA-derived, CC BY 4.0). Standard SphereGeometry UVs ARE equirectangular,
 * so `uv()` samples them correctly.
 */
export class EarthSphere {
  group = new THREE.Group();
  private inner = new THREE.Group();   // rotated: aligns BC to local north pole
  earth: THREE.Mesh;
  clouds: THREE.Mesh;
  atmosphere: THREE.Mesh;

  /** Real Earth radius (m). */
  static readonly EARTH_RADIUS = 6_378_000;
  static readonly CLOUD_ALT = 12_000;
  static readonly ATMOSPHERE_ALT = 25_000;

  /** Boca Chica, TX — SpaceX Starbase. */
  static readonly LAUNCH_LAT = 25.997 * Math.PI / 180;
  static readonly LAUNCH_LON = -97.156 * Math.PI / 180;

  /**
   * Quaternion that rotates the geometry so that the Boca Chica geographic
   * surface point (at lat/lon above) ends up at the local mesh's north pole
   * (0,1,0). Used to transform world-space sun direction into mesh-local
   * coords for shading.
   */
  private alignQuat: Quaternion;

  // Sun direction uniform — stored in MESH-LOCAL coords (post-rotation), so
  // the day/night terminator aligns correctly with the rotated geography.
  private uSunDir = uniform(new Vector3(0.5, 0.6, 0.6).normalize());
  private worldSunDir = new Vector3(0.5, 0.6, 0.6).normalize();

  // Texture handles (loaded async; assigned to material maps once ready).
  private texDay: THREE.Texture;
  private texNight: THREE.Texture;
  private texClouds: THREE.Texture;

  constructor() {
    // World-space: launch pad sits at (0,0,0); Earth center at (0,-EARTH_R,0).
    this.group.position.set(0, -EarthSphere.EARTH_RADIUS, 0);

    // Compute the alignment rotation once.
    // Geographic-to-3D for SphereGeometry's default UV layout:
    //   With three.js SphereGeometry default, longitude=0 is at +Z (or -Z
    //   depending on phi offset) and latitude is around X-axis. Empirically
    //   for the standard sphere, equirectangular u=0 maps to longitude=180°
    //   on the +Z side. We just need ANY mapping that places BC's surface
    //   point at local (0,1,0); the texture already encodes geography, so
    //   visually rotating the sphere by the correct quaternion lines it up.
    const lat = EarthSphere.LAUNCH_LAT;
    const lon = EarthSphere.LAUNCH_LON;
    // three.js SphereGeometry UV → vertex mapping:
    //   theta = lon + π,  phi = π/2 - lat
    //   x = -cos(theta)·sin(phi), y = cos(phi), z = sin(theta)·sin(phi)
    // After substituting and simplifying:
    //   x =  cos(lat)·cos(lon)
    //   y =  sin(lat)
    //   z = -cos(lat)·sin(lon)
    // Earth equirectangular convention assumed: u=0.5 → lon=0° (Greenwich),
    // v=1 → lat=90°N. Both day/night/cloud textures from solarsystemscope use it.
    const bc = new Vector3(
      Math.cos(lat) * Math.cos(lon),
      Math.sin(lat),
      -Math.cos(lat) * Math.sin(lon),
    ).normalize();
    // Rotation taking bc → (0,1,0) so Boca Chica ends up at local north pole.
    this.alignQuat = new Quaternion().setFromUnitVectors(bc, new Vector3(0, 1, 0));

    // Load textures (async — material picks them up once loaded; meanwhile
    // sampling returns black/transparent which the procedural fallback in
    // colorNode masks. We pass the texture handle into TSL right now even
    // though its image hasn't loaded yet — three.js handles the async upload.)
    const loader = new THREE.TextureLoader();
    this.texDay = loader.load('/assets/textures/earth/earth_day.jpg');
    this.texNight = loader.load('/assets/textures/earth/earth_night.jpg');
    this.texClouds = loader.load('/assets/textures/earth/earth_clouds.jpg');
    this.texDay.colorSpace = THREE.SRGBColorSpace;
    this.texNight.colorSpace = THREE.SRGBColorSpace;
    this.texClouds.colorSpace = THREE.NoColorSpace; // grayscale used as alpha
    this.texDay.anisotropy = 8;
    this.texNight.anisotropy = 8;
    this.texClouds.anisotropy = 8;

    this.earth = this.buildEarth();
    this.clouds = this.buildClouds();
    this.atmosphere = this.buildAtmosphere();

    // Render order: stars (-10), Earth (-5), clouds (-4), atmosphere (-3).
    this.earth.renderOrder = -5;
    this.clouds.renderOrder = -4;
    this.atmosphere.renderOrder = -3;

    // Apply the BC→pole rotation to the inner group so geometry-local UVs
    // remain correct (UVs are unaffected by mesh transform).
    this.inner.quaternion.copy(this.alignQuat);
    this.inner.add(this.earth);
    this.inner.add(this.clouds);
    this.inner.add(this.atmosphere);
    this.group.add(this.inner);

    // Initialize sun-in-mesh-local from the default world sun.
    this.setSunDirection(this.worldSunDir);
  }

  /**
   * @param dir World-space direction toward the sun.
   * Internally stored in mesh-local coords so shader's `dot(n_local, sun_local)`
   * gives the correct day/night terminator for the rotated geography.
   */
  setSunDirection(dir: Vector3) {
    this.worldSunDir.copy(dir).normalize();
    // Local = inverse(alignQuat) * world.
    const local = this.worldSunDir.clone().applyQuaternion(this.alignQuat.clone().invert());
    this.uSunDir.value.copy(local).normalize();
  }

  private buildEarth(): THREE.Mesh {
    const geo = new THREE.SphereGeometry(EarthSphere.EARTH_RADIUS, 128, 96);
    const mat = new THREE.MeshBasicNodeMaterial({ fog: false });

    const sunDir = this.uSunDir;
    const vNormal = varying(vec3(0, 1, 0));

    mat.positionNode = Fn(() => {
      vNormal.assign(normalize(normalLocal));
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const n = normalize(vNormal);

      // Sample day/night textures using sphere's built-in equirectangular UVs.
      const dayColor = tslTexture(this.texDay, uv()).rgb;
      const nightTex = tslTexture(this.texNight, uv()).rgb;

      // Lambertian sun term — soft terminator. We deliberately use a wide
      // smoothstep + high ambient so the day side reads as a bright planet,
      // not a dim sphere. Real Earth-from-space photos show vivid surface
      // color at all sun angles thanks to atmospheric scattering — we
      // approximate that with a generous ambient floor.
      const sunN = normalize(sunDir);
      const lambert = dot(n, sunN);
      const dayMix = smoothstep(float(-0.20), float(0.10), lambert);

      // Day side: half ambient + half lambert. Even backlit pixels keep
      // ~50% of the texture's full color (atmospheric scattering proxy).
      const lit = dayColor.mul(tslMax(lambert, float(0.0)).mul(0.6).add(0.5));
      // Slight saturation bump on the surface — orbital photos read more
      // saturated than the source texture due to Rayleigh scattering tint.
      const dayLit = lit.mul(1.15);

      // Night-side: punch up the city lights from the night texture
      const nightColor = nightTex.mul(1.5);

      return vec4(mix(nightColor, dayLit, dayMix), 1.0);
    })();

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  private buildClouds(): THREE.Mesh {
    const r = EarthSphere.EARTH_RADIUS + EarthSphere.CLOUD_ALT;
    const geo = new THREE.SphereGeometry(r, 96, 72);
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
    });

    const sunDir = this.uSunDir;
    const t = time;
    const vNormal = varying(vec3(0, 1, 0));

    mat.positionNode = Fn(() => {
      vNormal.assign(normalize(normalLocal));
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const n = normalize(vNormal);

      // Sample cloud texture — its luminance gives us alpha. Slow drift in U
      // simulates Earth rotation under the cloud layer.
      const drift = t.mul(0.0015);
      const cloudUV = uv().add(vec2(drift, 0));
      const cloudSample = tslTexture(this.texClouds, cloudUV).r;

      // Threshold + soften so we get distinct cloud puffs (vs uniform haze).
      // Boost noise slightly to break up texture tiling.
      const breakupNoise = mx_noise_float(n.mul(8.0), 1, 0).mul(0.5).add(0.5).mul(0.15);
      const alpha = smoothstep(float(0.35), float(0.85), cloudSample.add(breakupNoise)).mul(0.65);

      const sunN = normalize(sunDir);
      const lambert = tslMax(dot(n, sunN), float(0.0));
      const lit = float(0.4).add(lambert.mul(0.85));
      const cloudColor = vec3(1.0, 1.0, 1.0).mul(lit);

      return vec4(cloudColor, alpha);
    })();

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  /**
   * Atmospheric rim glow. Larger sphere, back-side rendered, additive blend.
   */
  private buildAtmosphere(): THREE.Mesh {
    const r = EarthSphere.EARTH_RADIUS + EarthSphere.ATMOSPHERE_ALT;
    const geo = new THREE.SphereGeometry(r, 64, 48);
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      fog: false,
    });

    const sunDir = this.uSunDir;
    const vNormal = varying(vec3(0, 1, 0));

    mat.positionNode = Fn(() => {
      vNormal.assign(normalize(normalLocal));
      return positionLocal;
    })();

    mat.colorNode = Fn(() => {
      const n = normalize(vNormal);
      const sunN = normalize(sunDir);
      const lambert = tslMax(dot(n, sunN), float(0.0));
      const dayBlue = vec3(0.42, 0.62, 0.95);
      const nightBlue = vec3(0.05, 0.08, 0.18);
      const tint = mix(nightBlue, dayBlue, smoothstep(float(0.0), float(0.4), lambert));
      return vec4(tint, 0.55);
    })();

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }
}
