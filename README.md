# ボードゲームポータル

みんなで遊べるブラウザのボードゲームを集めたポータル。ゲームを選んで部屋を作り、4文字のコードを仲間に伝えれば、別々の端末から同じ部屋で遊べる。インストールも登録もいらない。

- 対象は PC・タブレット（スマホでも遊べる）
- ポータル・ホーム・待合室の見た目は [modest-ui](https://modest-ui.com/)（npm: `mdst-ui`、MIT）
- サーバーは Node.js＋WebSocket。1つのサーバーでポータルと各ゲームを配る

## ゲーム

| ゲーム | URL | 人数 | 状態 |
|---|---|---|---|
| 解除班 オンライン | `/kaijo-han/` | 2〜5人（CPU と練習可） | 公開中 |
| （準備中） | — | — | ポータルに枠だけある |

### 解除班 オンライン

仲間のコードの数字を推理して、協力で起爆装置を止めるゲーム。ミッション1〜10、オンライン（別々の端末）とローカル（1台を回す）の両方で遊べる。

- ルール：`src/shared/rules.ts`（配る・4種類の行動・勝敗・ミッション・赤の手がかり・各自への見え方）。純粋関数でテストつき
- CPU：`src/shared/cpu.ts`。CPU 自身から見える情報（自分のコード、切断済み、番号札、外したときの宣言、並び順、赤の手がかり）だけで推理する
  - オンライン：ホストが待合室で「＋ CPU ふつう／やさしい」を押すと席に座る。CPU の番はサーバーが約1.4秒おいて打つ
  - ローカル：席ごとに「人／CPU ふつう／CPU やさしい／空き」を選ぶ。人が1人なら目隠し画面は出ない
  - 勝率の目安：`node --import tsx --test src/shared/cpu.test.ts` で CPU 4人の対戦結果が出る
- ゲーム中の卓のデザイン：`public/style.css`（麻雀卓風。判断の記録は `docs/design/table-design-notes.md`）

## 構成

```
public/
  index.html            ポータル（ゲームの一覧・コードで参加）
  portal.css            ポータルとゲームのホーム・待合室で共通のレイアウト（modest-ui の上に置く）
  vendor/mdst-ui/       modest-ui（ビルド時に node_modules から写す。git には入れない）
  kaijo-han/index.html  解除班の入口
  style.css             解除班のゲーム中の見た目
  app.js                解除班のブラウザ側（ビルドで作る。git には入れない）
  assets/               キャラクター・アイテムの SVG
src/
  shared/               ルールと CPU（サーバーとブラウザの両方で使う）
  server/               HTTP＋WebSocket サーバー。部屋の管理と保存
  client/main.ts        解除班のブラウザ側
scripts/                開発サーバー、modest-ui の配置、常時起動の管理
docs/design/            世界観・キャラクター・デザインの資料
```

- 静的ファイルは `public/` から配る。`/kaijo-han` のようなゲームのフォルダは、末尾に `/` を付けた URL へ転送する（`src/server/app.ts` の `GAME_DIRS`）
- 色の設定（OS／ライト／ダーク）は `localStorage` の `kh.theme` に保存し、ポータルとゲームで共通

## ゲームを追加するとき

1. `public/<ゲーム名>/index.html` を作る。modest-ui と `portal.css` を読み込み、上のバー（ポータルへのリンク・現在地・色の切り替え）をそろえる
2. `src/server/app.ts` の `GAME_DIRS` にフォルダを足す
3. `public/index.html` の準備中の枠を、ゲームのカードに差し替える
4. 部屋や通信が要るなら、解除班の `src/server/` を参考にする（今は解除班専用なので、共通化はゲームが2本になったときに考える）

## 開発

```bash
npm install
npm run dev      # ブラウザ側の監視ビルド＋サーバー
npm test         # ルール・CPU・サーバーのテスト
npm run typecheck
```

開発サーバーは http://localhost:8788 （部屋の保存先は `data/dev-rooms.json`）。トップ `/` がポータル、解除班は `/kaijo-han/`。

`npm run build:client` は、modest-ui を `public/vendor/` に写してから、解除班のブラウザ側を `public/app.js` に束ねる。

## 本番（この Mac で常時起動）

LaunchAgent（`com.kaijo-han`）でログイン時に起動し、落ちても自動で再起動する。ポートは 8787、部屋の保存先は `data/rooms.json`、ログは `~/Library/Logs/kaijo-han.log`。

```bash
scripts/service.sh install   # ビルドして登録・起動
scripts/service.sh restart   # コードを更新したら、ビルドし直して再起動
scripts/service.sh status    # 状態とログ
scripts/service.sh stop      # 止めて登録を外す
```

- 公開は Tailscale Funnel（443 → 127.0.0.1:8787）
- 部屋の状態は保存されるので、サーバーを再起動しても続きから遊べる（保存先は環境変数 `DATA_FILE` で変更可）
- のちに Cloudflare（Workers＋Durable Objects）へ移す予定

## ライセンス

- modest-ui：MIT（`public/vendor/mdst-ui/LICENSE.txt` として一緒に配る）
