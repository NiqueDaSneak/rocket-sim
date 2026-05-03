import type { Vector3 } from 'three';
import { AssetLoader } from './AssetLoader';
import { applyRadioFX, type RadioChain } from './RadioFX';

/**
 * AudioEngine — owns the AudioContext, master limiter, and per-feature buses.
 *
 * Bus tree:
 *   master (limiter -3 dBFS)
 *   ├── engineBus       — feeds a 3D PannerNode tracking the rocket
 *   ├── structuralBus   — POGO / acoustic load (future)
 *   ├── environmentBus  — ground rumble, ocean, wind
 *   ├── commsBus        — TTS callouts after RadioFX
 *   └── crowdBus        — cheer, gasp
 *
 * Browser autoplay rules forbid us from instantiating in 'running' state, so
 * `init()` creates the context in 'suspended' state and registers a one-shot
 * gesture handler that resumes it. Callers can poll `isReady()` if they care.
 */

export interface PlayOpts {
  /** Linear gain applied to this voice on top of the bus gain. Default 1. */
  gain?: number;
  /** Optional delay before start (sec). Default 0. */
  delay?: number;
  /** Playback rate multiplier. Default 1. */
  rate?: number;
  /** Bus to route through. Default: 'env'. */
  bus?: BusName;
  /** Optional 3D world position; if provided routes via PannerNode (HRTF). */
  position?: { x: number; y: number; z: number };
  /** If using `position`, distance ref (default: 50). */
  refDistance?: number;
  /** If using `position`, rolloff factor (default: 1.5). */
  rolloffFactor?: number;
}

export type BusName = 'engine' | 'structural' | 'env' | 'comms' | 'crowd';

/** Handle returned for a one-shot. Lets the caller stop or rescale. */
export interface AudioPlayer {
  stop(when?: number): void;
  setGain(g: number, atTime?: number): void;
  /** Underlying gain node — for advanced caller-side automation. */
  output: GainNode;
  /** Has the source ended? */
  ended: boolean;
}

/** Handle for a long-running loop (engine bed, ambient). */
export interface AudioLoop extends AudioPlayer {
  source: AudioBufferSourceNode;
  /** Voice gain (the gain *just* on this loop, before the bus). */
  voiceGain: GainNode;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private limiter!: DynamicsCompressorNode;
  private buses: Record<BusName, GainNode> = {} as any;

  // engine bus is special: routes through a PannerNode + lowpass before bus gain
  private engineRoute: {
    panner: PannerNode;
    lowpass: BiquadFilterNode;
    busInput: GainNode;
  } | null = null;

  // comms bus is also special: shared RadioFX chain that we push voice into
  private commsChain: RadioChain | null = null;

  private listener!: AudioListener;
  private loader!: AssetLoader;
  private resumeHooked = false;
  private ready = false;

  /**
   * Initialize the audio system. Safe to call before any user gesture: we
   * leave the context suspended until the user clicks/types something.
   *
   * Does NOT throw on missing assets — they're logged at warn level instead.
   */
  async init(): Promise<void> {
    // SSR / non-browser guard
    if (typeof window === 'undefined') return;
    const Ctor =
      (window as any).AudioContext ||
      (window as any).webkitAudioContext;
    if (!Ctor) {
      console.warn('[audio] no AudioContext available — running silent');
      return;
    }

    this.ctx = new Ctor() as AudioContext;
    this.listener = this.ctx.listener;
    this.master = this.ctx.createGain();
    this.master.gain.value = 1.0;

    // Master limiter — keeps total bus output from ever clipping.
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.05;

    this.master.connect(this.limiter).connect(this.ctx.destination);

    // Build buses
    for (const name of ['engine', 'structural', 'env', 'comms', 'crowd'] as BusName[]) {
      const g = this.ctx.createGain();
      g.gain.value = name === 'comms' ? 0.9 : 0.85;
      g.connect(this.master);
      this.buses[name] = g;
    }

    // Engine bus routing: voice -> lowpass -> panner -> busInput -> engineBus
    {
      const panner = this.ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'exponential';
      panner.refDistance = 50;
      panner.rolloffFactor = 1.5;
      panner.maxDistance = 100_000;

      const lowpass = this.ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 20000;
      lowpass.Q.value = 0.7;

      const busInput = this.ctx.createGain();
      busInput.gain.value = 1.0;

      lowpass.connect(panner).connect(busInput).connect(this.buses.engine);

      this.engineRoute = { panner, lowpass, busInput };
    }

    // Comms RadioFX chain
    this.commsChain = applyRadioFX(this.ctx);
    this.commsChain.output.connect(this.buses.comms);

    // Asset loader — start fetching everything in parallel. Don't await:
    // missing assets should not block the boot path. Anything that's not
    // ready yet just won't play.
    this.loader = new AssetLoader(this.ctx);
    void this.loader.load().then(() => {
      this.ready = true;
    }).catch((err) => {
      console.warn('[audio] asset load batch failed', err);
      this.ready = true;
    });

    this.hookResume();
  }

  /**
   * Register the one-shot gesture handler. Browsers require user input before
   * an AudioContext can leave 'suspended'. We listen on document and remove
   * the handlers as soon as we resume successfully.
   */
  private hookResume(): void {
    if (this.resumeHooked || !this.ctx) return;
    this.resumeHooked = true;
    const onGesture = () => {
      if (!this.ctx) return;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => { /* swallow */ });
      }
      window.removeEventListener('keydown', onGesture, true);
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('touchstart', onGesture, true);
    };
    window.addEventListener('keydown', onGesture, true);
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('touchstart', onGesture, true);
  }

  isReady(): boolean { return this.ready && this.ctx?.state === 'running'; }

  context(): AudioContext | null { return this.ctx; }
  bus(name: BusName): GainNode | null { return this.buses[name] ?? null; }

  /**
   * Sync the internal AudioListener with the camera. Called every frame from
   * the AudioController. Uses positionX/orientationX style automation when
   * available (modern Chrome/Firefox), falling back to the deprecated
   * setPosition/setOrientation for older Safari.
   */
  setListenerPosition(pos: Vector3, vel: Vector3, forward: Vector3, up: Vector3): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const L = this.listener as any;
    const t = ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(pos.x, t, 0.02);
      L.positionY.setTargetAtTime(pos.y, t, 0.02);
      L.positionZ.setTargetAtTime(pos.z, t, 0.02);
      L.forwardX.setTargetAtTime(forward.x, t, 0.02);
      L.forwardY.setTargetAtTime(forward.y, t, 0.02);
      L.forwardZ.setTargetAtTime(forward.z, t, 0.02);
      L.upX.setTargetAtTime(up.x, t, 0.05);
      L.upY.setTargetAtTime(up.y, t, 0.05);
      L.upZ.setTargetAtTime(up.z, t, 0.05);
    } else if (typeof L.setPosition === 'function') {
      L.setPosition(pos.x, pos.y, pos.z);
      L.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
    // velocity intentionally unused — the WebAudio Doppler model is deprecated.
    void vel;
  }

  /**
   * Update the engine PannerNode's position and the lowpass cutoff.
   * Called by AudioController each frame; kept here so the engine routing
   * details are encapsulated in this class.
   */
  setEngineSource(opts: { x: number; y: number; z: number; lowpassHz: number }): void {
    if (!this.ctx || !this.engineRoute) return;
    const t = this.ctx.currentTime;
    const p = this.engineRoute.panner;
    if ((p as any).positionX) {
      (p as any).positionX.setTargetAtTime(opts.x, t, 0.05);
      (p as any).positionY.setTargetAtTime(opts.y, t, 0.05);
      (p as any).positionZ.setTargetAtTime(opts.z, t, 0.05);
    } else if (typeof (p as any).setPosition === 'function') {
      (p as any).setPosition(opts.x, opts.y, opts.z);
    }
    this.engineRoute.lowpass.frequency.setTargetAtTime(opts.lowpassHz, t, 0.05);
  }

  /**
   * Set the master gain that feeds the engine PannerNode (i.e. the engine
   * voice level before spatialization). 0..1+.
   */
  setEngineGain(g: number): void {
    if (!this.ctx || !this.engineRoute) return;
    this.engineRoute.busInput.gain.setTargetAtTime(g, this.ctx.currentTime, 0.05);
  }

  /**
   * Play a one-shot. Returns a handle for stopping / fading.
   *
   * Returns a no-op handle if the asset is missing or context not initialized
   * — keeping callers sequential without missing-asset checks everywhere.
   */
  play(name: string, opts: PlayOpts = {}): AudioPlayer {
    const ctx = this.ctx;
    const buf = this.loader?.get(name);
    if (!ctx || !buf) return makeNoopPlayer();

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;

    const voice = ctx.createGain();
    voice.gain.value = opts.gain ?? 1;

    src.connect(voice);

    let outNode: AudioNode = voice;
    if (opts.position) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'exponential';
      p.refDistance = opts.refDistance ?? 50;
      p.rolloffFactor = opts.rolloffFactor ?? 1.5;
      if ((p as any).positionX) {
        (p as any).positionX.value = opts.position.x;
        (p as any).positionY.value = opts.position.y;
        (p as any).positionZ.value = opts.position.z;
      }
      voice.connect(p);
      outNode = p;
    }

    const bus = opts.bus ?? 'env';
    if (bus === 'comms' && this.commsChain) {
      outNode.connect(this.commsChain.input);
    } else {
      outNode.connect(this.buses[bus]);
    }

    const handle: AudioPlayer = {
      output: voice,
      ended: false,
      stop(when?: number) {
        try { src.stop(when); } catch { /* already stopped */ }
      },
      setGain(g: number, atTime?: number) {
        const t = atTime ?? ctx.currentTime;
        voice.gain.setTargetAtTime(g, t, 0.02);
      },
    };
    src.onended = () => { handle.ended = true; };

    const startAt = ctx.currentTime + (opts.delay ?? 0);
    src.start(startAt);

    return handle;
  }

  /**
   * Start a looping voice. Returns a handle the caller is expected to stop
   * eventually.
   */
  loop(name: string, opts: PlayOpts = {}): AudioLoop {
    const ctx = this.ctx;
    const buf = this.loader?.get(name);
    if (!ctx || !buf) return makeNoopLoop();

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = opts.rate ?? 1;

    const voice = ctx.createGain();
    voice.gain.value = opts.gain ?? 1;

    src.connect(voice);

    const bus = opts.bus ?? 'env';
    let outNode: AudioNode = voice;
    if (opts.position) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'exponential';
      p.refDistance = opts.refDistance ?? 50;
      p.rolloffFactor = opts.rolloffFactor ?? 1.5;
      if ((p as any).positionX) {
        (p as any).positionX.value = opts.position.x;
        (p as any).positionY.value = opts.position.y;
        (p as any).positionZ.value = opts.position.z;
      }
      voice.connect(p);
      outNode = p;
    }
    if (bus === 'comms' && this.commsChain) {
      outNode.connect(this.commsChain.input);
    } else {
      outNode.connect(this.buses[bus]);
    }

    src.start(ctx.currentTime + (opts.delay ?? 0));

    const handle: AudioLoop = {
      source: src,
      voiceGain: voice,
      output: voice,
      ended: false,
      stop(when?: number) {
        try { src.stop(when); } catch { /* already stopped */ }
      },
      setGain(g: number, atTime?: number) {
        const t = atTime ?? ctx.currentTime;
        voice.gain.setTargetAtTime(g, t, 0.05);
      },
    };
    src.onended = () => { handle.ended = true; };
    return handle;
  }

  /**
   * Whether a named asset is loaded and ready to play.
   */
  has(name: string): boolean { return this.loader?.has(name) ?? false; }

  /** Underlying audio context — for integrations that need direct access. */
  raw(): AudioContext | null { return this.ctx; }
}

// ─── No-op handles ──────────────────────────────────────────────────────────

function makeNoopPlayer(): AudioPlayer {
  return {
    output: { gain: { value: 0 } } as any,
    ended: true,
    stop() {},
    setGain() {},
  };
}

function makeNoopLoop(): AudioLoop {
  const dummy: any = {
    output: { gain: { value: 0 } },
    voiceGain: { gain: { value: 0 } },
    source: { stop() {} },
    ended: true,
    stop() {},
    setGain() {},
  };
  return dummy;
}
