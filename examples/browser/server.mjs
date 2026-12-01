import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";
import { GnaniSTT, GnaniTTS } from "gnani-langchain";
import { buildAgent } from "../voice-agent.mjs";

const assets = new Map([["/", "index.html"], ["/app.js", "app.js"], ["/audio.js", "audio.js"]]);

async function conversation(socket, makeAgent) {
  const lifetime = new AbortController();
  let reply, turn = 0, utteranceId, segmentId, delivered = false, history = [];
  const stop = () => { lifetime.abort(); reply?.abort(); };
  socket.once("close", stop);
  socket.on("error", stop);
  const send = data => new Promise((resolve, reject) => {
    socket.send(data, error => error ? reject(error) : resolve());
  });
  const event = (type, fields) => send(JSON.stringify({ type, ...fields }));

  try {
    const agent = makeAgent();
    const stt = new GnaniSTT({ model: "prisma-v3.0" });
    const tts = new GnaniTTS({ model: "timbre-v3.0", outputFormat: "pcm", audioConfig: { sample_rate: 16000 } });
    const mic = await stt.realtime({ abortSignal: lifetime.signal });

    async function interrupt() {
      turn++;
      reply?.abort();
      reply = undefined;
      await event("interrupt", { turn });
    }

    async function answer(id, signal) {
      const result = await agent.invoke({ messages: history.slice() }, { signal });
      signal.throwIfAborted();
      const text = result.messages.at(-1).text;
      await event("assistant", { turn: id, text });
      for await (const bytes of await tts.stream(text, { signal })) {
        signal.throwIfAborted();
        const packet = Buffer.allocUnsafe(4 + bytes.length);
        packet.writeUInt32BE(id); packet.set(bytes, 4);
        await send(packet);
      }
      signal.throwIfAborted();
      history = result.messages;
      await event("done", { turn: id });
    }

    async function recognize() {
      for await (const message of mic.events) {
        if (message.type === "error") throw new Error("Prisma interrupted recognition.");
        if (message.type === "speech_start") {
          utteranceId = message.utterance_id;
          segmentId = undefined;
          delivered = false;
          await interrupt();
        } else if (message.type === "processing" || message.type === "transcript") {
          if (utteranceId && message.utterance_id && message.utterance_id !== utteranceId) continue;
          if (segmentId && message.segment_id && message.segment_id !== segmentId && !delivered) continue;
          utteranceId ??= message.utterance_id;
          if (message.type === "processing") { segmentId = message.segment_id; continue; }
          if ((delivered && segmentId && segmentId === message.segment_id) || !message.text.trim()) continue;
          if (!turn || reply) await interrupt();
          segmentId = message.segment_id;
          delivered = true;
          history.push({ role: "user", content: message.text });
          await event("user", { turn, text: message.text });
          const id = turn;
          const controller = new AbortController();
          reply = controller;
          void answer(id, controller.signal).catch(async () => {
            if (!controller.signal.aborted && socket.readyState === WebSocket.OPEN) {
              await event("error", { turn: id, text: "The assistant could not complete its reply." }).catch(stop);
            }
          });
        }
      }
    }

    const input = createWebSocketStream(socket);
    async function capture() { for await (const pcm of input) await mic.sendAudio(pcm); }
    try {
      await event("ready");
      await Promise.race([capture(), recognize()]);
    } finally {
      stop();
      mic.close();
      input.destroy();
    }
  } catch {
    if (!lifetime.signal.aborted && socket.readyState === WebSocket.OPEN) {
      await event("error", { text: "Could not start the voice session. Check the server's speech and chat configuration." }).catch(stop);
    }
  } finally {
    stop();
    socket.close();
  }
}

export function createVoiceServer(makeAgent = buildAgent) {
  const server = createServer(async (request, response) => {
    const file = assets.get(request.url);
    if (!file) { response.writeHead(404).end(); return; }
    try {
      const body = await readFile(new URL(file, import.meta.url));
      response.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" }).end(body);
    } catch { response.writeHead(500).end(); }
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    const host = request.headers.host;
    if (request.url !== "/voice" || !/^(127\.0\.0\.1|localhost):\d+$/.test(host ?? "") ||
      request.headers.origin !== `http://${host}`) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, ws => { void conversation(ws, makeAgent); });
  });
  server.on("close", () => sockets.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8000);
  createVoiceServer().listen(port, "127.0.0.1", () => console.log(`Open http://127.0.0.1:${port}`));
}
