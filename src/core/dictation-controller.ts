import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AudioRecorder, RecordingHandle } from "../audio/types";
import type { PluginConfig } from "../config/types";
import { assertProviderReady } from "../providers/readiness";
import type { Strings } from "../i18n/strings";
import { validateAudioFile } from "../audio/file";
import { formatError } from "../utils/text";
import { transcribeAudioPath, type TranscriptionServices } from "./transcribe";
import { formatTranscriptForPrompt } from "./output";

export type DictationMode =
  | "idle"
  | "recording"
  | "processing"
  | "polishing"
  | "connecting"
  | "streaming"
  | "stopping";

export type DictationToast = {
  variant?: "info" | "success" | "warning" | "error";
  title?: string;
  message: string;
  duration?: number;
};

export type DictationControllerOptions = TranscriptionServices & {
  keybind: string;
  strings: Strings;
  loadConfig(): Promise<PluginConfig>;
  createRecorder(config: PluginConfig): AudioRecorder;
  appendPrompt(ctx: ExtensionContext, text: string): Promise<unknown>;
  submitPrompt(ctx: ExtensionContext): Promise<unknown>;
  notify(ctx: ExtensionContext | undefined, toast: DictationToast): void;
  onModeChange?(mode: DictationMode, ctx: ExtensionContext | undefined): void;
  onError(ctx: ExtensionContext | undefined, error: unknown): void;
};

type StopRecordingOptions = {
  submitAfterAppend?: boolean;
};

type TranscribeFileOptions = {
  signal?: AbortSignal | undefined;
  insertIntoPrompt?: boolean;
};

const PROMPT_APPEND_FLUSH_DELAY_MS = 30;

const waitForPromptAppendFlush = () => new Promise<void>((resolve) => setTimeout(resolve, PROMPT_APPEND_FLUSH_DELAY_MS));

export const createDictationController = (options: DictationControllerOptions) => {
  let recording: RecordingHandle | undefined;
  let recordingConfig: PluginConfig | undefined;
  let activeRecordingHandle: RecordingHandle | undefined;
  let activeOperation: Promise<unknown> | undefined;
  let transcriptionController: AbortController | undefined;
  let processing = false;
  let cancelRequested = false;
  let mode: DictationMode = "idle";
  let disposed = false;
  let lastContext: ExtensionContext | undefined;

  const rememberContext = (ctx: ExtensionContext | undefined) => {
    if (ctx) lastContext = ctx;
  };

  const setMode = (nextMode: DictationMode, ctx?: ExtensionContext) => {
    if (disposed && nextMode !== "idle") return;
    rememberContext(ctx);
    mode = nextMode;
    options.onModeChange?.(nextMode, ctx ?? lastContext);
  };

  const notify = (ctx: ExtensionContext | undefined, toast: DictationToast) => {
    if (!disposed) options.notify(ctx ?? lastContext, toast);
  };

  const appendPrompt = async (ctx: ExtensionContext, text: string) => {
    if (disposed || !text) return;
    await options.appendPrompt(ctx, text);
  };

  const submitPrompt = async (ctx: ExtensionContext) => {
    if (disposed) return;
    await options.submitPrompt(ctx);
  };

  const transcribe = (ctx: ExtensionContext, audioPath: string, config: PluginConfig, signal: AbortSignal, processVoiceCommands: boolean) =>
    transcribeAudioPath({
      audioPath,
      config,
      signal,
      processVoiceCommands,
      createProvider: options.createProvider,
      createCleanup: options.createCleanup,
      onPolishing: () => setMode("polishing", ctx),
      onCleanupFailed: () => notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.cleanupFailed, variant: "warning" }),
    });

  const stopActiveRecording = async (ctx: ExtensionContext, active: RecordingHandle, config: PluginConfig, stopOptions: StopRecordingOptions) => {
    const controller = new AbortController();
    transcriptionController = controller;

    try {
      notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.stopping, variant: "info" });
      const audioPath = await active.stop();
      if (disposed) return;
      const result = await transcribe(ctx, audioPath, config, controller.signal, true);
      if (cancelRequested || disposed) return;

      if (result.command === "clear") {
        notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.cleared, variant: "info" });
        return;
      }
      await appendPrompt(ctx, formatTranscriptForPrompt(result.text, config.output));
      if (result.command === "newline") await appendPrompt(ctx, "\n");
      const shouldSubmit = stopOptions.submitAfterAppend || result.command === "send";
      if (shouldSubmit) {
        await waitForPromptAppendFlush();
        await submitPrompt(ctx);
      }
      if (!cancelRequested) {
        notify(ctx, {
          title: "Pi Voice STT",
          message: shouldSubmit ? options.strings.toast.sent : options.strings.toast.inserted,
          variant: "success",
        });
      }
    } finally {
      if (transcriptionController === controller) transcriptionController = undefined;
      await active.dispose();
    }
  };

  const transcribeFile = async (ctx: ExtensionContext, path: string, fileOptions: TranscribeFileOptions = {}) => {
    rememberContext(ctx);
    if (disposed) throw new Error("Pi Voice STT has been disposed.");
    if (recording || processing) throw new Error("Pi Voice STT is busy. Stop or cancel the current recording/transcription first.");
    const controller = new AbortController();
    const abort = () => controller.abort();
    fileOptions.signal?.addEventListener("abort", abort, { once: true });
    if (fileOptions.signal?.aborted) abort();
    transcriptionController = controller;
    processing = true;
    setMode("processing", ctx);

    const operation = (async () => {
      controller.signal.throwIfAborted();
      const file = await validateAudioFile(path, ctx.cwd);
      const config = await options.loadConfig();
      controller.signal.throwIfAborted();
      try {
        assertProviderReady(config.provider);
        const result = await transcribe(ctx, file.path, config, controller.signal, false);
        controller.signal.throwIfAborted();
        if (fileOptions.insertIntoPrompt) {
          await appendPrompt(ctx, formatTranscriptForPrompt(result.text, config.output));
          notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.inserted, variant: "success" });
        }
        return { text: result.text, provider: config.provider.type, model: config.provider.model, path: file.path };
      } catch (error) {
        throw new Error(`Transcription failed (${config.provider.type}/${config.provider.model}) for "${file.path}" (${file.size} bytes): ${formatError(error)}`, { cause: error });
      }
    })();
    activeOperation = operation;
    try {
      return await operation;
    } finally {
      fileOptions.signal?.removeEventListener("abort", abort);
      if (transcriptionController === controller) transcriptionController = undefined;
      if (activeOperation === operation) activeOperation = undefined;
      processing = false;
      cancelRequested = false;
      setMode("idle", ctx);
    }
  };

  const stopRecording = async (ctx: ExtensionContext, stopOptions: StopRecordingOptions = {}) => {
    rememberContext(ctx);
    if (disposed) return;
    if (processing) {
      notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.stillProcessing, variant: "warning" });
      return;
    }

    if (!recording) return;

    processing = true;
    setMode("processing", ctx);
    const active = recording;
    const activeConfig = recordingConfig;
    recording = undefined;
    recordingConfig = undefined;
    activeRecordingHandle = active;
    if (active.timeout) clearTimeout(active.timeout);
    active.unsubscribeExternalStop?.();
    delete active.unsubscribeExternalStop;

    const operation = activeConfig
      ? stopActiveRecording(ctx, active, activeConfig, stopOptions)
      : Promise.reject(new Error("Recording config was not available."));
    activeOperation = operation;
    try {
      await operation;
    } catch (error) {
      if (!cancelRequested && !disposed) throw error;
    } finally {
      if (activeOperation === operation) activeOperation = undefined;
      if (activeRecordingHandle === active) activeRecordingHandle = undefined;
      processing = false;
      cancelRequested = false;
      setMode("idle", ctx);
    }
  };

  const cancelActiveRecording = async (active: RecordingHandle) => {
    if (active.timeout) clearTimeout(active.timeout);
    active.unsubscribeExternalStop?.();
    delete active.unsubscribeExternalStop;
    await active.dispose();
  };

  const cancel = async (ctx?: ExtensionContext) => {
    rememberContext(ctx);
    if (disposed) return;

    if (recording && !processing) {
      cancelRequested = true;
      const active = recording;
      recording = undefined;
      recordingConfig = undefined;
      await cancelActiveRecording(active);
      cancelRequested = false;
      setMode("idle", ctx);
      notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.recordingCancelled, variant: "info" });
      return;
    }

    if (processing) {
      cancelRequested = true;
      transcriptionController?.abort();
      if (activeRecordingHandle) {
        await activeRecordingHandle.dispose().catch(() => {});
      }
      notify(ctx, { title: "Pi Voice STT", message: options.strings.toast.transcriptionCancelled, variant: "info" });
      try {
        await activeOperation;
      } catch {
        // stopRecording handles aborted transcription.
      }
    }
  };

  const startRecording = async (ctx: ExtensionContext) => {
    if (disposed) return;
    processing = true;
    try {
      const config = await options.loadConfig();
      if (disposed) return;
      assertProviderReady(config.provider);
      const recorder = options.createRecorder(config);
      recording = await recorder.start();
      recordingConfig = config;
      // If the recorder can end itself (trailing-silence auto-stop), route
      // that through the normal stop path so the transcript is produced and,
      // with output.submitOnStop, sent to chat.
      recording.unsubscribeExternalStop = recording.onExternalStop?.(() => {
        void (async () => {
          const submitOnStop = await options.loadConfig()
            .then((loaded) => loaded.output.submitOnStop)
            .catch(() => false);
          const ctx = lastContext;
          if (!ctx) return;
          await stopRecording(ctx, { submitAfterAppend: submitOnStop }).catch((error) => options.onError(ctx, error));
        })();
      });
      recording.timeout = setTimeout(() => {
        if (!recording || processing || disposed) return;
        const timeoutContext = lastContext;
        if (!timeoutContext) return;
        void stopRecording(timeoutContext).catch((error) => options.onError(timeoutContext, error));
      }, config.capture.maxSeconds * 1000);
      setMode("recording", ctx);
      notify(ctx, {
        title: "Pi Voice STT",
        message: options.strings.toast.startRecording(options.keybind),
        variant: "info",
        duration: 5000,
      });
    } finally {
      processing = false;
    }
  };

  let lastToggleTime = 0;
  const toggle = async (ctx: ExtensionContext) => {
    const now = Date.now();
    if (now - lastToggleTime < 400) return;
    lastToggleTime = now;
    rememberContext(ctx);
    if (recording || processing) {
      await stopRecording(ctx);
      return;
    }
    await startRecording(ctx);
  };

  const dispose = async () => {
    disposed = true;
    transcriptionController?.abort();
    const operation = activeOperation;
    if (!recording) {
      const active = activeRecordingHandle;
      if (active) await active.dispose().catch(() => {});
      await operation?.catch(() => {});
      setMode("idle", lastContext);
      return;
    }
    const active = recording;
    recording = undefined;
    recordingConfig = undefined;
    if (active.timeout) clearTimeout(active.timeout);
    await active.dispose();
    await operation?.catch(() => {});
    setMode("idle", lastContext);
  };

  return {
    transcribeFile,
    toggle,
    stop: (ctx: ExtensionContext) => stopRecording(ctx),
    stopAndSubmit: (ctx: ExtensionContext) => stopRecording(ctx, { submitAfterAppend: true }),
    cancel,
    dispose,
    getMode: () => mode,
  };
};
