import { Runnable, type RunnableConfig } from "@langchain/core/runnables";
import { createGnani, type GnaniProviderSettings, type GnaniStreamingSpeechOptions } from "gnani-ai";

type VoiceOptions = Pick<GnaniStreamingSpeechOptions, "voice" | "language" | "speed" | "outputFormat">;
export interface GnaniTTSOptions extends GnaniProviderSettings, VoiceOptions {
  model?: GnaniStreamingSpeechOptions["model"];
  audioConfig?: GnaniStreamingSpeechOptions["audio_config"];
}

async function* phrases(fragments: AsyncGenerator<string>) {
  let pending = "";
  for await (const fragment of fragments) {
    pending += fragment;
    while (pending) {
      const sentence = /[.!?।](?:\s+|$)/u.exec(pending);
      const space = pending.length > 180 ? pending.lastIndexOf(" ", 180) : -1;
      if (!sentence && space < 0) break;
      const end = sentence ? sentence.index + sentence[0].length : space + 1;
      const phrase = pending.slice(0, end).trim();
      pending = pending.slice(end);
      if (phrase) yield phrase;
    }
  }
  if (pending.trim()) yield pending.trim();
}

/** Synthesize a complete recording with invoke(), or receive audio chunks with stream(). */
export class GnaniTTS extends Runnable<string, Uint8Array> {
  lc_namespace = ["gnani-langchain", "tts"];
  readonly #provider;
  readonly #voice;

  constructor({
    model = "timbre-v2.5", voice = model === "timbre-v3.0" ? "Shivani" : "Pranav",
    language = "auto", speed, outputFormat = "wav", audioConfig, ...settings
  }: GnaniTTSOptions = {}) {
    super();
    if (speed !== undefined && !(model === "timbre-v3.0"
      ? [0.8, 1, 1.2].includes(speed)
      : speed >= 0.85 && speed <= 1.15)) {
      throw new RangeError(`Invalid speed for ${model}.`);
    }
    this.#provider = createGnani(settings);
    this.#voice = { model, voice, language, speed, outputFormat, audio_config: audioConfig };
  }

  invoke(input: string, config?: RunnableConfig): Promise<Uint8Array> {
    return this._callWithConfig(async (text, run) => {
      if (!text.trim()) throw new TypeError("Provide non-empty text for Timbre.");
      const { model, audio_config, ...voice } = this.#voice;
      const result = await this.#provider.speech(model).doGenerate({
        ...voice, text, providerOptions: { gnani: { audio_config } }, abortSignal: run?.signal,
      });
      return typeof result.audio === "string" ? Buffer.from(result.audio, "base64") : result.audio;
    }, input, config);
  }

  #streamOptions(text: string, signal?: AbortSignal) {
    // Complete WAV files have a RIFF header. Playback streams need just the samples.
    const outputFormat = this.#voice.outputFormat === "wav" ? "pcm" : this.#voice.outputFormat;
    return { ...this.#voice, outputFormat, text, abortSignal: signal };
  }

  async *#speak(inputs: AsyncGenerator<string>, signal?: AbortSignal) {
    for await (const text of inputs) {
      yield* await this.#provider.tts.stream(this.#streamOptions(text, signal));
    }
  }

  override _concatOutputChunks<O>(first: O, second: O): O {
    if (first instanceof Uint8Array && second instanceof Uint8Array) {
      return Buffer.concat([first, second]) as O;
    }
    return super._concatOutputChunks(first, second);
  }

  override async *_streamIterator(text: string, config?: RunnableConfig) {
    async function* single() { yield text; }
    yield* this._transformStreamWithConfig(single(), (items, _, run) => this.#speak(items, run?.signal), config);
  }

  override async *transform(input: AsyncGenerator<string>, config?: RunnableConfig) {
    yield* this._transformStreamWithConfig(input, (items, _, run) => this.#speak(phrases(items), run?.signal), config);
  }

  /** Interrupting iteration closes the WebSocket. */
  async *realtime(text: string, { signal }: Pick<RunnableConfig, "signal"> = {}): AsyncGenerator<Uint8Array> {
    const session = await this.#provider.tts.realtime.connect({ abortSignal: signal });
    try {
      yield* await session.synthesize(this.#streamOptions(text, signal));
    } finally {
      session.close();
    }
  }
}
