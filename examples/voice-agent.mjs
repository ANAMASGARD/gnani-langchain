import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createAgent, tool } from "langchain";
import { z } from "zod";
import { GnaniSTT, GnaniTTS } from "gnani-langchain";

const lookupOrder = tool(({ id }) => id === "42" ? "Order 42 is ready for pickup." : "No matching order was found.", {
  name: "lookup_order_status", description: "Look up the shipping status of an order by number.",
  schema: z.object({ id: z.string() }),
});

export function buildAgent(model = process.env.VOICE_CHAT_MODEL) {
  if (!model) throw new Error("Set VOICE_CHAT_MODEL to a tool-calling chat model, such as openai:gpt-4.1-mini.");
  return createAgent({
    model, tools: [lookupOrder],
    systemPrompt: "Answer briefly in the user's language. Use lookup_order_status for orders. Return plain text suitable for speech.",
  });
}

export async function voiceTurn(agent, recording, config) {
  const stt = new GnaniSTT({ model: "prisma-v3.0" });
  const question = await stt.invoke(recording, config);
  if (!question.trim()) throw new Error("No speech was detected.");
  const { messages } = await agent.invoke({ messages: [{ role: "user", content: question }] }, config);
  const answer = messages.at(-1).text;
  const audio = await new GnaniTTS({ model: "timbre-v3.0" }).invoke(answer, config);
  return { question, answer, audio };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error("Usage: node examples/voice-agent.mjs question.wav reply.wav");
  const { question, answer, audio } = await voiceTurn(buildAgent(), input, { timeout: 120_000 });
  await writeFile(output, audio);
  console.log(question, answer, output);
}
