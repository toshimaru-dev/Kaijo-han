import { createServer, type Server } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, extname, resolve, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";
import { allRoomCodes, cpuMove, getRoom, handle, restore, setOnChange, snapshot, sweep, viewOf } from "./rooms.js";

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json",
};

/** ポータルから入るゲームのフォルダ */
const GAME_DIRS = new Set(["/kaijo-han"]);

// public/ 配下のファイルだけを返す（ディレクトリ外への ../ は拒否）
async function serveStatic(url: string) {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url, "http://x").pathname);
  } catch {
    return null;
  }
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

export interface ServerOptions {
  port: number;
  /** 部屋の保存先。null なら保存しない */
  dataFile: string | null;
  /** ホストが切れてから、ほかの人がホスト操作を引き継げるまでの猶予 */
  hostGraceMs?: number;
  /** 死んだ接続を見つけるための ping 間隔 */
  heartbeatMs?: number;
  /** CPU が手を打つまでの間（人が結果を目で追えるように） */
  cpuDelayMs?: number;
}

export interface RunningServer {
  port: number;
  server: Server;
  close: () => Promise<void>;
}

interface Conn {
  playerId: string | null;
  room: string | null;
  alive: boolean;
}

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const hostGraceMs = opts.hostGraceMs ?? 10_000;
  const heartbeatMs = opts.heartbeatMs ?? 15_000;
  const cpuDelayMs = opts.cpuDelayMs ?? 1400;

  // ---- 保存と復元
  if (opts.dataFile) {
    try {
      const n = restore(await readFile(opts.dataFile, "utf8"));
      if (n) console.log(`部屋を ${n} 件復元しました`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("部屋の復元に失敗しました", e);
    }
  }
  let saveTimer: NodeJS.Timeout | undefined;
  let saving = Promise.resolve();
  const saveNow = async () => {
    if (!opts.dataFile) return;
    const tmp = opts.dataFile + ".tmp";
    await mkdir(dirname(opts.dataFile), { recursive: true });
    await writeFile(tmp, snapshot());
    await rename(tmp, opts.dataFile);
  };
  setOnChange(() => {
    if (!opts.dataFile) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saving = saving.then(saveNow).catch((e) => console.error("部屋の保存に失敗しました", e));
    }, 300);
  });

  // ---- HTTP
  const server = createServer(async (req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    // ゲームのフォルダは末尾の / をつけた URL にそろえる（相対パスと共有リンクのため）
    const path = (req.url ?? "/").split("?")[0];
    if (GAME_DIRS.has(path)) {
      const q = (req.url ?? "").slice(path.length);
      res.writeHead(301, { location: `${path}/${q}` });
      res.end();
      return;
    }
    const served = await serveStatic(req.url ?? "/");
    if (served) {
      // 画像は変わらないのでキャッシュさせる（切断中や再描画でアバターが消えないように）
      const cache = served.type === "image/svg+xml" ? "public, max-age=86400" : "no-cache";
      res.writeHead(200, { "content-type": served.type, "cache-control": cache });
      res.end(served.body);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  // ---- WebSocket
  const conns = new Map<WebSocket, Conn>();
  /** 切断した時刻（猶予の判定用） */
  const offlineSince = new Map<string, number>();
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 16 * 1024 });

  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const connectedIn = (code: string) => {
    const s = new Set<string>();
    for (const c of conns.values()) if (c.room === code && c.playerId) s.add(c.playerId);
    return s;
  };

  /** つながっている人＋切れてから猶予内の人 */
  const presentIn = (code: string) => {
    const s = connectedIn(code);
    const room = getRoom(code);
    const now = Date.now();
    for (const m of room?.members ?? []) {
      const t = offlineSince.get(m.id);
      if (t !== undefined && now - t < hostGraceMs) s.add(m.id);
    }
    return s;
  };

  const broadcast = (code: string) => {
    const room = getRoom(code);
    const online = connectedIn(code);
    const present = presentIn(code);
    for (const [ws, c] of conns) {
      if (c.room !== code || !c.playerId) continue;
      if (!room || !room.members.some((m) => m.id === c.playerId)) {
        c.room = null;
        send(ws, { type: "left" });
        continue;
      }
      send(ws, { type: "room", room: viewOf(room, c.playerId, online, present) });
    }
    scheduleCpu(code);
  };

  // CPU の手番なら、少し待ってから打たせる（部屋ごとに1つだけ予約する）
  const cpuTimers = new Map<string, NodeJS.Timeout>();
  function scheduleCpu(code: string) {
    if (cpuTimers.has(code)) return;
    const g = getRoom(code)?.game;
    if (!g || g.phase === "won" || g.phase === "lost" || !/^cpu-/.test(g.players[g.turn].id)) return;
    const t = setTimeout(() => {
      cpuTimers.delete(code);
      if (cpuMove(code)) broadcast(code);
    }, cpuDelayMs);
    t.unref();
    cpuTimers.set(code, t);
  }

  wss.on("connection", (ws) => {
    const conn: Conn = { playerId: null, room: null, alive: true };
    conns.set(ws, conn);
    ws.on("pong", () => (conn.alive = true));

    ws.on("message", (raw) => {
      conn.alive = true;
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ping") return send(ws, { type: "pong" });

      if (msg.type === "hello") {
        if (!ID_RE.test(String(msg.playerId))) return send(ws, { type: "error", message: "不正なプレイヤーIDです" });
        conn.playerId = msg.playerId;
        offlineSince.delete(msg.playerId);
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
      const out = handle(conn.playerId, conn.room, msg, before ? presentIn(before) : new Set([conn.playerId]));
      if (!out.ok) return send(ws, { type: "error", message: out.error });

      if (msg.type === "leave") {
        for (const c of conns.values()) if (c.playerId === conn.playerId) c.room = null;
        send(ws, { type: "left" });
        if (before) broadcast(before);
        return;
      }
      // 同じ人の別タブも同じ部屋に揃える
      for (const c of conns.values()) if (c.playerId === conn.playerId) c.room = out.room.code;
      if (before && before !== out.room.code) broadcast(before);
      broadcast(out.room.code);
    });

    ws.on("close", () => {
      conns.delete(ws);
      const { playerId, room } = conn;
      if (!playerId) return;
      const stillHere = [...conns.values()].some((c) => c.playerId === playerId);
      if (!stillHere) offlineSince.set(playerId, Date.now());
      if (room) {
        broadcast(room);
        // 猶予が過ぎたら、ホストの引き継ぎを全員に知らせる
        setTimeout(() => getRoom(room) && broadcast(room), hostGraceMs + 100).unref();
      }
    });
  });

  // 返事のない接続を切る（スマホの電波切れなどで残った接続を片付ける）
  const heartbeat = setInterval(() => {
    for (const [ws, c] of conns) {
      if (!c.alive) {
        ws.terminate();
        continue;
      }
      c.alive = false;
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  // 再起動直後、CPU の手番で止まっている部屋を動かす
  for (const code of allRoomCodes()) scheduleCpu(code);

  const sweeper = setInterval(() => sweep(), 10 * 60 * 1000);
  sweeper.unref();

  await new Promise<void>((r) => server.listen(opts.port, r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;

  let closed = false;
  return {
    port,
    server,
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearInterval(sweeper);
      for (const t of cpuTimers.values()) clearTimeout(t);
      clearTimeout(saveTimer);
      for (const ws of conns.keys()) ws.terminate();
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
      await saving;
      await saveNow();
    },
  };
}
