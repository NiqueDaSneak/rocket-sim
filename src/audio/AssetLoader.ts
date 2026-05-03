/**
 * AssetLoader — fetches audio files and decodes them to AudioBuffer.
 *
 * Design:
 *   - Maps short asset names (e.g. 'engine-loop') to URLs under `/audio/`.
 *   - `load()` runs all fetches in parallel; missing or undecodable files are
 *     logged at warn-level and excluded from the registry — callers must check
 *     `has(name)` before scheduling playback. The sim must keep running silently
 *     when files are missing (dev path).
 *   - The registry is a flat Map keyed by short name; callers don't need to know
 *     where the file lives on disk.
 */

export interface AssetEntry {
  /** Short kebab-case name used by the AudioController. */
  name: string;
  /** URL relative to site root (Vite serves /public/* at /). */
  url: string;
}

/**
 * Master manifest. Kept here so AudioController can stay tidy and the file map
 * lives next to the loader. Add new clips here.
 */
export const ASSET_MANIFEST: AssetEntry[] = [
  // Loops / beds
  { name: 'engine-loop',     url: '/audio/beds/engine-loop.wav' },
  { name: 'ground-rumble',   url: '/audio/beds/ground-rumble.wav' },
  { name: 'wind-pad',        url: '/audio/beds/wind-pad.wav' },
  { name: 'ocean-distant',   url: '/audio/beds/ocean-distant.wav' },

  // One-shot effects
  { name: 'sonic-boom',      url: '/audio/fx/sonic-boom.wav' },
  { name: 'catch-clang-a',   url: '/audio/fx/catch-clang-a.wav' },
  { name: 'catch-clang-b',   url: '/audio/fx/catch-clang-b.wav' },

  // TTS callouts (placeholder silence — replace with real TTS later)
  { name: 'cue-countdown-begin', url: '/audio/callouts/01-countdown-begin.wav' },
  { name: 'cue-final-countdown', url: '/audio/callouts/02-final-countdown.wav' },
  { name: 'cue-liftoff',         url: '/audio/callouts/03-liftoff.wav' },
  { name: 'cue-maxq',            url: '/audio/callouts/04-maxq.wav' },
  { name: 'cue-meco',            url: '/audio/callouts/05-meco.wav' },
  { name: 'cue-stage-sep',       url: '/audio/callouts/06-stage-sep.wav' },
  { name: 'cue-boostback',       url: '/audio/callouts/07-boostback.wav' },
  { name: 'cue-catch-eng',       url: '/audio/callouts/08a-catch-eng.wav' },
  { name: 'cue-catch-host',      url: '/audio/callouts/08b-catch-host.wav' },

  // Crowd
  { name: 'cheer-launch',    url: '/audio/crowd/cheer-launch.wav' },
  { name: 'gasp-awe',        url: '/audio/crowd/gasp-awe.wav' },
];

export class AssetLoader {
  private buffers = new Map<string, AudioBuffer>();
  private loaded = false;

  constructor(private ctx: AudioContext) {}

  /**
   * Fetch + decode every entry in the manifest. Failures are non-fatal: missing
   * files just don't appear in the registry and the AudioController will skip
   * any cue that can't find its buffer.
   */
  async load(manifest: AssetEntry[] = ASSET_MANIFEST): Promise<void> {
    await Promise.all(manifest.map((e) => this.loadOne(e)));
    this.loaded = true;
  }

  private async loadOne(entry: AssetEntry): Promise<void> {
    try {
      const res = await fetch(entry.url);
      if (!res.ok) {
        console.warn(`[audio] missing ${entry.name} (${entry.url}): HTTP ${res.status}`);
        return;
      }
      const bytes = await res.arrayBuffer();
      // Empty placeholder files (0 or near-0 bytes) will fail decode — treat as missing.
      if (bytes.byteLength < 64) {
        console.warn(`[audio] placeholder ${entry.name} (${bytes.byteLength}B) — skipping decode`);
        return;
      }
      const buf = await this.ctx.decodeAudioData(bytes.slice(0));
      this.buffers.set(entry.name, buf);
    } catch (err) {
      console.warn(`[audio] failed ${entry.name}:`, err);
    }
  }

  has(name: string): boolean { return this.buffers.has(name); }

  get(name: string): AudioBuffer | undefined { return this.buffers.get(name); }

  isLoaded(): boolean { return this.loaded; }
}
