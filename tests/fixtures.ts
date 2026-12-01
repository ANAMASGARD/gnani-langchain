export function wav() {
  const data = Buffer.alloc(48);
  data.write("RIFF");
  data.writeUInt32LE(40, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16000, 24);
  data.writeUInt32LE(32000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(4, 40);
  data.writeInt16LE(2048, 44);
  return data;
}

export const transcript = {
  success: true, transcript: "order ready", model: "prisma-v3.0",
  detected_language_code: "en-IN", request_id: "request-1",
  processing_time: 0.4, end_to_end_latency: 0.6,
};

export const speechSettings = {
  apiKey: "fixture-key", baseURL: "https://gnani.test",
  fetch: async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/stt/v3")) return Response.json(transcript);
    if (String(input).endsWith("/tts/inference")) return new Response(wav(), { headers: { "content-type": "audio/wav" } });
    throw new Error(`Unexpected fixture request ${input}`);
  },
};
