# rocket-sim

WebGPU rocket launch sim of SpaceX Starship/Superheavy. Three.js r184 + TSL +
WebGPURenderer + TypeScript + Vite + Playwright.

## What's in v1

- 6-DOF rigid body sim at 240 Hz substep
- Two-stage rocket: Superheavy booster + Starship ship, both modeled in Blender
  at studio quality (~95k tris combined: 33 Raptor engines, lattice grid fins,
  hot-stage ring, 1,203 hex heat shield panels, articulated flaps)
- Phase state machine through the full mission (PRELAUNCH → LIFTOFF → MAXQ →
  STAGE_SEP → BOOSTBACK → COAST → ENTRY_BURN → LANDING_BURN → CATCH_APPROACH →
  CAUGHT) plus the ship's third act (BOOST → ORBIT_COAST → DEORBIT_BURN →
  REENTRY → LANDING_BURN → LANDED)
- RCS thrusters + grid fin aero torques + PID dispatcher (gimbal/RCS/fins)
- Failure injection (engine-out, RCS leak, stuck grid fin)
- Two-pass renderer (launch site at near=50km / planet at far=1e9) with bloom,
  AgX tonemap, TSL atmospheric scattering sky
- Real Boca Chica geography on the local terrain disc (FLUX-generated 2K
  satellite imagery) and an actual Earth daymap/nightmap/cloudmap on the
  Earth sphere (CC BY 4.0 from solarsystemscope.com), aligned so Boca Chica
  sits at the local sphere's north pole
- Director cam with phase-driven cuts + auto slow-mo, plus four manual cams
- Hold-space countdown, mission planner, scoreboard, replay scrub, mp4/webm
  recorder, scrolling mission tape, tactical prompts
- 17/17 Playwright tests passing

## Run

```
npm install
npm run dev
```

Then open the local Vite URL. Hold space to launch.

Tests:

```
npx playwright test --reporter=line --workers=1
```

## Controls

- `Space` — hold to launch (or fast-confirm if countdown is armed)
- `R` — reset
- `1`–`5` — camera modes (5 = director)
- `T` — time scale toggle (1× / 0.25× / 4×)
- `M` — manual control toggle
- `X` — manual stage
- `D` — fire ship deorbit burn early
- `F` / `Shift+F` — inject failure / clear failures
- `Tab` — open mission preset chooser (PRELAUNCH only)
- `K` — open replay scrubber
- `Y` — save mp4/webm of the mission
- `Shift+↑` / `Shift+↓` — throttle bias
- `-` / `=` — engine count bias
- `Backspace` — clear biases
- `O` / `U` / `J` — Mechazilla arm/carriage manual control

## Project layout

```
src/
  sim/         — physics, phases, vehicle/ship, RCS, grid fins, failures
  render/      — renderer, sky, ground, ocean, plume, earth sphere, stars
  ui/          — HUD, countdown, mission tape, planner, scoreboard, recorder
  audio/       — Web Audio scaffold (currently silent — see public/audio/README.md)
public/
  assets/
    models/    — booster.glb, ship.glb, tower.glb
    textures/  — Boca Chica satellite, Earth maps, ComfyUI-generated PBR sets
  audio/       — placeholder wavs (need real source files)
scripts/
  comfy_textures.py        — ComfyUI-driven PBR/satellite generation
  comfy_workflows/         — FLUX + SDXL workflow templates + prompts
tests/
  fidelity.spec.ts         — phase-by-phase visual capture
  probe_orbital.spec.ts    — high-altitude camera POVs (regression check)
  *.spec.ts                — physics, catch, mission, tower, plume, etc.
```

`STATE.md` contains the rolling project status doc — what's working, what's
open, what we tried that didn't work.

## Asset attribution

- Earth daymap / nightmap / cloudmap — © Solar System Scope, CC BY 4.0
  (NASA-derived). `https://www.solarsystemscope.com/textures/`
- Boca Chica satellite imagery — generated locally via FLUX-dev fp8 +
  Flux_Detailer LoRA via ComfyUI (`scripts/comfy_textures.py`).
- All PBR surface textures — generated locally via the same pipeline.
