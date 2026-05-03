import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, uniform, mix, smoothstep, time, sin, cos,
  mx_noise_float, length, abs, max, min, positionLocal, attribute, oneMinus,
  uv,
} from 'three/tsl';

/**
 * OLM deluge — SpaceX-style flame-deflector water suppression effect, boosted
 * to match Boca Chica's actual industrial scale.
 *
 * Visual stages on independent meshes so blending modes can differ:
 *
 *   1. WATER (T-3 → T+0): a ring of tall curved curtain panels around the OLM
 *      perimeter. Per-vertex `aSheetId` decorrelates noise; v-axis "fall front"
 *      progresses downward as `uWaterT` ramps. Once water hits the deflector
 *      plate (v ≈ 1) the panel flares outward at the base for splash. White-blue
 *      with normal-blend low alpha.
 *
 *   2. SPLASH BURST (T+0, 2 s): a radial burst of bright sparks at the deluge
 *      plate when the water front lands. Short-lived, additive — looks like
 *      kicked-up spray hitting concrete.
 *
 *   3. INNER STEAM (T+0 → T+~6): a tighter ring of cones at radius 30–60 m that
 *      emerges first, close to the OLM. Faster bloom, slower drift — these are
 *      the ground-hugging clouds before the main expansion.
 *
 *   4. OUTER STEAM (T+0.5 → T+~14): the main steam plume, 16 cones expanding to
 *      ~180 m radius. Three-octave noise in the fragment, layered grays with
 *      bright noise spots for HDR/bloom pickup. Nearly opaque at peak; fades
 *      over the last 6 s.
 *
 * Triangle budget:
 *   - curtains: 12 × 48 ≈ 576 tris
 *   - outer steam: 16 × 64 ≈ 1024 tris
 *   - inner steam: 8 × 36 ≈ 288 tris
 *   - splash burst: 12 × 2 = 24 tris
 *   ≈ 1912 tris. Under the 4000 budget.
 */
export class Deluge {
  group = new THREE.Group();

  // Phase mixing.
  // uWaterT: 0 = inactive, 0..1 = falling, 1..N = sustained.
  // uSteamT: 0 = inactive, 0..1 = bloom, 1..N = expand+fade. Same scale used
  //   by both the inner and outer steam meshes (they age together).
  // uSplashT: 0 = inactive, 0..1 = splash impact, >1 = decaying.
  // uMasterFade: global fade-out multiplier set during stop().
  private uWaterT = uniform(0);
  private uSteamT = uniform(0);
  private uSplashT = uniform(0);
  private uMasterFade = uniform(0);

  // Wall-clock since each stage triggered (seconds).
  private waterAge = -1;
  private steamAge = -1;
  private splashAge = -1; // begins when water front hits the plate
  private totalAge = 0;
  private fading = false;

  // Lifecycle constants (seconds). Tuned for a heavier, longer deluge.
  private static readonly WATER_FALL_TIME = 1.0;
  private static readonly WATER_HOLD_TIME = 4.0;
  private static readonly WATER_FADE_TIME = 3.0;
  private static readonly SPLASH_LIFE = 2.0;
  private static readonly STEAM_BLOOM_TIME = 1.6;
  private static readonly STEAM_LIFE = 14.0;       // bumped from 10 → 14
  private static readonly TOTAL_LIFE = 14.0;       // bumped from 12 → 14
  /** Last 6 s of steam life is the fade-out window (per spec). */
  private static readonly STEAM_FADE_WINDOW = 6.0;

  // Geometry constants.
  private static readonly RING_RADIUS = 30;        // OLM ring radius (m)
  private static readonly WATER_HEIGHT = 15;
  private static readonly NUM_CURTAINS = 12;
  // Outer steam: main plume, expands to 180 m peak.
  private static readonly NUM_OUTER_CLOUDS = 16;
  private static readonly OUTER_STEAM_BASE = 8;
  private static readonly OUTER_STEAM_MAX_RADIUS = 180;
  // Inner steam: emerges first, hugs the OLM, expands to ~60 m.
  private static readonly NUM_INNER_CLOUDS = 8;
  private static readonly INNER_STEAM_BASE = 6;
  private static readonly INNER_STEAM_RING_RADIUS = 18;
  // Splash burst: radial sparks at the deluge plate.
  private static readonly NUM_SPLASH = 12;

  private waterMesh: THREE.Mesh;
  private outerSteamMesh: THREE.Mesh;
  private innerSteamMesh: THREE.Mesh;
  private splashMesh: THREE.Mesh;

  constructor() {
    this.waterMesh = this.buildWaterRing();
    this.outerSteamMesh = this.buildSteamRing('outer');
    this.innerSteamMesh = this.buildSteamRing('inner');
    this.splashMesh = this.buildSplashBurst();
    this.waterMesh.visible = false;
    this.outerSteamMesh.visible = false;
    this.innerSteamMesh.visible = false;
    this.splashMesh.visible = false;
    this.group.add(this.waterMesh);
    this.group.add(this.innerSteamMesh);   // inner first, drawn behind outer
    this.group.add(this.outerSteamMesh);
    this.group.add(this.splashMesh);
  }

  // ─── WATER CURTAIN RING ───────────────────────────────────────────────────

  private buildWaterRing(): THREE.Mesh {
    const N = Deluge.NUM_CURTAINS;
    const widthSegs = 3;
    const heightSegs = 8;
    const R = Deluge.RING_RADIUS;
    const H = Deluge.WATER_HEIGHT;
    const arcPerPanel = (Math.PI * 2 / N) * 0.95;

    const positions: number[] = [];
    const sheetIds: number[] = [];
    const sheetUs: number[] = [];
    const sheetVs: number[] = [];
    const indices: number[] = [];

    let vertOffset = 0;
    for (let p = 0; p < N; p++) {
      const angCenter = (p / N) * Math.PI * 2;
      const sheetId = p / N;
      for (let j = 0; j <= heightSegs; j++) {
        const v = j / heightSegs;
        const y = H * (1 - v);
        for (let i = 0; i <= widthSegs; i++) {
          const u = i / widthSegs;
          const ang = angCenter + (u - 0.5) * arcPerPanel;
          const x = Math.cos(ang) * R;
          const z = Math.sin(ang) * R;
          positions.push(x, y, z);
          sheetIds.push(sheetId);
          sheetUs.push(u);
          sheetVs.push(v);
        }
      }
      for (let j = 0; j < heightSegs; j++) {
        for (let i = 0; i < widthSegs; i++) {
          const a = vertOffset + j * (widthSegs + 1) + i;
          const b = a + 1;
          const c = a + (widthSegs + 1);
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
      vertOffset += (widthSegs + 1) * (heightSegs + 1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aSheetId', new THREE.Float32BufferAttribute(sheetIds, 1));
    geo.setAttribute('aSheetU', new THREE.Float32BufferAttribute(sheetUs, 1));
    geo.setAttribute('aSheetV', new THREE.Float32BufferAttribute(sheetVs, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });

    const aId = attribute<'float'>('aSheetId', 'float');
    const aU = attribute<'float'>('aSheetU', 'float');
    const aV = attribute<'float'>('aSheetV', 'float');
    const wT = this.uWaterT;
    const fade = this.uMasterFade;

    mat.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const front = smoothstep(float(0), float(1), wT);
      const reached = smoothstep(float(0.0), float(0.05), front.sub(aV));
      const splashAmount = reached.mul(smoothstep(float(0.6), float(1.0), aV));
      const radialLen = max(length(vec2(p.x, p.z)), float(0.001));
      const outX = p.x.div(radialLen);
      const outZ = p.z.div(radialLen);
      const wob = mx_noise_float(vec3(aId.mul(8.0), aU.mul(3.0), time.mul(2.5)), 1, 0)
        .mul(0.5).add(0.5);
      const splashR = splashAmount.mul(float(8.0)).mul(mix(float(0.6), float(1.4), wob));
      return vec3(p.x.add(outX.mul(splashR)), p.y, p.z.add(outZ.mul(splashR)));
    })();

    mat.fragmentNode = Fn(() => {
      const front = smoothstep(float(0), float(1), wT);
      const presence = smoothstep(float(0.0), float(0.08), front.sub(aV));

      const streaks = sin(aU.mul(28.0).add(aId.mul(50.0))).mul(0.5).add(0.5);
      const flowN = mx_noise_float(
        vec3(aU.mul(6.0).add(aId.mul(20.0)), aV.mul(4.0).sub(time.mul(8.0)), aId.mul(5.0)),
        1, 0,
      ).abs();
      const sheetTexture = mix(streaks, flowN, float(0.45));

      // Per spec: water layer brighter (1.2, 1.4, 1.5).
      const cWater = vec3(1.2, 1.4, 1.5);
      const cFoam = vec3(1.5, 1.65, 1.75);
      const foamMix = smoothstep(float(0.7), float(1.0), aV).mul(presence);
      const col = mix(cWater, cFoam, foamMix);

      const wRampIn = smoothstep(float(0.0), float(0.3), wT);
      const wRampOut = smoothstep(
        float((Deluge.WATER_FALL_TIME + Deluge.WATER_HOLD_TIME + Deluge.WATER_FADE_TIME) / Deluge.WATER_FALL_TIME),
        float((Deluge.WATER_FALL_TIME + Deluge.WATER_HOLD_TIME) / Deluge.WATER_FALL_TIME),
        wT,
      );
      const lifeMul = wRampIn.mul(wRampOut).mul(oneMinus(fade));
      const streakMask = smoothstep(float(0.35), float(0.85), sheetTexture);
      const edgeFade = smoothstep(float(0.0), float(0.15), aU)
        .mul(smoothstep(float(1.0), float(0.85), aU));

      const alpha = presence.mul(streakMask).mul(edgeFade).mul(lifeMul).mul(float(0.85));
      const brightness = mix(float(0.85), float(1.15), streakMask);
      return vec4(col.mul(brightness), alpha);
    })();

    void smoothstep; void abs; void min; void uv; void cos;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  // ─── STEAM CLOUD RING (outer or inner) ────────────────────────────────────

  /**
   * Build a ring of low-poly cones used for steam. The 'outer' ring is the
   * main plume (16 cones, expands to 180 m). The 'inner' ring (8 cones at a
   * tighter radius) emerges first, close to the OLM, then expands modestly.
   *
   * 'inner' uses a slightly faster bloom (less phase offset, smaller scale
   * caps) so it pops into existence ahead of the outer plume.
   */
  private buildSteamRing(kind: 'outer' | 'inner'): THREE.Mesh {
    const isOuter = kind === 'outer';
    const N = isOuter ? Deluge.NUM_OUTER_CLOUDS : Deluge.NUM_INNER_CLOUDS;
    const radialSegs = isOuter ? 8 : 6;
    const heightSegs = isOuter ? 4 : 3;
    const baseR = isOuter ? Deluge.OUTER_STEAM_BASE : Deluge.INNER_STEAM_BASE;
    const ringR = isOuter ? (Deluge.RING_RADIUS - 4) : Deluge.INNER_STEAM_RING_RADIUS;
    const coneH = 1;

    const positions: number[] = [];
    const cloudIds: number[] = [];
    const localUVs: number[] = [];
    const offsets: number[] = [];
    const indices: number[] = [];

    let vertOffset = 0;
    for (let p = 0; p < N; p++) {
      const ang = (p / N) * Math.PI * 2;
      const ax = Math.cos(ang) * ringR;
      const az = Math.sin(ang) * ringR;
      const cloudId = p / N;
      for (let j = 0; j <= heightSegs; j++) {
        const v = j / heightSegs;
        const r = baseR * (0.05 + v * 0.95);
        const y = coneH * v;
        for (let i = 0; i <= radialSegs; i++) {
          const u = i / radialSegs;
          const a = u * Math.PI * 2;
          positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
          cloudIds.push(cloudId);
          localUVs.push(u, v);
          offsets.push(ax, az);
        }
      }
      for (let j = 0; j < heightSegs; j++) {
        for (let i = 0; i < radialSegs; i++) {
          const a = vertOffset + j * (radialSegs + 1) + i;
          const b = a + 1;
          const c = a + (radialSegs + 1);
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
      vertOffset += (radialSegs + 1) * (heightSegs + 1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aCloudId', new THREE.Float32BufferAttribute(cloudIds, 1));
    geo.setAttribute('aCloudUV', new THREE.Float32BufferAttribute(localUVs, 2));
    geo.setAttribute('aCloudAnchor', new THREE.Float32BufferAttribute(offsets, 2));
    geo.setIndex(indices);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending, // Normal blend so peaks read as nearly opaque
      side: THREE.DoubleSide,
    });

    const aId = attribute<'float'>('aCloudId', 'float');
    const aUV = attribute<'vec2'>('aCloudUV', 'vec2');
    const aAnchor = attribute<'vec2'>('aCloudAnchor', 'vec2');
    const sT = this.uSteamT;
    const fade = this.uMasterFade;

    // Per-cloud expansion parameters depend on outer/inner. Outer expands
    // ~3× as far; inner caps quickly (it's the close-in layer).
    //
    // Per spec: slow expansion ~30%. We bake the slowdown into the growth-rate
    // term (was 0.18, now 0.13) and the bloom timing (1.5 → 1.6).
    const horizExpansionGain = isOuter ? 5.5 : 2.5; // multiplied by totalScale
    const growthRate = isOuter ? 0.13 : 0.18;       // age × this term, capped
    const growthCap = isOuter ? 1.4 : 0.8;
    const bloomPhaseSpread = isOuter ? 0.6 : 0.35;  // per-cone desync window
    const radialDriftGain = isOuter ? 18.0 : 6.0;   // outward drift with age
    const verticalGain = isOuter ? 12.0 : 5.0;

    mat.positionNode = Fn(() => {
      const u = aUV.x;
      const v = aUV.y;
      const id = aId;

      // Inner ring has *no* phase offset (kicks in immediately).
      const phaseOff = id.mul(float(bloomPhaseSpread));
      const ageRaw = sT.sub(phaseOff);
      const age = max(ageRaw, float(0.0));

      const bloom = smoothstep(float(0.0), float(Deluge.STEAM_BLOOM_TIME), age);
      const grow = min(age.mul(float(growthRate)), float(growthCap));
      const totalScale = bloom.mul(float(1.0)).add(grow);

      // Horizontal scale: stronger at base v=1 so cones flare outward.
      const horizScale = float(1.0).add(totalScale.mul(float(horizExpansionGain))).mul(mix(float(0.6), float(1.0), v));
      const vertScale = float(1.0).add(totalScale.mul(float(verticalGain)));

      const p = positionLocal.toVar();
      const sx = p.x.mul(horizScale);
      const sz = p.z.mul(horizScale);
      const sy = p.y.mul(vertScale);

      // Billow displacement via noise.
      const billowN = mx_noise_float(
        vec3(u.mul(4.0).add(id.mul(13.0)), v.mul(3.0), age.mul(0.6)),
        1, 0,
      );
      const billow = billowN.mul(float(2.0)).mul(bloom);
      const bx = cos(u.mul(float(Math.PI * 2))).mul(billow);
      const bz = sin(u.mul(float(Math.PI * 2))).mul(billow);

      const anchorLen = max(length(aAnchor), float(0.001));
      const ox = aAnchor.x.div(anchorLen);
      const oz = aAnchor.y.div(anchorLen);
      const radialDrift = totalScale.mul(float(radialDriftGain));

      const finalX = aAnchor.x.add(ox.mul(radialDrift)).add(sx).add(bx);
      const finalZ = aAnchor.y.add(oz.mul(radialDrift)).add(sz).add(bz);
      const finalY = sy.add(age.mul(float(isOuter ? 3.5 : 1.8)));

      return vec3(finalX, finalY, finalZ);
    })();

    mat.fragmentNode = Fn(() => {
      const u = aUV.x;
      const v = aUV.y;
      const id = aId;

      const phaseOff = id.mul(float(bloomPhaseSpread));
      const age = max(sT.sub(phaseOff), float(0.0));

      const bloomAlpha = smoothstep(float(0.0), float(Deluge.STEAM_BLOOM_TIME * 0.5), age);
      // Spec: nearly opaque at peak, fades over the last 6 s. Hold full
      // density up to (STEAM_LIFE - STEAM_FADE_WINDOW) then ramp out.
      const fadeStart = Deluge.STEAM_LIFE - Deluge.STEAM_FADE_WINDOW; // 8 s
      const lifeFade = smoothstep(float(Deluge.STEAM_LIFE), float(fadeStart), age);

      // Three-octave noise (was two octaves) for richer cloud structure.
      // Each octave doubles the frequency, halves the contribution.
      const n1 = mx_noise_float(
        vec3(u.mul(6.0).add(id.mul(11.0)), v.mul(4.0).sub(age.mul(0.4)), id.mul(3.0)),
        1, 0,
      ).abs();
      const n2 = mx_noise_float(
        vec3(u.mul(14.0).add(id.mul(25.0)), v.mul(8.0).add(age.mul(0.6)), age.mul(0.2)),
        1, 0,
      ).abs();
      const n3 = mx_noise_float(
        vec3(u.mul(28.0).add(id.mul(53.0)), v.mul(16.0).sub(age.mul(0.9)), age.mul(0.45)),
        1, 0,
      ).abs();
      // Weights sum to 1: 0.55 + 0.30 + 0.15
      const cellular = n1.mul(0.55).add(n2.mul(0.30)).add(n3.mul(0.15));

      const tipMask = smoothstep(float(0.0), float(0.18), v);
      const sideMask = smoothstep(float(1.05), float(0.5), v);
      const radialMask = tipMask.mul(sideMask);

      // Per spec — layered grays with bright noise spots.
      // Base steam (0.85, 0.85, 0.88), bright peaks (1.6, 1.6, 1.7).
      const cMidGray = vec3(0.85, 0.85, 0.88);
      const cDarkGray = vec3(0.55, 0.55, 0.6);
      const cBright = vec3(1.6, 1.6, 1.7);

      // Layer the grays by noise (older clouds slightly darker too).
      const youth = oneMinus(smoothstep(float(0.0), float(Deluge.STEAM_LIFE * 0.7), age));
      const grayLayer = mix(cDarkGray, cMidGray, n1);
      const baseCol = mix(grayLayer, cMidGray, youth.mul(float(0.6)));

      // Bright noise spots: where n2 (mid-octave) is high AND cloud is young
      const peakMask = smoothstep(float(0.55), float(0.95), n2).mul(youth);
      const finalCol = mix(baseCol, cBright, peakMask);

      // Density: 3-octave aggregate. Peaks nearly opaque.
      const density = smoothstep(float(0.20), float(0.78), cellular);

      // Spec: nearly opaque at peak. Outer pushes alpha to ~0.95, inner ~0.88.
      const peakAlpha = isOuter ? 0.95 : 0.88;

      const alpha = density
        .mul(radialMask)
        .mul(bloomAlpha)
        .mul(lifeFade)
        .mul(oneMinus(fade))
        .mul(float(peakAlpha));

      return vec4(finalCol, alpha);
    })();

    void abs; void min; void uv; void cos;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  // ─── SPLASH BURST ─────────────────────────────────────────────────────────

  /**
   * Brief radial burst of bright sparks at the deluge plate when water hits.
   * Triggered automatically when uWaterT crosses 1.0 (front reaches the plate).
   * 12 quad sprites arranged around the OLM perimeter, each kicking outward
   * with a noise-driven streak. 2 s lifetime, additive blending.
   */
  private buildSplashBurst(): THREE.Mesh {
    const N = Deluge.NUM_SPLASH;
    const positions: number[] = [];
    const sparkIds: number[] = [];
    const sparkUVs: number[] = [];
    const indices: number[] = [];

    // Each spark = a 1×1 quad tagged with a sparkId; the position node will
    // place + size the quad based on that id. Local-space quad lies on XY,
    // facing +Z; vertex shader translates/orients in world space.
    let vertOffset = 0;
    for (let p = 0; p < N; p++) {
      const sid = p / N;
      const corners: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
      for (const [cx, cy] of corners) {
        positions.push(cx, cy, 0);
        sparkIds.push(sid);
        sparkUVs.push((cx + 1) * 0.5, (cy + 1) * 0.5);
      }
      indices.push(vertOffset + 0, vertOffset + 1, vertOffset + 2,
                   vertOffset + 1, vertOffset + 3, vertOffset + 2);
      vertOffset += 4;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aSparkId', new THREE.Float32BufferAttribute(sparkIds, 1));
    geo.setAttribute('aSparkUV', new THREE.Float32BufferAttribute(sparkUVs, 2));
    geo.setIndex(indices);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const aId = attribute<'float'>('aSparkId', 'float');
    const aUV = attribute<'vec2'>('aSparkUV', 'vec2');
    const splT = this.uSplashT;
    const fade = this.uMasterFade;

    mat.positionNode = Fn(() => {
      const id = aId;
      // Phase 0..1 over SPLASH_LIFE.
      const phase = min(splT, float(1.0));
      // Each spark sits at angle 2π·id around the OLM perimeter, sliding outward.
      // We can't compute Math.cos in the shader from id directly — use builtin sin/cos.
      const ang = id.mul(float(Math.PI * 2));
      const baseR = float(Deluge.RING_RADIUS - 4);
      // Shoots outward from baseR to baseR+18 over the lifetime, then settles.
      const radius = baseR.add(phase.mul(float(18.0)));
      // Up-curve: rises 0→3 m then drops back.
      const ySplash = phase.mul(oneMinus(phase)).mul(float(12.0));

      const cx = cos(ang).mul(radius);
      const cz = sin(ang).mul(radius);

      // Quad size: starts large, shrinks with phase
      const sizeBase = float(4.0).mul(oneMinus(phase).mul(float(0.7)).add(float(0.3)));
      // Stretch the quad along the radial direction so it reads as a streak.
      const p = positionLocal;
      const px = p.x.mul(sizeBase).mul(float(1.6)); // along screen-X
      const py = p.y.mul(sizeBase);                 // along screen-Y

      // Orient the quad in the XZ plane facing +Y so it lies flat on the
      // deluge plate. Quad local +X → world radial outward, local +Y → world Y.
      const ox = cos(ang);
      const oz = sin(ang);
      // World position: anchor + (px·radial) + (0, py, 0)
      const wx = cx.add(px.mul(ox));
      const wy = float(2.0).add(ySplash).add(py);
      const wz = cz.add(px.mul(oz));
      return vec3(wx, wy, wz);
    })();

    mat.fragmentNode = Fn(() => {
      const u = aUV.x;
      const v = aUV.y;
      const id = aId;
      const phase = min(splT, float(1.0));

      // Streak shape: bright in the center along v, fading to edges.
      const vCentered = v.sub(float(0.5)).mul(float(2.0));
      const streakProfile = smoothstep(float(1.0), float(0.0), abs(vCentered));
      // U-axis: bright at leading edge (high u, since spark moves outward),
      // falls off behind it.
      const head = smoothstep(float(0.2), float(1.0), u);

      // Animate noise to give sparkle.
      const n = mx_noise_float(
        vec3(u.mul(8.0).add(id.mul(20.0)), v.mul(4.0), splT.mul(6.0)),
        1, 0,
      ).abs();

      // Lifetime envelope: bright burst at start, fades by phase=1.
      const env = oneMinus(phase).mul(oneMinus(phase));

      // Bright white-blue. HDR for bloom pickup.
      const cSpark = vec3(1.8, 2.0, 2.2);

      const intensity = streakProfile.mul(head).mul(env)
        .mul(mix(float(0.55), float(1.4), n))
        .mul(oneMinus(fade));

      return vec4(cSpark.mul(intensity), max(intensity, float(0.0)));
    })();

    void uv;

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  // ─── PUBLIC API ───────────────────────────────────────────────────────────

  /**
   * Trigger a deluge stage. PREIGNITION starts the water sheets; IGNITION
   * starts the steam plume (and lets the water finish its cycle naturally).
   * Calling start() multiple times is safe — re-triggering a stage that's
   * already running is a no-op.
   */
  start(phase: 'PREIGNITION' | 'IGNITION'): void {
    if (phase === 'PREIGNITION') {
      if (this.waterAge < 0) {
        this.waterAge = 0;
        this.totalAge = 0;
        this.fading = false;
        this.uMasterFade.value = 0;
        this.waterMesh.visible = true;
      }
    } else {
      // IGNITION
      if (this.steamAge < 0) {
        this.steamAge = 0;
        this.fading = false;
        this.uMasterFade.value = 0;
        this.outerSteamMesh.visible = true;
        this.innerSteamMesh.visible = true;
      }
    }
  }

  /** Begin global fade-out. All meshes blend out over ~1 s. */
  stop(): void {
    this.fading = true;
  }

  /**
   * Per-frame: advance internal clocks, push uniforms, auto-fade after the
   * total deluge lifetime. Safe to call when nothing is active.
   */
  update(dt: number): void {
    if (this.waterAge < 0 && this.steamAge < 0 && this.splashAge < 0) {
      this.waterMesh.visible = false;
      this.outerSteamMesh.visible = false;
      this.innerSteamMesh.visible = false;
      this.splashMesh.visible = false;
      return;
    }

    this.totalAge += dt;

    if (this.totalAge >= Deluge.TOTAL_LIFE && !this.fading) {
      this.fading = true;
    }

    if (this.fading) {
      this.uMasterFade.value = Math.min(1, this.uMasterFade.value + dt / 1.2);
      if (this.uMasterFade.value >= 1) {
        this.waterAge = -1;
        this.steamAge = -1;
        this.splashAge = -1;
        this.totalAge = 0;
        this.fading = false;
        this.uWaterT.value = 0;
        this.uSteamT.value = 0;
        this.uSplashT.value = 0;
        this.waterMesh.visible = false;
        this.outerSteamMesh.visible = false;
        this.innerSteamMesh.visible = false;
        this.splashMesh.visible = false;
        return;
      }
    }

    if (this.waterAge >= 0) {
      const prevWaterT = this.uWaterT.value;
      this.waterAge += dt;
      this.uWaterT.value = this.waterAge / Deluge.WATER_FALL_TIME;
      this.waterMesh.visible = true;
      // Auto-trigger the splash burst when the water front reaches the plate
      // (uWaterT crosses 1.0 for the first time).
      if (prevWaterT < 1.0 && this.uWaterT.value >= 1.0 && this.splashAge < 0) {
        this.splashAge = 0;
        this.splashMesh.visible = true;
      }
    }

    if (this.steamAge >= 0) {
      this.steamAge += dt;
      this.uSteamT.value = this.steamAge;
      this.outerSteamMesh.visible = true;
      this.innerSteamMesh.visible = true;
    }

    if (this.splashAge >= 0) {
      this.splashAge += dt;
      this.uSplashT.value = this.splashAge / Deluge.SPLASH_LIFE;
      if (this.splashAge >= Deluge.SPLASH_LIFE) {
        this.splashAge = -1;
        this.splashMesh.visible = false;
        this.uSplashT.value = 0;
      }
    }
  }
}
