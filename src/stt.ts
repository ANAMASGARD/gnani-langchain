import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { Runnable, type RunnableConfig } from "@langchain/core/runnables";
import {
  createGnani, type GnaniProviderSettings, type GnaniRealtimeTranscriptionOptions,
  type GnaniTranscriptionModelId, type GnaniTranscriptionOptions,
} from "gnani-ai";
import { z } from "zod";

export type GnaniAudioInput = string | Blob | Uint8Array | ArrayBuffer;

export interface GnaniSTTOptions extends GnaniProviderSettings {
  model?: GnaniTranscriptionModelId;
  /** Model-specific fields in Gnani's API vocabulary, e.g. language_code and keyterms. */
  options?: GnaniTranscriptionOptions;
}

const mediaByExtension: Record<string, string> = {
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
  ".flac": "audio/flac", ".m4a": "audio/mp4", ".aac": "audio/aac",
};

async function readAudio(input: GnaniAudioInput, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let bytes: Uint8Array;
  let mediaType: string | undefined;
  if (typeof input === "string") {
    bytes = await readFile(input, { signal });
    mediaType = mediaByExtension[extname(input).toLowerCase()];
  } else if (input instanceof Blob) {
    bytes = new Uint8Array(await input.arrayBuffer());
    mediaType = input.type.startsWith("audio/") ? input.type : undefined;
    if (!mediaType && input instanceof File) mediaType = mediaByExtension[extname(input.name).toLowerCase()];
  } else {
    bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  }
  if (!bytes.length) throw new TypeError("Provide a non-empty audio recording.");
  mediaType ??= detectMediaType({ data: bytes, topLevelType: "audio" });
  if (!mediaType) throw new TypeError("Unknown audio format. Supply a typed audio Blob or a file with an audio extension.");
  return { audio: bytes, mediaType };
}

const transcriptBody = z.object({
  request_id: z.string().optional(),
  detected_language_code: z.string().optional(),
  processing_time: z.number().optional(),
  end_to_end_latency: z.number().optional(),
  truncated: z.boolean().optional(),
});

export interface GnaniTranscript {
  text: string;
  model: string;
  requestId?: string;
  detectedLanguageCode?: string;
  processingTime?: number;
  endToEndLatency?: number;
  truncated: boolean;
}

/** Recognize short recordings with invoke(), or open a live PCM session with realtime(). */
export class GnaniSTT extends Runnable<GnaniAudioInput, string> {
  lc_namespace = ["gnani-langchain", "stt"];
  readonly #provider;
  readonly #model;
  readonly #options;

  constructor({ model = "prisma-v2.5", options = {}, ...settings }: GnaniSTTOptions = {}) {
    super();
    this.#provider = createGnani(settings);
    this.#model = model;
    this.#options = options;
  }

  async transcribe(input: GnaniAudioInput, config: Pick<RunnableConfig, "signal"> = {}): Promise<GnaniTranscript> {
    const audio = await readAudio(input, config.signal);
    const result = await this.#provider.transcription(this.#model).doGenerate({
      ...audio, providerOptions: { gnani: this.#options }, abortSignal: config.signal,
    });
    const body = transcriptBody.parse(result.response?.body);
    return {
      text: result.text, model: result.response?.modelId ?? this.#model,
      requestId: body.request_id, detectedLanguageCode: body.detected_language_code,
      processingTime: body.processing_time, endToEndLatency: body.end_to_end_latency,
      truncated: body.truncated ?? false,
    };
  }

  invoke(input: GnaniAudioInput, config?: RunnableConfig): Promise<string> {
    return this._callWithConfig(async (audio, run) => (await this.transcribe(audio, run)).text, input, config);
  }

  realtime(settings: Omit<GnaniRealtimeTranscriptionOptions, "model" | "options"> = {}) {
    return this.#provider.stt.realtime.connect({ ...settings, model: this.#model, options: this.#options });
  }

  /** Receive completed utterances as a microphone stream arrives. EOF commits the final audio. */
  async *streamTranscripts(audio: ReadableStream<Uint8Array>, {
    sampleRate = 16000, signal,
  }: { sampleRate?: GnaniRealtimeTranscriptionOptions["sampleRate"]; signal?: AbortSignal } = {}) {
    const model = this.#provider.transcription(this.#model);
    if (!model.doStream) throw new Error(`Realtime transcription is unavailable for ${this.#model}.`);
    const { stream } = await model.doStream({
      audio, inputAudioFormat: { type: "audio/pcm", rate: sampleRate },
      providerOptions: { gnani: this.#options }, abortSignal: signal,
    });
    for await (const event of stream) {
      if (event.type === "error") throw event.error;
      if (event.type === "transcript-final") yield event.text;
    }
  }
}
