// 部屋の管理。状態はサーバーのメモリに持ち、各自には見てよい情報だけを返す。
import { applyAction, skipTurn, newGame, resolveConfig, viewFor, MISSIONS, clampCustom, type GameState } from "../shared/rules.js";
import type { ClientMessage, RoomView, Selection } from "../shared/protocol.js";

interface Member {
  id: string;
  name: string;
  joinedAt: number;
}

export interface Room {
  code: string;
  hostId: string;
  members: Member[];
  selection: Selection;
  cleared: number;
  game: GameState | null;
  version: number;
  touchedAt: number;
}

const rooms = new Map<string, Room>();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_MEMBERS = 8; // 5人＋観戦者

export function getRoom(code: string): Room | undefined {
  return rooms.get(code.toUpperCase());
}

function newCode(): string {
  for (;;) {
    const c = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
    if (!rooms.has(c)) return c;
  }
}

export function cleanName(name: unknown): string {
  return String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 12);
}

export type Outcome = { ok: true; room: Room } | { ok: false; error: string };

/**
 * 実際にホスト操作ができる人。本来のホストが（猶予を過ぎて）不在なら、
 * つながっている参加者のうち一番先に入った人が引き継ぐ
 */
export function effectiveHost(room: Room, present: ReadonlySet<string>): string {
  if (present.has(room.hostId)) return room.hostId;
  return room.members.find((m) => present.has(m.id))?.id ?? room.hostId;
}

/** プレイヤーが送ったメッセージを処理する。部屋が変われば version を上げる */
export function handle(
  playerId: string,
  roomCode: string | null,
  msg: ClientMessage,
  present: ReadonlySet<string> = new Set([playerId]),
): Outcome {
  if (msg.type === "create") {
    const name = cleanName(msg.name);
    if (!name) return { ok: false, error: "名前を入力してください" };
    const room: Room = {
      code: newCode(),
      hostId: playerId,
      members: [{ id: playerId, name, joinedAt: Date.now() }],
      selection: { mission: 1 },
      cleared: 0,
      game: null,
      version: 1,
      touchedAt: Date.now(),
    };
    rooms.set(room.code, room);
    onChange();
    return { ok: true, room };
  }

  if (msg.type === "join") {
    const room = getRoom(String(msg.code ?? ""));
    if (!room) return { ok: false, error: "その部屋は見つかりません。コードを確かめてください" };
    const name = cleanName(msg.name);
    if (!name) return { ok: false, error: "名前を入力してください" };
    const existing = room.members.find((m) => m.id === playerId);
    if (existing) existing.name = name;
    else {
      if (room.members.length >= MAX_MEMBERS) return { ok: false, error: "部屋がいっぱいです" };
      room.members.push({ id: playerId, name, joinedAt: Date.now() });
    }
    return bump(room);
  }

  const room = roomCode ? getRoom(roomCode) : undefined;
  if (!room) return { ok: false, error: "部屋に入っていません" };
  const isHost = effectiveHost(room, present) === playerId;
  const member = room.members.find((m) => m.id === playerId);
  if (!member) return { ok: false, error: "この部屋の参加者ではありません" };

  switch (msg.type) {
    case "leave": {
      if (room.game && room.game.players.some((p) => p.id === playerId) && !ended(room.game)) {
        return { ok: false, error: "ゲーム中は退出できません" };
      }
      room.members = room.members.filter((m) => m.id !== playerId);
      if (room.members.length === 0) {
        rooms.delete(room.code);
        onChange();
        return { ok: true, room };
      }
      if (room.hostId === playerId) room.hostId = room.members[0].id;
      return bump(room);
    }
    case "select": {
      if (!isHost) return { ok: false, error: "設定を変えられるのはホストだけです" };
      if (room.game && !ended(room.game)) return { ok: false, error: "ゲーム中は変更できません" };
      const sel = msg.selection;
      if ("mission" in sel) {
        const no = Math.round(Number(sel.mission));
        if (!MISSIONS.some((m) => m.no === no)) return { ok: false, error: "そのミッションはありません" };
        if (no > room.cleared + 1) return { ok: false, error: "まだ解放されていないミッションです" };
        room.selection = { mission: no };
      } else {
        room.selection = { custom: clampCustom(sel.custom) };
      }
      return bump(room);
    }
    case "start":
    case "again":
    case "next": {
      if (!isHost) return { ok: false, error: "開始できるのはホストだけです" };
      if (room.game && !ended(room.game)) return { ok: false, error: "ゲーム中です" };
      if (msg.type === "next") {
        const cur = "mission" in room.selection ? room.selection.mission : 0;
        const no = Math.min(10, cur + 1);
        if (no > room.cleared + 1) return { ok: false, error: "次のミッションはまだ解放されていません" };
        room.selection = { mission: no };
      }
      const players = room.members.slice(0, 5);
      if (players.length < 2) return { ok: false, error: "2人以上そろうと開始できます" };
      const config = resolveConfig(room.selection, players.length);
      room.game = newGame(players.map((m) => ({ id: m.id, name: m.name })), config);
      return bump(room);
    }
    case "toLobby": {
      if (!isHost) return { ok: false, error: "ロビーに戻せるのはホストだけです" };
      if (room.game && !ended(room.game)) return { ok: false, error: "ゲーム中です" };
      room.game = null;
      return bump(room);
    }
    case "skip": {
      if (!isHost) return { ok: false, error: "番を飛ばせるのはホストだけです" };
      const g = room.game;
      if (!g || ended(g)) return { ok: false, error: "ゲーム中ではありません" };
      const cur = g.players[g.turn];
      if (cur.id === playerId) return { ok: false, error: "自分の番は飛ばせません" };
      if (present.has(cur.id)) return { ok: false, error: `${cur.name}さんはまだ接続中か、切れてから10秒たっていません` };
      const r = skipTurn(g, member.name);
      if (!r.ok) return r;
      room.game = r.state;
      return bump(room);
    }
    case "act": {
      if (!room.game) return { ok: false, error: "ゲームが始まっていません" };
      const r = applyAction(room.game, playerId, msg.action);
      if (!r.ok) return r;
      room.game = r.state;
      if (r.state.phase === "won" && r.state.config.mission) {
        room.cleared = Math.max(room.cleared, r.state.config.mission);
      }
      return bump(room);
    }
    default:
      return { ok: false, error: "不明な操作です" };
  }
}

function ended(g: GameState) {
  return g.phase === "won" || g.phase === "lost";
}

function bump(room: Room): Outcome {
  room.version += 1;
  room.touchedAt = Date.now();
  onChange();
  return { ok: true, room };
}

export function viewOf(room: Room, viewerId: string, connected: ReadonlySet<string>, present: ReadonlySet<string>): RoomView {
  return {
    code: room.code,
    hostId: effectiveHost(room, present),
    you: viewerId,
    members: room.members.map((m) => ({ id: m.id, name: m.name, connected: connected.has(m.id) })),
    selection: room.selection,
    cleared: room.cleared,
    game: room.game ? viewFor(room.game, room.game.players.some((p) => p.id === viewerId) ? viewerId : null) : null,
    version: room.version,
  };
}

// ---------------------------------------------------------------- 保存と復元

/** 全部屋を JSON にする（サーバー再起動で部屋が消えないように保存する） */
export function snapshot(): string {
  return JSON.stringify({ v: 1, rooms: [...rooms.values()] });
}

export function restore(json: string): number {
  const data = JSON.parse(json) as { v: number; rooms: Room[] };
  if (data.v !== 1 || !Array.isArray(data.rooms)) return 0;
  rooms.clear();
  for (const r of data.rooms) if (r && typeof r.code === "string") rooms.set(r.code, r);
  return rooms.size;
}

/** 部屋の内容が変わったら呼ばれる（保存のきっかけ） */
let onChange: () => void = () => {};
export function setOnChange(fn: () => void) {
  onChange = fn;
}

/** 長く使われていない部屋を消す */
export function sweep(maxIdleMs = 6 * 60 * 60 * 1000) {
  const now = Date.now();
  let removed = 0;
  for (const [code, r] of rooms) if (now - r.touchedAt > maxIdleMs) (rooms.delete(code), removed++);
  if (removed) onChange();
}
