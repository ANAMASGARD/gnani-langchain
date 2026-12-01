import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { AIMessage } from "@langchain/core/messages";
import { FakeStreamingChatModel } from "@langchain/core/utils/testing";
import { chromium } from "playwright-core";
import { GnaniTTS } from "gnani-langchain";
import { buildAgent } from "../examples/voice-agent.mjs";
import { createVoiceServer } from "../examples/browser/server.mjs";

async function recording(version, language, text) {
  if (process.env.GNANI_TEST_OUTPUT) return readFile(join(process.env.GNANI_TEST_OUTPUT, version + ".wav"));
  return new GnaniTTS({ model: `timbre-${version}`, language }).invoke(text, { timeout: 60_000 });
}

test("Chrome captures two spoken turns, plays Timbre audio and interrupts the first reply", { timeout: 150_000 }, async t => {
  const english = await recording("v2.5", "en-IN", "What is the status of order forty two?");
  const hindi = await recording("v3.0", "hi-IN", "नमस्ते, मेरे ऑर्डर की स्थिति क्या है?");
  const answer = "Your order is ready for pickup. Please bring the order number with you when you visit the counter. You can collect your order any time this afternoon.";
  const server = createVoiceServer(() => buildAgent(new FakeStreamingChatModel({ responses: [new AIMessage(answer)] })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ executablePath: process.env.GNANI_CHROME, args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(60_000);
    await page.addInitScript(() => {
      const active = new Set();
      window.probe = { played: 0, interrupted: 0 };
      const start = AudioBufferSourceNode.prototype.start;
      const stop = AudioBufferSourceNode.prototype.stop;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (!this.fixture) {
          window.probe.played++;
          active.add(this);
          this.addEventListener("ended", () => active.delete(this));
        }
        return start.apply(this, args);
      };
      AudioBufferSourceNode.prototype.stop = function (...args) {
        if (active.has(this)) window.probe.interrupted++;
        return stop.apply(this, args);
      };
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext();
        await context.resume();
        const microphone = context.createMediaStreamDestination();
        window.feed = async encoded => {
          const source = context.createBufferSource();
          source.fixture = true;
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          source.buffer = await context.decodeAudioData(bytes.buffer);
          source.connect(microphone); source.start();
        };
        return microphone.stream;
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "Start conversation" }).click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Listening");
    await page.evaluate(encoded => window.feed(encoded), Buffer.from(english).toString("base64"));
    await page.waitForFunction(() => window.probe.played > 0);
    assert.match(await page.locator("[data-role=You]").first().innerText(), /order/i);
    await page.evaluate(encoded => window.feed(encoded), Buffer.from(hindi).toString("base64"));
    await page.waitForFunction(() => document.querySelectorAll("[data-role=Assistant]").length === 2 && window.probe.interrupted > 0);
    assert.match(await page.locator("[data-role=You]").nth(1).innerText(), /[\u0900-\u097f]/u);
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Listening");
    await page.getByRole("button", { name: "End conversation" }).click();
    assert.equal(await page.getByRole("status").innerText(), "Microphone off");
  } finally {
    await browser.close();
  }
});
