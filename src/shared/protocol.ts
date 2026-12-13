// クライアントとサーバーがやりとりするメッセージの型。
// ルール処理（純粋関数）は src/shared/ に置き、Cloudflare Durable Objects へ移すときもそのまま使えるようにする。

export type ClientMessage =
  | { type: "ping" };

export type ServerMessage =
  | { type: "hello"; serverTime: number }
  | { type: "pong" };
