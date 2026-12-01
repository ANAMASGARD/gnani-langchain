import { ToolMessage } from "@langchain/core/messages";
import { createAgent, FakeToolCallingModel } from "langchain";
import { expect, it, vi } from "vitest";
import { createGnaniTextToSpeechTool, createGnaniTranscribeTool, GnaniSTT, GnaniTTS } from "../src/index.js";
import { speechSettings, wav } from "./fixtures.js";

it("runs both speech tools inside a LangChain agent graph and returns audio by ID", async () => {
  const resolveAudio = vi.fn((id: string) => {
    if (id !== "clip") throw new Error("Unknown recording");
    return wav();
  });
  const storeAudio = vi.fn((bytes: Uint8Array) => { expect(Buffer.from(bytes)).toEqual(wav()); return "answer"; });
  const hear = createGnaniTranscribeTool({ resolveAudio, stt: new GnaniSTT(speechSettings) });
  const speak = createGnaniTextToSpeechTool({ storeAudio, tts: new GnaniTTS(speechSettings) });
  const model = new FakeToolCallingModel({ toolCalls: [
    [{ name: hear.name, args: { audioId: "clip" }, id: "one" }],
    [{ name: speak.name, args: { text: "Ready." }, id: "two" }], [],
  ] });
  const agent = createAgent({ model, tools: [hear, speak] });
  const { messages } = await agent.invoke({ messages: [{ role: "user", content: "Listen to clip and reply." }] });
  const results = messages.filter(ToolMessage.isInstance);
  expect(results.map(result => result.content)).toEqual(["order ready", "Saved speech as answer"]);
  expect(results[0]?.artifact).toMatchObject({ requestId: "request-1" });
  expect(results[1]?.artifact).toEqual({ audioId: "answer" });
  expect(storeAudio).toHaveBeenCalledOnce();
  await expect(hear.invoke({ audioId: "" })).rejects.toThrow();
  await expect(hear.invoke({ audioId: "../.env" })).rejects.toThrow(/Unknown recording/);
});
