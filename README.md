# 解除班 オンライン（Kaijo-han）

2〜5人が別々の端末から同じ部屋に入り、仲間のコードの数字を推理して協力で爆弾を解除するブラウザゲーム。

## 構成

- `src/server/` … Node.js の HTTP＋WebSocket サーバー（部屋の管理、手番の検証）
- `src/shared/` … ルール処理とメッセージ型（画面描画から分けた純粋関数）
- `public/` … ブラウザ側（1枚の HTML）

## 開発

```bash
npm install
npm run dev
```

http://localhost:8787 を開く。

## 公開

当面は Tailscale で公開する（例：`tailscale serve 8787`、外部公開なら `tailscale funnel 8787`）。
のちに Cloudflare（Workers＋Durable Objects）へ移す予定。
