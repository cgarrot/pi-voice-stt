import type { ElevenLabsProviderConfig } from "../config/types";
import { appendAudioFile, fetchJson, normalizeLanguage, textAt } from "./helpers";
import type { SttProvider } from "./types";

export const createElevenLabsProvider = (config: ElevenLabsProviderConfig): SttProvider => ({
  id: "elevenlabs",
  async transcribe(input) {
    const clean = config.transcriptStyle === "clean";
    if (clean && config.model === "scribe_v1") {
      throw new Error('ElevenLabs scribe_v1 does not support provider.transcriptStyle "clean". Choose a newer Scribe model or use "verbatim".');
    }

    const form = new FormData();
    form.append("model_id", config.model);
    await appendAudioFile(form, "file", input.audioPath);
    const language = normalizeLanguage(input.language ?? config.language);
    if (language) form.append("language_code", language);
    if (clean) form.append("no_verbatim", "true");

    const payload = await fetchJson(
      config.endpoint,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "xi-api-key": config.apiKey,
        },
        body: form,
        signal: input.signal,
        redirect: "error",
      },
      "ElevenLabs transcription",
    );

    const text = textAt(payload, "text");
    if (!text) throw new Error("ElevenLabs transcription response did not include text.");
    return { text };
  },
});
