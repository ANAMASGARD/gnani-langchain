import { describe, expect, it, vi } from "vitest";
import { GnaniBatchSTT } from "../src/index.js";
import { speechSettings, wav } from "./fixtures.js";

const jobs = "/stt/v3/batch/jobs";
const job = { job_id: "job-1", status: "COMPLETED" };
const recording = { file_id: "clip", status: "COMPLETED", original_path: "clip.wav", transcript_url: "https://storage.test/result" };
const lastPage = { has_more: false };

describe("Gnani batch jobs", () => {
  it("creates and starts a URL job, polls it and collects all pages including file errors", async () => {
    const calls: string[] = [];
    const batch = new GnaniBatchSTT({ ...speechSettings, model: "prisma-v3.0", options: { with_diarization: true },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.pathname + url.search);
        if (url.hostname === "storage.test") {
          expect(new Headers(init?.headers).has("x-api-key-id")).toBe(false);
          return Response.json({ full_transcript: "order ready", segments: [{ text: "order ready", speaker: "A" }] });
        }
        expect(new Headers(init?.headers).get("x-api-key-id")).toBe("fixture-key");
        if (url.pathname === jobs) expect(JSON.parse(String(init?.body))).toEqual({
          config: { model: "prisma-v3.0", language_code: "indic-auto", with_diarization: true },
          source: { type: "cloud_storage", auth: { mode: "public" }, paths: ["https://storage.test/clip"] },
        });
        if (url.search) return Response.json({ data: [
          { file_id: "bad", original_path: "bad.wav", status: "FAILED", error_message: "Invalid audio" },
        ], pagination: lastPage });
        if (url.pathname.endsWith("/files")) return Response.json({ data: [recording], pagination: { has_more: true, next_cursor: "page 2" } });
        return Response.json({ ...job, status: "PARTIAL_FAILURE" });
      },
    });
    const result = await batch.invoke({ urls: ["https://storage.test/clip"] });
    expect(result).toMatchObject({ jobId: "job-1", status: "PARTIAL_FAILURE", files: [
      { name: "clip.wav", transcript: { full_transcript: "order ready", segments: [{ speaker: "A" }] } },
      { name: "bad.wav", error: "Invalid audio" },
    ] });
    expect(calls).toEqual([jobs, jobs + "/job-1/start", jobs + "/job-1", jobs + "/job-1/files",
      "/result", jobs + "/job-1/files?cursor=page+2"]);
  });

  it("rejects an empty file list or non-HTTPS download before submission", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const batch = new GnaniBatchSTT({ ...speechSettings, fetch });
    await expect(batch.invoke({ files: [] })).rejects.toThrow(/audio file/);
    await expect(batch.invoke({ urls: ["http://invalid.test/audio"] })).rejects.toThrow(/HTTPS/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uploads named files via multipart and lets a new client resume the job", async () => {
    const create = new GnaniBatchSTT({ ...speechSettings, fetch: async (url, init) => {
      expect(String(url)).toMatch(/\/stt\/v3\/batch\/jobs$/);
      const request = new Request(String(url), init);
      const form = await request.formData();
      expect(JSON.parse(String(form.get("config"))).model).toBe("prisma-v2.5");
      expect((form.get("files") as File).name).toBe("one.wav");
      return Response.json(job);
    } });
    const created = await create.createJob({ files: [new File([wav()], "one.wav")] });
    const resume = new GnaniBatchSTT({ ...speechSettings, fetch: async url =>
      Response.json(String(url).endsWith("/files") ? { data: [], pagination: lastPage } : job) });
    expect(await resume.collect(created.job_id)).toEqual({ jobId: "job-1", status: "COMPLETED", files: [] });
  });

  it("reports broken result pagination", async () => {
    const batch = new GnaniBatchSTT({ ...speechSettings, fetch: async url => Response.json(
      String(url).endsWith("/job-1") ? job : { data: [], pagination: { has_more: true, next_cursor: "repeat" } }) });
    await expect(batch.collect("job-1")).rejects.toThrow(/cursor/);
  });

  it("surfaces the upstream presigned-upload 404 without starting another job", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async url => {
      expect(String(url)).toMatch(/\/stt\/v3\/batch\/v2\/jobs$/);
      return Response.json({ detail: "Not Found" }, { status: 404 });
    });
    const batch = new GnaniBatchSTT({ ...speechSettings, fetch });
    await expect(batch.jobs.createUpload({ config: { model: "prisma-v3.0", language_code: "en-IN" },
      filenames: ["large.wav"] })).rejects.toMatchObject({ statusCode: 404 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
