import { open, type FileHandle } from "node:fs/promises";

/**
 * Watches a growing PCM16 WAV file and reports when trailing silence exceeds
 * a threshold. ffmpeg writes the file incrementally while recording, so we
 * poll the data chunk and measure the peak amplitude of the most recent
 * `windowBytes` of samples.
 *
 * The WAV data chunk starts at a fixed offset only for ffmpeg's own output
 * (44-byte canonical header, which is what the recorder produces with
 * pcm_s16le). We still scan chunk headers defensively, like wav.ts does.
 */
const findDataOffset = async (handle: FileHandle, fileSize: number): Promise<number> => {
  if (fileSize < 44) return -1;
  // Scan chunk headers in small batches; ffmpeg writes a LIST chunk before
  // data, so 64 bytes is not always enough.
  let offset = 12;
  const header = Buffer.alloc(64);
  while (offset + 8 <= fileSize) {
    const toRead = Math.min(64, fileSize - offset);
    await handle.read(header, 0, toRead, offset);
    const chunkId = header.toString("ascii", 0, 4);
    const chunkSize = header.readUInt32LE(4);
    if (chunkId === "data") return offset + 8;
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return -1;
};

export type SilenceWatcher = {
  /** Poll for trailing silence; resolves true when the silence run reached `seconds`. */
  waitForSilence(): Promise<boolean>;
  stop(): void;
};

export type SilenceWatcherOptions = {
  outputPath: string;
  sampleRate: number;
  channels: number;
  /** Seconds of trailing silence that trigger the stop. */
  seconds: number;
  /** Amplitude threshold as a fraction of full PCM16 scale (0..1). */
  threshold: number;
  /** Seconds to wait after start before silence counts (lets the user begin speaking). */
  startGraceSeconds: number;
  /** Poll interval in ms. */
  pollMs?: number;
  onSilenceProgress?: (silenceSeconds: number) => void;
};

export const createSilenceWatcher = (options: SilenceWatcherOptions): SilenceWatcher => {
  const bytesPerSample = 2; // pcm_s16le
  const frameBytes = bytesPerSample * options.channels;
  const windowBytes = Math.max(
    frameBytes,
    Math.floor(options.sampleRate * frameBytes * options.seconds),
  );
  const maxAmplitude = Math.floor(32768 * options.threshold);
  const pollMs = options.pollMs ?? 250;
  const startedAt = Date.now();

  let stopped = false;
  let handle: FileHandle | undefined;
  let dataOffset = -1;

  const peakOfLastWindow = async (): Promise<number | undefined> => {
    if (!handle) return undefined;
    if (dataOffset < 0) {
      const stat = await handle.stat();
      dataOffset = await findDataOffset(handle, stat.size);
      if (dataOffset < 0) return undefined;
    }
    const stat = await handle.stat();
    const available = stat.size - dataOffset;
    if (available < frameBytes) return undefined;
    const readBytes = Math.min(windowBytes, available);
    const start = stat.size - readBytes;
    const alignedStart = dataOffset + Math.floor((start - dataOffset) / frameBytes) * frameBytes;
    const len = stat.size - alignedStart;
    const buffer = Buffer.alloc(len - (len % frameBytes));
    await handle.read(buffer, 0, buffer.length, alignedStart);
    let max = 0;
    for (let i = 0; i + 1 < buffer.length; i += 2) {
      const sample = Math.abs(buffer.readInt16LE(i));
      if (sample > max) max = sample;
    }
    return max;
  };

  let resolveWait: ((detected: boolean) => void) | undefined;

  const waitForSilence = (): Promise<boolean> =>
    new Promise((resolve) => {
      resolveWait = resolve;
      const tick = async () => {
        if (stopped) return resolve(false);
        try {
          const elapsedSeconds = (Date.now() - startedAt) / 1000;
          if (elapsedSeconds < options.startGraceSeconds) {
            schedule();
            return;
          }
          const peak = await peakOfLastWindow();
          if (peak !== undefined && peak <= maxAmplitude) {
            options.onSilenceProgress?.(options.seconds);
            return resolve(true);
          }
          schedule();
        } catch {
          // File may not exist yet on the first polls; keep waiting.
          schedule();
        }
      };
      const schedule = () => {
        if (stopped) return;
        setTimeout(() => void tick(), pollMs);
      };
      void (async () => {
        handle = await open(options.outputPath, "r").catch(() => undefined);
        if (!handle) {
          // Retry opening on next tick.
          schedule();
          return;
        }
        schedule();
      })();
    });

  return {
    waitForSilence,
    stop() {
      stopped = true;
      resolveWait?.(false);
      void handle?.close().catch(() => {});
    },
  };
};
