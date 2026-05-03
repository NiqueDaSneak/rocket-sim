import * as THREE from 'three/webgpu';
import { Vector3 } from 'three';
import { pass, fog, exponentialHeightFogFactor, vec3, float, mix, smoothstep } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { Sim } from '../sim/Sim';
import { buildSky, type SkyHandle } from './Sky';
import { buildGround } from './Ground';
import { buildOcean, type OceanHandle } from './Ocean';
import { VehicleViewGLTF as VehicleView } from './VehicleViewGLTF';
import { ShipViewGLTF as ShipView } from './ShipViewGLTF';
import { TowerViewGLTF as TowerView } from './TowerViewGLTF';
import { Plume } from './Plume';
import { Dust } from './Dust';
import { Explosion } from './Explosion';
import { Deluge } from './Deluge';
import { EarthSphere } from './EarthSphere';
import { Stars } from './Stars';
import { RCSJets } from './RCSJets';
import { EarthView } from './EarthView';

export class Renderer {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  vehicleView: VehicleView;
  shipView: ShipView;
  towerView: TowerView;
  plume: Plume;
  dust: Dust;
  explosion: Explosion;
  deluge: Deluge;
  rcsJets: RCSJets;
  private delugePreignTriggered = false;
  private delugeIgnitionTriggered = false;
  private lastPhase: string = '';
  sky: SkyHandle;
  ocean: OceanHandle;
  earthView: EarthView;
  earthSphere: EarthSphere;
  stars: Stars;
  private lastCrashed = false;
  private renderPipeline: THREE.RenderPipeline;
  private sunLight: THREE.DirectionalLight;

  cameraMode: 1 | 2 | 3 | 4 | 5 = 5;
  private orbit = { yaw: 0.6, pitch: 0.05, dist: 320 };
  private directorTime = 0;

  constructor(public renderer: THREE.WebGPURenderer, public sim: Sim) {
    // Main-pass camera: keeps near = 0.5, far = 50 km. The launch site, sky,
    // booster, water all live within this range with stable depth precision.
    // Earth + stars render in a separate far pass with a different camera
    // (see renderFarPass()), so this camera never has to deal with planetary
    // scales.
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, 50_000);

    this.sky = buildSky(this.scene);
    buildGround(this.scene);
    this.ocean = buildOcean(this.scene, this.sky.sunDirection);

    // Coastal haze + height-stratified fog. Foreground stays crisp (fog only
    // affects fragments below height=60m), but distant ground/water fades to
    // sky color at long viewZ — important for high-altitude shots where the
    // 16-km terrain disc and 40-km ocean would otherwise dominate the frame.
    // Tuned so pad area is clear, 5 km horizon is mildly hazy, and 30 km
    // overflight strongly blends into the sky.
    this.scene.fogNode = fog(
      vec3(0.84, 0.87, 0.88),
      exponentialHeightFogFactor(float(0.0000008), float(60)),
    );

    // Sun light aligned with SkyMesh sun direction. Casts shadows over a frustum
    // centered on the launch pad — booster + tower fall inside, dunes around.
    this.sunLight = new THREE.DirectionalLight(0xfff4dc, 3.2);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 2400;
    this.sunLight.shadow.camera.left = -340;
    this.sunLight.shadow.camera.right = 340;
    this.sunLight.shadow.camera.top = 340;
    this.sunLight.shadow.camera.bottom = -340;
    this.sunLight.shadow.bias = -0.0006;
    this.sunLight.shadow.normalBias = 0.4;
    this.sunLight.shadow.radius = 4;
    this.updateSunFromSky();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this.scene.add(new THREE.HemisphereLight(0x88aaff, 0x665544, 0.45));

    this.vehicleView = new VehicleView();
    enableShadows(this.vehicleView.group, true, true);
    this.scene.add(this.vehicleView.group);

    // Spawn the ship visualization upfront, even pre-stage. Pre-stage we
    // compute a "stacked" pose (booster pose + body-frame offset for the ship's
    // CoM above the hot-stage ring), so the user sees the full stack on the
    // pad. At sim.stage(), the ship rigid body is born at that exact pose +
    // a kick — the visual transition is seamless (no teleport).
    this.shipView = new ShipView();
    enableShadows(this.shipView.group, true, true);
    this.scene.add(this.shipView.group);

    this.towerView = new TowerView(sim.mechazilla);
    enableShadows(this.towerView.group, true, true);
    this.scene.add(this.towerView.group);

    this.plume = new Plume();
    this.scene.add(this.plume.group);

    this.dust = new Dust();
    this.scene.add(this.dust.group);

    this.explosion = new Explosion();
    this.scene.add(this.explosion.group);

    this.deluge = new Deluge();
    this.scene.add(this.deluge.group);

    // Real-scale Earth + stars on a SECOND render layer. The far camera
    // (set up below) only sees layer 1 with far = 1e9, so depth precision
    // doesn't bleed into the launch-site pass. The near camera sees only
    // layer 0 with far = 50 km — booster + tower + ground get sharp depth.
    // The two passes composite: launch site on top, sky/earth/stars behind.
    this.stars = new Stars();
    this.stars.mesh.layers.set(1);
    this.scene.add(this.stars.mesh);
    this.earthSphere = new EarthSphere();
    this.earthSphere.setSunDirection(this.sky.sunDirection);
    // Set the entire EarthSphere group + children to layer 1.
    this.earthSphere.group.traverse((o) => o.layers.set(1));
    this.scene.add(this.earthSphere.group);

    this.rcsJets = new RCSJets();
    this.scene.add(this.rcsJets.group);

    // Orbital view scene — separate scene used for the picture-in-picture
    // shot when the ship is in BOOST or ORBIT_COAST. Pure procedural TSL
    // (no texture deps) so it just compiles and runs.
    this.earthView = new EarthView();
    this.earthView.setSunDirection(this.sky.sunDirection);

    // ─── Two-pass renderer with layers ──────────────────────────────────────
    // Far pass: layer 1 (Earth, Stars, SkyMesh) with far = 1e9. Near pass:
    // layer 0 (launch site geometry) with far = 50 km. Composited so launch
    // site occludes background where it has alpha; otherwise background shows
    // through. Bloom applies to the near pass only — Earth and stars don't
    // need it. Both passes share camera pose; the far camera mirrors the
    // near camera every frame in render().
    this.camera.layers.set(0); // near camera sees only launch site
    this.farCamera = new THREE.PerspectiveCamera(45, 1, 1_000, 1e9);
    this.farCamera.layers.set(1);

    this.renderPipeline = new THREE.RenderPipeline(renderer);

    const farPassNode = pass(this.scene, this.farCamera);
    const farColor = farPassNode.getTextureNode('output');

    const nearPassNode = pass(this.scene, this.camera);
    const nearColor = nearPassNode.getTextureNode('output');
    const bloomPass = bloom(nearColor, 0.55, 0.5, 0.85);
    const nearComposed = nearColor.add(bloomPass);

    // Clear with alpha=0 so empty near-pass pixels (where no launch-site
    // geometry rendered) get nearColor.a = 0. The far pass with Sky+Earth+
    // Stars is composited there. Where the near pass has geometry,
    // nearColor.a is high and we use it (with bloom).
    renderer.setClearAlpha(0);
    this.renderPipeline.outputNode = mix(farColor, nearComposed, nearColor.a);
    void bloomPass; void smoothstep;
  }

  farCamera: THREE.PerspectiveCamera;

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.farCamera) {
      this.farCamera.aspect = w / h;
      this.farCamera.updateProjectionMatrix();
    }
  }

  /** Mirror near-camera pose to far camera so they're always the same view. */
  private syncFarCamera() {
    this.farCamera.position.copy(this.camera.position);
    this.farCamera.quaternion.copy(this.camera.quaternion);
    this.farCamera.fov = this.camera.fov;
    this.farCamera.updateProjectionMatrix();
  }

  render(dt: number) {
    this.vehicleView.sync(this.sim.vehicle);
    this.rcsJets.sync(this.sim.vehicle, dt, this.camera);

    // Ship pose: post-stage we follow sim.ship's rigid body. Pre-stage we
    // synthesize a "stacked" pose from the booster — body-frame Y offset is
    // BOOSTER/2 + RING + SHIP/2, then transformed into world frame. This
    // keeps the rocket visually stacked on the pad without a separate
    // pre-sep mesh, and avoids the teleport at separation.
    if (this.shipView) {
      if (this.sim.ship) {
        this.shipView.sync(this.sim.ship);
      } else {
        const v = this.sim.vehicle;
        // 71/2 + 50/2 + 1.5 ring gap = 62 m above booster CoM in body frame
        _SHIP_OFFSET.set(0, 62, 0).applyQuaternion(v.body.orientation);
        this.shipView.group.position.copy(v.body.position).add(_SHIP_OFFSET);
        this.shipView.group.quaternion.copy(v.body.orientation);
      }
    }

    this.towerView.sync();

    const alt = Math.max(0, this.sim.vehicle.altitude());
    const atmFrac = Math.min(1, this.sim.world.density(alt) / this.sim.world.rho0);
    this.plume.syncBooster(this.sim.vehicle, atmFrac);
    this.dust.sync(this.sim.vehicle, dt);

    if (this.sim.vehicle.crashed && !this.lastCrashed) {
      const p = this.sim.vehicle.body.position;
      this.explosion.trigger(p.x, Math.max(2, p.y), p.z);
    }
    if (!this.sim.vehicle.crashed && this.lastCrashed) {
      this.explosion.clear();
    }
    this.lastCrashed = this.sim.vehicle.crashed;
    this.explosion.update(dt, this.camera);

    // OLM deluge: water sheets at T-3 (last 3 s of countdown) and steam plume
    // when engines ignite at LIFTOFF. Self-fades after ~12 s; resets on a
    // re-armed countdown.
    const phase = this.sim.phase;
    const tPlus = this.sim.tPlus;
    if (phase === 'PRELAUNCH' && tPlus < -3) {
      // Reset triggers when a new countdown begins (e.g. after a reset).
      this.delugePreignTriggered = false;
      this.delugeIgnitionTriggered = false;
    }
    if (phase === 'PRELAUNCH' && tPlus >= -3 && tPlus <= 0 && !this.delugePreignTriggered) {
      this.deluge.start('PREIGNITION');
      this.delugePreignTriggered = true;
    }
    if (phase === 'LIFTOFF' && this.lastPhase !== 'LIFTOFF' && !this.delugeIgnitionTriggered) {
      this.deluge.start('IGNITION');
      this.delugeIgnitionTriggered = true;
    }
    this.lastPhase = phase;
    this.deluge.update(dt);

    this.directorTime += dt;
    this.updateDirectorTimeScale();
    this.updateCamera();
    this.syncFarCamera();
    this.renderPipeline.render();
  }

  /**
   * Phase-driven slow-mo. Composes with the user's timeScale via Sim.directorScale,
   * so pressing `T` still works — director just dials it down further during the
   * cinematic moments. Only active while in director mode.
   */
  private updateDirectorTimeScale() {
    if (this.cameraMode !== 5) {
      this.sim.directorScale = 1;
      return;
    }
    const phase = this.sim.phase;
    let mul = 1;
    if (phase === 'MAXQ') {
      mul = 0.5;
    } else if (phase === 'LANDING_BURN') {
      const v = this.sim.vehicle;
      const baseY = v.position.y - 71 / 2;
      if (baseY < 220) mul = 0.35;
      else if (baseY < 600) mul = 0.7;
    } else if (phase === 'CATCH_APPROACH') {
      mul = 0.3;
    } else if (phase === 'STAGE_SEP') {
      mul = 0.6;
    }
    this.sim.directorScale = mul;
  }

  setOrbit(yaw: number, pitch: number, dist: number) {
    this.orbit.yaw = yaw;
    this.orbit.pitch = pitch;
    this.orbit.dist = dist;
  }

  orbitDelta(dyaw: number, dpitch: number, ddist: number) {
    this.orbit.yaw += dyaw;
    this.orbit.pitch = Math.max(-1.2, Math.min(1.4, this.orbit.pitch + dpitch));
    this.orbit.dist = Math.max(20, Math.min(2000, this.orbit.dist * (1 + ddist)));
  }

  /** Position the directional light far along the sun direction. */
  private updateSunFromSky() {
    const d = this.sky.sunDirection;
    // Closer position keeps the shadow frustum tight enough for sharp shadows.
    this.sunLight.position.set(d.x * 800, d.y * 800, d.z * 800);
    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  /** Re-aim sun (used by future time-of-day controls). */
  setSunElevation(elevationDeg: number, azimuthDeg: number) {
    this.sky.setSun(elevationDeg, azimuthDeg);
    this.ocean.setSun(this.sky.sunDirection);
    this.updateSunFromSky();
  }

  private updateCamera() {
    const v = this.sim.vehicle;
    const target = new Vector3(v.position.x, v.position.y + 30, v.position.z);

    if (this.cameraMode === 1) {
      const { yaw, pitch, dist } = this.orbit;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      this.camera.position.set(
        target.x + dist * cp * sy,
        target.y + dist * sp,
        target.z + dist * cp * cy,
      );
      this.camera.lookAt(target);
    } else if (this.cameraMode === 2) {
      const back = new Vector3(0, 8, -40).applyQuaternion(v.orientation);
      this.camera.position.copy(v.position).add(back);
      this.camera.lookAt(v.position.x, v.position.y + 20, v.position.z);
    } else if (this.cameraMode === 3) {
      this.camera.position.set(this.sim.world.towerX + 5, 110, this.sim.world.towerZ);
      this.camera.lookAt(v.position);
    } else if (this.cameraMode === 5) {
      this.updateDirectorCamera(target);
    } else {
      const { yaw, pitch, dist } = this.orbit;
      this.camera.position.set(
        dist * Math.cos(pitch) * Math.sin(yaw),
        Math.max(2, dist * Math.sin(pitch) + 50),
        dist * Math.cos(pitch) * Math.cos(yaw),
      );
      this.camera.lookAt(0, 60, 0);
    }
  }

  /**
   * Director cam — chooses framing based on phase + drifts the camera slowly so
   * shots feel handheld. Stays out of the way until cameraMode = 5.
   */
  private updateDirectorCamera(target: Vector3) {
    const v = this.sim.vehicle;
    const phase = this.sim.phase;
    const t = this.directorTime;
    const tx = this.sim.world.towerX;
    const tz = this.sim.world.towerZ;

    const drift = (amp: number, freq: number) => Math.sin(t * freq) * amp;

    if (phase === 'PRELAUNCH') {
      // Hero shot from across the pad, low angle looking up at the stack
      this.camera.position.set(180 + drift(8, 0.05), 35 + drift(2, 0.07), 60 + drift(4, 0.04));
      this.camera.lookAt(0, 70, 0);
      return;
    }
    if (phase === 'LIFTOFF') {
      // Low tracking shot from the side as engines light
      this.camera.position.set(140 + drift(4, 0.2), 25, 45);
      this.camera.lookAt(v.position.x, v.position.y + 30, v.position.z);
      return;
    }
    if (phase === 'PITCHOVER') {
      // Wider pull as the vehicle starts the gravity turn
      this.camera.position.set(220 + drift(20, 0.05), 80, 100);
      this.camera.lookAt(v.position.x, v.position.y + 30, v.position.z);
      return;
    }
    if (phase === 'MAXQ') {
      // Chase from below, looking up — emphasizes the vapor-cone moment
      const back = new Vector3(0, -10, -55).applyQuaternion(v.orientation);
      this.camera.position.copy(v.position).add(back);
      this.camera.lookAt(v.position);
      return;
    }
    if (phase === 'MECO' || phase === 'STAGE_SEP') {
      // Pull out to frame both stages clearly
      const orbitY = v.position.y + 5;
      this.camera.position.set(v.position.x + 110, orbitY, v.position.z + 80);
      this.camera.lookAt(v.position.x, v.position.y + 35, v.position.z);
      return;
    }
    if (phase === 'BOOSTBACK') {
      // Chase cam framing the booster as it flips retrograde and burns. The
      // earlier "tower long-lens" framing put the camera AT the tower while
      // the vehicle was 5 km+ down-range — the tower legs filled the frame.
      // Track at a fixed world-space offset from the vehicle instead so the
      // booster + plume + curving Earth are always in shot.
      const offset = new Vector3(70 + drift(20, 0.05), 25, -90);
      this.camera.position.set(
        v.position.x + offset.x,
        v.position.y + offset.y,
        v.position.z + offset.z,
      );
      this.camera.lookAt(v.position.x, v.position.y, v.position.z);
      return;
    }
    if (phase === 'COAST') {
      // While the booster coasts down, the ship is climbing toward orbit. Cut
      // the camera UP to the ship for a high-altitude shot — that's where
      // the SkyMesh fades and Earth + stars become visible. The cinematic
      // beat: "you're at the apex of ascent, planet curving below you."
      const ship = this.sim.ship;
      if (ship) {
        // Frame the ship from a few hundred meters away with the camera
        // slightly above so we look down past the ship at the curving Earth.
        const back = new Vector3(-180, 60, -120);
        this.camera.position.copy(ship.body.position).add(back);
        this.camera.lookAt(ship.body.position);
        return;
      }
      // Fallback: external orbit on the booster
      const yaw = 0.5 + drift(0.3, 0.02);
      const dist = 260;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      this.camera.position.set(
        target.x + dist * sy,
        target.y + 30,
        target.z + dist * cy,
      );
      this.camera.lookAt(target);
      return;
    }
    if (phase === 'ENTRY_BURN') {
      // Below the booster, watching it punch through atmosphere
      const back = new Vector3(0, -25, -45).applyQuaternion(v.orientation);
      this.camera.position.copy(v.position).add(back);
      this.camera.lookAt(v.position.x, v.position.y, v.position.z);
      return;
    }
    if (phase === 'LANDING_BURN' || phase === 'CATCH_APPROACH') {
      // Side-on tower-cam: 90 m off the catch axis at mid-tower height. The
      // earlier "at the tower" framing put the camera literally inside the
      // tower legs, so the descending booster filled the frame as a black
      // silhouette. Pulling perpendicular to the catch axis frames the
      // tower + booster together, with horizon visible.
      const camY = Math.min(140, Math.max(70, v.position.y * 0.7 + 35));
      this.camera.position.set(tx - 30, camY, tz + 90);
      this.camera.lookAt(v.position.x, v.position.y - 5, v.position.z);
      return;
    }
    if (phase === 'CAUGHT') {
      // First 6 s on the catch (slow dolly in), then transition to ship third
      // act — follow the ship as it deorbits and lands.
      const ship = this.sim.ship;
      const sincePhase = t - this.directorPhaseStartT('CAUGHT');
      if (sincePhase < 6 || !ship) {
        const dist = 80 - Math.min(50, sincePhase * 8);
        this.camera.position.set(tx + dist, 110, tz + 25);
        this.camera.lookAt(tx, 95, tz);
        return;
      }
      // After 6s on the catch, follow ship third act
      this.frameShipThirdAct(ship);
      return;
    }
    if (phase === 'CRASHED') {
      // Wide framing of the impact, slow recede
      const dist = 220 + Math.min(220, t * 6);
      this.camera.position.set(v.position.x + dist * 0.7, 90, v.position.z + dist * 0.6);
      this.camera.lookAt(v.position.x, 30, v.position.z);
      return;
    }

    // Fallback: orbit
    const { yaw, pitch, dist } = this.orbit;
    this.camera.position.set(
      target.x + dist * Math.cos(pitch) * Math.sin(yaw),
      target.y + dist * Math.sin(pitch),
      target.z + dist * Math.cos(pitch) * Math.cos(yaw),
    );
    this.camera.lookAt(target);
  }

  /** Director cam framing for the ship's third act (post-booster-catch). */
  private frameShipThirdAct(ship: NonNullable<Sim['ship']>) {
    const sp = ship.phase;
    const pos = ship.body.position;
    if (sp === 'ORBIT_COAST' || sp === 'BOOST') {
      // Wide shot of ship in orbit, slow pan
      const back = new Vector3(-200, 80, -150);
      this.camera.position.copy(pos).add(back);
      this.camera.lookAt(pos);
    } else if (sp === 'DEORBIT_BURN') {
      // Trailing chase as ship fires retrograde
      const back = new Vector3(0, 30, -180).applyQuaternion(ship.body.orientation);
      this.camera.position.copy(pos).add(back);
      this.camera.lookAt(pos);
    } else if (sp === 'REENTRY') {
      // Below + behind, watching ship punch through atmosphere
      const back = new Vector3(0, -40, -200).applyQuaternion(ship.body.orientation);
      this.camera.position.copy(pos).add(back);
      this.camera.lookAt(pos);
    } else if (sp === 'LANDING_BURN') {
      // Side view at ground level for the landing
      this.camera.position.set(pos.x + 100, Math.max(20, pos.y - 30), pos.z + 60);
      this.camera.lookAt(pos);
    } else if (sp === 'LANDED' || sp === 'CRASHED') {
      // Wide framing of touchdown
      this.camera.position.set(pos.x + 140, pos.y + 30, pos.z + 90);
      this.camera.lookAt(pos);
    }
  }

  /** Best-effort phase-entry timestamp — director phase transitions reset this. */
  private _phaseTimes: Record<string, number> = {};
  private _lastPhaseSeen = '';
  private directorPhaseStartT(phase: string): number {
    if (this.sim.phase !== this._lastPhaseSeen) {
      this._phaseTimes[this.sim.phase] = this.directorTime;
      this._lastPhaseSeen = this.sim.phase;
    }
    return this._phaseTimes[phase] ?? this.directorTime;
  }
}

/** Standard cubic ease so PIP scope changes feel like a director pulling focus. */
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Recursively flag every Mesh under the group as a shadow caster/receiver. */
function enableShadows(root: THREE.Object3D, cast: boolean, receive: boolean) {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      (o as THREE.Mesh).castShadow = cast;
      (o as THREE.Mesh).receiveShadow = receive;
    }
  });
}

const _DBSIZE = new THREE.Vector2();
const _SHIP_OFFSET = new Vector3();
