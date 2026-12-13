# 解除班 オンライン（Kaijo-han）

2〜5人が別々の端末から同じ部屋に入り、仲間のコードの数字を推理して協力で爆弾を解除するブラウザゲーム。

## 構成

- `src/shared/rules.ts` … ルール処理（配る・4種類の行動・勝敗・ミッション1〜10・見え方）。純粋関数でテストつき
- `src/server/` … HTTP＋WebSocket サーバー。部屋はメモリに持ち、各自には自分の手札だけを送る
- `src/client/main.ts` … ブラウザ側（esbuild で `public/app.js` に束ねる）。ローカルモードも同じルール処理を使う
- `public/` … `index.html`、キャラ・アイテムの SVG（`assets/`）、デザインモック（`mock/`）
- `docs/design/` … 世界観・キャラクター・アイテムの設定

## 開発

```bash
npm install
npm run dev      # ブラウザ側の監視ビルド＋サーバー
npm test         # ルールのテスト
```

http://localhost:8787 を開く。本番用は `npm run build && npm start`。

部屋の状態は `data/rooms.json` に保存され、サーバーを再起動しても続きから遊べる（保存先は環境変数 `DATA_FILE` で変更可）。

## 公開

当面は Tailscale で公開する（例：`tailscale serve 8787`、外部公開なら `tailscale funnel 8787`）。
のちに Cloudflare（Workers＋Durable Objects）へ移す予定。
