import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSilenceWatcher } from "../src/audio/silence-watcher";

const wavFromSamples = (samples: number[], sampleRate = 16000): Buffer => {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);

  return Buffer.concat([header, data]);
};

const loudSamples = (count: number, amplitude = 10000) =>
  Array.from({ length: count }, (_, i) => (i % 2 === 0 ? amplitude : -amplitude));

const silentSamples = (count: number) => new Array(count).fill(0);

test("silence watcher resolves true when trailing window is silent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "silence-watcher-"));
  try {
    const path = join(dir, "rec.wav");
    // 1s loud + 3s silent at 16kHz mono
    const wav = wavFromSamples([...loudSamples(16000), ...silentSamples(48000)]);
    await writeFile(path, wav);

    const watcher = createSilenceWatcher({
      outputPath: path,
      sampleRate: 16000,
      channels: 1,
      seconds: 2,
      threshold: 0.01,
      startGraceSeconds: 0,
      pollMs: 20,
    });
    const detected = await watcher.waitForSilence();
    watcher.stop();
    assert.equal(detected, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("silence watcher does not fire while audio is loud", async () => {
  const dir = await mkdtemp(join(tmpdir(), "silence-watcher-"));
  try {
    const path = join(dir, "rec.wav");
    await writeFile(path, wavFromSamples(loudSamples(32000)));

    const watcher = createSilenceWatcher({
      outputPath: path,
      sampleRate: 16000,
      channels: 1,
      seconds: 1,
      threshold: 0.01,
      startGraceSeconds: 0,
      pollMs: 20,
    });
    const detected = await Promise.race([
      watcher.waitForSilence(),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    watcher.stop();
    assert.equal(detected, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("silence watcher respects the start grace period", async () => {
  const dir = await mkdtemp(join(tmpdir(), "silence-watcher-"));
  try {
    const path = join(dir, "rec.wav");
    await writeFile(path, wavFromSamples(silentSamples(32000)));

    const watcher = createSilenceWatcher({
      outputPath: path,
      sampleRate: 16000,
      channels: 1,
      seconds: 1,
      threshold: 0.01,
      startGraceSeconds: 10, // way beyond the test window
      pollMs: 20,
    });
    const detected = await Promise.race([
      watcher.waitForSilence(),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    watcher.stop();
    assert.equal(detected, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("silence watcher stop() resolves waitForSilence as false", async () => {
  const dir = await mkdtemp(join(tmpdir(), "silence-watcher-"));
  try {
    const path = join(dir, "rec.wav");
    await writeFile(path, wavFromSamples(loudSamples(32000)));

    const watcher = createSilenceWatcher({
      outputPath: path,
      sampleRate: 16000,
      channels: 1,
      seconds: 1,
      threshold: 0.01,
      startGraceSeconds: 0,
      pollMs: 20,
    });
    const promise = watcher.waitForSilence();
    watcher.stop();
    assert.equal(await promise, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
