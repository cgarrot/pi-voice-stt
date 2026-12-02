export type RecordingHandle = {
  outputPath: string;
  stop(): Promise<string>;
  dispose(): Promise<void>;
  timeout?: ReturnType<typeof setTimeout>;
  /**
   * Optional hook for recorders that can end a recording by themselves
   * (e.g. trailing-silence auto-stop). The controller registers a callback
   * so an external stop still flows through the normal transcribe/submit
   * pipeline. Returns an unsubscribe function.
   */
  onExternalStop?(callback: () => void): () => void;
  /** Internal: set by the controller to detach its external-stop callback. */
  unsubscribeExternalStop?: (() => void) | undefined;
};

export type AudioRecorder = {
  start(): RecordingHandle | Promise<RecordingHandle>;
};
