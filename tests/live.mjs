import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createAgent, FakeToolCallingModel } from "langchain";
import {
  GnaniSTT, GnaniTTS, GnaniBatchSTT, createGnaniTranscribeTool, createGnaniTextToSpeechTool,
} from "gnani-langchain";

if (!process.env.GNANI_API_KEY) throw new Error("Set GNANI_API_KEY to run the live speech tests.");

const fixtures = [
  { version: "v2.5", language: "en-IN", phrase: "What is the status of my order?", expected: /order/i },
  { version: "v3.0", language: "hi-IN", phrase: "नमस्ते, आज मौसम कैसा है?", expected: /मौसम/ },
];
const largeURL = "https://raw.githubusercontent.com/Azure-Samples/cognitive-services-speech-sdk/528cbfad1c14d5a546e5e9bc5a34e6a84478db7e/scenarios/call-center/sampledata/Call1_separated_16k_health_insurance.wav";

// A single-slot account can briefly reject a new request after its last stream closes.
async function admitted(call) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (attempt === 4 || !(error.statusCode === 429 || /server response: 429/i.test(error.message))) throw error;
      await delay(5000 * attempt);
    }
  }
}

function validatePCM(data) {
  assert(data.length > 3200 && data.length % 2 === 0, "expected 16-bit audio samples");
  assert.notEqual(data.toString("ascii", 0, 4), "RIFF");
  let sum = 0;
  for (let i = 0; i < data.length; i += 2) sum += data.readInt16LE(i) ** 2;
  assert(Math.sqrt(sum / (data.length / 2)) > 10, "expected audible samples");
}

function wavSamples(bytes) {
  const wav = Buffer.from(bytes);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  let rate;
  for (let i = 12; i + 8 <= wav.length;) {
    const tag = wav.toString("ascii", i, i + 4);
    const size = wav.readUInt32LE(i + 4);
    assert(i + 8 + size <= wav.length, "incomplete WAV chunk");
    if (tag === "fmt ") {
      rate = wav.readUInt32LE(i + 12);
      assert.equal(wav.readUInt16LE(i + 10), 1);
      assert.equal(wav.readUInt16LE(i + 22), 16);
    }
    if (tag === "data") {
      assert.equal(rate, 16000);
      const samples = wav.subarray(i + 8, i + 8 + size);
      validatePCM(samples);
      return samples;
    }
    i += 8 + size + (size % 2);
  }
  assert.fail("missing WAV data");
}

async function joinAudio(stream) {
  const chunks = [];
  for await (const chunk of await stream) chunks.push(chunk);
  const audio = Buffer.concat(chunks);
  validatePCM(audio);
  return audio;
}

function asWav(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(pcm.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

for (const { version, language, phrase, expected } of fixtures) {
  test(`live Prisma and Timbre ${version} (${language})`, async t => {
    const tts = new GnaniTTS({ model: `timbre-${version}`, language, audioConfig: { sample_rate: 16000 } });
    const stt = new GnaniSTT({ model: `prisma-${version}`, options: { language_code: version === "v3.0" ? "indic-auto" : language } });
    const config = { signal: AbortSignal.timeout(180_000) };
    const wav = await admitted(() => tts.invoke(phrase, config));
    wavSamples(wav);

    await t.test("REST synthesis and transcription round trip", async () => {
      const transcript = await admitted(() => stt.transcribe(wav, config));
      assert.match(transcript.text, expected);
      assert.ok(transcript.requestId);
    });
    await t.test("Timbre WebSocket → Prisma REST", async t => {
      const pcm = await admitted(() => joinAudio(tts.realtime(phrase, config)));
      const text = await admitted(() => stt.invoke(asWav(pcm), config));
      assert.match(text, expected);
      t.diagnostic(`${pcm.length} PCM bytes, heard "${text}"`);
    });
    await t.test("Timbre SSE → Prisma realtime WebSocket including the final utterance", async t => {
      const pcm = await admitted(() => joinAudio(tts.stream(phrase, config)));
      await admitted(async () => {
        const audio = new ReadableStream({ start(controller) {
          controller.enqueue(pcm);
          controller.enqueue(new Uint8Array(32000));
          controller.close();
        } });
        const utterances = [];
        for await (const text of stt.streamTranscripts(audio, config)) utterances.push(text);
        const text = utterances.join(" ");
        assert.match(text, expected);
        t.diagnostic(`${pcm.length} PCM bytes, heard "${text}"`);
      });
    });
    await t.test("batch file upload, resume and transcript", async () => {
      const batch = new GnaniBatchSTT({ model: `prisma-${version}`, options: { language_code: language } });
      const created = await batch.createJob({ files: [new File([wav], "question.wav", { type: "audio/wav" })] }, config);
      const resumed = new GnaniBatchSTT();
      await resumed.jobs.start(created.job_id, { abortSignal: config.signal });
      const result = await resumed.collect(created.job_id, config);
      assert.equal(result.status, "COMPLETED");
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].transcript.full_transcript, expected);
    });
    if (version === "v2.5") await t.test("LangChain agent runs both live tools", async () => {
      let saved;
      const transcribe = createGnaniTranscribeTool({ stt, resolveAudio(id) { assert.equal(id, "input"); return wav; } });
      const speak = createGnaniTextToSpeechTool({ tts, storeAudio(audio) { saved = audio; return "reply"; } });
      const model = new FakeToolCallingModel({ toolCalls: [
        [{ name: transcribe.name, args: { audioId: "input" }, id: "hear" }],
        [{ name: speak.name, args: { text: "Your order has shipped." }, id: "say" }], [],
      ] });
      const agent = createAgent({ model, tools: [transcribe, speak] });
      const { messages } = await agent.invoke({ messages: [{ role: "user", content: "Listen and reply." }] }, config);
      const results = messages.filter(message => message.type === "tool");
      assert.equal(results.length, 2);
      assert.match(results[0].content, expected);
      assert.equal(results[1].artifact.audioId, "reply");
      wavSamples(saved);
    });
  });
}

for (const { version } of fixtures) {
  test(`Prisma ${version} batch transcribes the same 11.30 MiB HTTPS recording through its final segment`, async t => {
    const result = await new GnaniBatchSTT({ model: `prisma-${version}`, options: { language_code: "en-IN" } })
      .invoke({ urls: [largeURL] }, { timeout: 600_000 });
    assert.equal(result.status, "COMPLETED");
    assert.equal(result.files.length, 1);
    const transcript = result.files[0].transcript;
    assert.match(transcript.full_transcript, /insurance/i);
    const words = transcript.full_transcript.trim().split(/\s+/u).length;
    const last = Math.max(...transcript.segments.map(segment => segment.end_time ?? 0));
    assert(words > 200 && last > 180);
    t.diagnostic(`${result.status}, ${words} words, ${transcript.segments.length} segments, last ends at ${last}s`);
  });
  test(`Prisma ${version} batch presigned upload for the large WAV`, async t => {
    const model = `prisma-${version}`;
    const batch = new GnaniBatchSTT({ model });
    const signal = AbortSignal.timeout(600_000);
    const filename = new URL(largeURL).pathname.split("/").at(-1);
    let job;
    try {
      job = await batch.jobs.createUpload({ config: { model, language_code: "en-IN" }, filenames: [filename], abortSignal: signal });
    } catch (error) {
      if (error.statusCode === 404 && error.message === "Not Found" &&
          JSON.parse(error.responseBody || "{}").detail === "Not Found") {
        t.skip('Gnani POST /stt/v3/batch/v2/jobs returned HTTP 404 {"detail":"Not Found"} before issuing an upload URL');
        return;
      }
      throw error;
    }
    const download = await fetch(largeURL, { signal });
    assert(download.ok);
    const body = await download.blob();
    assert.equal(body.size, 11_845_104);
    await batch.jobs.upload(job.uploads[0], body, { abortSignal: signal });
    await batch.jobs.start(job.job_id, { abortSignal: signal });
    const result = await batch.collect(job.job_id, { signal });
    assert.equal(result.status, "COMPLETED");
    assert.match(result.files[0].transcript.full_transcript, /insurance/i);
  });
}
