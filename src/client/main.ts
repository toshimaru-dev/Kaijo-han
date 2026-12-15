// 解除班 オンライン：ブラウザ側。ルール処理は shared/rules.ts を使い、ここでは描画と入力だけを扱う。
import {
  MISSIONS, applyAction, clampCustom, newGame, resolveConfig, tokenLabel, viewFor,
  type Action, type GameState, type GameView, type PlayerView, type WireView, type CustomSettings,
} from "../shared/rules.js";
import { CHARACTERS } from "../shared/characters.js";
import { CPU_LEVEL_LABEL, chooseAction, cpuLabel, cpuLevelOf, type CpuLevel } from "../shared/cpu.js";
import type { RoomView, Selection, ServerMessage, ClientMessage } from "../shared/protocol.js";

// ---------------------------------------------------------------- 状態

type Tab = "ask" | "double" | "solo" | "red";

type SeatKind = "human" | CpuLevel | "";
const CPU_NAMES = ["ロボ", "ピコ", "ネジ", "カチ", "ボルト"];
const CPU_DELAY_MS = 1100;
const isCpu = (id: string) => cpuLevelOf(id) !== null;

interface LocalGame {
  game: GameState;
  names: string[];
  selection: Selection;
  revealed: boolean;
}

const S = {
  playerId: getPlayerId(),
  name: localStorage.getItem("kh.name") ?? "",
  codeInput: (new URLSearchParams(location.search).get("code") ?? "").toUpperCase().slice(0, 4),
  localNames: (JSON.parse(localStorage.getItem("kh.localNames") ?? "null") as string[] | null) ?? ["", "", "", "", ""],
  /** ローカルの各席：人 か CPU（強さ） */
  localKinds: (JSON.parse(localStorage.getItem("kh.localKinds") ?? "null") as SeatKind[] | null) ?? ["human", "normal", "normal", "", ""],
  localCleared: Number(localStorage.getItem("kh.localCleared") ?? 0),
  localSelection: { mission: 1 } as Selection,
  room: null as RoomView | null,
  local: null as LocalGame | null,
  net: "connecting" as "connecting" | "online" | "offline",
  tab: "ask" as Tab,
  mine: null as number | null,
  targets: [] as number[],
  toast: "",
  homeError: "",
  lastGameKey: "",
  pending: false,
  flash: { seq: 0, at: 0 },
  /** スマホで大きく見せる仲間（席の番号）。null なら自動 */
  focus: null as number | null,
  /** 自分の番になった時刻（手番の切り替わり演出に使う） */
  turnInAt: 0,
  /** 結果画面に入った時刻と、そのゲームの印（演出を一度だけにする） */
  resultAt: 0,
  resultKey: "",
  theme: (localStorage.getItem("kh.theme") ?? "os") as "os" | "light" | "dark",
};

// ポータルの「コードで参加」から来たときは、コードを入れた状態で始める（URL からは消す）
if (location.search.includes("code=")) history.replaceState(null, "", location.pathname);

const wideMq = window.matchMedia("(min-width: 960px)");
const isWide = () => wideMq.matches;
wideMq.addEventListener("change", () => render());
// 幅で1段の本数が変わるので、窓の大きさを変えたら描き直す
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => render(), 150);
});

const FLASH_MS = 2400;

function getPlayerId(): string {
  let id = localStorage.getItem("kh.playerId");
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    id = Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("kh.playerId", id);
  }
  return id;
}

// ---------------------------------------------------------------- 通信

let ws: WebSocket | null = null;
let retry = 0;
let connectTimer: number | undefined;
let retryTimer: number | undefined;
let pongTimer: number | undefined;
let pendingTimer: number | undefined;

function connect() {
  clearTimeout(retryTimer);
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const sock = new WebSocket(`${proto}://${location.host}/ws`);
  ws = sock;
  if (S.net !== "offline") S.net = "connecting";
  clearTimeout(connectTimer);
  connectTimer = window.setTimeout(() => {
    if (sock.readyState !== WebSocket.OPEN) {
      S.net = "offline";
      render();
      sock.close();
    }
  }, 10_000);
  sock.onopen = () => {
    clearTimeout(connectTimer);
    retry = 0;
    S.net = "online";
    sock.send(JSON.stringify({ type: "hello", playerId: S.playerId, room: localStorage.getItem("kh.room") ?? undefined }));
    render();
  };
  sock.onmessage = (e) => onServer(JSON.parse(e.data) as ServerMessage);
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    clearTimeout(pongTimer);
    if (S.net === "online") S.net = "connecting";
    setPending(false);
    render();
    // 0.5秒, 1秒, 2秒, 4秒, 8秒… と間隔をあけてつなぎ直す
    const delay = Math.min(8000, 500 * 2 ** retry);
    retry = Math.min(retry + 1, 5);
    retryTimer = window.setTimeout(connect, delay);
  };
}

/** つながっているか確かめ、返事がなければすぐつなぎ直す（スマホの復帰時など） */
function checkConnection() {
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    retry = 0;
    connect();
    return;
  }
  if (ws.readyState !== WebSocket.OPEN) return;
  const sock = ws;
  sock.send(JSON.stringify({ type: "ping" }));
  clearTimeout(pongTimer);
  pongTimer = window.setTimeout(() => {
    if (ws === sock) {
      sock.close();
      // close イベントが遅れても待たずにつなぎ直す
      ws = null;
      retry = 0;
      S.net = "connecting";
      render();
      connect();
    }
  }, 3000);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkConnection();
});
window.addEventListener("online", () => checkConnection());
window.addEventListener("pageshow", (e) => {
  if ((e as PageTransitionEvent).persisted) checkConnection();
});

function sendMsg(m: ClientMessage): boolean {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(m));
    return true;
  }
  toast("サーバーにつながっていません。つなぎ直しています…");
  checkConnection();
  return false;
}

/** 行動を送ってから返事が来るまでは、確定ボタンを押せないようにする */
function setPending(on: boolean) {
  S.pending = on;
  clearTimeout(pendingTimer);
  if (on) pendingTimer = window.setTimeout(() => {
    S.pending = false;
    render();
  }, 8000);
}

function onServer(m: ServerMessage) {
  if (m.type === "pong") {
    clearTimeout(pongTimer);
    return;
  }
  if (m.type === "room") {
    // 古い状態が後から届いたら無視する
    if (S.room && S.room.code === m.room.code && m.room.version < S.room.version) return;
    const prev = S.room?.game ?? null;
    S.room = m.room;
    S.local = null;
    localStorage.setItem("kh.room", m.room.code);
    setPending(false);
    noticeChanges(prev, m.room.game);
    syncSelectionReset(m.room.game);
  } else if (m.type === "left") {
    S.room = null;
    setPending(false);
    localStorage.removeItem("kh.room");
    document.title = BASE_TITLE;
  } else if (m.type === "error") {
    setPending(false);
    toast(m.message);
  }
  render();
}

const BASE_TITLE = document.title;

/** 盤面の変化を知らせる：仲間の行動の結果、自分の番が来たこと */
function noticeChanges(prev: GameView | null, next: GameView | null) {
  if (!next) {
    document.title = BASE_TITLE;
    return;
  }
  // 同じゲームの続きか（新しいゲームなら通知しない）
  const sameGame = !!prev && next.logSeq >= prev.logSeq && !!prev.log[0] &&
    next.log.some((l) => l.n === prev.log[0].n && l.text === prev.log[0].text);
  if (sameGame && next.logSeq > prev!.logSeq) {
    S.flash = { seq: next.logSeq, at: Date.now() };
    window.setTimeout(render, FLASH_MS + 50);
    const actor = next.lastAction?.actor;
    const turnNow = next.me >= 0 && next.turn === next.me && next.phase !== "won" && next.phase !== "lost";
    if (actor !== undefined && actor !== next.me && next.log[0]) toast(next.log[0].text + (turnNow ? "｜あなたの番です" : ""));
  }
  const ended = next.phase === "won" || next.phase === "lost";
  const myTurn = next.me >= 0 && next.turn === next.me && !ended;
  const wasMyTurn = sameGame && prev!.me >= 0 && prev!.turn === prev!.me && prev!.phase !== "won" && prev!.phase !== "lost";
  if (myTurn && !wasMyTurn) {
    S.turnInAt = Date.now();
    navigator.vibrate?.(120);
    if (!(next.lastAction && next.lastAction.actor !== next.me)) toast(next.phase === "setup" ? "番号札を出す番です" : "あなたの手番です");
  }
  document.title = myTurn ? `● あなたの番｜${BASE_TITLE}` : BASE_TITLE;
}

/** 手番や盤面が変わったら選択を解除する */
function syncSelectionReset(g: GameView | null) {
  const key = g ? `${g.logSeq}:${g.turn}:${g.phase}` : "";
  if (key !== S.lastGameKey) {
    S.lastGameKey = key;
    S.mine = null;
    S.targets = [];
    S.tab = "ask";
  }
}

let toastTimer: number | undefined;
const live = document.getElementById("live");
function toast(msg: string) {
  S.toast = msg;
  if (live) live.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    S.toast = "";
    render();
  }, 3500);
  render();
}

// ---------------------------------------------------------------- 表示の補助

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const avatar = (seat: number, cls = "") =>
  `<div class="avatar ${cls}"><img src="${CHARACTERS[seat % 5].svgPath}" alt=""></div>`;

const wireLabel = (w: { color?: string; value?: number }) =>
  w.color === "yellow" ? "黄" : w.color === "red" ? "赤" : String(w.value);

/** ローカルで目隠し画面が要るか：人が2人以上いて、人の番で、まだ本人が開いていない */
function needsBlind(L: LocalGame): boolean {
  const g = L.game;
  if (g.phase === "won" || g.phase === "lost" || L.revealed) return false;
  if (g.players.filter((p) => !isCpu(p.id)).length < 2) return false;
  return !isCpu(g.players[g.turn].id);
}

function currentGame(): GameView | null {
  if (S.local) {
    const g = S.local.game;
    const ended = g.phase === "won" || g.phase === "lost";
    const humans = g.players.filter((p) => !isCpu(p.id));
    const cur = g.players[g.turn];
    let viewer: string | null;
    if (humans.length === 1) viewer = humans[0].id; // 1人なら目隠しは要らない
    else if (ended) viewer = humans[0].id;
    else if (isCpu(cur.id)) viewer = null; // CPU の番は全員裏向きで見せる
    else viewer = S.local.revealed ? cur.id : null;
    return viewFor(g, viewer);
  }
  return S.room?.game ?? null;
}

function cutCountsView(g: GameView): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of g.players) for (const w of p.wires) if (w.cut && w.color && w.color !== "red") c[wireLabel(w)] = (c[wireLabel(w)] ?? 0) + 1;
  return c;
}

function totalOf(g: GameView, w: WireView) {
  return w.color === "yellow" ? g.config.yellow : 4;
}

function soloable(g: GameView, me: PlayerView, w: WireView): boolean {
  if (w.cut || !w.color || w.color === "red") return false;
  const lab = wireLabel(w);
  const mineSame = me.wires.filter((x) => !x.cut && x.color && wireLabel(x) === lab).length;
  return mineSame > 0 && mineSame === totalOf(g, w) - (cutCountsView(g)[lab] ?? 0);
}

function canRevealRedView(me: PlayerView) {
  const r = me.wires.filter((w) => !w.cut);
  return r.length > 0 && r.every((w) => w.color === "red");
}

function selectionSummary(sel: Selection, players: number): string {
  if ("mission" in sel) {
    const m = MISSIONS.find((x) => x.no === sel.mission)!;
    const c = resolveConfig(sel, Math.max(2, players));
    return `赤${c.red}・黄${c.yellow}・ミス許容${c.mistakeLimit}${c.turnLimit ? `・手番上限${c.turnLimit}` : ""}｜${m.summary}`;
  }
  const c = sel.custom;
  const hint = !c.red ? "" : c.redHint < 0 ? "・赤の手がかりなし" : c.redHint === 0 ? "・赤の場所が分かる" : `・赤の候補${c.red + c.redHint}か所`;
  return `青1〜${c.maxBlue}・赤${c.red}・黄${c.yellow}・ミス許容${c.mistakeLimit}${hint}`;
}

// ---------------------------------------------------------------- 画面

const app = document.getElementById("app")!;

function render() {
  const g = currentGame();
  validateSelection(g);
  const ended = !!g && (g.phase === "won" || g.phase === "lost");
  if (ended) {
    const key = `${g!.logSeq}:${g!.phase}:${g!.config.mission}`;
    if (key !== S.resultKey) {
      S.resultKey = key;
      S.resultAt = Date.now();
    }
  }
  const blind = !!S.local && needsBlind(S.local);
  let html: string;
  if (blind) html = blindScreen(); // 前の人の手札は DOM ごと外す
  else if (g && ended) html = resultScreen(g);
  else if (g) html = gameScreen(g);
  else if (S.room) html = lobbyScreen(S.room);
  else html = homeScreen();
  if (S.room && !S.local && S.net !== "online") {
    html = `<div class="netbar" role="alert">！ ${S.net === "offline" ? "サーバーにつながりません。つなぎ直しています…" : "再接続しています…"}</div>` + html;
  }
  if (S.toast) html += `<div class="toast" aria-hidden="true">${esc(S.toast)}</div>`;

  // 描き直しても、牌の列のスクロール位置は保つ（仲間ごと）
  for (const el of app.querySelectorAll<HTMLElement>("[data-scroll]")) scrollMemo.set(el.dataset.scroll!, [el.scrollLeft, el.scrollTop]);
  app.innerHTML = html;
  for (const el of app.querySelectorAll<HTMLElement>("[data-scroll]")) {
    const m = scrollMemo.get(el.dataset.scroll!);
    if (m) {
      el.scrollLeft = m[0];
      el.scrollTop = m[1];
    }
  }
  // ホーム・ロビーは modest-ui の画面（幅いっぱい）
  app.classList.toggle("plain", !g && !blind);
  // ゲーム中の広い画面は2列
  app.classList.toggle("wide", !!g && !ended && !blind && isWide());
  // 通知が固定の操作欄に重ならないよう、操作欄の高さを渡す
  const dock = !isWide() ? app.querySelector<HTMLElement>(".m-game .dock") : null;
  document.documentElement.style.setProperty("--dock-h", dock ? `${dock.offsetHeight}px` : "0px");
}

const scrollMemo = new Map<string, [number, number]>();

/** 盤面が変わって無効になった選択を取り消す */
function validateSelection(g: GameView | null) {
  if (!g || g.me < 0) return;
  const me = g.players[g.me];
  if (S.mine !== null && !me.wires.some((w) => w.id === S.mine && !w.cut)) S.mine = null;
  const live = new Set(g.players.flatMap((p) => p.wires.filter((w) => !w.cut).map((w) => w.id)));
  if (S.targets.some((id) => !live.has(id))) S.targets = S.targets.filter((id) => live.has(id));
}

/** ホームとロビー共通の枠（modest-ui）。上にポータルへのパンくずと色の切り替え */
function shell(current: string, body: string): string {
  const crumbs = current
    ? `<li><span>解除班</span></li><li><span aria-current="page">${esc(current)}</span></li>`
    : `<li><span aria-current="page">解除班</span></li>`;
  return `<div class="mdst-ui shell">
    <header class="shell-head">
      <a class="brand" href="/"><svg viewBox="0 0 18 18" aria-hidden="true"><rect x="1" y="1" width="7" height="7" fill="currentColor"/><rect x="10" y="1" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="1" y="10" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="10" y="10" width="7" height="7" fill="currentColor"/></svg>ボードゲームポータル</a>
      <nav class="mdst-breadcrumbs mdst-breadcrumbs--arrow" aria-label="現在地"><ol>${crumbs}</ol></nav>
      <span class="grow"></span>
      ${themeHtml()}
    </header>
    <main class="shell-main">${body}</main>
  </div>`;
}

function themeHtml(): string {
  const b = (v: typeof S.theme, lab: string) =>
    `<button class="mdst-button mdst-button--sm" data-act="theme:${v}" aria-pressed="${S.theme === v}">${lab}</button>`;
  return `<div class="theme-switch" role="group" aria-label="画面の色"><span class="lab">色</span>${b("os", "OS")}${b("light", "ライト")}${b("dark", "ダーク")}</div>`;
}

function howTo(): string {
  return `<details class="mdst-details mdst-details--section"><summary>遊び方</summary><div class="howto-body">
    <p>全員のコードは配られた時点で小さい順に並んでいます。自分のコードは見えますが、仲間のコードは見えません。</p>
    <p><strong>指して聞く</strong>：自分のコードを1本選び、仲間のコードを1本指して「同じ数字？」と聞きます。同じなら2本とも切断。違えば起爆装置が1つ進み、指したコードに正しい番号札がつきます。<strong>赤を指すと即爆発</strong>。</p>
    <p><strong>ダブル探知</strong>（1人1回）：同じ仲間のコードを2本指して聞けます。<strong>ソロ切断</strong>：ある数字の残りが全部自分の手元にあれば、まとめて切れます。<strong>赤を公開</strong>：残りが赤だけになったら使えます。</p>
    <p><strong>並び順</strong>：赤と黄は数字の間（たとえば3と4の間）に入ります。ミッションによっては「赤 3〜4」のように赤の場所や候補が上に出ます。</p>
    <p>赤以外のコードを全部切れば成功。自分の数字をそのまま口に出すのは禁止、相談は自由です。</p>
  </div></details>`;
}

function homeScreen(): string {
  const net =
    S.net === "online" ? "" : S.net === "connecting" ? "サーバーに接続しています…" : "サーバーに接続できません。1台で遊ぶことはできます";
  const seats = S.localNames
    .map((n, i) => {
      const kind = S.localKinds[i] ?? "";
      const opt = (v: SeatKind, lab: string) => `<option value="${v}" ${kind === v ? "selected" : ""}>${lab}</option>`;
      const ph = kind === "" ? "空き" : kind === "human" ? `プレイヤー${i + 1}の名前` : `${CPU_NAMES[i]}（CPU）`;
      return `<span class="no">${i + 1}</span>
        <input data-bind="local:${i}" maxlength="12" placeholder="${ph}" aria-label="席${i + 1}の名前" value="${esc(n)}" ${kind === "" ? "disabled" : ""}>
        <select data-kind="${i}" aria-label="席${i + 1}の種類">${opt("human", "人")}${opt("normal", "CPU ふつう")}${opt("easy", "CPU やさしい")}${opt("", "空き")}</select>`;
    })
    .join("");
  const players = Math.max(2, S.localKinds.filter(Boolean).length);
  return shell("", `
    <section class="kh-hero">
      <div class="grow page-head">
        <h1>解除班 オンライン</h1>
        <p>2〜5人で声を持ち寄り、仲間のコードの数字を推理して起爆装置を止める協力ゲーム。</p>
      </div>
      <div class="avatars" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => avatar(i)).join("")}</div>
    </section>

    <div class="cols">
      <div class="stack-gap">
        <section class="mdst-card" aria-labelledby="online-h">
          <div class="mdst-card__header" id="online-h">オンラインで遊ぶ<span class="grow"></span>${net ? `<span class="mdst-tag mdst-warning">${S.net === "connecting" ? "接続中" : "未接続"}</span>` : `<span class="mdst-tag mdst-success">接続中</span>`}</div>
          <div class="mdst-card__body">
            <label for="name">あなたの名前</label>
            <input id="name" data-bind="name" maxlength="12" autocomplete="nickname" value="${esc(S.name)}" placeholder="例：とし">
            <button class="mdst-button--solid full" data-act="create">部屋を作る</button>
            <div class="or">または、コードで参加</div>
            <div class="field-row">
              <input id="code" class="code-input" data-bind="codeInput" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="K7QM" aria-label="ルームコード（4文字）" value="${esc(S.codeInput)}">
              <button data-act="join">参加</button>
            </div>
            ${S.homeError ? `<p class="note err" role="alert">${esc(S.homeError)}</p>` : ""}
            ${net ? `<p class="note">${esc(net)}</p>` : ""}
          </div>
        </section>
        ${howTo()}
      </div>

      <section class="mdst-card" aria-labelledby="local-h">
        <div class="mdst-card__header" id="local-h">1台で遊ぶ<span class="grow"></span><span class="note">CPU と練習もできます</span></div>
        <div class="mdst-card__body">
          <div class="seats">${seats}</div>
          <h3 style="margin-top:var(--mdst-space-5)">ミッション</h3>
          ${missionPicker(S.localSelection, S.localCleared, true, "lsel", players)}
        </div>
        <div class="mdst-card__footer actions"><span class="note">${esc(selectionSummary(S.localSelection, players))}</span><span class="grow"></span>
          <button class="mdst-button--solid" data-act="local-start">${players}人で開始</button></div>
      </section>
    </div>`);
}

function missionPicker(sel: Selection, cleared: number, editable: boolean, prefix: string, players: number): string {
  const name = `${prefix}-mission`;
  const card = (act: string, on: boolean, locked: boolean, num: string, title: string, sub: string, tag: string) =>
    `<label class="mdst-radio-card"><input type="radio" class="mdst-input" name="${name}" ${on ? "checked" : ""} ${!editable || locked ? "disabled" : ""} ${editable && !locked ? `data-act="${act}"` : ""}>
      <span class="num">${num}</span><span class="txt"><b>${esc(title)}</b><small>${esc(sub)}</small>${tag}</span></label>`;
  const rows = MISSIONS.map((m) => {
    const on = "mission" in sel && sel.mission === m.no;
    const locked = m.no > cleared + 1;
    const tag = m.no <= cleared ? `<span class="mdst-tag mdst-tag--sm mdst-success">クリア</span>` : locked ? `<span class="mdst-tag mdst-tag--sm mdst-tag--muted">未解放</span>` : "";
    return card(`${prefix}:m:${m.no}`, on, locked, String(m.no), m.name, m.summary, tag);
  });
  const isCustom = "custom" in sel;
  rows.push(card(`${prefix}:custom`, isCustom, false, "★", "カスタム設定", "本数やミスの許容を自分で決める", ""));
  let custom = "";
  if (isCustom && editable) {
    const c = sel.custom;
    const field = (k: keyof CustomSettings, lab: string, min: number, max: number) =>
      `<label>${lab}<input type="number" inputmode="numeric" min="${min}" max="${max}" data-custom="${prefix}:${k}" value="${c[k]}"></label>`;
    const hintOpts: [number, string][] = [[0, "場所が分かる"], [1, "候補 +1か所"], [2, "候補 +2か所"], [3, "候補 +3か所"], [-1, "なし"]];
    custom = `<fieldset><legend>カスタム設定</legend><div class="custom-fields">
      ${field("maxBlue", "青の最大", 6, 12)}${field("red", "赤", 0, 3)}${field("yellow", "黄", 0, 4)}${field("mistakeLimit", "ミス許容", 1, 8)}
      <label class="wide">赤の手がかり<select data-custom="${prefix}:redHint">${hintOpts.map(([v, l]) => `<option value="${v}" ${c.redHint === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    </div></fieldset>`;
  }
  return `<div class="missions" role="radiogroup" aria-label="ミッション">${rows.join("")}</div>${custom}`;
}

function lobbyScreen(r: RoomView): string {
  const host = r.hostId === r.you;
  const n = r.members.length;
  const tag = (t: string, cls = "") => `<span class="mdst-tag mdst-tag--sm ${cls}">${t}</span>`;
  const rows = r.members
    .map((m, i) => {
      const tags = [
        m.id === r.hostId ? tag("ホスト", "mdst-tag--solid") : "",
        m.id === r.you ? tag("あなた") : "",
        m.cpu ? tag(`CPU・${CPU_LEVEL_LABEL[m.cpu]}`, "mdst-tag--subtle") : "",
        i >= 5 ? tag("観戦", "mdst-tag--muted") : "",
        m.connected ? "" : tag("接続待ち", "mdst-warning"),
      ].join("");
      const op = m.cpu && host ? `<button class="mdst-button mdst-button--sm mdst-button--borderless" data-act="rmcpu:${esc(m.id)}" aria-label="${esc(m.name)}を外す">外す</button>` : "";
      return `<tr><td><div class="who">${avatar(i)}<strong>${esc(m.name)}</strong></div></td><td><div class="tags">${tags}</div></td><td style="text-align:end">${op}</td></tr>`;
    })
    .join("");
  const waiting = n < 5 ? `<tr class="wait"><td colspan="3">あと${5 - n}人まで参加できます。コードを仲間に伝えてください</td></tr>` : "";
  const startLabel = n < 2 ? "2人以上で開始できます" : `${Math.min(n, 5)}人で開始`;
  return shell("待合室", `
    <div class="cols">
      <div class="stack-gap">
        <section class="mdst-card" aria-labelledby="code-h">
          <div class="mdst-card__header" id="code-h">ルームコード</div>
          <div class="mdst-card__body">
            <div class="room-code"><span class="code" aria-label="ルームコード ${esc(r.code.split("").join(" "))}">${esc(r.code)}</span>
              <button data-act="copy">コードをコピー</button></div>
            <p class="note">ポータルの「コードで参加」か、解除班のページでこのコードを入れると参加できます。</p>
          </div>
        </section>
        <section class="mdst-card mdst-card--flush" aria-labelledby="mem-h">
          <div class="mdst-card__header" id="mem-h">参加者<span class="mdst-badge">${n}</span><span class="grow"></span>
            ${host && n < 5 ? `<button class="mdst-button mdst-button--sm" data-act="addcpu:normal">＋ CPU ふつう</button><button class="mdst-button mdst-button--sm" data-act="addcpu:easy">＋ CPU やさしい</button>` : ""}</div>
          <div class="mdst-card__body"><table class="mdst-table members"><thead><tr><th>名前</th><th>役割</th><th></th></tr></thead><tbody>${rows}${waiting}</tbody></table></div>
        </section>
        ${n > 5 ? `<p class="note">6人目以降は観戦になります。</p>` : ""}
        ${howTo()}
      </div>

      <section class="mdst-card" aria-labelledby="ms-h">
        <div class="mdst-card__header" id="ms-h">ミッション<span class="grow"></span>${host ? "" : `<span class="note">ホストが選びます</span>`}</div>
        <div class="mdst-card__body">${missionPicker(r.selection, r.cleared, host, "rsel", n)}</div>
        <div class="mdst-card__footer actions">
          <button class="mdst-button--borderless" data-act="leave">部屋から出る</button>
          <span class="note">${esc(selectionSummary(r.selection, Math.max(2, n)))}</span><span class="grow"></span>
          ${host ? `<button class="mdst-button--solid" data-act="start" aria-disabled="${n < 2}">${startLabel}</button>` : `<span class="note">ホストの開始を待っています</span>`}
        </div>
      </section>
    </div>`);
}

// ---------------------------------------------------------------- ゲーム画面の部品

/** 波形（架空の会話補助具）。緊張が高いほど振れ幅が大きい */
function waveSvg(level: number, cls = ""): string {
  const amp = 3 + Math.max(0, Math.min(1, level)) * 9;
  const pts: string[] = [];
  for (let x = 0; x <= 200; x += 5) {
    const env = Math.sin((x / 200) * Math.PI);
    const y = 20 + amp * env * Math.sin(x / 9) * (0.7 + 0.3 * Math.sin(x / 23));
    pts.push(`${x},${y.toFixed(1)}`);
  }
  return `<svg class="wave ${cls}" viewBox="0 -4 200 48" aria-hidden="true"><path class="base" d="M0,20 H200"/><path d="M${pts.join(" L")}"/></svg>`;
}

const tension = (g: GameView) => (g.config.mistakeLimit ? g.mistakes / g.config.mistakeLimit : 0);

function stripHtml(g: GameView, wide: boolean): string {
  const c = cutCountsView(g);
  const cells: string[] = [];
  const cell = (lab: string, n: number, total: number, name: string) => {
    const done = n >= total;
    return `<span class="cell ${done ? "done" : ""}" aria-label="${name} ${n}/${total}${done ? " 完了" : ""}"><b>${lab}</b>${n}/${total}${done ? " ✓" : ""}</span>`;
  };
  for (let v = 1; v <= g.config.maxBlue; v++) cells.push(cell(String(v), c[String(v)] ?? 0, 4, `${v}`));
  if (g.config.yellow > 0) cells.push(cell("黄", c["黄"] ?? 0, g.config.yellow, "黄"));
  const cols = wide || cells.length <= 6 ? cells.length : Math.ceil(cells.length / 2);
  const lim = g.config.mistakeLimit;
  const fuse = Array.from({ length: lim }, (_, i) => `<i class="${i < g.mistakes ? "on" : ""}"></i>`).join("");
  const leftMiss = lim - g.mistakes;
  const warn = leftMiss === 1 ? `<span class="warn">！ あと1回</span>` : "";
  let turns: string;
  if (g.config.turnLimit !== null) {
    const rest = g.config.turnLimit - g.turnsUsed;
    turns = `<span class="turns">残り <b>${rest}</b>手${rest <= g.players.length ? ` <span class="warn">！</span>` : ""}</span>`;
  } else turns = `<span class="turns">${g.turnsUsed}手目</span>`;
  const title = g.config.mission ? `M${g.config.mission} ${g.config.name}` : "カスタム";
  return `<header class="status">
    <div class="status-top"><b>${esc(title)}</b>
      <span class="gauge" role="img" aria-label="起爆装置 ${g.mistakes}/${lim}${leftMiss === 1 ? "、あと1回で爆発" : ""}">${fuse}<span style="margin-left:4px">${g.mistakes}/${lim}</span>${warn}</span>
      ${turns}</div>
    <div class="counts" style="grid-template-columns:repeat(${cols},1fr)" aria-label="数字ごとの切断数">${cells.join("")}</div>
    ${redHintHtml(g)}
    ${g.log[0] ? `<div class="last">直前：${esc(g.log[0].text)}</div>` : ""}
  </header>`;
}

/** 赤の手がかり。「3〜4」は 3 と 4 の間（並び順でその位置に入る） */
function redHintHtml(g: GameView): string {
  const red = g.config.red;
  if (!red) return "";
  const gaps = g.redGaps ?? [];
  const hint = g.config.redHint ?? { kind: "none" };
  // 同じすき間に複数あるときは「×2」とまとめる
  const uniq = [...new Set(gaps)];
  const times = (gp: number) => gaps.filter((x) => x === gp).length;
  const chip = (gp: number) => `<span class="gap">${gp}〜${gp + 1}${times(gp) > 1 ? ` ×${times(gp)}` : ""}</span>`;
  let body: string;
  let aria: string;
  if (hint.kind === "exact" && gaps.length) {
    body = `${uniq.map(chip).join("")}<span class="rh-note">の間</span>`;
    aria = `赤${red}本：${uniq.map((x) => `${x}と${x + 1}の間${times(x) > 1 ? `に${times(x)}本` : ""}`).join("、")}`;
  } else if (hint.kind === "among" && gaps.length) {
    body = `${uniq.map(chip).join("")}<span class="rh-note">のどこかに${red}本</span>`;
    aria = `赤${red}本：${uniq.map((x) => `${x}と${x + 1}の間`).join("、")}のどこか`;
  } else {
    body = `<span class="rh-note">場所の手がかりなし</span>`;
    aria = `赤${red}本：場所の手がかりなし`;
  }
  return `<div class="redhint" aria-label="${esc(aria)}"><b>赤 ${red}本</b>${body}</div>`;
}

function flashing(g: GameView, id: number): boolean {
  return !!g.lastAction && g.lastAction.wires.includes(id) && S.flash.seq === g.logSeq && Date.now() - S.flash.at < FLASH_MS;
}

interface TileOpts { owner: PlayerView; pos: number; own: boolean; pick: boolean; sel: boolean; flash?: "ok" | "ng" | "info" }

function tileHtml(w: WireView, o: TileOpts): string {
  const known = !!w.color;
  let cls = "tile";
  let face = "";
  if (known) {
    cls += w.color === "blue" ? " b" : w.color === "yellow" ? " y" : " r";
    face = wireLabel(w);
  } else if (w.token && w.token.kind !== "parity") {
    cls += w.token.kind === "yellow" ? " y" : " b";
    face = tokenLabel(w.token);
  } else {
    cls += " back";
  }
  if (w.cut) cls += " cut";
  if (o.pick) cls += " pick";
  if (o.pick && (o.own ? S.mine === null : S.mine !== null)) cls += " hint";
  if (o.sel) cls += " sel";
  if (o.flash) cls += ` fx-${o.flash}${Date.now() - S.flash.at < 450 ? " fx-now" : ""}`;
  const tag = w.token ? `<span class="tag">札${w.token.kind === "parity" ? " " + tokenLabel(w.token) : ""}</span>` : "";
  const mark = o.flash ? `<span class="mark" aria-hidden="true">${o.flash === "ok" ? "✓" : o.flash === "ng" ? "！" : "・"}</span>` : "";
  const chk = o.sel ? `<span class="chk" aria-hidden="true">✓</span>` : "";
  const cutlab = w.cut ? `<span class="cutlab">切済</span>` : "";
  // 読み上げ：席名、小さい方から何本目、見えている情報だけ（伏せた値は含めない）
  const what = known
    ? `${w.color === "blue" ? "青" : ""}${face}`
    : w.token
      ? `裏向き、番号札 ${tokenLabel(w.token)}`
      : "裏向き";
  const state = [w.cut ? "切断済み" : "", o.sel ? "選択中" : "", o.flash === "ok" ? "直前に当たり" : o.flash === "ng" ? "直前に外れ" : ""].filter(Boolean).join("、");
  const label = `${o.own ? "自分" : o.owner.name}の小さい方から${o.pos + 1}本目：${what}${state ? "、" + state : ""}`;
  const attrs = o.pick ? `data-act="wire:${w.id}" aria-pressed="${o.sel}"` : `aria-disabled="true"`;
  return `<button class="${cls}" ${attrs} aria-label="${esc(label)}"><span class="v">${esc(face)}</span>${tag}${cutlab}${mark}${chk}</button>`;
}

function myRole(g: GameView): { me: PlayerView | null; myTurn: boolean } {
  const me = g.me >= 0 ? g.players[g.me] : null;
  return { me, myTurn: !!me && g.turn === g.me };
}

/** サーバーにつながっていないあいだは操作しない（オンラインのみ） */
const offline = () => !!S.room && !S.local && S.net !== "online";

function pickable(g: GameView, w: WireView, own: boolean): boolean {
  const { me, myTurn } = myRole(g);
  if (!me || !myTurn || w.cut || g.phase === "won" || g.phase === "lost" || offline()) return false;
  if (g.phase === "setup") return own && w.color === "blue";
  if (S.tab === "ask") return own ? w.color !== "red" : true;
  if (S.tab === "double") {
    if (own) return w.color === "blue";
    if (S.targets.length === 0) return true;
    const owner = g.players.find((p) => p.wires.some((x) => x.id === S.targets[0]));
    return !!owner && owner.wires.some((x) => x.id === w.id);
  }
  if (S.tab === "solo") return own && soloable(g, me, w);
  return false;
}

/**
 * 牌の並べ方。perRow を超えたら折り返す（左上から右下へ小さい順）。
 * "side" は PC の左右の席：縦一列、長いときは2列
 */
type RackFit = { perRow: number } | "side";

function rackHtml(g: GameView, p: PlayerView, own: boolean, fit: RackFit = { perRow: 99 }): string {
  const tiles = p.wires
    .map((w, i) =>
      tileHtml(w, {
        owner: p, pos: i, own,
        pick: pickable(g, w, own),
        sel: S.mine === w.id || S.targets.includes(w.id),
        flash: flashing(g, w.id) ? g.lastAction!.tone : undefined,
      }),
    )
    .join("");
  const n = p.wires.length;
  const asc = !own ? `<span class="asc" aria-hidden="true">小</span>` : "";
  if (fit === "side") {
    return `<div class="rackwrap" data-scroll="p:${esc(p.id)}"><div class="rack ${n > 7 ? "side2" : ""}">${n > 7 ? "" : asc}${tiles}</div></div>`;
  }
  if (n > fit.perRow) {
    // 段数をそろえる（12本・1段6本なら 6×2、25本なら 5×5）
    const rows = Math.ceil(n / fit.perRow);
    const cols = Math.ceil(n / rows);
    return `<div class="rackwrap"><div class="rack wrap" style="--cols:${cols}">${tiles}</div></div>`;
  }
  return `<div class="rackwrap" data-scroll="p:${esc(p.id)}"><div class="rack">${asc}${tiles}</div></div>`;
}

/** 折り返すとき、仲間の席には「小→大」を見出しに出す（並びの始点が分かるように） */
const ascHint = `<span class="pill" aria-hidden="true">小→大</span>`;

function badges(g: GameView, p: PlayerView, idx: number): string {
  const turn = g.turn === idx && g.phase !== "won" && g.phase !== "lost";
  const empty = p.wires.every((w) => w.cut);
  const away = S.room && !S.local && S.room.members.find((m) => m.id === p.id)?.connected === false;
  return [
    `<span class="pill">${esc(cpuLabel(p) ?? CHARACTERS[p.seat % 5].name)}</span>`,
    turn ? `<span class="pill turn">▶ ${g.phase === "setup" ? "番号札" : "手番"}</span>` : "",
    p.usedDouble ? `<span class="pill">W済</span>` : "",
    empty ? `<span class="pill">✓ 完了</span>` : "",
    (p.claims ?? []).length
      ? `<span class="pill claim" title="外したときに口にした値。持っていることだけが分かります" aria-label="${esc(p.name)}は${p.claims.map(tokenLabel).join("、")}を持っている">宣言 ${p.claims.map((t) => esc(tokenLabel(t))).join("・")}</span>`
      : "",
    away ? `<span class="pill off">！ 接続待ち</span>` : "",
  ].join("");
}

function seatHtml(g: GameView, idx: number, extraCls = "", fit: RackFit = { perRow: 99 }): string {
  const p = g.players[idx];
  const own = idx === g.me;
  const turn = g.turn === idx && g.phase !== "won" && g.phase !== "lost";
  const who = own ? `${esc(p.name)}（あなた）` : esc(p.name);
  const wrapped = fit === "side" ? p.wires.length > 7 : p.wires.length > fit.perRow;
  return `<section class="seat ${turn ? "turn" : ""} ${extraCls}" aria-label="${esc(p.name)}の席">
    <div class="seat-h">${avatar(p.seat)}<b>${who}</b>${badges(g, p, idx)}${wrapped && !own ? ascHint : ""}</div>
    ${rackHtml(g, p, own, fit)}</section>`;
}

/** スマホで1段に並べる最大本数（360px 幅でも 44px 以上を保てる数） */
const PHONE_PER_ROW = 6;

type Pos = "top" | "topL" | "topR" | "left" | "right";
/** 自分を手前にした座席。手番の順に、左 → 奥 → 右 と時計回りに並べる（手番が回っても動かない） */
function seatLayout(g: GameView): { idx: number; pos: Pos }[] {
  const n = g.players.length;
  const base = g.me >= 0 ? g.me : 0;
  const others = Array.from({ length: n - 1 }, (_, k) => (base + 1 + k) % n);
  const table: Record<number, Pos[]> = { 1: ["top"], 2: ["topL", "topR"], 3: ["left", "top", "right"], 4: ["left", "topL", "topR", "right"] };
  const pos = table[others.length] ?? [];
  return others.map((idx, k) => ({ idx, pos: pos[k] }));
}

function nextNameOf(g: GameView): string {
  for (let k = 1; k < g.players.length; k++) {
    const p = g.players[(g.turn + k) % g.players.length];
    if (p.wires.some((w) => !w.cut)) return p.name;
  }
  return "";
}

function turnText(g: GameView): { who: string; next: string; mine: boolean } {
  const { myTurn } = myRole(g);
  const cur = g.players[g.turn];
  if (g.phase === "setup") {
    const mode = g.config.tokenMode === "parity" ? "（偶奇だけ見せる）" : "";
    return { who: myTurn ? `▶ あなたが番号札を出す番${mode}` : `${cur.name}が番号札を選んでいます`, next: "準備中", mine: myTurn };
  }
  const nx = nextNameOf(g);
  return { who: myTurn ? "▶ あなたの手番" : `${cur.name}${isCpu(cur.id) ? "（CPU）" : ""}の手番`, next: nx ? `次：${nx}` : "", mine: myTurn };
}

const turnInCls = () => (Date.now() - S.turnInAt < 300 ? " turn-in" : "");

function gameScreen(g: GameView): string {
  return isWide() ? pcGame(g) : phoneGame(g);
}

function logHtml(g: GameView): string {
  return `<ol>${g.log.map((l) => `<li class="${l.tone}">${esc(l.text)}</li>`).join("")}</ol>`;
}

function quitHtml(): string {
  return S.local ? `<div class="quit"><button class="link" data-act="local-quit">ゲームをやめる</button></div>` : "";
}

function spectatorNote(g: GameView): string {
  return g.me < 0 && !S.local ? `<p class="sub" style="margin:8px 12px 0">観戦中：全員のコードは裏向きで表示されます。</p>` : "";
}

/** PC：左に卓（奥・左右・手前）、右に操作とログ */
function pcGame(g: GameView): string {
  const { me, myTurn } = myRole(g);
  const layout = seatLayout(g);
  const at = (p: Pos) => layout.filter((s) => s.pos === p);
  const topSeats = [...at("topL"), ...at("top"), ...at("topR")];
  // 奥に2席並ぶときは幅が半分なので、8本を超えたら2段にする
  // 卓が狭い幅（〜1200px）では1段の本数を減らして、横にはみ出さないようにする
  const roomy = window.innerWidth >= 1200;
  const top = topSeats.map((s) => seatHtml(g, s.idx, "", { perRow: topSeats.length > 1 ? (roomy ? 8 : 6) : roomy ? 12 : 8 })).join("");
  const side = (p: Pos) => at(p).map((s) => seatHtml(g, s.idx, "p-side", "side")).join("") || "<div></div>";
  const t = turnText(g);
  const device = `<div class="device ${t.mine ? "mine" : ""}${t.mine ? turnInCls() : ""}">
      ${waveSvg(tension(g))}
      <div class="who">${esc(t.who)}</div>
      ${t.next ? `<div class="nx">${esc(t.next)}</div>` : ""}
    </div>`;
  const meIdx = g.me >= 0 ? g.me : 0;
  return `${stripHtml(g, true)}
    <div class="p-game">
      <div>
        ${spectatorNote(g)}
        <div class="p-table felt" aria-label="卓">
          <div class="p-top">${top}</div>
          <div class="p-mid">${side("left")}${device}${side("right")}</div>
          <div class="p-me">${seatHtml(g, meIdx, "", { perRow: roomy ? 12 : 10 })}</div>
        </div>
      </div>
      <aside class="p-panel">
        ${dockHtml(g, me, myTurn)}
        <section class="log" aria-label="ログ"><h2>ログ（新しい順）</h2>${logHtml(g)}</section>
        ${me && myTurn ? `<p class="keys">キー操作：<kbd>1</kbd>〜<kbd>4</kbd> 行動　<kbd>Enter</kbd> 確定　<kbd>Esc</kbd> 選び直し</p>` : ""}
        ${quitHtml()}
      </aside>
    </div>`;
}

/** スマホで、いま大きく見せる仲間（席の番号） */
function focusIdx(g: GameView): number {
  const layout = seatLayout(g);
  const ids = layout.map((s) => s.idx);
  if (S.focus !== null && ids.includes(S.focus)) return S.focus;
  if (S.targets.length) {
    const owner = g.players.findIndex((p) => p.wires.some((w) => w.id === S.targets[0]));
    if (ids.includes(owner)) return owner;
  }
  // 自分の番でなければ、手番の人を見せる
  if (ids.includes(g.turn)) return g.turn;
  return ids[0] ?? 0;
}

/** スマホ：状況 → 手番 → 座席図 → 選んだ仲間 → 自分 → 固定の操作欄 */
function phoneGame(g: GameView): string {
  const { me, myTurn } = myRole(g);
  const layout = seatLayout(g);
  const fIdx = focusIdx(g);
  const t = turnText(g);
  const flashSeat = (idx: number) =>
    g.lastAction && S.flash.seq === g.logSeq && Date.now() - S.flash.at < FLASH_MS && g.players[idx].wires.some((w) => g.lastAction!.wires.includes(w.id))
      ? ` fx-${g.lastAction.tone}`
      : "";
  const seatBtn = (s: { idx: number; pos: Pos }) => {
    const p = g.players[s.idx];
    const turn = g.turn === s.idx;
    const away = S.room && !S.local && S.room.members.find((m) => m.id === p.id)?.connected === false;
    const left = p.wires.filter((w) => !w.cut).length;
    return `<button class="sm-seat ${s.idx === fIdx ? "on" : ""}${flashSeat(s.idx)}" data-act="focus:${s.idx}" aria-pressed="${s.idx === fIdx}"
      aria-label="${esc(p.name)}のコードを見る（残り${left}本${turn ? "、手番" : ""}${away ? "、接続待ち" : ""}）">
      ${avatar(p.seat)}<span class="nm">${turn ? `<span class="tm">▶ </span>` : ""}${esc(p.name)}</span>${away ? `<span class="bad">！</span>` : ""}</button>`;
  };
  const at = (p: Pos) => layout.filter((s) => s.pos === p).map(seatBtn).join("");
  const seatmap = `<div class="seatmap felt" role="group" aria-label="仲間を選ぶ">
      <div class="sm-top">${at("topL")}${at("top")}${at("topR")}</div>
      ${layout.some((s) => s.pos === "left" || s.pos === "right") ? `<div class="sm-mid"><div class="sm-l">${at("left")}</div><div class="sm-center" aria-hidden="true">卓</div><div class="sm-r">${at("right")}</div></div>` : ""}
      <div class="sm-me">${g.me >= 0 ? "あなた" : esc(g.players[0].name)}</div>
    </div>`;
  const meIdx = g.me >= 0 ? g.me : 0;
  return `${stripHtml(g, false)}
    <div class="turnbar ${t.mine ? "mine" : ""}${t.mine ? turnInCls() : ""}">${waveSvg(tension(g))}<span class="who">${esc(t.who)}</span><span>${esc(t.next)}</span></div>
    <div class="m-game">
      <div class="m-scroll">
        ${spectatorNote(g)}
        ${seatmap}
        <div class="panelbox focus-box">${seatHtml(g, fIdx, "", { perRow: PHONE_PER_ROW })}</div>
        <div class="panelbox me-box">${seatHtml(g, meIdx, "", { perRow: PHONE_PER_ROW })}</div>
        <details class="log m-log" open><summary>ログ（新しい順）</summary>${logHtml(g)}</details>
        ${quitHtml()}
      </div>
      ${dockHtml(g, me, myTurn)}
    </div>`;
}

function stepsHtml(labels: string[], now: number): string {
  return `<ol class="steps">${labels.map((s, i) => `<li class="${i < now ? "done" : i === now ? "now" : ""}" ${i === now ? 'aria-current="step"' : ""}>${i < now ? "✓ " : `${i + 1} `}${s}</li>`).join("")}</ol>`;
}

function dockHtml(g: GameView, me: PlayerView | null, myTurn: boolean): string {
  const curP = g.players[g.turn];
  if (isCpu(curP.id) && g.phase !== "won" && g.phase !== "lost" && !myTurn) {
    return `<div class="dock"><p class="guide wait">${esc(curP.name)}（CPU）が考えています…</p></div>`;
  }
  if (!me) return "";
  if (!myTurn) {
    const away = S.room && !S.local && S.room.members.find((m) => m.id === curP.id)?.connected === false;
    const host = S.room?.hostId === S.room?.you;
    const skip = away
      ? host
        ? `<button class="secondary" data-act="skip" style="margin-top:8px">${esc(curP.name)}さんの番を飛ばす</button>`
        : `<p class="guide wait" style="margin-top:6px">戻ってこない場合は、ホストがこの番を飛ばせます。</p>`
      : "";
    return `<div class="dock"><p class="guide wait">${esc(curP.name)}の${g.phase === "setup" ? "番号札" : "手番"}を待っています。${away ? `${esc(curP.name)}さんの接続が切れています。同じ端末で開き直すと続きから戻れます。` : "相談は自由、自分の数字をそのまま言うのは禁止です。"}</p>${skip}</div>`;
  }
  const off = offline();
  const block = S.pending || off;
  const btnLabel = (t: string) => (S.pending ? "送信中…" : off ? "再接続を待っています" : t);
  if (g.phase === "setup") {
    const mode = g.config.tokenMode === "parity" ? "偶奇だけが" : "数字が";
    const sel = me.wires.find((w) => w.id === S.mine);
    const guide = sel ? `「${wireLabel(sel)}」に番号札を出します（仲間には${mode}見えます）` : `番号札を出す自分の青いコードを1本タップしてください`;
    return `<div class="dock">${stepsHtml(["自分の青", "確定"], sel ? 1 : 0)}<p class="guide">${esc(guide)}</p>
      <button class="primary" data-act="confirm" aria-disabled="${!sel || block}">${btnLabel("番号札を出す")}</button></div>`;
  }

  const doubleOk = g.config.doubleAllowed && !me.usedDouble;
  const soloOk = me.wires.some((w) => soloable(g, me, w));
  const redOk = canRevealRedView(me);
  const act = (t: Tab, lab: string, avail: boolean, key: number) =>
    `<button class="${S.tab === t ? "on" : ""} ${avail ? "" : "off"}" data-act="tab:${t}" aria-pressed="${S.tab === t}" ${off ? 'aria-disabled="true"' : ""}
      aria-label="${lab}${avail ? "" : "（今は使えません）"}、キー${key}">${lab}<small>${avail ? (t === "ask" ? "" : "✓ 使える") : "使えない"}</small></button>`;
  const acts = `<div class="acts" role="group" aria-label="行動">${act("ask", "指して聞く", true, 1)}${act("double", "ダブル探知", doubleOk, 2)}${act("solo", "ソロ切断", soloOk, 3)}${act("red", "赤を公開", redOk, 4)}</div>`;

  const mineW = me.wires.find((w) => w.id === S.mine);
  const say = mineW ? wireLabel(mineW) : "";
  const ownerOf = (id: number) => g.players.find((p) => p.wires.some((w) => w.id === id));
  let guide = "";
  let btn = "";
  let ready = false;
  let steps = "";
  if (S.tab === "ask") {
    steps = stepsHtml(["自分", "仲間", "確定"], !mineW ? 0 : S.targets.length === 0 ? 1 : 2);
    if (!mineW) guide = "自分のコードを1本選んでください（赤では聞けません）";
    else if (!S.targets.length) guide = `「${say}」を選択中。次に仲間のコードを1本`;
    else guide = `${ownerOf(S.targets[0])?.name ?? ""}のこのコードは「${say}」？`;
    btn = mineW ? `「${say}」？と聞く` : "聞く";
    ready = !!mineW && S.targets.length === 1;
  } else if (S.tab === "double") {
    steps = stepsHtml(["自分", "仲間2本", "確定"], !mineW ? 0 : S.targets.length < 2 ? 1 : 2);
    if (!g.config.doubleAllowed) guide = "このミッションではダブル探知は使えません";
    else if (me.usedDouble) guide = "ダブル探知はもう使いました";
    else if (!mineW) guide = "自分の青いコードを1本。そのあと同じ仲間のコードを2本";
    else if (S.targets.length < 2) guide = `「${say}」を選択中。同じ仲間のコードをあと${2 - S.targets.length}本`;
    else guide = `${ownerOf(S.targets[0])?.name ?? ""}のこの2本のどちらかが「${say}」？（1人1回）`;
    btn = mineW ? `2本で「${say}」？と聞く` : "2本で聞く";
    ready = doubleOk && !!mineW && S.targets.length === 2;
  } else if (S.tab === "solo") {
    steps = stepsHtml(["自分", "確定"], mineW ? 1 : 0);
    if (!soloOk) guide = "残りが全部手元にそろっている数字がないので、今は使えません";
    else if (!mineW) guide = "緑の枠のコードは、残りが全部あなたの手元にあります。1本選んでください";
    else {
      const n = me.wires.filter((w) => !w.cut && w.color && wireLabel(w) === say).length;
      guide = `「${say}」を手元から${n}本まとめて切断します`;
    }
    btn = mineW ? `「${say}」をソロ切断` : "ソロ切断";
    ready = soloOk && !!mineW;
  } else {
    steps = stepsHtml(["確認", "確定"], redOk ? 1 : 0);
    guide = redOk ? "残りは赤だけです。公開すると全員のコードが表になり、結果へ進みます" : "赤以外のコードが残っているので、今は使えません";
    btn = "赤を公開";
    ready = redOk;
  }
  return `<div class="dock">${acts}${steps}<p class="guide">${esc(guide)}</p>
    <button class="primary" data-act="confirm" aria-disabled="${!ready || block}">${btnLabel(esc(btn))}</button></div>`;
}

function blindScreen(): string {
  const L = S.local!;
  const g = L.game;
  const p = g.players[g.turn];
  const what = g.phase === "setup" ? "番号札を出す番" : "次の手番";
  return `<div class="blind">
    <div class="card">
      ${avatar(p.seat)}
      <p style="margin:12px 0 2px;font-size:13px;color:var(--ink2)">${what}</p>
      <p style="margin:0 0 12px;font-size:24px;font-weight:700">${esc(p.name)} さん</p>
      <p class="sub">端末を ${esc(p.name)} さんに渡してください。<br>ほかの人は画面を見ないで。</p>
      <button class="primary" data-act="reveal">${esc(p.name)}です・コードを見る</button>
    </div>
    <button class="link" data-act="local-quit" style="color:var(--ink)">ゲームをやめる</button>
  </div>`;
}

function resultScreen(g: GameView): string {
  const won = g.phase === "won";
  const local = !!S.local;
  const host = local || S.room?.hostId === S.room?.you;
  const cleared = local ? S.localCleared : S.room?.cleared ?? 0;
  const canNext = won && g.config.mission !== null && g.config.mission < 10 && g.config.mission + 1 <= cleared + 1;
  const seats = g.players
    .map((p, i) => `<section class="res-seat panelbox" aria-label="${esc(p.name)}のコード"><div class="seat-h">${avatar(p.seat)}<b>${esc(p.name)}</b></div>${rackHtml(g, p, i === g.me, { perRow: PHONE_PER_ROW })}</section>`)
    .join("");
  const buttons = host
    ? `${canNext ? `<button class="primary" data-act="next">次のミッションへ</button><div style="height:8px"></div>` : ""}
       <button class="${canNext ? "secondary" : "primary"}" data-act="again">もう一度</button>
       <div style="text-align:center">${local ? `<button class="link" data-act="local-quit">ホームへ</button>` : `<button class="link" data-act="toLobby">ロビーへ戻る</button>`}</div>`
    : `<p class="sub" style="text-align:center">ホストが次を選ぶのを待っています</p>`;
  const anim = Date.now() - S.resultAt < 700 ? " anim" : "";
  return `<div class="body">
    <div class="result-head">
      <div class="stack" style="justify-content:center">${g.players.map((p) => avatar(p.seat)).join("")}</div>
      ${won ? waveSvg(0.15, "won" + anim) : waveSvg(1, "lost" + anim)}
      <div class="big ${won ? "ok" : "ng"}">${won ? "✓ 解除成功" : "！ 爆発…"}</div>
      <p class="sub" style="margin:0">${esc(g.result?.reason ?? "")}<br><span class="num">ミス ${g.mistakes}/${g.config.mistakeLimit}・${g.turnsUsed}手</span></p>
    </div>
    ${seats}
    <div style="height:20px"></div>
    ${buttons}
  </div>`;
}

// ---------------------------------------------------------------- 入力

app.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  const bind = t.dataset.bind;
  if (bind === "name") {
    S.name = t.value;
    localStorage.setItem("kh.name", t.value);
  } else if (bind === "codeInput") {
    S.codeInput = t.value.toUpperCase();
  } else if (bind?.startsWith("local:")) {
    S.localNames[Number(bind.slice(6))] = t.value;
    localStorage.setItem("kh.localNames", JSON.stringify(S.localNames));
  }
});

app.addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.kind !== undefined) {
    S.localKinds[Number(t.dataset.kind)] = t.value as SeatKind;
    localStorage.setItem("kh.localKinds", JSON.stringify(S.localKinds));
    render();
    return;
  }
  const c = t.dataset.custom;
  if (!c) return;
  const [prefix, key] = c.split(":") as [string, keyof CustomSettings];
  const base = prefix === "lsel" ? S.localSelection : S.room?.selection;
  const cur: CustomSettings = base && "custom" in base ? base.custom : clampCustom({});
  const next: Selection = { custom: clampCustom({ ...cur, [key]: Number(t.value) }) };
  if (prefix === "lsel") {
    S.localSelection = next;
    render();
  } else sendMsg({ type: "select", selection: next });
});

app.addEventListener("keydown", (e) => {
  const t = e.target as HTMLInputElement;
  if (e.key === "Enter" && t.dataset.bind === "codeInput") doAct("join");
});

// キーボード操作（主にパソコン向け）：1〜4 行動の切り替え、Enter 確定、Esc 選び直し
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, select")) return;
  const g = currentGame();
  if (!g || g.phase === "won" || g.phase === "lost" || (S.local && needsBlind(S.local))) return;
  if (!myRole(g).myTurn) return;
  const tabs: Tab[] = ["ask", "double", "solo", "red"];
  if (g.phase === "playing" && /^[1-4]$/.test(e.key)) {
    e.preventDefault();
    doAct(`tab:${tabs[Number(e.key) - 1]}`);
  } else if (e.key === "Enter") {
    // ボタンにフォーカスがあるときは、そのボタンの動作に任せる
    if (t.closest("button")) return;
    const c = app.querySelector<HTMLElement>('[data-act="confirm"]');
    if (c && c.getAttribute("aria-disabled") !== "true") {
      e.preventDefault();
      doAct("confirm");
    }
  } else if (e.key === "Escape") {
    if (S.mine === null && S.targets.length === 0) return;
    e.preventDefault();
    S.mine = null;
    S.targets = [];
    render();
  }
});

app.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || el.getAttribute("aria-disabled") === "true" && el.dataset.act !== "start") return;
  doAct(el.dataset.act!);
});

function doAct(act: string) {
  const g = currentGame();
  if (act === "create") {
    if (!S.name.trim()) return showHomeError("名前を入力してください");
    S.homeError = "";
    return sendMsg({ type: "create", name: S.name });
  }
  if (act === "join") {
    if (!S.name.trim()) return showHomeError("名前を入力してください");
    if (!/^[A-Za-z0-9]{4}$/.test(S.codeInput)) return showHomeError("4文字のルームコードを入力してください");
    S.homeError = "";
    return sendMsg({ type: "join", code: S.codeInput, name: S.name });
  }
  if (act === "copy") return copyCode();
  if (act === "skip") return void sendMsg({ type: "skip" });
  if (act.startsWith("addcpu:")) return void sendMsg({ type: "addCpu", level: act.slice(7) as CpuLevel });
  if (act.startsWith("rmcpu:")) return void sendMsg({ type: "removeCpu", id: act.slice(6) });
  if (act === "leave") return sendMsg({ type: "leave" });
  if (act === "start") {
    if ((S.room?.members.length ?? 0) < 2) return toast("2人以上そろうと開始できます");
    return sendMsg({ type: "start" });
  }
  if (act.startsWith("rsel:")) return sendMsg({ type: "select", selection: parseSel(act.slice(5), S.room?.selection) });
  if (act.startsWith("lsel:")) {
    S.localSelection = parseSel(act.slice(5), S.localSelection);
    return render();
  }
  if (act === "local-start") return startLocal(S.localSelection);
  if (act === "local-quit") {
    clearTimeout(localCpuTimer);
    S.local = null;
    return render();
  }
  if (act === "reveal" && S.local) {
    S.local.revealed = true;
    return render();
  }
  if (act.startsWith("tab:")) {
    if (offline()) return;
    S.tab = act.slice(4) as Tab;
    S.mine = null;
    S.targets = [];
    return render();
  }
  if (act.startsWith("focus:") && g) {
    const idx = Number(act.slice(6));
    // 別の仲間に切り替えたら、前の仲間で選んだ対象だけ外す（自分の牌と行動はそのまま）
    const owner = S.targets.length ? g.players.findIndex((p) => p.wires.some((w) => w.id === S.targets[0])) : -1;
    if (owner >= 0 && owner !== idx) S.targets = [];
    S.focus = idx;
    return render();
  }
  if (act.startsWith("theme:")) {
    S.theme = act.slice(6) as typeof S.theme;
    if (S.theme === "os") {
      localStorage.removeItem("kh.theme");
      delete document.documentElement.dataset.theme;
    } else {
      localStorage.setItem("kh.theme", S.theme);
      document.documentElement.dataset.theme = S.theme;
    }
    return render();
  }
  if (act.startsWith("wire:") && g) return pickWire(g, Number(act.slice(5)));
  if (act === "confirm" && g) return confirm(g);
  if (act === "again" || act === "next" || act === "toLobby") {
    if (S.local) {
      if (act === "next" && "mission" in S.local.selection) S.local.selection = { mission: S.local.selection.mission + 1 };
      return startLocal(S.local.selection);
    }
    return sendMsg({ type: act });
  }
}

function showHomeError(msg: string) {
  S.homeError = msg;
  render();
}

function parseSel(rest: string, cur: Selection | undefined): Selection {
  if (rest.startsWith("m:")) return { mission: Number(rest.slice(2)) };
  return { custom: cur && "custom" in cur ? cur.custom : clampCustom({}) };
}

async function copyCode() {
  if (!S.room) return;
  try {
    await navigator.clipboard.writeText(S.room.code);
    toast("ルームコードをコピーしました");
  } catch {
    toast(`ルームコード：${S.room.code}`);
  }
}

function pickWire(g: GameView, id: number) {
  const me = g.me >= 0 ? g.players[g.me] : null;
  if (!me) return;
  const own = me.wires.some((w) => w.id === id);
  if (own) {
    S.mine = S.mine === id ? null : id;
  } else if (S.tab === "double") {
    if (S.targets.includes(id)) S.targets = S.targets.filter((x) => x !== id);
    else if (S.targets.length < 2) S.targets = [...S.targets, id];
  } else {
    S.targets = S.targets[0] === id ? [] : [id];
  }
  render();
}

function confirm(g: GameView) {
  let action: Action | null = null;
  if (g.phase === "setup" && S.mine !== null) action = { type: "token", wire: S.mine };
  else if (S.tab === "ask" && S.mine !== null && S.targets.length === 1) action = { type: "ask", mine: S.mine, target: S.targets[0] };
  else if (S.tab === "double" && S.mine !== null && S.targets.length === 2)
    action = { type: "double", mine: S.mine, targets: [S.targets[0], S.targets[1]] };
  else if (S.tab === "solo" && S.mine !== null) action = { type: "solo", mine: S.mine };
  else if (S.tab === "red") action = { type: "revealRed" };
  if (!action || S.pending) return;
  if (S.local) return localAct(action);
  if (sendMsg({ type: "act", action })) {
    setPending(true);
    render();
  }
}

// ---------------------------------------------------------------- ローカルモード

function startLocal(sel: Selection) {
  const seats: { id: string; name: string }[] = [];
  S.localKinds.forEach((kind, i) => {
    const name = (S.localNames[i] ?? "").replace(/\s+/g, " ").trim().slice(0, 12);
    if (kind === "human" && name) seats.push({ id: `L${i}`, name });
    else if (kind === "normal" || kind === "easy") seats.push({ id: `cpu-${kind}-L${i}xxxxxx`, name: name || CPU_NAMES[i] });
  });
  if (!seats.some((p) => !isCpu(p.id))) return showHomeError("人の席に名前を1人以上入れてください");
  if (seats.length < 2) return showHomeError("2席以上で開始できます（CPU も数えます）");
  if ("mission" in sel && sel.mission > S.localCleared + 1) sel = { mission: S.localCleared + 1 };
  S.homeError = "";
  S.local = { game: newGame(seats, resolveConfig(sel, seats.length)), names: seats.map((p) => p.name), selection: sel, revealed: false };
  syncSelectionReset(currentGame());
  render();
  localCpuTick();
}

/** 行動を当てはめ、表示とクリア記録を更新する */
function localApply(state: GameState) {
  const L = S.local!;
  const prev = currentGame();
  L.game = state;
  S.flash = { seq: state.logSeq, at: Date.now() };
  window.setTimeout(render, FLASH_MS + 50);
  if (state.phase === "won" && state.config.mission) {
    S.localCleared = Math.max(S.localCleared, state.config.mission);
    localStorage.setItem("kh.localCleared", String(S.localCleared));
  }
  L.revealed = false;
  const next = currentGame();
  // 人が1人のときは、オンラインと同じように仲間（CPU）の行動を知らせる
  if (L.game.players.filter((p) => !isCpu(p.id)).length === 1) noticeChanges(prev, next);
  syncSelectionReset(next);
  render();
  localCpuTick();
}

function localAct(action: Action) {
  const g = S.local!.game;
  const r = applyAction(g, g.players[g.turn].id, action);
  if (!r.ok) return toast(r.error);
  localApply(r.state);
}

/** CPU の番なら、少し待ってから打たせる */
let localCpuTimer: number | undefined;
function localCpuTick() {
  clearTimeout(localCpuTimer);
  const L = S.local;
  if (!L) return;
  const g = L.game;
  if (g.phase === "won" || g.phase === "lost") return;
  const cur = g.players[g.turn];
  const level = cpuLevelOf(cur.id);
  if (!level) return;
  localCpuTimer = window.setTimeout(() => {
    if (S.local !== L) return;
    const r = applyAction(L.game, cur.id, chooseAction(viewFor(L.game, cur.id), level));
    if (r.ok) localApply(r.state);
  }, CPU_DELAY_MS);
}

render();
connect();
