/**
 * Wraps `canvas.captureStream()` + `MediaRecorder` to record the WebGPU canvas
 * to a video file the user can download.
 *
 * mp4 isn't universally supported as a `MediaRecorder` output mime type — webm
 * (vp9 inside) is the most compatible across Chromium-based browsers. The
 * resulting `.webm` file plays in Chrome, Edge, VLC, ffmpeg, and embedded video
 * tags. If we ever need real mp4 we'd post-process via ffmpeg.wasm; for now the
 * webm path is the deliverable.
 */
export class RecorderExport {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  /** Resolves when stop() finishes assembling the blob. */
  private stopResolver: ((blob: Blob) => void) | null = null;
  /** Mime type chosen at start time. Used as the blob type and to derive extension. */
  private mimeType = '';

  /**
   * Begin recording the given canvas. Picks the best supported codec the
   * browser advertises. Safe to call only once per recording session — call
   * `stop()` before starting again.
   */
  start(canvas: HTMLCanvasElement): void {
    if (this.rec) return;
    const stream = (canvas as any).captureStream
      ? (canvas as any).captureStream(60) as MediaStream
      : null;
    if (!stream) {
      console.warn('RecorderExport: canvas.captureStream() not available — recording disabled.');
      return;
    }

    const candidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    let mime = '';
    for (const c of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(c)) {
        mime = c;
        break;
      }
    }
    if (!mime) {
      console.warn('RecorderExport: no supported MediaRecorder mime type — recording disabled.');
      return;
    }
    this.mimeType = mime;
    this.chunks = [];

    try {
      this.rec = new MediaRecorder(stream, { mimeType: mime });
    } catch (err) {
      console.warn('RecorderExport: MediaRecorder constructor failed:', err);
      this.rec = null;
      return;
    }

    this.rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.rec.onstop = () => {
      const blob = new Blob(this.chunks, { type: this.mimeType });
      const r = this.stopResolver;
      this.stopResolver = null;
      this.rec = null;
      if (r) r(blob);
    };
    this.rec.start(1000); // gather chunks each second so a long recording isn't one giant chunk
  }

  /**
   * Stop recording. Resolves with the assembled Blob. If recording wasn't
   * running, resolves with an empty blob immediately.
   */
  stop(): Promise<Blob> {
    if (!this.rec) {
      return Promise.resolve(new Blob([], { type: this.mimeType || 'video/webm' }));
    }
    return new Promise<Blob>((resolve) => {
      this.stopResolver = resolve;
      // MediaRecorder.stop is async — onstop fires once the final chunk lands.
      this.rec!.stop();
    });
  }

  /** True while a session is actively recording. */
  get isRecording(): boolean {
    return this.rec !== null && this.rec.state === 'recording';
  }

  /** Suggested file extension for the current mime type. */
  get extension(): string {
    return this.mimeType.includes('webm') ? 'webm' : 'mp4';
  }

  /** Trigger a browser download of a recorded blob. */
  download(blob: Blob, filename: string): void {
    if (blob.size === 0) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Defer revocation — Chrome sometimes cancels the download if we revoke
    // synchronously before the navigation lands.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
