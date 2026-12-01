import { tool, type DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { GnaniSTT, type GnaniAudioInput } from "./stt.js";
import { GnaniTTS } from "./tts.js";

const transcriptionInput = z.object({ audioId: z.string().min(1) });
const synthesisInput = z.object({ text: z.string().trim().min(1) });

export function createGnaniTranscribeTool({
  resolveAudio, stt = new GnaniSTT(),
}: { resolveAudio: (id: string) => GnaniAudioInput | Promise<GnaniAudioInput>; stt?: GnaniSTT }): DynamicStructuredTool<typeof transcriptionInput> {
  return tool(async ({ audioId }, config) => {
    const result = await stt.transcribe(await resolveAudio(audioId), config);
    return [result.text, result];
  }, {
    name: "gnani_transcribe",
    description: "Transcribe an existing recording by its application audio ID.",
    schema: transcriptionInput,
    responseFormat: "content_and_artifact",
  });
}

export function createGnaniTextToSpeechTool({
  storeAudio, tts = new GnaniTTS(),
}: { storeAudio: (audio: Uint8Array) => string | Promise<string>; tts?: GnaniTTS }): DynamicStructuredTool<typeof synthesisInput> {
  return tool(async ({ text }, config) => {
    const audioId = await storeAudio(await tts.invoke(text, config));
    return [`Saved speech as ${audioId}`, { audioId }];
  }, {
    name: "gnani_text_to_speech",
    description: "Speak the supplied text and return the saved recording's audio ID.",
    schema: synthesisInput,
    responseFormat: "content_and_artifact",
  });
}
