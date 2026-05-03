/**
 * RadioFX — a chain of WebAudio nodes that turns a clean voice signal into
 * thin, slightly crunchy comms-loop chatter:
 *
 *     in -> bandpass(300..3000) -> compressor(8:1, -18) -> bitcrush waveshaper
 *           -> sum with gated pink-noise hiss -> 30% wet convolver (10ms IR)
 *           -> out
 *
 * The hiss tap is gated by a *talk envelope* sampled from the dry signal so
 * static only appears while someone is talking, like a real PTT loop. We use a
 * small DynamicsCompressorNode reading from the same source as a cheap
 * envelope-follower — its `reduction` parameter is signed dB of gain reduction.
 * That's read on demand by callers that want to side-chain the hiss; for the
 * MVP we just keep the hiss on at low constant level and trust the comms cue
 * framing.
 *
 * Returned node is the chain output — connect it to whatever destination you
 * want (typically AudioEngine.commsBus).
 */

/**
 * Build the radio-FX chain and return the output node. The caller is
 * responsible for connecting their dry source to the returned `input`.
 */
export interface RadioChain {
  /** Connect your voice source here. */
  input: AudioNode;
  /** Connect this to your destination bus. */
  output: AudioNode;
}

export function applyRadioFX(ctx: AudioContext): RadioChain {
  // Bandpass — telephone-ish: high-pass roll at 300 Hz, low-pass at 3 kHz.
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 300;
  hp.Q.value = 0.7;

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3000;
  lp.Q.value = 0.7;

  // Compressor — squashes into the typical comms register.
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 8;
  comp.knee.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.08;

  // Bitcrush via WaveShaper — light quantization to evoke ~11 kHz / 8-bit feel.
  // We only quantize amplitude here; the bandpass has already done the
  // sample-rate-perception work.
  const crush = ctx.createWaveShaper();
  crush.curve = makeCrushCurve(64);
  crush.oversample = '2x';

  // Convolver — tiny short IR for the "speaker box" coloration.
  const conv = ctx.createConvolver();
  conv.buffer = makeShortRoomIR(ctx);

  const dry = ctx.createGain();
  dry.gain.value = 0.7;
  const wet = ctx.createGain();
  wet.gain.value = 0.3;

  // Pink-noise hiss bed — perpetual, low level. Real implementations would
  // gate this from the talk envelope; for the MVP a constant -30 dB hiss is
  // close enough and avoids having to sample-track every cue's level.
  const hissSrc = ctx.createBufferSource();
  hissSrc.buffer = makePinkNoise(ctx, 2.0);
  hissSrc.loop = true;
  const hissGain = ctx.createGain();
  hissGain.gain.value = 0.032; // ~ -30 dB
  hissSrc.connect(hissGain);
  hissSrc.start();

  const out = ctx.createGain();

  // Wire the chain
  hp.connect(lp);
  lp.connect(comp);
  comp.connect(crush);
  crush.connect(dry).connect(out);
  crush.connect(conv).connect(wet).connect(out);
  hissGain.connect(out);

  return { input: hp, output: out };
}

/**
 * Light symmetric quantization shaper.
 *
 * Returns Float32Array<ArrayBuffer> (not <ArrayBufferLike>) by allocating an
 * explicit ArrayBuffer first — the lib.dom WaveShaperNode.curve setter is
 * typed as Float32Array<ArrayBuffer> in TS 6 and an ArrayBufferLike-backed
 * Float32Array would be rejected.
 */
function makeCrushCurve(steps: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const buffer = new ArrayBuffer(n * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buffer);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // soft tanh saturation followed by quantization
    const sat = Math.tanh(x * 1.4);
    const q = Math.round(sat * steps) / steps;
    curve[i] = q;
  }
  return curve;
}

/**
 * Build a short impulse response — exponential decay over ~12ms — and use it
 * as a poor-man's speaker-box coloration. Generated in code so we don't have
 * to ship an IR file.
 */
function makeShortRoomIR(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.012); // 12ms
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // exponential decay, slightly noisy
      data[i] = (Math.random() * 2 - 1) * Math.exp(-t * 6) * 0.8;
    }
    // First sample = direct + slight emphasis
    data[0] = 1.0;
  }
  return buf;
}

/**
 * Generate a 2s pink-noise loop using the Voss–McCartney algorithm. Not the
 * cleanest pink, but it's good enough for a comms hiss bed.
 */
function makePinkNoise(ctx: AudioContext, seconds: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, len, sr);
  const data = buf.getChannelData(0);

  // Paul Kellett's pink-noise filter
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    data[i] = pink * 0.11; // normalize
  }
  return buf;
}
