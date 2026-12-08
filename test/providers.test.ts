import test from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { defaultAssemblyAiProviderConfig, defaultDeepgramProviderConfig, defaultElevenLabsProviderConfig, defaultGladiaProviderConfig, defaultMistralProviderConfig, defaultOpenAiCompatibleProviderConfig } from "../src/config/defaults";
import { createProvider } from "../src/providers/factory";
import { buildSpeechModels } from "../src/providers/assemblyai";
import { audioFixture } from "./helpers";

const configs = [defaultMistralProviderConfig, defaultOpenAiCompatibleProviderConfig, defaultElevenLabsProviderConfig,
  defaultGladiaProviderConfig, defaultDeepgramProviderConfig, defaultAssemblyAiProviderConfig];

for (const config of configs) {
  for (const [filename, mimeType] of [["recording.wav", "audio/wav"], ["My meeting.mp3", "audio/mpeg"], ["My meeting.m4a", "audio/mp4"]] as const) {
    test(`${config.type} uploads ${filename} unchanged with correct metadata`, async (t) => {
      const { path } = await audioFixture(t, filename);
      const controller = new AbortController();
      let uploads = 0;
      t.mock.method(globalThis, "fetch", async (url: string | URL, init: RequestInit) => {
        assert.equal(init.signal, controller.signal);
        if (init.body instanceof FormData) {
          if (config.type === "elevenlabs") assert.equal(init.body.has("no_verbatim"), false);
          const file = init.body.get(config.type === "gladia" ? "audio" : "file") as File;
          assert.equal(file.name, basename(path));
          assert.equal(file.type, mimeType);
          assert.equal(await file.text(), "fake audio");
          uploads++;
        } else if (init.body instanceof Blob) {
          assert.equal(init.body.type, mimeType);
          assert.equal(await init.body.text(), "fake audio");
          const contentType = new Headers(init.headers).get("Content-Type");
          assert.equal(contentType, config.type === "assemblyai" ? "application/octet-stream" : mimeType);
          uploads++;
        }
        if (String(url).endsWith("/upload")) return Response.json({ audio_url: "https://audio.example/test", upload_url: "https://audio.example/test" });
        if (config.type === "gladia") {
          return Response.json(init.method === "POST" ? { id: "test" } : { status: "done", result: { transcription: { full_transcript: "Meeting" } } });
        }
        if (config.type === "assemblyai") {
          if (init.method === "POST") {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            assert.deepEqual(body.speech_models, buildSpeechModels(config.model));
            assert.equal(body.speech_model, undefined);
            return Response.json({ id: "test" });
          }
          return Response.json({ status: "completed", text: "Meeting" });
        }
        if (config.type === "deepgram") return Response.json({ results: { channels: [{ alternatives: [{ transcript: "Meeting" }] }] } });
        return Response.json({ text: "Meeting" });
      });
      const result = await createProvider({ ...config, apiKey: "test-key" }).transcribe({ audioPath: path, signal: controller.signal });
      assert.deepEqual(result, { text: "Meeting" });
      assert.equal(uploads, 1);
    });
  }
}

test("ElevenLabs requests a clean transcript when the clean style is selected", async (t) => {
  const { path } = await audioFixture(t, "recording.wav");
  const provider = createProvider({
    ...defaultElevenLabsProviderConfig,
    apiKey: "test-key",
    model: "scribe_v3",
    transcriptStyle: "clean",
  });

  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: string | URL, init: RequestInit) => {
    assert.ok(init.body instanceof FormData);
    assert.equal(init.body.get("no_verbatim"), "true");
    return Response.json({ text: "Meeting" });
  });

  await provider.transcribe({ audioPath: path, signal: new AbortController().signal });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("ElevenLabs rejects the clean style on scribe_v1 before uploading audio", async (t) => {
  const { path } = await audioFixture(t, "recording.wav");
  const provider = createProvider({
    ...defaultElevenLabsProviderConfig,
    apiKey: "test-key",
    model: "scribe_v1",
    transcriptStyle: "clean",
  });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ text: "Meeting" }));

  await assert.rejects(
    provider.transcribe({ audioPath: path, signal: new AbortController().signal }),
    /scribe_v1 does not support provider\.transcriptStyle "clean"/,
  );
  assert.equal(fetchMock.mock.callCount(), 0);
});
