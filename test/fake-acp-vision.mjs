#!/usr/bin/env node
/**
 * A scripted ACP agent that can be sent images (tests of the automatic visual
 * log; never a real CLI). It answers a prompt with JSON: one caption for every
 * scene the text lists ("<index>: <start>–<end> s") and, when asked, a summary;
 * a Text AI translate request (a <captions> list) gets each caption back as "[acp] …".
 *
 * Environment:
 *   FAKE_VISION_IMAGES=0   says it does not accept images (promptCapabilities.image false)
 *   FAKE_VISION_LOG        appends what each prompt carried here (JSON lines: { images, mimeTypes, text })
 */
import { appendFileSync } from "node:fs";

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

function handle(m) {
  const { id, method, params } = m;
  if (!method) return;
  const ok = (result) => send({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: process.env.FAKE_VISION_IMAGES !== "0" } },
        authMethods: [],
        agentInfo: { name: "fake-acp-vision", version: "0.0.1" },
      });
    case "session/new":
      return ok({ sessionId: "vision-1" });
    case "session/prompt": {
      const blocks = params.prompt ?? [];
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      const images = blocks.filter((b) => b.type === "image");
      if (process.env.FAKE_VISION_LOG)
        appendFileSync(process.env.FAKE_VISION_LOG, JSON.stringify({ images: images.length, mimeTypes: images.map((b) => b.mimeType), jpeg: images.every((b) => Buffer.from(b.data, "base64").subarray(0, 2).toString("hex") === "ffd8"), text }) + "\n");
      const scenes = [...text.matchAll(/^(\d+): [\d.]+–[\d.]+ s/gm)].map((x) => ({ index: Number(x[1]), caption: `ACP saw scene ${x[1]}.` }));
      // A translate request of Text AI (src/server/text-ai.ts): each numbered caption, marked.
      const captions = text.includes("<captions>") ? [...text.matchAll(/^(\d+): (.*)$/gm)].map((x) => ({ i: Number(x[1]), text: `[acp] ${x[2]}` })) : null;
      const answer = captions ? { items: captions } : { scenes, ...(text.includes('Also write "summary"') ? { summary: "A summary written over ACP." } : {}) };
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Here it is:\n```json\n" + JSON.stringify(answer) + "\n```" } } } });
      return ok({ stopReason: "end_turn" });
    }
    default:
      if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
