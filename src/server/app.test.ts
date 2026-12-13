import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type RunningServer } from "./app.js";
import type { RoomView, ServerMessage } from "../shared/protocol.js";

const dir = await mkdtemp(join(tmpdir(), "kaijo-"));
after(() => rm(dir, { recursive: true, force: true }));

// 失敗したテストでも接続とサーバーを必ず片付ける（プロセスが終わらなくなるのを防ぐ）
const openClients: Client[] = [];
const openServers: RunningServer[] = [];
afterEach(async () => {
  openClients.splice(0).forEach((c) => c.ws.terminate());
  for (const s of openServers.splice(0)) await s.close().catch(() => {});
});
async function serve(opts: Parameters<typeof startServer>[0]) {
  const s = await startServer(opts);
  openServers.push(s);
  return s;
}

/** テスト用のクライアント。最後に届いた部屋とエラーを覚えておく */
class Client {
  ws: WebSocket;
  room: RoomView | null = null;
  errors: string[] = [];
  pongs = 0;
  private waiters: Array<() => void> = [];
  constructor(port: number, readonly id: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    openClients.push(this);
    this.ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as ServerMessage;
      if (m.type === "room") this.room = m.room;
      if (m.type === "left") this.room = null;
      if (m.type === "error") this.errors.push(m.message);
      if (m.type === "pong") this.pongs++;
      this.waiters.splice(0).forEach((f) => f());
    });
  }
  async open(room?: string) {
    await new Promise((r) => this.ws.once("open", r));
    this.send({ type: "hello", playerId: this.id, room });
  }
  send(m: object) {
    this.ws.send(JSON.stringify(m));
  }
  /** 条件を満たすまで待つ */
  async until(cond: () => boolean, ms = 2000) {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("待ちきれませんでした");
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  close() {
    this.ws.close();
  }
}

async function twoPlayers(srv: RunningServer, mission = 1) {
  const a = new Client(srv.port, "aaaaaaaaaaaa");
  const b = new Client(srv.port, "bbbbbbbbbbbb");
  await a.open();
  await b.open();
  a.send({ type: "create", name: "あ" });
  await a.until(() => !!a.room);
  b.send({ type: "join", code: a.room!.code, name: "い" });
  await a.until(() => a.room!.members.length === 2);
  await b.until(() => b.room?.members.length === 2);
  if (mission !== 1) a.send({ type: "select", selection: { mission } });
  await a.until(() => true);
  return { a, b, code: a.room!.code };
}

test("ping に pong を返す", async () => {
  const srv = await serve({ port: 0, dataFile: null });
  const c = new Client(srv.port, "cccccccccccc");
  await c.open();
  c.send({ type: "ping" });
  await c.until(() => c.pongs === 1);
  c.close();
  await srv.close();
});

test("対戦の流れ：手札は本人にだけ届き、手番以外の操作は拒否される", async () => {
  const srv = await serve({ port: 0, dataFile: null });
  const { a, b } = await twoPlayers(srv);
  a.send({ type: "start" });
  await b.until(() => !!b.room?.game);
  const ga = a.room!.game!;
  const gb = b.room!.game!;
  assert.equal(ga.players[ga.me].wires.every((w) => w.value !== undefined), true);
  assert.equal(ga.players[1 - ga.me].wires.every((w) => w.value === undefined), true);
  assert.equal(gb.players[1 - gb.me].wires.every((w) => w.value === undefined), true);

  const waiting = ga.turn === ga.me ? b : a;
  waiting.send({ type: "act", action: { type: "revealRed" } });
  await waiting.until(() => waiting.errors.length > 0);
  assert.match(waiting.errors[0], /手番ではありません/);

  // 番号札 → 1手指す
  for (let k = 0; k < 2; k++) {
    const g = a.room!.game!;
    const cur = g.turn === g.me ? a : b;
    const v = cur.room!.game!;
    const before = g.logSeq;
    cur.send({ type: "act", action: { type: "token", wire: v.players[v.me].wires.find((w) => w.color === "blue")!.id } });
    await a.until(() => a.room!.game!.logSeq > before);
    await b.until(() => b.room!.version === a.room!.version);
  }
  assert.equal(a.room!.game!.phase, "playing");
  const g = a.room!.game!;
  const cur = g.turn === g.me ? a : b;
  const v = cur.room!.game!;
  const mine = v.players[v.me].wires.find((w) => !w.cut)!;
  const target = v.players[1 - v.me].wires.find((w) => !w.cut)!;
  const seq = v.logSeq;
  cur.send({ type: "act", action: { type: "ask", mine: mine.id, target: target.id } });
  await b.until(() => b.room!.game!.logSeq > seq);
  const after = b.room!.game!;
  assert.deepEqual(after.lastAction?.wires, [mine.id, target.id]);
  assert.ok(b.room!.version > 0 && a.room!.version === b.room!.version);
  a.close();
  b.close();
  await srv.close();
});

test("ホストが切れても、猶予の間は引き継がず、過ぎたら次の人がホスト操作できる", async () => {
  const srv = await serve({ port: 0, dataFile: null, hostGraceMs: 300 });
  const { a, b } = await twoPlayers(srv);
  assert.equal(b.room!.hostId, a.id);
  a.close();
  await b.until(() => b.room!.members.find((m) => m.id === a.id)?.connected === false);
  b.send({ type: "select", selection: { mission: 1 } });
  await b.until(() => b.errors.length > 0);
  assert.match(b.errors[0], /ホストだけ/);
  await b.until(() => b.room!.hostId === b.id, 2000);
  b.send({ type: "select", selection: { custom: { maxBlue: 8, red: 1, yellow: 0, mistakeLimit: 3 } } });
  await b.until(() => "custom" in b.room!.selection);
  b.close();
  await srv.close();
});

test("再接続：同じプレイヤーIDで hello すると部屋とゲームに戻る", async () => {
  const srv = await serve({ port: 0, dataFile: null });
  const { a, b, code } = await twoPlayers(srv);
  a.send({ type: "start" });
  await b.until(() => !!b.room?.game);
  b.close();
  const b2 = new Client(srv.port, "bbbbbbbbbbbb");
  await b2.open(code);
  await b2.until(() => !!b2.room?.game);
  assert.equal(b2.room!.code, code);
  await a.until(() => a.room!.members.every((m) => m.connected));
  a.close();
  b2.close();
  await srv.close();
});

test("サーバーを再起動しても部屋と進行中のゲームが残る", async () => {
  const dataFile = join(dir, "rooms.json");
  const srv = await serve({ port: 0, dataFile });
  const { a, b, code } = await twoPlayers(srv);
  a.send({ type: "start" });
  await b.until(() => !!b.room?.game);
  const version = a.room!.version;
  a.close();
  b.close();
  await srv.close();

  const srv2 = await serve({ port: 0, dataFile });
  const a2 = new Client(srv2.port, "aaaaaaaaaaaa");
  await a2.open(code);
  await a2.until(() => !!a2.room?.game);
  assert.equal(a2.room!.version, version);
  assert.equal(a2.room!.game!.phase, "setup");
  a2.close();
  await srv2.close();
});

test("番を飛ばす：切れてから猶予内は拒否、過ぎたらホストが飛ばせる", async () => {
  const srv = await serve({ port: 0, dataFile: null, hostGraceMs: 300 });
  const { a, b } = await twoPlayers(srv);
  a.send({ type: "start" });
  await b.until(() => !!b.room?.game);
  // b の番になるまで a が番号札を出す（a が先なら）
  const g = a.room!.game!;
  if (g.turn === g.me) {
    a.send({ type: "act", action: { type: "token", wire: g.players[g.me].wires.find((w) => w.color === "blue")!.id } });
    await a.until(() => a.room!.game!.turn !== a.room!.game!.me);
  }
  const seq = a.room!.game!.logSeq;
  b.close();
  await a.until(() => a.room!.members.find((m) => m.id === b.id)?.connected === false);
  a.send({ type: "skip" });
  await a.until(() => a.errors.length > 0);
  assert.match(a.errors[0], /10秒/);
  await new Promise((r) => setTimeout(r, 400));
  a.send({ type: "skip" });
  await a.until(() => a.room!.game!.logSeq > seq);
  assert.match(a.room!.game!.log[0].text, /飛ばした/);
  assert.equal(a.room!.game!.turn, a.room!.game!.me);
});

test("CPU：ホストが追加でき、CPU の番は自動で進み、人の番で止まる", async () => {
  const srv = await serve({ port: 0, dataFile: null, cpuDelayMs: 20 });
  const a = new Client(srv.port, "solohuman001");
  await a.open();
  a.send({ type: "create", name: "ひとり" });
  await a.until(() => !!a.room);
  a.send({ type: "addCpu", level: "normal" });
  a.send({ type: "addCpu", level: "easy" });
  await a.until(() => a.room!.members.length === 3);
  assert.deepEqual(a.room!.members.map((m) => m.cpu ?? null), [null, "normal", "easy"]);
  assert.ok(a.room!.members.every((m) => m.connected));
  // CPU を1人外せる
  a.send({ type: "removeCpu", id: a.room!.members[2].id });
  await a.until(() => a.room!.members.length === 2);
  a.send({ type: "start" });
  // 人の番になるまで CPU が勝手に進める（人の番で止まる）
  await a.until(() => {
    const g = a.room?.game;
    return !!g && (g.turn === g.me || g.phase === "won" || g.phase === "lost");
  }, 3000);
  const g = a.room!.game!;
  assert.equal(g.turn, g.me);
  // ゲーム中は CPU を追加できない
  a.send({ type: "addCpu", level: "easy" });
  await a.until(() => a.errors.length > 0);
  assert.match(a.errors[0], /ゲーム中/);
});
