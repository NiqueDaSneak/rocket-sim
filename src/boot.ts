import * as THREE from 'three/webgpu';
import { Sim } from './sim/Sim';
import { Renderer } from './render/Renderer';
import { Hud } from './ui/Hud';
import { Input } from './ui/Input';
import { Countdown } from './ui/Countdown';
import { MissionTape } from './ui/MissionTape';
import { TacticalPrompts } from './ui/TacticalPrompts';
import { AudioEngine } from './audio/AudioEngine';
import { AudioController } from './audio/AudioController';
import { Replay } from './sim/Replay';
import { ScrubBar } from './ui/ScrubBar';
import { RecorderExport } from './sim/RecorderExport';
import { Scorer } from './sim/Scorer';
import { Scoreboard } from './ui/Scoreboard';
import { MissionPlanner } from './ui/MissionPlanner';

export async function boot() {
  if (!('gpu' in navigator)) {
    throw new Error('navigator.gpu missing — WebGPU is required (no fallback). Update Chrome/Edge.');
  }

  const adapter = await (navigator as any).gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter — GPU likely blocklisted. Check chrome://gpu.');

  // NOTE: WebGPURenderer ignores `logarithmicDepthBuffer` (WebGL-only flag).
  // We handle the wide depth range with a two-pass render: near pass with
  // camera.far = 50 km for the launch site, then a far pass for Earth + stars
  // with depth cleared in between. See Renderer.ts for the implementation.
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  await renderer.init();
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const app = document.getElementById('app')!;
  app.appendChild(renderer.domElement);

  const sim = new Sim();
  const view = new Renderer(renderer, sim);
  const hud = new Hud(sim, view);
  const input = new Input(sim, view);

  // Expose for tests / dev console
  (window as any).__sim = { sim, view, renderer, THREE };

  // Prompted-UX layer (B1/B2/B3). Each owns its own DOM div and listeners.
  const countdown = new Countdown(sim);
  const tape = new MissionTape(sim);
  const tactical = new TacticalPrompts(sim);

  // Audio. init() is fire-and-forget — boots silent and resumes on first user
  // gesture per browser autoplay rules. Missing assets log warnings instead
  // of throwing, so the sim runs silently when no files are present.
  const audio = new AudioEngine();
  void audio.init();
  const audioController = new AudioController(sim, audio, view);

  // Replay + recording. `replay` snapshots state every frame; `scrubBar` is
  // the K-toggled scrub overlay; `recorder` captures the canvas to webm.
  // Auto-record between LIFTOFF and CAUGHT/CRASHED. After CAUGHT/CRASHED we
  // surface a [Y] prompt; pressing Y triggers the download.
  const replay = new Replay(sim);
  const scrubBar = new ScrubBar(sim, replay);
  const recorder = new RecorderExport();

  // Scoring + mission planner. Scorer accumulates metrics each frame; on
  // CAUGHT/CRASHED it freezes the breakdown. Scoreboard reads that and pops
  // the letter-grade overlay. MissionPlanner is the [Tab] preset picker
  // (PRELAUNCH only).
  const scorer = new Scorer();
  const scoreboard = new Scoreboard(sim, scorer);
  const planner = new MissionPlanner(sim);
  let prevPhase = sim.phase;
  let pendingBlob: Blob | null = null;
  const savePrompt = document.createElement('div');
  savePrompt.style.cssText =
    'position:fixed;top:12px;right:12px;padding:8px 12px;background:rgba(0,0,0,0.8);' +
    'border:1px solid #7ee787;border-radius:4px;color:#7ee787;font-size:12px;' +
    'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;display:none;z-index:9;' +
    'letter-spacing:0.04em;';
  savePrompt.textContent = '[Y] SAVE REPLAY';
  document.body.appendChild(savePrompt);
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyY') return;
    if (!pendingBlob) return;
    const ext = recorder.extension;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    recorder.download(pendingBlob, `mission-${stamp}.${ext}`);
    pendingBlob = null;
    savePrompt.style.display = 'none';
  });

  let last = performance.now();
  function loop(now: number) {
    const dtRender = Math.min((now - last) / 1000, 0.05);
    last = now;
    sim.step(dtRender);
    view.render(dtRender);
    hud.update();
    input.update();
    countdown.update();
    tape.update();
    tactical.update();
    audioController.update(dtRender);
    replay.record(dtRender);
    scrubBar.update();
    scorer.update(sim, dtRender * sim.timeScale * sim.directorScale);
    scoreboard.update();
    planner.update();

    // Recorder lifecycle: PRELAUNCH→LIFTOFF starts capture, ANY→CAUGHT/CRASHED stops.
    // Also reset the Scorer when re-entering PRELAUNCH (after R-restart).
    if (sim.phase !== prevPhase) {
      if (prevPhase === 'PRELAUNCH' && sim.phase === 'LIFTOFF') {
        recorder.start(renderer.domElement as HTMLCanvasElement);
      }
      if ((sim.phase === 'CAUGHT' || sim.phase === 'CRASHED') && recorder.isRecording) {
        void recorder.stop().then((blob) => {
          if (blob.size > 0) {
            pendingBlob = blob;
            savePrompt.style.display = 'block';
          }
        });
      }
      if (sim.phase === 'PRELAUNCH' && prevPhase !== 'PRELAUNCH') {
        scorer.reset();
      }
      prevPhase = sim.phase;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    view.resize(w, h);
  }
  window.addEventListener('resize', resize);
  resize();
}
