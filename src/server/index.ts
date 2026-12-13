import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, extname, resolve, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";
import { getRoom, handle, sweep, viewOf } from "./rooms.js";

const PORT = Number(process.env.PORT ?? 8787);
const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json",
};

// public/ 配下のファイルだけを返す（ディレクトリ外への ../ は拒否）
async function serveStatic(url: string) {
  const pathname = decodeURIComponent(new URL(url, "http://x").pathname);
  const rel = pathname.endsWith("/") ? pathname + "index.html" : pathname;
  const file = resolve(publicDir, "." + rel);
  if (!file.startsWith(publicDir + sep)) return null;
  const type = MIME[extname(file)];
  if (!type) return null;
  try {
    return { type, body: await readFile(file) };
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  const served = await serveStatic(req.url ?? "/");
  if (served) {
    res.writeHead(200, { "content-type": served.type, "cache-control": "no-cache" });
    res.end(served.body);
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

// ---------------------------------------------------------------- WebSocket

interface Conn {
  playerId: string | null;
  room: string | null;
}

const conns = new Map<WebSocket, Conn>();
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 16 * 1024 });

const send = (ws: WebSocket, msg: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));

function connectedIn(code: string): Set<string> {
  const s = new Set<string>();
  for (const c of conns.values()) if (c.room === code && c.playerId) s.add(c.playerId);
  return s;
}

function broadcast(code: string) {
  const room = getRoom(code);
  const online = connectedIn(code);
  for (const [ws, c] of conns) {
    if (c.room !== code || !c.playerId) continue;
    if (!room || !room.members.some((m) => m.id === c.playerId)) {
      c.room = null;
      send(ws, { type: "left" });
      continue;
    }
    send(ws, { type: "room", room: viewOf(room, c.playerId, online) });
  }
}

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

wss.on("connection", (ws) => {
  const conn: Conn = { playerId: null, room: null };
  conns.set(ws, conn);

  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "hello") {
      if (!ID_RE.test(String(msg.playerId))) return send(ws, { type: "error", message: "不正なプレイヤーIDです" });
      conn.playerId = msg.playerId;
      const room = msg.room ? getRoom(msg.room) : undefined;
      if (room && room.members.some((m) => m.id === msg.playerId)) {
        conn.room = room.code;
        broadcast(room.code);
      } else if (msg.room) {
        send(ws, { type: "left" });
      }
      return;
    }
    if (!conn.playerId) return send(ws, { type: "error", message: "接続を準備しています。もう一度お試しください" });

    const before = conn.room;
    const out = handle(conn.playerId, conn.room, msg);
    if (!out.ok) return send(ws, { type: "error", message: out.error });

    if (msg.type === "leave") {
      conn.room = null;
      send(ws, { type: "left" });
      if (before) broadcast(before);
      return;
    }
    conn.room = out.room.code;
    // 同じ人の別タブも同じ部屋に揃える
    for (const c of conns.values()) if (c.playerId === conn.playerId) c.room = out.room.code;
    if (before && before !== out.room.code) broadcast(before);
    broadcast(out.room.code);
  });

  ws.on("close", () => {
    conns.delete(ws);
    if (conn.room) broadcast(conn.room);
  });
});

setInterval(() => sweep(), 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`解除班 server listening on http://localhost:${PORT}`);
});
