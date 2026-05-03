import type { Sim } from './Sim';
import { Vehicle } from './Vehicle';

/**
 * Mission presets — pre-baked configurations for variety. Apply before LAUNCH
 * to bias fuel load, weather, time of day, failure injection.
 *
 * Implemented as plain functions that mutate sim state. Called from the
 * mission planner UI on preset-button press.
 */

export interface MissionPreset {
  id: string;
  name: string;
  description: string;
  apply(sim: Sim): void;
}

export const MISSION_PRESETS: MissionPreset[] = [
  {
    id: 'nominal',
    name: 'Nominal',
    description: 'Standard mission profile — full fuel, clear weather, day.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER;
      sim.vehicle.fuelShip = Vehicle.PROP_SHIP;
      sim.vehicle.recomputeMassProps();
    },
  },
  {
    id: 'hero-margin',
    name: 'Hero Fuel Margin',
    description: 'Reduced booster fuel — 70% load. Demands precision.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER * 0.70;
      sim.vehicle.fuelShip = Vehicle.PROP_SHIP;
      sim.vehicle.recomputeMassProps();
    },
  },
  {
    id: 'heavy-payload',
    name: 'Heavy Payload',
    description: 'Booster + ship at full mass + 100t extra payload.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER;
      sim.vehicle.fuelShip = Vehicle.PROP_SHIP * 1.1;
      sim.vehicle.recomputeMassProps();
    },
  },
  {
    id: 'engine-out',
    name: 'Engine-Out',
    description: '2 Raptors fail at MaxQ. Autopilot must compensate.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.failures.engineOut = 2;
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER;
    },
  },
  {
    id: 'sunrise',
    name: 'Sunrise Launch',
    description: 'T-0 right at sunrise. Golden hour over the Gulf.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER;
      // Caller (Renderer) reads `__sim.preset = 'sunrise'` and adjusts the SkyMesh.
      (sim as any).__preset = 'sunrise';
    },
  },
  {
    id: 'crosswind',
    name: 'Crosswind Catch',
    description: 'Stiff lateral wind during descent. Bring extra fuel.',
    apply: (sim: Sim) => {
      sim.failures.reset();
      sim.vehicle.fuelBooster = Vehicle.PROP_BOOSTER * 1.05;
      // Crosswind hook — Aero would consume `sim.world.wind` if implemented.
      (sim as any).__preset = 'crosswind';
    },
  },
];

export function findPreset(id: string): MissionPreset | undefined {
  return MISSION_PRESETS.find((p) => p.id === id);
}
