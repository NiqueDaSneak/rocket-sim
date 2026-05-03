# Audio asset manifest

Vite serves files in `public/` at site root, so `public/audio/foo.wav` is
fetched as `/audio/foo.wav`. The `AssetLoader` looks up paths via
`ASSET_MANIFEST` in `src/audio/AssetLoader.ts`.

All files committed here are **44-byte placeholder WAVs** (RIFF header only,
zero PCM samples). The loader recognizes anything < 64 B as a placeholder and
skips decode without error, so the sim runs silently until you drop in the
real files. Replace any of the files below with proper Opus/WAV at the listed
filename to enable that cue.

## Drop-in replacements

| File | Format | Notes / source |
| --- | --- | --- |
| `beds/engine-loop.wav` | seamless loop, 2–4s mono | Raptor / large-engine bed. Freesound: search "rocket engine loop" |
| `beds/ground-rumble.wav` | sub-heavy 4–6s mono | Sub-bass thunder. Sample-pack tonic at 30–50Hz |
| `beds/wind-pad.wav` | seamless loop, 4–6s mono | High-altitude wind ambience |
| `beds/ocean-distant.wav` | seamless loop, 8–10s mono | Distant surf — for shore-cam mode (future) |
| `fx/sonic-boom.wav` | one-shot 1.5–3s | Mach 1 crack. Freesound: "sonic boom" |
| `fx/catch-clang-a.wav` | metal impact 0.5–1s | First clang. Freesound: "metal impact" |
| `fx/catch-clang-b.wav` | metal impact 0.5–1s | Second clang, slightly different |
| `callouts/01-countdown-begin.wav` | TTS, ~3s mono | "T minus ten — go for launch" |
| `callouts/02-final-countdown.wav` | TTS, ~5s mono | "Three… two… one…" |
| `callouts/03-liftoff.wav` | TTS, ~2s mono | "Liftoff" |
| `callouts/04-maxq.wav` | TTS, ~2s mono | "Vehicle is supersonic — Max Q" |
| `callouts/05-meco.wav` | TTS, ~2s mono | "MECO" |
| `callouts/06-stage-sep.wav` | TTS, ~2s mono | "Stage separation confirmed" |
| `callouts/07-boostback.wav` | TTS, ~2s mono | "Boostback burn complete" |
| `callouts/08a-catch-eng.wav` | TTS, ~2s mono | "Booster on glide slope" (engineering loop) |
| `callouts/08b-catch-host.wav` | TTS, ~3s mono | "And… catch!" (host loop) |
| `crowd/cheer-launch.wav` | one-shot 4–6s | Crowd cheer at liftoff/catch |
| `crowd/gasp-awe.wav` | one-shot 1–2s | Awed gasp |

## Generating real TTS callouts

Pipe the suggested lines through any TTS — locally:

```sh
# Kokoro CLI (or pipe via curl to a local F5/Kokoro server)
echo "Liftoff" | tts --voice flight-director --out callouts/03-liftoff.wav
```

Match output sample rate to your voice model (Kokoro is 24 kHz; the loader
resamples to context rate).

## Deferred (next wave)

`loop-calls/` — fully simulated callout chatter for the comms loops between
hero callouts. Skipped for the MVP. Likely shipped with a procedural call
generator that mixes prerecorded radio fragments.

## Where the loader looks

`src/audio/AssetLoader.ts` exports `ASSET_MANIFEST`, which is the single
source of truth mapping short names (e.g. `engine-loop`) to URLs. To rename
or move a file, update the manifest entry and the file in this directory.
