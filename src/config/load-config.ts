import { readFile } from "node:fs/promises";
import {
  defaultAssemblyAiProviderConfig,
  defaultBridgeCaptureConfig,
  defaultCleanupConfig,
  defaultDeepgramProviderConfig,
  defaultFfmpegCaptureConfig,
  defaultElevenLabsProviderConfig,
  defaultGladiaProviderConfig,
  defaultMistralProviderConfig,
  defaultOpenAiCompatibleProviderConfig,
  defaultOutputConfig,
  defaultRealtimeConfig,
  defaultSilenceStopConfig,
  defaultSonioxProviderConfig,
  defaultVoiceCommandsConfig,
} from "./defaults";
import { secureEndpointFrom, secureWebSocketEndpointFrom } from "./endpoint";
import type {
  AssemblyAiProviderConfig,
  BridgeCaptureConfig,
  CaptureConfig,
  CleanupConfig,
  DeepgramProviderConfig,
  FfmpegCaptureConfig,
  ElevenLabsProviderConfig,
  GladiaProviderConfig,
  MistralProviderConfig,
  OpenAiCompatibleProviderConfig,
  PluginConfig,
  ProviderConfig,
  RealtimeConfig,
  SilenceStopConfig,
  SonioxProviderConfig,
  VoiceCommandsConfig,
} from "./types";
import { resolveApiKey } from "../secrets/resolve-api-key";
import {
  booleanFrom,
  numberFrom,
  objectFrom,
  positiveIntegerFrom,
  stringArrayFrom,
  stringMapFrom,
  textFrom,
} from "../utils/coerce";
import { resolvePath } from "../utils/path";
import { deepMerge } from "../utils/merge";
import { modeOverrideFrom } from "../core/modes";
import { formatError } from "../utils/text";
import {
  applyProfileOverride,
  DEFAULT_PROFILE,
  profileOverrideFrom,
} from "./profiles";

export const readConfigFile = async (
  filePath: string,
): Promise<Record<string, unknown>> => {
  if (!filePath) return {};
  const resolved = resolvePath(filePath);
  try {
    return objectFrom(JSON.parse(await readFile(resolved, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`STT config file does not exist: ${resolved}`);
    throw new Error(
      `Cannot parse STT config ${resolved}: ${formatError(error)}`,
    );
  }
};

const mergedInput = async (
  options: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const fileConfig = await readConfigFile(textFrom(options.configPath));
  const profileName = textFrom(
    options.profile,
    textFrom(fileConfig.profile, DEFAULT_PROFILE),
  );
  const modeName = textFrom(options.mode, textFrom(fileConfig.mode, "default"));
  const merged = { ...options, ...fileConfig };
  const withProfile = applyProfileOverride(
    merged,
    profileOverrideFrom(merged, profileName),
  );
  return deepMerge(withProfile, modeOverrideFrom(merged, modeName));
};

const readTextFile = async (
  filePath: string,
  label: string,
): Promise<string> => {
  const resolved = resolvePath(filePath);
  try {
    return await readFile(resolved, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`${label} does not exist: ${resolved}`);
    throw new Error(`Cannot read ${label} ${resolved}: ${formatError(error)}`);
  }
};

const envNameFrom = (value: unknown, fallback: string): string => {
  if (typeof value === "string") return value.trim();
  return fallback;
};

const commonCaptureFields = (
  capture: Record<string, unknown>,
  merged: Record<string, unknown>,
  defaults: { maxSeconds: number; minBytes: number },
) => ({
  maxSeconds: positiveIntegerFrom(
    capture.maxSeconds ?? merged.maxSeconds,
    defaults.maxSeconds,
  ),
  minBytes: Math.max(
    44,
    positiveIntegerFrom(capture.minBytes ?? merged.minBytes, defaults.minBytes),
  ),
});

const silenceStopFrom = (
  capture: Record<string, unknown>,
  merged: Record<string, unknown>,
): SilenceStopConfig => {
  const raw = objectFrom(capture.silenceStop ?? merged.silenceStop);
  const enabled =
    typeof raw.enabled === "boolean"
      ? raw.enabled
      : booleanFrom(capture.silenceStopEnabled ?? merged.silenceStopEnabled, defaultSilenceStopConfig.enabled);
  return {
    enabled,
    seconds: Math.max(
      1,
      Math.floor(numberFrom(raw.seconds ?? capture.silenceStopSeconds ?? merged.silenceStopSeconds, defaultSilenceStopConfig.seconds)),
    ),
    threshold: Math.min(
      1,
      Math.max(0, numberFrom(raw.threshold ?? capture.silenceStopThreshold ?? merged.silenceStopThreshold, defaultSilenceStopConfig.threshold)),
    ),
    startGraceSeconds: Math.max(
      0,
      numberFrom(raw.startGraceSeconds ?? capture.silenceStopStartGraceSeconds ?? merged.silenceStopStartGraceSeconds, defaultSilenceStopConfig.startGraceSeconds),
    ),
  };
};

const ffmpegCaptureFrom = (
  merged: Record<string, unknown>,
  capture: Record<string, unknown>,
): FfmpegCaptureConfig => ({
  type: "ffmpeg",
  ffmpegPath: textFrom(
    capture.ffmpegPath,
    textFrom(
      capture.ffmpeg,
      textFrom(merged.ffmpeg, defaultFfmpegCaptureConfig.ffmpegPath),
    ),
  ),
  inputFormat: textFrom(
    capture.inputFormat,
    textFrom(merged.inputFormat, defaultFfmpegCaptureConfig.inputFormat),
  ),
  input: textFrom(
    capture.input,
    textFrom(merged.input, defaultFfmpegCaptureConfig.input),
  ),
  sampleRate: positiveIntegerFrom(
    capture.sampleRate ?? merged.sampleRate,
    defaultFfmpegCaptureConfig.sampleRate,
  ),
  channels: positiveIntegerFrom(
    capture.channels ?? merged.channels,
    defaultFfmpegCaptureConfig.channels,
  ),
  ...commonCaptureFields(capture, merged, defaultFfmpegCaptureConfig),
  silenceStop: silenceStopFrom(capture, merged),
});

const bridgeCaptureFrom = async (
  merged: Record<string, unknown>,
  capture: Record<string, unknown>,
): Promise<BridgeCaptureConfig> => {
  const tokenEnv = envNameFrom(
    capture.tokenEnv ?? merged.bridgeTokenEnv,
    defaultBridgeCaptureConfig.tokenEnv,
  );
  const tokenFile = textFrom(
    capture.tokenFile,
    textFrom(merged.bridgeTokenFile, defaultBridgeCaptureConfig.tokenFile),
  );
  const explicitToken = textFrom(capture.token, textFrom(merged.bridgeToken));
  const envToken = tokenEnv ? textFrom(process.env[tokenEnv]) : "";
  const fileToken =
    !explicitToken && !envToken && tokenFile
      ? textFrom(await readTextFile(tokenFile, "STT bridge token file"))
      : "";

  return {
    type: "bridge",
    endpoint: secureEndpointFrom(
      capture.endpoint ?? merged.bridgeEndpoint,
      defaultBridgeCaptureConfig.endpoint,
    ),
    token: explicitToken || envToken || fileToken,
    tokenEnv,
    tokenFile,
    requestTimeoutSeconds: positiveIntegerFrom(
      capture.requestTimeoutSeconds ?? merged.bridgeRequestTimeoutSeconds,
      defaultBridgeCaptureConfig.requestTimeoutSeconds,
    ),
    ...commonCaptureFields(capture, merged, defaultBridgeCaptureConfig),
  };
};

const captureFrom = async (
  merged: Record<string, unknown>,
): Promise<CaptureConfig> => {
  const capture = objectFrom(merged.capture);
  const captureType = textFrom(
    capture.type,
    textFrom(merged.capture, defaultFfmpegCaptureConfig.type),
  ).toLowerCase();

  if (captureType === "ffmpeg") return ffmpegCaptureFrom(merged, capture);
  if (captureType === "bridge") return bridgeCaptureFrom(merged, capture);

  throw new Error(`Unsupported STT capture type: ${captureType}`);
};

const secretSourceFrom = (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Record<string, unknown> => ({
  apiKey: provider.apiKey ?? merged.apiKey,
  apiKeyEnv: provider.apiKeyEnv ?? merged.apiKeyEnv,
  apiKeyFile: provider.apiKeyFile ?? merged.apiKeyFile,
  keychainService: provider.keychainService ?? merged.keychainService,
  keychainAccount: provider.keychainAccount ?? merged.keychainAccount,
});

const commonProviderFields = async <
  TDefault extends { apiKeyEnv: string; timeoutSeconds: number },
>(
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
  defaults: TDefault,
) => {
  const secrets = secretSourceFrom(merged, provider);
  return {
    timeoutSeconds: positiveIntegerFrom(
      provider.timeoutSeconds ?? merged.requestTimeoutSeconds,
      defaults.timeoutSeconds,
    ),
    apiKey: await resolveApiKey(secrets, defaults.apiKeyEnv),
    apiKeyEnv: envNameFrom(secrets.apiKeyEnv, defaults.apiKeyEnv),
    apiKeyFile: textFrom(secrets.apiKeyFile),
    keychainService: textFrom(secrets.keychainService),
    keychainAccount: textFrom(secrets.keychainAccount),
  };
};

const mistralProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<MistralProviderConfig> => ({
  type: "mistral",
  endpoint: secureEndpointFrom(
    provider.endpoint ?? merged.endpoint,
    defaultMistralProviderConfig.endpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultMistralProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultMistralProviderConfig.language),
  ),
  ...(await commonProviderFields(
    merged,
    provider,
    defaultMistralProviderConfig,
  )),
});

const openAiCompatibleProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<OpenAiCompatibleProviderConfig> => ({
  type: "openai-compatible",
  endpoint: secureEndpointFrom(
    provider.endpoint ?? merged.endpoint,
    defaultOpenAiCompatibleProviderConfig.endpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultOpenAiCompatibleProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultOpenAiCompatibleProviderConfig.language),
  ),
  responseFormat: "json",
  ...(await commonProviderFields(
    merged,
    provider,
    defaultOpenAiCompatibleProviderConfig,
  )),
});

const deepgramProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<DeepgramProviderConfig> => ({
  type: "deepgram",
  endpoint: secureEndpointFrom(
    provider.endpoint ?? merged.endpoint,
    defaultDeepgramProviderConfig.endpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultDeepgramProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultDeepgramProviderConfig.language),
  ),
  smartFormat: booleanFrom(
    provider.smartFormat ?? merged.smartFormat,
    defaultDeepgramProviderConfig.smartFormat,
  ),
  ...(await commonProviderFields(
    merged,
    provider,
    defaultDeepgramProviderConfig,
  )),
});

const elevenLabsProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<ElevenLabsProviderConfig> => ({
  type: "elevenlabs",
  endpoint: secureEndpointFrom(
    provider.endpoint ?? merged.endpoint,
    defaultElevenLabsProviderConfig.endpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultElevenLabsProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultElevenLabsProviderConfig.language),
  ),
  ...(await commonProviderFields(
    merged,
    provider,
    defaultElevenLabsProviderConfig,
  )),
});

const gladiaProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<GladiaProviderConfig> => ({
  type: "gladia",
  uploadEndpoint: secureEndpointFrom(
    provider.uploadEndpoint ??
      provider.upload_endpoint ??
      merged.uploadEndpoint,
    defaultGladiaProviderConfig.uploadEndpoint,
  ),
  transcriptionEndpoint: secureEndpointFrom(
    provider.transcriptionEndpoint ??
      provider.transcription_endpoint ??
      merged.transcriptionEndpoint,
    defaultGladiaProviderConfig.transcriptionEndpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultGladiaProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultGladiaProviderConfig.language),
  ),
  pollIntervalMs: positiveIntegerFrom(
    provider.pollIntervalMs ?? merged.pollIntervalMs,
    defaultGladiaProviderConfig.pollIntervalMs,
  ),
  ...(await commonProviderFields(
    merged,
    provider,
    defaultGladiaProviderConfig,
  )),
});

/** Top-level `speakers`: max speakers to diarize, 0 (off) to 10. */
export const speakersFrom = (value: unknown): number =>
  Math.min(10, Math.max(0, Math.floor(numberFrom(value, 0))));

const assemblyAiProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<AssemblyAiProviderConfig> => ({
  type: "assemblyai",
  speakers: speakersFrom(merged.speakers),
  uploadEndpoint: secureEndpointFrom(
    provider.uploadEndpoint ??
      provider.upload_endpoint ??
      merged.uploadEndpoint,
    defaultAssemblyAiProviderConfig.uploadEndpoint,
  ),
  transcriptEndpoint: secureEndpointFrom(
    provider.transcriptEndpoint ??
      provider.transcript_endpoint ??
      merged.transcriptEndpoint,
    defaultAssemblyAiProviderConfig.transcriptEndpoint,
  ),
  model: textFrom(
    provider.model,
    textFrom(merged.model, defaultAssemblyAiProviderConfig.model),
  ),
  language: textFrom(
    provider.language,
    textFrom(merged.language, defaultAssemblyAiProviderConfig.language),
  ),
  pollIntervalMs: positiveIntegerFrom(
    provider.pollIntervalMs ?? merged.pollIntervalMs,
    defaultAssemblyAiProviderConfig.pollIntervalMs,
  ),
  ...(await commonProviderFields(
    merged,
    provider,
    defaultAssemblyAiProviderConfig,
  )),
});

const sonioxProviderFrom = async (
  merged: Record<string, unknown>,
  provider: Record<string, unknown>,
): Promise<SonioxProviderConfig> => ({
  type: "soniox",
  baseUrl: secureEndpointFrom(provider.baseUrl ?? provider.base_url ?? merged.baseUrl, defaultSonioxProviderConfig.baseUrl),
  model: textFrom(provider.model, textFrom(merged.model, defaultSonioxProviderConfig.model)),
  language: textFrom(provider.language, textFrom(merged.language, defaultSonioxProviderConfig.language)),
  pollIntervalMs: positiveIntegerFrom(provider.pollIntervalMs ?? merged.pollIntervalMs, defaultSonioxProviderConfig.pollIntervalMs),
  ...(await commonProviderFields(merged, provider, defaultSonioxProviderConfig)),
});

const providerFrom = async (
  merged: Record<string, unknown>,
): Promise<ProviderConfig> => {
  const provider = objectFrom(merged.provider);
  const providerType = textFrom(
    provider.type,
    textFrom(merged.provider, defaultMistralProviderConfig.type),
  ).toLowerCase();

  if (providerType === "mistral" || providerType === "voxtral")
    return mistralProviderFrom(merged, provider);

  if (
    providerType === "openai-compatible" ||
    providerType === "openai" ||
    providerType === "groq" ||
    providerType === "local"
  ) {
    const providerDefaults =
      providerType === "groq"
        ? {
            endpoint: "https://api.groq.com/openai/v1/audio/transcriptions",
            model: "whisper-large-v3-turbo",
            apiKeyEnv: "GROQ_API_KEY",
          }
        : providerType === "local"
          ? {
              endpoint: "http://localhost:10301/v1/audio/transcriptions",
              model: "whisper-1",
              apiKeyEnv: "",
            }
          : providerType === "openai"
            ? {
                endpoint: "https://api.openai.com/v1/audio/transcriptions",
                model: "gpt-4o-mini-transcribe",
                apiKeyEnv: "OPENAI_API_KEY",
              }
            : {};
    return openAiCompatibleProviderFrom(
      { ...merged, ...providerDefaults },
      provider,
    );
  }

  if (providerType === "deepgram")
    return deepgramProviderFrom(merged, provider);
  if (
    providerType === "elevenlabs" ||
    providerType === "eleven-labs" ||
    providerType === "scribe"
  )
    return elevenLabsProviderFrom(merged, provider);
  if (providerType === "gladia" || providerType === "gradium")
    return gladiaProviderFrom(merged, provider);
  if (providerType === "assemblyai" || providerType === "assembly-ai")
    return assemblyAiProviderFrom(merged, provider);

  if (providerType === "soniox") return sonioxProviderFrom(merged, provider);

  throw new Error(`Unsupported STT provider: ${providerType}`);
};

const outputFrom = (merged: Record<string, unknown>) => {
  const output = objectFrom(merged.output);
  return {
    appendTrailingSpace: booleanFrom(
      output.appendTrailingSpace ?? merged.appendTrailingSpace,
      defaultOutputConfig.appendTrailingSpace,
    ),
    submitOnStop: booleanFrom(
      output.submitOnStop ?? merged.submitOnStop,
      defaultOutputConfig.submitOnStop,
    ),
    replacements: stringMapFrom(
      output.replacements ?? merged.replacements,
      defaultOutputConfig.replacements,
    ),
  };
};

const cleanupFrom = async (
  merged: Record<string, unknown>,
): Promise<CleanupConfig> => {
  const cleanup = objectFrom(merged.cleanup);
  return {
    enabled: booleanFrom(cleanup.enabled, defaultCleanupConfig.enabled),
    endpoint: secureEndpointFrom(
      cleanup.endpoint,
      defaultCleanupConfig.endpoint,
    ),
    model: textFrom(cleanup.model, defaultCleanupConfig.model),
    language: textFrom(cleanup.language, defaultCleanupConfig.language),
    prompt: textFrom(cleanup.prompt, defaultCleanupConfig.prompt),
    projectTerms: stringArrayFrom(
      cleanup.projectTerms,
      defaultCleanupConfig.projectTerms,
    ),
    useRepoContext: booleanFrom(
      cleanup.useRepoContext,
      defaultCleanupConfig.useRepoContext,
    ),
    maxTokens: positiveIntegerFrom(
      cleanup.maxTokens,
      defaultCleanupConfig.maxTokens,
    ),
    timeoutSeconds: positiveIntegerFrom(
      cleanup.timeoutSeconds,
      defaultCleanupConfig.timeoutSeconds,
    ),
    apiKey: await resolveApiKey(cleanup, defaultCleanupConfig.apiKeyEnv),
    apiKeyEnv: textFrom(cleanup.apiKeyEnv, defaultCleanupConfig.apiKeyEnv),
    apiKeyFile: textFrom(cleanup.apiKeyFile),
    keychainService: textFrom(cleanup.keychainService),
    keychainAccount: textFrom(cleanup.keychainAccount),
  };
};

const commandsFrom = (merged: Record<string, unknown>): VoiceCommandsConfig => {
  const commands = objectFrom(merged.commands);
  return {
    enabled: booleanFrom(commands.enabled, defaultVoiceCommandsConfig.enabled),
    send: stringArrayFrom(commands.send, defaultVoiceCommandsConfig.send),
    clear: stringArrayFrom(commands.clear, defaultVoiceCommandsConfig.clear),
    newline: stringArrayFrom(
      commands.newline,
      defaultVoiceCommandsConfig.newline,
    ),
  };
};

/**
 * Realtime config. Capture defaults follow the resolved `capture` block so the
 * microphone is configured in one place, and secrets inherit the resolved
 * AssemblyAI provider when `realtime` does not define its own. That way a
 * working batch setup (apiKeyFile, etc.) streams without duplicating the key.
 */
const realtimeFrom = async (
  merged: Record<string, unknown>,
  capture: CaptureConfig,
  provider: ProviderConfig,
): Promise<RealtimeConfig> => {
  const realtime = objectFrom(merged.realtime);
  const insertionPosition =
    realtime.insertionPosition ?? defaultRealtimeConfig.insertionPosition;
  if (insertionPosition !== "cursor" && insertionPosition !== "end")
    throw new Error("realtime.insertionPosition must be cursor or end.");
  const streamCapture = objectFrom(realtime.capture);
  const captureFallback = capture.type === "ffmpeg" ? capture : undefined;
  const inherited = provider.type === "assemblyai" ? provider : undefined;

  const secrets = {
    apiKey: realtime.apiKey ?? inherited?.apiKey,
    apiKeyEnv: realtime.apiKeyEnv ?? inherited?.apiKeyEnv,
    apiKeyFile: realtime.apiKeyFile ?? inherited?.apiKeyFile,
    keychainService: realtime.keychainService ?? inherited?.keychainService,
    keychainAccount: realtime.keychainAccount ?? inherited?.keychainAccount,
  };
  const apiKeyEnv = envNameFrom(
    secrets.apiKeyEnv,
    defaultRealtimeConfig.apiKeyEnv,
  );
  const inactivity = positiveIntegerFrom(
    realtime.inactivitySeconds,
    defaultRealtimeConfig.inactivitySeconds,
  );

  return {
    enabled: booleanFrom(realtime.enabled, defaultRealtimeConfig.enabled),
    keybind: textFrom(realtime.keybind, defaultRealtimeConfig.keybind),
    endpoint: secureWebSocketEndpointFrom(
      realtime.endpoint,
      defaultRealtimeConfig.endpoint,
    ),
    model: textFrom(realtime.model, defaultRealtimeConfig.model),
    mode: textFrom(realtime.mode, defaultRealtimeConfig.mode),
    formatTurns: booleanFrom(
      realtime.formatTurns,
      defaultRealtimeConfig.formatTurns,
    ),
    language: textFrom(realtime.language, defaultRealtimeConfig.language),
    keyterms: stringArrayFrom(
      realtime.keyterms,
      defaultRealtimeConfig.keyterms,
    ),
    inactivitySeconds:
      inactivity === 0 ? 0 : Math.min(3600, Math.max(5, inactivity)),
    commitOnTurnEnd: booleanFrom(
      realtime.commitOnTurnEnd,
      defaultRealtimeConfig.commitOnTurnEnd,
    ),
    insertionPosition,
    speakers: speakersFrom(merged.speakers),
    capture: {
      ffmpegPath: textFrom(
        streamCapture.ffmpegPath,
        captureFallback?.ffmpegPath ?? defaultRealtimeConfig.capture.ffmpegPath,
      ),
      inputFormat: textFrom(
        streamCapture.inputFormat,
        captureFallback?.inputFormat ??
          defaultRealtimeConfig.capture.inputFormat,
      ),
      input: textFrom(
        streamCapture.input,
        captureFallback?.input ?? defaultRealtimeConfig.capture.input,
      ),
      sampleRate: positiveIntegerFrom(
        streamCapture.sampleRate,
        captureFallback?.sampleRate ?? defaultRealtimeConfig.capture.sampleRate,
      ),
      chunkMs: Math.min(
        1000,
        Math.max(
          50,
          positiveIntegerFrom(
            streamCapture.chunkMs,
            defaultRealtimeConfig.capture.chunkMs,
          ),
        ),
      ),
      realtimeInput: booleanFrom(
        streamCapture.realtimeInput,
        defaultRealtimeConfig.capture.realtimeInput,
      ),
    },
    apiKey: await resolveApiKey(secrets, apiKeyEnv),
    apiKeyEnv,
    apiKeyFile: textFrom(secrets.apiKeyFile),
    keychainService: textFrom(secrets.keychainService),
    keychainAccount: textFrom(secrets.keychainAccount),
  };
};

export const loadConfig = async (
  options: Record<string, unknown> = {},
): Promise<PluginConfig> => {
  const merged = await mergedInput(options);
  // Runtime `/stt speakers` choice wins over the file (mergedInput lets the file win).
  if (options.speakers !== undefined) merged.speakers = options.speakers;
  const capture = await captureFrom(merged);
  const provider = await providerFrom(merged);
  return {
    capture,
    provider,
    output: outputFrom(merged),
    cleanup: await cleanupFrom(merged),
    commands: commandsFrom(merged),
    realtime: await realtimeFrom(merged, capture, provider),
  };
};
