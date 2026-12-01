import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunnableLambda } from "@langchain/core/runnables";
import { describe, expect, it, vi } from "vitest";
import { GnaniSTT, GnaniTTS } from "../src/index.js";
import { speechSettings, transcript, wav } from "./fixtures.js";

describe("Prisma", () => {
  it("sends the configured model, hints and key, and returns provider metadata", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      expect(String(url)).toBe("https://gnani.test/stt/v3");
      expect(new Headers(init?.headers).get("x-api-key-id")).toBe("fixture-key");
      const form = init?.body as FormData;
      expect(form.get("model")).toBe("prisma-v3.0");
      expect(form.get("language_code")).toBe("hi-IN,en-IN");
      expect(form.get("keyterms")).toBe('["Gnani"]');
      const file = form.get("audio_file") as File;
      expect(file.name).toBe("audio.wav");
      expect(Buffer.from(await file.arrayBuffer())).toEqual(wav());
      return Response.json(transcript);
    });
    const stt = new GnaniSTT({
      ...speechSettings, fetch, model: "prisma-v3.0", options: { language_code: "hi-IN,en-IN", keyterms: ["Gnani"] },
    });
    expect(await stt.transcribe(new Blob([wav()], { type: "audio/wav" }))).toEqual({
      text: "order ready", model: "prisma-v3.0", requestId: "request-1", detectedLanguageCode: "en-IN",
      processingTime: 0.4, endToEndLatency: 0.6, truncated: false,
    });
    expect(JSON.stringify(stt)).not.toContain("fixture-key");
  });

  it("accepts a path, Buffer, ArrayBuffer and a File with a filename", async () => {
    const folder = await mkdtemp(join(tmpdir(), "gnani-js-"));
    try {
      const path = join(folder, "question.wav");
      const audio = wav();
      await writeFile(path, audio);
      const stt = new GnaniSTT(speechSettings);
      expect(await stt.batch([path, audio, new Uint8Array(audio).buffer, new File([audio], "q.wav")],
        { maxConcurrency: 1 })).toEqual(Array(4).fill("order ready"));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("validates recordings and model-specific options before the request", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const stt = new GnaniSTT({ ...speechSettings, fetch, model: "prisma-v2.5", options: { keyterms: ["Gnani"] } });
    await expect(stt.invoke(new Uint8Array())).rejects.toThrow(/empty/);
    await expect(stt.invoke(Uint8Array.of(1, 2, 3))).rejects.toThrow(/format/);
    await expect(stt.invoke(wav())).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives callers the upstream error and HTTP status", async () => {
    const stt = new GnaniSTT({ ...speechSettings, fetch: async () =>
      Response.json({ error: { message: "Check your API key" } }, { status: 403 }) });
    await expect(stt.invoke(wav())).rejects.toMatchObject({ statusCode: 403, message: "Check your API key" });
  });

  it("propagates Runnable timeouts to the transport", async () => {
    let observed: AbortSignal | null | undefined;
    const stt = new GnaniSTT({ ...speechSettings, fetch: async (_, init) => {
      observed = init?.signal;
      return new Promise<Response>((_, reject) => {
        observed?.addEventListener("abort", () => reject(observed?.reason), { once: true });
      });
    } });
    await expect(stt.invoke(wav(), { timeout: 50 })).rejects.toThrow();
    expect(observed?.aborted).toBe(true);
  });
});

describe("Timbre", () => {
  it("runs STT → text transform → TTS and emits LangChain callbacks", async () => {
    const start = vi.fn();
    const tts = new GnaniTTS({ ...speechSettings, model: "timbre-v3.0", fetch: async (_, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: "timbre-v3.0", text: "Reply: order ready", voice: "Shivani", audio_config: { container: "wav" },
      });
      const bytes = wav();
      bytes.writeUInt32LE(0xffffffff, 4);
      bytes.writeUInt32LE(0xffffffff, 40);
      return new Response(bytes, { headers: { "content-type": "audio/wav" } });
    } });
    const flow = new GnaniSTT(speechSettings).pipe(RunnableLambda.from(text => `Reply: ${text}`)).pipe(tts);
    expect(Buffer.from(await flow.invoke(wav(), { callbacks: [{ handleChainStart: start }] }))).toEqual(wav());
    expect(start.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(tts)).not.toContain("fixture-key");
  });

  it("checks speed, empty input and invalid or empty responses", async () => {
    expect(() => new GnaniTTS({ model: "timbre-v3.0", speed: 1.1 })).toThrow(/speed/);
    const tts = new GnaniTTS({ ...speechSettings, fetch: async () => new Response(new Uint8Array()) });
    await expect(tts.invoke("  ")).rejects.toThrow(/non-empty/);
    await expect(tts.invoke("Hello")).rejects.toThrow();
  });

  function events(data: string) {
    return new Response(new ReadableStream({ start(c) {
      const bytes = new TextEncoder().encode(data);
      c.enqueue(bytes.subarray(0, 13)); c.enqueue(bytes.subarray(13)); c.close();
    } }), { headers: { "content-type": "text/event-stream" } });
  }
  const complete = 'event: chunk\ndata: {"audio":"AQI="}\n\nevent: complete\ndata: {"audio":"AwQ="}\n\n';

  it("streams raw samples in order and keeps the final SSE payload", async () => {
    const tts = new GnaniTTS({ ...speechSettings, fetch: async (url, init) => {
      expect(String(url)).toMatch(/\/tts\/sse$/);
      expect(JSON.parse(String(init?.body)).audio_config.container).toBe("raw");
      return events(complete);
    } });
    const chunks = [];
    for await (const chunk of await tts.stream("Hello.")) chunks.push(chunk);
    expect([...Buffer.concat(chunks)]).toEqual([1, 2, 3, 4]);
  });

  it("speaks complete phrases before asking the upstream generator for more tokens", async () => {
    const requested: string[] = [];
    const tts = new GnaniTTS({ ...speechSettings, fetch: async (_, init) => {
      requested.push(JSON.parse(String(init?.body)).text);
      return events(complete);
    } });
    async function* tokens() {
      yield "नम"; yield "स्ते।";
      expect(requested).toEqual(["नमस्ते।"]);
      yield "All "; yield "done";
    }
    const chunks = [];
    for await (const chunk of tts.transform(tokens())) chunks.push(chunk);
    expect(requested).toEqual(["नमस्ते।", "All done"]);
    expect(Buffer.concat(chunks).length).toBe(8);
  });

  it.each([
    ['event: chunk\ndata: {"audio":"AQI="}\n\n', /completion event/],
    ['event: error\ndata: {"message":"synthesis failed"}\n\n', /synthesis failed/],
  ] as const)("rejects incomplete or failed streams", async (data, error) => {
    const tts = new GnaniTTS({ ...speechSettings, fetch: async () => events(data) });
    const consume = async () => { for await (const _ of await tts.stream("Hello")) { /* drain */ } };
    await expect(consume()).rejects.toThrow(error);
  });
});
