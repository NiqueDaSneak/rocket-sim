# v2 Plan — "Make It Feel Real"

v1 shipped: studio-quality vehicles + 6-DOF physics + autopilot catch +
real Earth/Boca Chica imagery. Watching it back, the gaps that still feel
sim-y (not real):

1. **It's silent.** A rocket sim with no roar, no countdown, no comms.
2. **The ship is an afterthought.** Beautifully modeled but barely used —
   sits on top, separates, vanishes, then a simplified deorbit. Booster
   catch is the only climax. Mission feels one-act.
3. **The pad-side world** (OLM, tank farm, tower) is from an earlier asset
   batch, lower fidelity than the new vehicles.
4. **The Earth-from-space rendering** is functional but the rim/clouds
   read as "scene of an Earth," not "an actual Earth."
5. **Close-up satellite imagery** is bilinear-blurry from the pad.

v2 closes those gaps along four parallel tracks. Audio leads (it's
foundational). The other three can run independently.

---

## Track A — Audio: stop being silent

**Why it's first**: every other improvement we make in v2 will be undermined
by silent gameplay. Ear is more sensitive to "this isn't right" than eye.

### A1. Source the 18-asset manifest
The `public/audio/` manifest already exists; files are <64-byte placeholders.
Need actual audio for:
- `raptor_ignite.wav`, `raptor_steady.wav`, `raptor_throttle.wav`
- `rsl_steady.wav`, `rvac_steady.wav` (ship engines)
- `deluge_water.wav`, `steam_release.wav`
- `rcs_thruster.wav` (short bursts)
- `gridfin_aero.wav` (low-frequency rumble during entry burn)
- `sonic_boom.wav`
- `wind_high_alt.wav` (thin air ambient)
- `countdown_beep.wav` × 10s sequence
- `radio_chatter_*.wav` × ~12 phase callouts (LIFTOFF, MAXQ, MECO, STAGE_SEP,
  BOOSTBACK_NOMINAL, RTLS_INITIATED, ENTRY_INTERFACE, LANDING_BURN_START,
  CATCH_NOMINAL, etc.)

Sourcing approach:
- Engine roar / ambient: NASA SoundCloud (public domain) + freesound.org
  attribution licenses (already documented in `public/audio/README.md`)
- Radio chatter: TTS via local pipeline (we have F5-TTS / XTTS infrastructure
  per other projects); apply RadioFX scaffold for vintage transmission
  artifacts
- Countdown: synthesize beep tones with WebAudio OscillatorNode (no asset
  needed, can hard-code)

### A2. Wire AudioController to phase events
The `AudioEngine` + `AudioController` + `RadioFX` skeleton exists in
`src/audio/`. Currently the controller doesn't react to `Sim.phase`. Phase A2:
- On every `phase` transition emit corresponding clip
- Engine ignition: per-engine ignition transient layered over steady loop
- Engine count crossfade: when `enginesBias` lowers engine count from 13→3,
  steady loop attenuates proportionally
- Spatial: PannerNode positioned at `sim.vehicle.position`; listener at
  `camera.position`. Distance attenuation + Doppler shift.
- Music: optional ambient bed during PRELAUNCH (subtle hum), drops away
  at LIFTOFF.

### A3. Polish: doppler, distance LPF, radio FX
- Doppler shift via `PannerNode.positionX/Y/Z` + listener movement (browsers
  handle the math)
- Distance-attenuated low-pass filter for engine roar (high frequencies fall
  off faster — at 30km altitude, what we hear is the bass rumble through
  thick air)
- Radio FX: apply `RadioFX` to all chatter (band-pass 300-3000 Hz, slight
  distortion, pre-emphasis click)

**Acceptance**: from 10m away the ignition transient + steady roar are
audible and saturated. From 5km altitude the roar is muted bass-only.
Radio chatter calls out the 12 major phase transitions.

---

## Track B — Ship Promotion: make the second stage a co-protagonist

**Why**: the ship has 44k tris, 6 engines, 1,203 hex tiles, articulated
flaps, header tanks. Currently camera barely sees it after separation. v2
turns it into the second half of the show.

### B1. Belly flop physics
Replace the current simplified vertical descent during ship REENTRY with
real skydiver attitude:
- 4 flap actuators (FORWARD_LEFT, FORWARD_RIGHT, AFT_LEFT, AFT_RIGHT)
  driven by the existing PID dispatcher
- Aerodynamic forces per flap: lift/drag based on `airDensity(altitude)` ×
  `velocityMag²` × `flapArea` × angle of attack
- Body angle of attack ≈ 60° from velocity vector (skydiver attitude),
  controlled by differential flap deflection
- Existing `Ship.ts` phase REENTRY currently just integrates `gravity +
  drag`. v2 swaps in `forces = gravity + dragOnBody + flapForces` summed
  across the 4 flaps.

### B2. Flip-and-burn
At ~500m altitude during LANDING_BURN:
- Pitch program rotates body from horizontal (skydiver) to vertical
  (engine-down) over ~3 seconds
- 3 of the 6 RVac engines ignite during flip; throttle to hover-thrust at
  vertical
- Headers tank fuel only (the body tanks are ~empty after deorbit burn)
- Touchdown either on landing legs at a remote pad OR (stretch) catch on
  Mechazilla arms

### B3. Director cam dedicated to the ship
New cam cuts:
- **PITCHOVER**: wide framing both stages tilting downrange together
- **STAGE_SEP**: camera tracks the ship UP as it pulls away from the booster
  (currently camera stays with booster — switch the pull-away)
- **ORBIT_COAST** (ship in orbit): camera at fixed offset from ship, Earth
  curving below, sun-rise on terminator
- **DEORBIT_BURN**: retrograde framing — engines firing away from camera,
  Earth filling lower frame
- **REENTRY**: chase from below ship, shock cone visible, plasma trail
  streaming behind
- **LANDING_BURN**: pull-back wide shot capturing the flip-and-burn moment
- **LANDED**: ship sitting upright on landing legs, dust plume settling

### B4. Plasma + heat shield glow
At peak heating (~70km altitude, ~7 km/s):
- Heat shield hex tiles emissive ramp 0→1 over 8 seconds following the heat
  pulse; tiles closest to leading edge ramp first/highest
- Plasma trail: GPU particles trailing the ship, color shifts orange→white
  at peak heat → red as it cools
- Optional: subtle screen-shake tied to dynamic pressure during entry

### B5 (stretch). Payload deployment
At apogee during ORBIT_COAST:
- Payload door animates open (already modeled with 8 latches)
- Stack of small payload bodies (Starlink-style) released, drift away
- Door closes before DEORBIT_BURN

**Acceptance**: from `R` to `LANDED`, the ship gets at least 25% of total
camera time (currently maybe 5%). Belly flop + flip-and-burn read as the
real Starship landing profile.

---

## Track C — Environment polish

### C1. Higher-res Boca Chica satellite
Two routes; pick whichever lands first:
- **Route 1**: switch ComfyUI to FLUX-dev BF16 (not fp8) — supports up to
  4096². Larger VRAM cost but we have 24 GB.
- **Route 2**: keep 2K base + run an SDXL-based 2× tile-aware upscaler over
  it for ~4K output. Workflow exists in ComfyUI for tiled latent upscale.

Pick Route 2 first (faster iteration, no checkpoint switch).

### C2. Real Rayleigh scattering on Earth limb
The current atmosphere is a single back-side additive sphere with
fresnel-tinted blue. Replace with a physically-based shader:
- Per-pixel ray march along view direction through atmosphere shell
- In-scattering integration with Rayleigh phase function (1 + cos²θ)
- Henyey-Greenstein phase function for Mie aerosols (haze toward sun)
- Tunable scale heights for Rayleigh / Mie
- Output: bright sun-aligned forward scattering + blue rim opposite

Reference: Sebastien Hillaire's "A Scalable and Production Ready Sky and
Atmosphere Rendering Technique." Three.js TSL has the building blocks
(`exp`, `pow`, `dot`, ray-march via `Loop`).

### C3. Volumetric clouds at low altitude
Currently the cloud LAYER on the Earth sphere works at altitude, but from
the pad / liftoff phase there are no visible clouds — just the SkyMesh
gradient. Add:
- 4-6 hand-placed cumulus puffs at 1500m altitude using TSL's
  `mx_fractal_noise_vec3` for the cloud volume
- Sample raymarch through the volume per pixel, accumulating density × sun
  scatter
- Falls into shadow as sun moves

This is the "puffy clouds during liftoff" beat. Cinematic but expensive;
budget single-pass at quarter resolution upscaled.

---

## Track D — Launch site build-out

The OLM, tank farm, HIF, and carriage arms ARE already in `public/assets/
models/` and loaded by `TowerViewGLTF.ts`. They're just from the earlier
Blender batch (lower fidelity than vehicles).

### D1. Tower studio re-do
Match vehicle fidelity:
- Lattice truss segments at ~5m intervals along the 145m tower height,
  with cross-bracing at every other level
- Quick-disconnect arms (booster QD + ship QD) at correct heights
- Lightning rod with stay cables to ground
- Lighting fixtures and antenna farm at top
- Catch arms — already articulated in v1, but re-author with thicker chord
  and proper hinge bracket detail

### D2. OLM detail pass
Currently OLM is a hexagonal frustum + plate. Real one:
- 20-leg hex table at correct height
- Flame trench cut-outs aligned with engine pattern
- Deluge nozzle ring (~100 nozzles) firing visible water during PRELAUNCH
- Bladder tank under the table
- Soot scorching pattern (handled with `olm_concrete` PBR set, already in
  repo)

### D3. Tank farm + ground equipment
- 9 cryo tanks (LOX/LCH4) ~30m tall in a triangular array north of pad
- Ground service equipment: nitrogen plant, methane subcooler heat
  exchangers, propellant transfer arms
- Methane flare stack with intermittent pilot flame (great audio + visual
  beat)

### D4. Roads, perimeter, lightning towers
- 4 lightning towers ~150m tall around the pad perimeter
- Boca Chica Beach Rd visible from altitude (the satellite imagery
  already shows it; just need a road mesh near the pad foreground)
- Concrete perimeter road around the pad

---

## Sequencing

| Week | Track A (Audio) | Track B (Ship) | Track C (Env) | Track D (Pad) |
|------|------|------|------|------|
| 1 | A1 — source 18 assets | — | — | — |
| 2 | A2 — wire phases | B1 — flap aero | C1 — 4K BC | — |
| 3 | A3 — doppler/LPF/FX | B2 — flip-and-burn | C2 — Rayleigh | D1 — tower re-do |
| 4 | done | B3 — ship cam cuts | C3 — vol clouds | D2 — OLM detail |
| 5 | — | B4 — plasma + heat | done | D3 — tank farm |
| 6 | — | B5 — payload (stretch) | — | D4 — roads + lightning |

Track A finishes first because of impact-per-effort. Track B is the longest
critical path — 5 weeks of physics + content. Track C is incremental polish
(can do C1 in an afternoon). Track D parallel through all 6 weeks.

## Acceptance for v2 release
- Sim is no longer silent; engine + radio + countdown all play
- Ship gets ≥25% of camera time across a full mission
- Belly flop + flip-and-burn render as real Starship landing profile
- Earth limb has visible blue rim with sun-side forward scatter
- Pad/tower/tank farm match vehicle fidelity (no jarring quality jump)
- All v1 tests still pass; v2 adds tests for ship phase machine + audio
  trigger correctness (silent test: assert AudioController.lastEvent
  matches expected per phase)

## What we explicitly defer past v2
- Multi-launch / multi-vehicle scenarios
- Networked multiplayer
- VR mode
- Real Boca Chica from-orbit imagery (8K+) — the 4K from C1 is enough
- Mission failure cinematics beyond crash explosion
