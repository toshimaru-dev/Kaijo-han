// クライアントとサーバーがやりとりするメッセージの型。
import type { Action, CustomSettings, GameView } from "./rules.js";
import type { CpuLevel } from "./cpu.js";

export type Selection = { mission: number } | { custom: CustomSettings };

export type ClientMessage =
  | { type: "hello"; playerId: string; room?: string }
  | { type: "create"; name: string }
  | { type: "join"; code: string; name: string }
  | { type: "leave" }
  | { type: "select"; selection: Selection }
  | { type: "start" }
  | { type: "act"; action: Action }
  | { type: "again" }
  | { type: "next" }
  | { type: "toLobby" }
  | { type: "ping" }
  | { type: "skip" }
  | { type: "addCpu"; level: CpuLevel }
  | { type: "removeCpu"; id: string };

export interface MemberView {
  id: string;
  name: string;
  connected: boolean;
  /** CPU なら強さ */
  cpu?: CpuLevel;
}

export interface RoomView {
  code: string;
  hostId: string;
  you: string;
  members: MemberView[];
  selection: Selection;
  cleared: number;
  game: GameView | null;
  version: number;
}

export type ServerMessage =
  | { type: "room"; room: RoomView }
  | { type: "left" }
  | { type: "pong" }
  | { type: "error"; message: string };
