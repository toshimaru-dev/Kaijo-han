import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { WebSocketServer } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";

const PORT = Number(process.env.PORT ?? 8787);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "../../public");

const server = createServer(async (req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    const html = await readFile(join(publicDir, "index.html"));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws) => {
  const send = (msg: ServerMessage) => ws.send(JSON.stringify(msg));
  send({ type: "hello", serverTime: Date.now() });

  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "ping") send({ type: "pong" });
  });
});

server.listen(PORT, () => {
  console.log(`解除班 server listening on http://localhost:${PORT}`);
});
