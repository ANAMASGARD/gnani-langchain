![Gnani AI × LangChain](https://raw.githubusercontent.com/ANAMASGARD/gnani-langchain/main/assets/gnani-langchain-banner.png)

# Gnani Speech for LangChain.js

`gnani-langchain` provides JavaScript and TypeScript Runnables for Gnani Prisma speech-to-text and Timbre text-to-speech. Transcribe a recording in English or one of nine Indian languages, or connect both Runnables to a LangChain agent that listens and speaks.

[npm](https://www.npmjs.com/package/gnani-langchain) · [Gnani Speech API reference](https://docs.gnani.ai/api/introduction/introduction) · [Examples](https://github.com/ANAMASGARD/gnani-langchain/tree/main/examples) · [Python integration](https://github.com/ANAMASGARD/langchain-gnani#readme)

## Installation

Requires Node.js 22.12 or later. The package includes TypeScript declarations and supports ESM and CommonJS. Create a speech API key in the Gnani console and set it in your server environment. [Gnani console](https://app.gnani.ai/voice)

```sh
npm install gnani-langchain
export GNANI_API_KEY="your-gnani-api-key"
```

## Quickstart

Save this as `quickstart.mjs` and run `node quickstart.mjs`. Timbre creates a playable `question.wav`, then Prisma transcribes it and prints the question. The example only needs your Gnani key.

```js
import { writeFile } from "node:fs/promises";
import { GnaniSTT, GnaniTTS } from "gnani-langchain";

const tts = new GnaniTTS({ model: "timbre-v3.0", voice: "Shivani", language: "en-IN" });
const stt = new GnaniSTT({ model: "prisma-v3.0" });

await writeFile("question.wav", await tts.invoke("What is the status of order forty two?"));
const question = await stt.invoke("question.wav");
console.log(question);
```

To transcribe an existing recording, pass its path to `stt.invoke()`. For audio in memory, pass a `File`, `Blob`, `Buffer`, `Uint8Array` or `ArrayBuffer`. Use `stt.transcribe()` when you also need the request ID, detected language or processing time.

## Speech interfaces

| Task | JavaScript API | Result |
| --- | --- | --- |
| Transcribe a recording up to 30 seconds | `stt.invoke(audio)` | Transcript string |
| Transcribe live audio over WebSocket | `stt.streamTranscripts(pcm)` | Completed utterances as strings |
| Transcribe long recordings or several files | `GnaniBatchSTT` with `.invoke({ files })` or `.invoke({ urls })` | Job ID, status and per-file results |
| Synthesize a complete recording | `tts.invoke(text)` | `Uint8Array`, WAV by default |
| Stream synthesis over server-sent events | `await tts.stream(text)` | Readable stream of audio chunks |
| Stream synthesis over WebSocket | `tts.realtime(text)` | Async iterator of audio chunks for one phrase |

Both Prisma and Timbre support v2.5 and v3.0. Prisma defaults to v2.5 with `en-IN`. Selecting v3.0 enables automatic language detection by default. Use its `options` object for mixed-language output, language selection or hints such as names and topics. Timbre defaults to v2.5 with the Pranav voice. On v3.0 the default voice is Shivani. [Prisma model guide](https://docs.gnani.ai/api/STT/models/overview) · [Timbre voice catalog](https://docs.gnani.ai/api/TTS/available-voices)

## Use speech with a LangChain agent

Append this to the quickstart to save an agent’s answer as `reply.wav`. Install `langchain` and your chat provider’s integration, set `VOICE_CHAT_MODEL` to its `provider:model` identifier, and configure the provider’s credentials. For example, the OpenAI integration uses `@langchain/openai` and `OPENAI_API_KEY`.

```js
import { createAgent } from "langchain";

const agent = createAgent({
  model: process.env.VOICE_CHAT_MODEL,
  systemPrompt: "Answer briefly in the caller's language.",
});
const { messages } = await agent.invoke({
  messages: [{ role: "user", content: question }],
});
await writeFile("reply.wav", await tts.invoke(messages.at(-1).text));
```

The file-to-file example adds an order lookup tool. To let an agent choose when to transcribe or synthesize, build its tools with `createGnaniTranscribeTool()` and `createGnaniTextToSpeechTool()`. Supply callbacks that retrieve and store your application’s recordings. [Order lookup agent](https://github.com/ANAMASGARD/gnani-langchain/blob/main/examples/voice-agent.mjs) · [Speech tools](https://github.com/ANAMASGARD/gnani-langchain/blob/main/src/tools.ts)

## Realtime audio

Pipe a live stream of mono, signed 16-bit little-endian PCM at 16 kHz into this script. Prisma yields each completed utterance and commits the last one when input closes.

```js
import { Readable } from "node:stream";
import { GnaniSTT } from "gnani-langchain";

const stt = new GnaniSTT({ model: "prisma-v3.0" });
const microphone = Readable.toWeb(process.stdin);
for await (const text of stt.streamTranscripts(microphone, { sampleRate: 16000 })) {
  console.log(text);
}
```

For explicit turn control, `await stt.realtime()` opens a session with `sendAudio()`, `commit()` and an event stream. On the output side, streaming with the default WAV configuration delivers raw PCM samples for playback. To start speaking while a chat model is still generating text, compose `chatModel.pipe(new StringOutputParser()).pipe(tts)` and stream the chain. [Prisma realtime guide](https://docs.gnani.ai/api/STT/stt-websocket) · [Timbre streaming guide](https://docs.gnani.ai/api/TTS/tts-sse)

## Batch transcription

LangChain’s `stt.batch()` sends a separate REST request for each short recording. Use `GnaniBatchSTT` to submit longer recordings as one background job. The example enables speaker diarization and reads `RECORDING_URL` from the environment. Set it to a public or time-limited HTTPS download URL for your audio.

```js
import { GnaniBatchSTT } from "gnani-langchain";

const url = process.env.RECORDING_URL;
if (!url) throw new Error("Set RECORDING_URL to the audio download URL.");

const batch = new GnaniBatchSTT({
  model: "prisma-v3.0",
  options: { with_diarization: true },
});
const result = await batch.invoke({ urls: [url] });
for (const file of result.files) {
  console.log(file.name, file.transcript?.full_transcript ?? file.error ?? file.status);
}
```

For resumable jobs, call `batch.createJob({ urls })`, save its `job_id`, and start it with `batch.jobs.start(job_id)`. Call `batch.collect(job_id)` from any process to wait and retrieve all results.

For files larger than 10 MiB, use an HTTPS download URL. If the recording is on disk and Gnani’s presigned upload endpoint returns HTTP 404, `batch.createLocalJob(path)` can split a PCM WAV for upload. [Batch guide and limits](https://docs.gnani.ai/api/STTBatch/Introduction) · [Upload issue and test results](https://github.com/Gnani-AI-Mintlify/gnani-vachana/issues/8#issuecomment-7319538127)

## Run the browser example locally

The browser example streams microphone audio and lets the caller interrupt a spoken reply. To run it on your machine, clone this repository and create `.env` from `.env.example`. The commands below use the OpenAI integration. Set `GNANI_API_KEY`, `OPENAI_API_KEY` and `VOICE_CHAT_MODEL` (for example, `openai:gpt-4.1-mini`) in that file. [Browser example source](https://github.com/ANAMASGARD/gnani-langchain/tree/main/examples/browser)

```sh
npm ci
npm install --no-save @langchain/openai
npm run build
node --env-file=.env examples/browser/server.mjs
```

The server prints the address you can open in a browser on the same machine.

## Development

Use Node.js 24 for type checking, unit tests, builds and package validation.

```sh
npm ci
npm run check
```

After building, run `npm run test:live` to exercise both model versions over REST, streaming and batch with your Gnani account. [Live test suite](https://github.com/ANAMASGARD/gnani-langchain/blob/main/tests/live.mjs)

## License

This community-maintained integration is available under the [MIT License](https://github.com/ANAMASGARD/gnani-langchain/blob/main/LICENSE).
