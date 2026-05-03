# Rocket-Sim — State of Play

Project: WebGPU rocket launch sim at `C:\Users\thisi\Desktop\rocket-sim\`
Stack: Three.js r184 + TSL + WebGPURenderer + TypeScript + Vite + Playwright

## What's working (don't touch)

### Physics + simulation
- 6-DOF rigid body sim at 240Hz substep (`src/sim/`)
- Two-stage rocket: Superheavy booster + Starship ship
- Phase state machine: PRELAUNCH → LIFTOFF → PITCHOVER → MAXQ → MECO → STAGE_SEP → BOOSTBACK → COAST → ENTRY_BURN → LANDING_BURN → CATCH_APPROACH → CAUGHT/CRASHED
- Ship third act post-catch: BOOST → ORBIT_COAST → DEORBIT_BURN → REENTRY → LANDING_BURN → LANDED/CRASHED
- Auto-deorbit fires 10s after CAUGHT (or press 'D' to fire early)
- RCS thrusters + grid fin aero torques + PID dispatcher (gimbal/RCS/fins)
- Engine ignition transients (~0.7s ramp)
- Failure injection (engine-out, RCS leak, stuck grid fin)
- 17/17 Playwright tests passing — autopilot reliably catches at x=-43, vy=0

### Vehicles (J3 + K2 — STUDIO QUALITY)
- `public/assets/models/booster.glb` — 52k tris, 33 Raptor engines with proper bell profile + thrust dome + flared engine skirt, 8x6 lattice grid fins, 34 modeled flange seam rings, 4 extruded raceways, frost band, hot-stage ring with 8 cut-through vent ports, catch pins
- `public/assets/models/ship.glb` — 44k tris, 6 engines (3 small RSL + 3 large RVac with manifolds + plumbing), aft skirt structural ring with 6 radial support struts, 1,203 individually-extruded hex heat shield panels, articulated airfoil flaps, payload door with 8 latches, header tanks
- Pre-stage ship visibly stacked on booster (no teleport at separation)
- Loaded via `VehicleViewGLTF` + `ShipViewGLTF` with named pivots for runtime gimbal/deflection animation

### Mechazilla tower
- Loaded from `public/assets/models/tower.glb` (Blender model, simpler than vehicles)
- Arms drive to OPENING=1.0 during LANDING/CATCH_APPROACH, snap closed 1.0→0.0 in 1.4s after CAUGHT
- Tower glb is from earlier batch — could use a studio-quality re-do but not critical right now

### Rendering pipeline
- **Two-pass renderer** (`src/render/Renderer.ts`):
  - Layer 0 = launch site (booster, ship, tower, ground, ocean, plume, etc.) — near camera, far=50km, with bloom
  - Layer 1 = sky + earth + stars — far camera, far=1e9
  - Composite: `mix(farColor, nearComposed, nearColor.a)` with `setClearAlpha(0)` so sky-empty pixels show through to far
- Director camera with phase-driven cuts + auto slow-mo (key 5 = director, 1-4 = manual)
- TSL atmospheric scattering sky (SkyMesh) on layer 1 with altitude-driven alpha fade (15-45km transparent above)
- AgX tonemapping, threshold-based bloom on near pass

### UX layers
- `Countdown.ts` — hold-space countdown, T-10 to ignition
- `MissionTape.ts` — scrolling event ribbon at bottom
- `TacticalPrompts.ts` — assist hints during catch approach
- `MissionPlanner.ts` — Tab key opens preset chooser (PRELAUNCH only)
- `Scoreboard.ts` — letter grade A-F popup at end of mission
- `ScrubBar.ts` — K key opens replay scrub
- `RecorderExport.ts` — Y key saves mp4/webm of mission
- HUD shows altitude, horizon distance (√(2·R·h)), altitude reference labels (Karman line, ISS orbit, etc.)

### Audio MVP scaffold
- `src/audio/AudioEngine.ts` + AudioController + RadioFX
- Web Audio bus tree, PannerNode for spatial engine sound
- 18-file asset manifest at `public/audio/`
- Currently SILENT — placeholder wavs are <64 bytes; sim runs silent until real files drop in
- TTS scripts + freesound.org links documented in `public/audio/README.md`

### Textures (J4)
- ComfyUI-generated 18 PBR textures at `public/assets/textures/`:
  - `boca_chica_ground/`, `heat_shield_tiles/`, `stainless_pristine/` — well-formed, applied
  - `booster_fuselage/`, `tower_lattice/`, `olm_concrete/` — re-prompted as macro top-down, applied to booster body
- Loaded via `src/render/PBRTextureLoader.ts`
- Generated using FLUX-dev fp8 + Flux_Detailer LoRA via `scripts/comfy_textures.py`
- ComfyUI server running at `http://localhost:8188` with FLUX, SDXL, Hunyuan3D, etc.

## What's broken / not at par

### THE ENVIRONMENT — F1 + F2 LANDED (2026-05-03)

F1 (Boca Chica satellite imagery on the local 80km disc) and F2 (real Earth
day/night/clouds textures on the Earth sphere) are now in. Prelaunch / liftoff
shots show actual Gulf coastline + scrub/farmland; coast (35km) shows deep
blue ocean + curved horizon. 17/17 tests still pass.

- `public/assets/textures/boca_chica_satellite/albedo.png` (4.7 MB) —
  FLUX-generated 2K overhead view, projected via plane UVs across the disc.
- `public/assets/textures/earth/earth_day.jpg` + `earth_night.jpg` +
  `earth_clouds.jpg` (CC BY 4.0 from solarsystemscope.com, NASA-derived)
- `EarthSphere.ts` now applies a quaternion to align Boca Chica's geographic
  vector to the local north pole (0,1,0) so the launch pad sits at lat=26°N
  lon=-97°W on the textured sphere. Sun direction is converted into mesh-local
  for the day/night terminator.

### Smaller follow-ups
- Boostback director cam is still positioned at the tower while vehicle is
  5km+ down-range — in the BOOSTBACK fidelity capture you see "inside the
  tower" framing instead of vehicle in flight. Fix: dolly the cam away from
  vehicle when |alt|>1km during BOOSTBACK.
- Tower glb is from earlier batch, lower fidelity than vehicles.
- The `loadPBRSet('boca_chica_ground')` call in Ground.ts is now redundant
  (the sat texture replaces it for color) but kept for roughness map.

### Smaller issues (lower priority)

- Director cam during BOOSTBACK is too close (camera positioned at tower, but vehicle at 5km+ — near plane culls part of body, looks chaotic). Probably a director cam tuning fix.
- Tower glb is from early agent batch, less detail than the new vehicles. Could use a studio-quality pass.
- Atmospheric rim glow on Earth sphere is subtle; would benefit from proper fresnel + scattering blue.

## What we tried that didn't work (architectural notes)

- **Real-scale Earth in main scene with linear depth** — WebGPU has no logarithmicDepthBuffer (WebGL-only flag). Linear depth at 1e9 far destroys precision; scene rendered black. Solved by two-pass with layer separation (current approach).
- **Center-growing PIP** — earlier attempt, user explicitly rejected: "no more PIP. period."
- **Polar ice caps on Earth sphere** — the launch pad sits at the local sphere's north pole, so |n.y|≈1 there. Polar mask painted everything white. Disabled.

## The path forward — focused problem statement

**Goal**: make the visible world from any altitude (pad → 200km orbit) look like SpaceX Boca Chica, not "abstract procedural ground." Three layers of fix, in order of impact:

### F1. Real Boca Chica geography for the local terrain (1 day)
- Replace procedural tan-noise terrain with **actual Gulf coast geography**:
  - Gulf of Mexico to the east (large blue water mass, beyond ~3km from pad)
  - Coastal beach + dunes (sand colors, immediate vicinity)
  - Lagoons + wetlands to the north (Bahia Grande, Laguna Madre)
  - Scrub vegetation patches (mid-distance)
  - Roads visible (Boca Chica Beach road leading east)
- Could use:
  - **Real satellite imagery** (NASA / OpenStreetMap tiles) baked as textures on the disc — the highest-fidelity option
  - **Hand-painted procedural masks** — define water mask, scrub mask, sand mask via signed distance functions matching real coastline
  - **ComfyUI generation** — generate a 4K satellite-style overhead image of "Boca Chica peninsula, SpaceX Starbase, coastal Texas, top-down satellite view" via FLUX, project onto disc

### F2. Real continents on Earth sphere (1 day)
- Replace procedural fbm with deterministic continents/oceans matching Earth geography:
  - Use actual day/night Earth texture (NASA Blue Marble — free, public domain) projected on the sphere
  - OR procedural noise tuned to roughly match continental layout (ocean covers 71% of surface, land patches at known longitudes)
- Cloud layer that's actually visible (re-enable + tune density)
- Atmospheric rim with proper Rayleigh scattering color

### F3. Asset-driven approach (alternative)
- Use Polyhaven HDRI for Earth-from-orbit reference + sky environment
- Apply to scene via PMREM env map for reflections + scene background

### Likely best path
**F1 (Boca Chica geography via ComfyUI satellite generation) + F2 (NASA Blue Marble texture on Earth sphere)** would close most of the gap quickly. Both are "asset import" problems, not heavy code work.

## Files to know about

- `src/render/Renderer.ts` — main render pipeline, two-pass setup, director cam
- `src/render/Sky.ts` — SkyMesh setup (atmospheric scattering)
- `src/render/Ground.ts` — local terrain disc (currently procedural)
- `src/render/EarthSphere.ts` — real-scale Earth (currently procedural noise)
- `src/render/Stars.ts` — background stars
- `src/render/EarthView.ts` — old PIP scene, no longer rendered (kept around in case useful)
- `src/sim/Sim.ts` — top-level sim loop
- `src/sim/Ship.ts` — ship phase machine including post-catch deorbit
- `src/sim/Vehicle.ts` — booster
- `tests/fidelity.spec.ts` — captures phase-by-phase screenshots to `tests/_artifacts/fidelity/`

## Tests + tools status

- 17/17 tests pass (`npx playwright test --reporter=line --workers=1`)
- TypeScript clean (`npx tsc --noEmit`)
- ComfyUI server: localhost:8188, FLUX-dev fp8 + SDXL + Hunyuan3D + many LoRAs available
- Blender MCP: connected, scene populated with prior modeling sessions

## Auto mode

User has been running in auto mode. Wants execution, not planning sessions. Tag in only when blocked or for major direction calls.

## The next ask

Fix the environment so it looks like Earth, not abstract noise. Use ComfyUI-generated Boca Chica satellite imagery for the local terrain disc, NASA Blue Marble for the Earth sphere, restore + tune the cloud layer, fix the boostback director cam framing.

Don't touch the vehicles — they're done.
