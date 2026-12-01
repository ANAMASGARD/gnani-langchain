import { Runnable, type RunnableConfig } from "@langchain/core/runnables";
import { createGnani, type GnaniBatchConfig, type GnaniProviderSettings } from "gnani-ai";
import { createLocalBatchJob } from "gnani-ai/node";

export type GnaniBatchSource = { files: File[]; urls?: never } | { urls: string[]; files?: never };
export interface GnaniBatchOptions extends GnaniProviderSettings {
  model?: GnaniBatchConfig["model"];
  options?: Partial<Omit<GnaniBatchConfig, "model">>;
}

type BatchClient = ReturnType<typeof createGnani>["stt"]["batch"];
export interface GnaniBatchFile {
  fileId: string;
  name: string;
  status: string;
  transcript?: Awaited<ReturnType<BatchClient["transcript"]>>;
  error?: string;
}
export interface GnaniBatchResult {
  jobId: string;
  status: string;
  files: GnaniBatchFile[];
}

/** Run a provider batch job, or save its ID and resume with collect(). */
export class GnaniBatchSTT extends Runnable<GnaniBatchSource, GnaniBatchResult> {
  lc_namespace = ["gnani-langchain", "batch"];
  readonly #provider;
  readonly #config;
  readonly jobs: BatchClient;

  constructor({ model = "prisma-v2.5", options, ...settings }: GnaniBatchOptions = {}) {
    super();
    this.#provider = createGnani(settings);
    this.jobs = this.#provider.stt.batch;
    this.#config = { language_code: model === "prisma-v3.0" ? "indic-auto" : "en-IN", ...options, model };
  }

  createJob(source: GnaniBatchSource, { signal }: Pick<RunnableConfig, "signal"> = {}) {
    if (source.urls?.some(url => new URL(url).protocol !== "https:")) {
      throw new TypeError("Supply HTTPS download URLs for Gnani batch transcription.");
    }
    return this.jobs.create({ ...source, config: this.#config, abortSignal: signal });
  }

  /** For a recording on disk. The SDK can split large files if presigned upload is unavailable. */
  createLocalJob(path: string, { signal }: Pick<RunnableConfig, "signal"> = {}) {
    return createLocalBatchJob({ path, config: this.#config, provider: this.#provider, abortSignal: signal });
  }

  async collect(jobId: string, { signal }: Pick<RunnableConfig, "signal"> = {}): Promise<GnaniBatchResult> {
    const request = { abortSignal: signal };
    const job = await this.jobs.wait(jobId, request);
    const files: GnaniBatchFile[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.jobs.files(jobId, { ...request, cursor });
      for (const file of page.data) {
        const result: GnaniBatchFile = { fileId: file.file_id, name: file.original_path, status: file.status };
        if (file.transcript_url) result.transcript = await this.jobs.transcript(file.transcript_url, request);
        if (file.error_message) result.error = file.error_message;
        files.push(result);
      }
      if (!page.pagination.has_more) break;
      cursor = page.pagination.next_cursor ?? undefined;
      if (!cursor || seen.has(cursor)) throw new Error("Gnani returned an invalid batch pagination cursor.");
      seen.add(cursor);
    } while (true);
    return { jobId, status: job.status, files };
  }

  invoke(input: GnaniBatchSource, config?: RunnableConfig): Promise<GnaniBatchResult> {
    return this._callWithConfig(async (source, run) => {
      const { job_id } = await this.createJob(source, run);
      await this.jobs.start(job_id, { abortSignal: run?.signal });
      return this.collect(job_id, run);
    }, input, config);
  }
}
