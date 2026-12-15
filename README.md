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

開発サーバーは http://localhost:8788 （保存先 `data/dev-rooms.json`）。トップ `/` はボードゲームポータル、解除班は `/kaijo-han/`。

ポータルとホーム・待合室の見た目は [modest-ui](https://modest-ui.com/)（npm: `mdst-ui`、MIT）。`npm run build:client` で `public/vendor/` に写して配ります。ゲーム中の卓は `public/style.css` の独自デザインです。

## CPU プレイヤー

- オンライン：ホストがロビーで「＋ CPU（ふつう／やさしい）」を押すと席に座る。CPU の番はサーバーが約1.4秒おいて打つ
- ローカル：席ごとに「人／CPU ふつう／CPU やさしい／空き」を選ぶ。人が1人なら目隠し画面は出ない
- CPU は自分から見える情報（自分のコード、切断済み、番号札、外したときの宣言、並び順）だけで推理する（`src/shared/cpu.ts`）
- 勝率の目安は `node --import tsx --test src/shared/cpu.test.ts` で CPU 4人の対戦結果が出る

## 本番（この Mac で常時起動）

LaunchAgent（`com.kaijo-han`）でログイン時に起動し、落ちても自動で再起動する。ポートは 8787、保存先は `data/rooms.json`、ログは `~/Library/Logs/kaijo-han.log`。

```bash
scripts/service.sh install   # ビルドして登録・起動
scripts/service.sh restart   # コードを更新したら、ビルドし直して再起動
scripts/service.sh status    # 状態とログ
scripts/service.sh stop      # 止めて登録を外す
```

公開は Tailscale Funnel（443 → 127.0.0.1:8787）。

部屋の状態は `data/rooms.json` に保存され、サーバーを再起動しても続きから遊べる（保存先は環境変数 `DATA_FILE` で変更可）。

## 公開

当面は Tailscale で公開する（例：`tailscale serve 8787`、外部公開なら `tailscale funnel 8787`）。
のちに Cloudflare（Workers＋Durable Objects）へ移す予定。
