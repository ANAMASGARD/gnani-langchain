![Gnani AI × LangChain](https://raw.githubusercontent.com/ANAMASGARD/gnani-langchain/main/assets/gnani-langchain-banner.png)

# Gnani AI for LangChain.js

Use Gnani Prisma to transcribe a caller and Gnani Timbre to speak a LangChain agent’s reply. This community-maintained package supports JavaScript and TypeScript on Node.js 22.12 or later, with ESM and CommonJS entry points.

## Install

```sh
npm i gnani-langchain
```

Set `GNANI_API_KEY` on your server. The package installs a compatible LangChain Core 1.x runtime. [Gnani API keys](https://app.gnani.ai/voice)

## Your first spoken reply

Save this as `reply.mjs` alongside a short `question.wav` recording and run `node --env-file=.env reply.mjs`.

```js
import { writeFile } from "node:fs/promises";
import { GnaniSTT, GnaniTTS } from "gnani-langchain";

const stt = new GnaniSTT({ model: "prisma-v3.0", options: { language_code: "indic-auto" } });
const tts = new GnaniTTS({ model: "timbre-v3.0", voice: "Shivani" });
const text = await stt.invoke("question.wav");
console.log(text);
await writeFile("reply.wav", await tts.invoke(text));
```

`GnaniSTT` accepts a local path, a `File`, a `Blob`, a `Buffer`, a `Uint8Array` or an `ArrayBuffer`. Use `stt.transcribe(audio)` for the text, request ID, detected language, timings and truncation flag. `GnaniTTS.invoke(text)` returns complete audio bytes. Both are LangChain Runnables supporting `.pipe()`, `.batch()`, callbacks and `AbortSignal`. Use `{ maxConcurrency: 1 }` with Runnable batches on a single-slot account.

| Speech API | v2.5 | v3.0 | JavaScript entry point |
| --- | --- | --- | --- |
| Prisma REST | Known language, word boosting | Language detection, mixed speech, context hints | `stt.invoke(audio)` for recordings up to 30 seconds |
| Prisma realtime | Language selection and session updates | Automatic language detection and context | `stt.streamTranscripts(pcm)` or `stt.realtime()` |
| Prisma batch | Long recordings and diarization | Long recordings, language detection and diarization | `new GnaniBatchSTT().invoke({ files })` or `{ urls }` |
| Timbre REST | Model-specific voices and speeds | Multilingual voices and inline audio tags | `tts.invoke(text)` |
| Timbre SSE | Incremental audio | Incremental audio | `await tts.stream(text)` |
| Timbre WebSocket | Live audio chunks | Live audio chunks | `tts.realtime(text)` |

Prisma defaults to v2.5 and English. With v3.0 it defaults to automatic language detection. Timbre defaults to v2.5 with Pranav, or Shivani when you select v3.0. Set `language`, `voice`, `speed`, `outputFormat` or `audioConfig` on the synthesizer. Use `options` for Prisma API fields such as `language_code`, `format`, `keyterms` and `topic`. [Prisma models](https://docs.gnani.ai/api/STT/models/overview) · [Timbre voices](https://docs.gnani.ai/api/TTS/available-voices)

## Stream a live conversation

Prisma accepts mono signed 16-bit little-endian PCM. Pipe a 16 kHz microphone into the following script. The iterator commits the last utterance when the input closes. For explicit turn control, `await stt.realtime({ sampleRate: 16000 })` exposes `sendAudio`, `commit`, `updateSettings`, `events` and `close`. [Prisma realtime guide](https://docs.gnani.ai/api/STT/stt-websocket)

```js
import { Readable } from "node:stream";
import { GnaniSTT } from "gnani-langchain";

const stt = new GnaniSTT({ model: "prisma-v3.0" });
for await (const text of stt.streamTranscripts(Readable.toWeb(process.stdin), { sampleRate: 16000 })) {
  console.log(text);
}
```

For playback, both Timbre streaming methods return raw PCM when the configured output format is WAV or PCM. Other supported formats include MP3, Ogg Opus, A-law and μ-law. When a chat model supplies text tokens, `model.pipe(new StringOutputParser()).pipe(tts)` starts speaking at phrase boundaries. Use `invoke` to write a complete WAV file. [Timbre SSE](https://docs.gnani.ai/api/TTS/tts-sse) · [Timbre WebSocket](https://docs.gnani.ai/api/TTS/tts-websocket)

```js
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { GnaniTTS } from "gnani-langchain";

const tts = new GnaniTTS({ model: "timbre-v3.0", audioConfig: { sample_rate: 16000 } });
await pipeline(await tts.stream("Your order is ready."), createWriteStream("reply.s16le"));
await pipeline(tts.realtime("नमस्ते।"), createWriteStream("greeting.s16le"));
```

## Transcribe long recordings

Pass an HTTPS download URL or an array of named `File` objects. Results include each file’s status, transcript, segments and any provider-reported error. For a large recording already in storage, give Gnani a public or time-limited HTTPS GET URL. [Batch API and limits](https://docs.gnani.ai/api/STTBatch/Introduction)

```js
import { GnaniBatchSTT } from "gnani-langchain";

const batch = new GnaniBatchSTT({ model: "prisma-v3.0", options: { with_diarization: true } });
const result = await batch.invoke({ urls: [process.env.RECORDING_URL] }, { timeout: 600_000 });
for (const file of result.files) console.log(file.name, file.transcript?.full_transcript ?? file.error);
```

For resumable jobs, call `batch.createJob({ files })` or `batch.createLocalJob(path)`, persist the returned `job_id`, then call `batch.jobs.start(job_id)`. A new client can call `batch.collect(job_id)` to wait and fetch all result pages. `batch.jobs` also exposes status, list and cancellation operations.

Gnani’s separate presigned **upload** route has returned HTTP 404 before issuing an upload URL. HTTPS **download** URLs work for large recordings. For local files above 10 MiB, the Node helper can split PCM WAVs when the upload route returns that 404. Other large local formats may require FFmpeg on your PATH. [Upload API](https://docs.gnani.ai/api/STTBatch/Create_Job) · [Gnani issue #8](https://github.com/Gnani-AI-Mintlify/gnani-vachana/issues/8)

## Use speech tools in an agent

Supply your own audio storage so the agent works with recording IDs. The transcription tool returns text to the model and metadata in the tool message artifact. The synthesis tool returns the saved recording’s ID. Install `langchain` and the package for your chosen chat model when using `createAgent`. [LangChain agent tools](https://docs.langchain.com/oss/javascript/langchain/tools)

```js
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createAgent } from "langchain";
import { createGnaniTranscribeTool, createGnaniTextToSpeechTool } from "gnani-langchain";

const clips = new Map([["question", await readFile("question.wav")]]);
const hear = createGnaniTranscribeTool({ resolveAudio(id) {
  if (!clips.has(id)) throw new Error("Unknown recording");
  return clips.get(id);
} });
const speak = createGnaniTextToSpeechTool({ storeAudio(bytes) {
  const id = randomUUID();
  clips.set(id, bytes);
  return id;
} });
const agent = createAgent({ model: process.env.VOICE_CHAT_MODEL, tools: [hear, speak] });
await agent.invoke({ messages: [{ role: "user", content: "Transcribe recording question and speak your answer." }] });
```

The repository includes a file-to-file voice agent and an interruptible browser microphone demo. From a checkout, run `npm ci && npm run build`, then configure `GNANI_API_KEY`, `VOICE_CHAT_MODEL` and your chat provider’s key in `.env`. For example, `VOICE_CHAT_MODEL=openai:gpt-4.1-mini` uses `@langchain/openai` and `OPENAI_API_KEY`. Install your chat provider package first.

```sh
node --env-file=.env examples/voice-agent.mjs question.wav reply.wav
node --env-file=.env examples/browser/server.mjs
```

Open the [local browser demo](http://127.0.0.1:8000), start a conversation and ask about order 42. Speaking again interrupts playback.

## Local verification

Use Node.js 24 and run `npm ci` and `npm run check` for type checking, offline tests, both module builds and package validation. Run `npm run test:live` after building to exercise the billable Gnani REST, SSE, WebSocket and batch APIs with both model versions. The live suite checks recognized words, audible samples and the final segment of a three-minute batch recording.

`GNANI_CHROME=/path/to/chrome npm run test:browser` exercises the microphone worklet, live Gnani recognition and synthesis, playback and interruption. The agent tests use a scripted chat model so speech verification requires only a Gnani key.

## License

MIT
