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
  codeInput: "",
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
};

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
function toast(msg: string) {
  S.toast = msg;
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
  return `青1〜${c.maxBlue}・赤${c.red}・黄${c.yellow}・ミス許容${c.mistakeLimit}`;
}

// ---------------------------------------------------------------- 画面

const app = document.getElementById("app")!;

function render() {
  const g = currentGame();
  let html: string;
  if (S.local && needsBlind(S.local)) html = blindScreen();
  else if (g && (g.phase === "won" || g.phase === "lost")) html = resultScreen(g);
  else if (g) html = gameScreen(g);
  else if (S.room) html = lobbyScreen(S.room);
  else html = homeScreen();
  if (S.room && !S.local && S.net !== "online") {
    html = `<div class="netbar" role="status">${S.net === "offline" ? "サーバーにつながりません。つなぎ直しています…" : "再接続しています…"}</div>` + html;
  }
  if (S.toast) html += `<div class="toast" role="status">${esc(S.toast)}</div>`;
  app.innerHTML = html;
  // ゲーム中だけ、広い画面で2列のレイアウトを使う
  app.classList.toggle("wide", !!g && g.phase !== "won" && g.phase !== "lost" && !(S.local && needsBlind(S.local)));
}

function homeScreen(): string {
  const net =
    S.net === "online" ? "" : S.net === "connecting" ? "サーバーに接続しています…" : "サーバーに接続できません。ローカルモードは使えます";
  return `<div class="body">
    <div class="stack" style="margin:8px 0 14px">${[0, 1, 2, 3, 4].map((i) => avatar(i)).join("")}</div>
    <h2>解除班 オンライン</h2>
    <p class="sub">2〜5人で声を持ち寄り、仲間のコードの数字を推理して起爆装置を止めよう。</p>
    <label class="f" for="name">あなたの名前</label>
    <input class="t" id="name" data-bind="name" maxlength="12" autocomplete="nickname" value="${esc(S.name)}">
    <div style="height:12px"></div>
    <button class="primary" data-act="create">部屋を作る</button>
    <div class="or">または</div>
    <label class="f" for="code">ルームコード（4文字）</label>
    <div class="row">
      <input class="t" id="code" data-bind="codeInput" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="K7QM" style="text-transform:uppercase;letter-spacing:4px" value="${esc(S.codeInput)}">
      <button class="secondary" style="width:96px;flex:0 0 auto" data-act="join">参加</button>
    </div>
    ${S.homeError ? `<p class="err">${esc(S.homeError)}</p>` : ""}
    ${net ? `<p class="net">${esc(net)}</p>` : ""}
    <div class="or">1台で遊ぶ（CPU と練習もできます）</div>
    <div class="custom">
      ${S.localNames
        .map((n, i) => {
          const kind = S.localKinds[i] ?? "";
          const opt = (v: SeatKind, lab: string) => `<option value="${v}" ${kind === v ? "selected" : ""}>${lab}</option>`;
          const ph = kind === "" ? "空き" : kind === "human" ? `プレイヤー${i + 1}の名前` : `${CPU_NAMES[i]}（CPU）`;
          return `<div class="row" style="grid-column:1/-1">
            <input class="t sm" data-bind="local:${i}" maxlength="12" placeholder="${ph}" aria-label="席${i + 1}の名前" value="${esc(n)}" ${kind === "" ? "disabled" : ""} style="flex:1;min-width:0">
            <select class="t sm" data-kind="${i}" aria-label="席${i + 1}" style="width:128px;flex:0 0 auto">
              ${opt("human", "人")}${opt("normal", "CPU ふつう")}${opt("easy", "CPU やさしい")}${opt("", "空き")}
            </select></div>`;
        })
        .join("")}
    </div>
    <label class="f">ミッション</label>
    ${missionPicker(S.localSelection, S.localCleared, true, "lsel", Math.max(2, S.localKinds.filter(Boolean).length))}
    <div style="height:8px"></div>
    <button class="secondary" data-act="local-start">ローカルで開始</button>
    ${howTo()}
  </div>`;
}

function howTo(): string {
  return `<details class="howto"><summary>遊び方</summary>
    <p>全員のコードは配られた時点で小さい順に並んでいます。自分のコードは見えますが、仲間のコードは見えません。</p>
    <p><b>指して聞く</b>：自分のコードを1本選び、仲間のコードを1本指して「同じ数字？」と聞きます。同じなら2本とも切断。違えば起爆装置が1つ進み、指したコードに正しい番号札がつきます。<b>赤を指すと即爆発</b>。</p>
    <p><b>ダブル探知</b>（1人1回）：同じ仲間のコードを2本指して聞けます。<b>ソロ切断</b>：ある数字の残りが全部自分の手元にあれば、まとめて切れます。<b>赤を公開</b>：残りが赤だけになったら使えます。</p>
    <p>赤以外のコードを全部切れば成功。自分の数字をそのまま口に出すのは禁止、相談は自由です。</p>
  </details>`;
}

function missionPicker(sel: Selection, cleared: number, editable: boolean, prefix: string, players: number): string {
  const rows = MISSIONS.map((m) => {
    const on = "mission" in sel && sel.mission === m.no;
    const locked = m.no > cleared + 1;
    const tag = m.no <= cleared ? `<span class="pill">クリア</span>` : locked ? `<span class="pill">未解放</span>` : "";
    const detail = on ? `<small>${esc(selectionSummary(sel, players))}</small>` : "";
    const inner = `<span class="no">${m.no}</span><span style="flex:1">${esc(m.name)}${detail}</span>${tag}`;
    if (!editable || locked) return `<div class="mission ${on ? "on" : ""} ${locked ? "lock" : ""}">${inner}</div>`;
    return `<button class="mission ${on ? "on" : ""}" data-act="${prefix}:m:${m.no}">${inner}</button>`;
  });
  const isCustom = "custom" in sel;
  const c: CustomSettings = isCustom ? sel.custom : clampCustom({});
  const customHead = `<span class="no">★</span><span style="flex:1">カスタム設定${isCustom ? `<small>${esc(selectionSummary(sel, players))}</small>` : ""}</span>`;
  rows.push(
    editable
      ? `<button class="mission ${isCustom ? "on" : ""}" data-act="${prefix}:custom">${customHead}</button>`
      : `<div class="mission ${isCustom ? "on" : ""}">${customHead}</div>`,
  );
  if (isCustom && editable) {
    const field = (k: keyof CustomSettings, lab: string, min: number, max: number) =>
      `<label class="f" style="margin:0">${lab}<input class="t sm" type="number" inputmode="numeric" min="${min}" max="${max}" data-custom="${prefix}:${k}" value="${c[k]}"></label>`;
    rows.push(`<div class="custom">${field("maxBlue", "青の最大", 6, 12)}${field("red", "赤", 0, 3)}${field("yellow", "黄", 0, 4)}${field("mistakeLimit", "ミス許容", 1, 8)}</div>`);
  }
  return rows.join("");
}

function lobbyScreen(r: RoomView): string {
  const host = r.hostId === r.you;
  const n = r.members.length;
  const members = r.members
    .map(
      (m, i) => `<div class="list-row">${avatar(i)}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(m.name)}${m.connected ? "" : ` <span class="pill">接続待ち</span>`}</span>
      ${m.cpu ? `<span class="pill">CPU・${CPU_LEVEL_LABEL[m.cpu]}</span>` : ""}
      ${m.id === r.hostId ? `<span class="pill">ホスト</span>` : ""}${m.id === r.you ? `<span class="pill">あなた</span>` : ""}${i >= 5 ? `<span class="pill">観戦</span>` : ""}
      ${m.cpu && host ? `<button class="link" data-act="rmcpu:${esc(m.id)}" aria-label="${esc(m.name)}を外す" style="min-width:44px">外す</button>` : ""}</div>`,
    )
    .join("");
  const startLabel = n < 2 ? "2人以上で開始できます" : `${Math.min(n, 5)}人で開始`;
  return `<div class="body">
    <p class="sub" style="margin:0;text-align:center">ルームコード</p>
    <div class="code" aria-label="ルームコード ${esc(r.code.split("").join(" "))}">${esc(r.code)}</div>
    <button class="secondary" data-act="copy" style="margin-bottom:14px">コードをコピー</button>
    <div class="card" style="padding:4px 14px">${members}
      ${n < 5 ? `<div class="list-row" style="color:var(--ink2)"><div class="avatar" style="border-style:dashed;opacity:.5"></div><span>参加を待っています…</span></div>` : ""}
    </div>
    ${n > 5 ? `<p class="sub" style="margin-top:8px">6人目以降は観戦になります。</p>` : ""}
    ${host && n < 5 ? `<div class="row" style="margin-top:10px"><button class="secondary" data-act="addcpu:normal">＋ CPU（ふつう）</button><button class="secondary" data-act="addcpu:easy">＋ CPU（やさしい）</button></div>` : ""}
    <label class="f" style="margin-top:16px">ミッション${host ? "" : "（ホストが選びます）"}</label>
    ${missionPicker(r.selection, r.cleared, host, "rsel", n)}
    <div style="height:12px"></div>
    ${host ? `<button class="primary" data-act="start" aria-disabled="${n < 2}">${startLabel}</button>` : `<p class="sub" style="text-align:center">ホストの開始を待っています</p>`}
    <div style="text-align:center"><button class="link" data-act="leave">部屋から出る</button></div>
    ${howTo()}
  </div>`;
}

function stripHtml(g: GameView): string {
  const c = cutCountsView(g);
  const cols: string[] = [];
  for (let v = 1; v <= g.config.maxBlue; v++) {
    const k = String(v);
    const n = c[k] ?? 0;
    cols.push(n >= 4 ? `<span class="done"><b>${v}</b>済</span>` : `<span><b>${v}</b>${n}/4</span>`);
  }
  if (g.config.yellow > 0) {
    const n = c["黄"] ?? 0;
    cols.push(n >= g.config.yellow ? `<span class="done"><b>黄</b>済</span>` : `<span><b>黄</b>${n}/${g.config.yellow}</span>`);
  }
  const fuse = Array.from({ length: g.config.mistakeLimit }, (_, i) => `<i class="${i < g.mistakes ? "on" : ""}"></i>`).join("");
  const left = g.config.turnLimit !== null ? `残り <b>${g.config.turnLimit - g.turnsUsed}</b>手` : `${g.turnsUsed}手目`;
  const title = g.config.mission ? `M${g.config.mission} ${g.config.name}` : "カスタム";
  return `<div class="strip">
    <div class="strip-top"><b>${esc(title)}</b>
      <span class="fuse" role="img" aria-label="起爆装置 ${g.mistakes}/${g.config.mistakeLimit}">${fuse}<span style="margin-left:4px">${g.mistakes}/${g.config.mistakeLimit}</span></span>
      <span>${left}</span></div>
    <div class="counts" style="grid-template-columns:repeat(${cols.length},1fr)" aria-label="値ごとの切断数">${cols.join("")}</div>
    ${g.log[0] ? `<div class="log1">直前：${esc(g.log[0].text)}</div>` : ""}
  </div>`;
}

function flashing(g: GameView, id: number): boolean {
  return !!g.lastAction && g.lastAction.wires.includes(id) && S.flash.seq === g.logSeq && Date.now() - S.flash.at < FLASH_MS;
}

function tileHtml(w: WireView, opts: { own: boolean; pick: boolean; sel: boolean; reveal: boolean; flash?: string }): string {
  const known = !!w.color;
  let cls = "tile";
  let face = "";
  if (known) {
    cls += w.color === "blue" ? " b" : w.color === "yellow" ? " y" : " r";
    face = wireLabel(w);
  } else if (w.token && w.token.kind !== "parity") {
    cls += w.token.kind === "yellow" ? " y" : " b";
    face = tokenLabel(w.token);
  } else if (w.claim && w.claim.kind !== "parity") {
    // 外したときに本人が宣言した値（裏向きのまま、宣言だけ見える）
    cls += " back claim";
    face = tokenLabel(w.claim);
  } else {
    cls += " back";
  }
  if (w.cut) cls += " cut";
  if (opts.pick) cls += " pick";
  if (opts.pick && (opts.own ? S.mine === null : S.mine !== null)) cls += " hint";
  if (opts.sel) cls += " sel";
  if (opts.flash) cls += ` flash ${opts.flash}`;
  const tag = w.token
    ? `<span class="tag">札${w.token.kind === "parity" ? " " + tokenLabel(w.token) : ""}</span>`
    : w.claim && !known
      ? `<span class="tag">宣言</span>`
      : "";
  const desc = known
    ? `${face}${w.cut ? "（切断済み）" : ""}`
    : w.token
      ? `番号札 ${tokenLabel(w.token)}`
      : w.claim
        ? `裏向き（${tokenLabel(w.claim)} と宣言済み）`
        : "裏向き";
  const attrs = opts.pick ? `data-act="wire:${w.id}" aria-pressed="${opts.sel}"` : `tabindex="-1" aria-disabled="true"`;
  return `<button class="${cls}" ${attrs} aria-label="${esc(desc)}">${esc(face)}${tag}</button>`;
}

function myRole(g: GameView): { me: PlayerView | null; myTurn: boolean } {
  const me = g.me >= 0 ? g.players[g.me] : null;
  return { me, myTurn: !!me && g.turn === g.me };
}

function pickable(g: GameView, w: WireView, own: boolean): boolean {
  const { me, myTurn } = myRole(g);
  if (!me || !myTurn || w.cut || g.phase === "won" || g.phase === "lost") return false;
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

function rackHtml(g: GameView, p: PlayerView, own: boolean, reveal = false): string {
  const dense = p.wires.length > 8 ? " dense" : "";
  const tiles = p.wires
    .map((w) =>
      tileHtml(w, {
        own, reveal,
        pick: pickable(g, w, own),
        sel: S.mine === w.id || S.targets.includes(w.id),
        flash: flashing(g, w.id) ? `f-${g.lastAction!.tone}` : undefined,
      }),
    )
    .join("");
  return `<div class="rackwrap"><div class="rack${dense}" style="min-width:${p.wires.length * 30}px">${tiles}</div></div>`;
}

function seatHtml(g: GameView, p: PlayerView, idx: number, own: boolean): string {
  const turn = g.turn === idx && g.phase !== "won" && g.phase !== "lost";
  const empty = p.wires.every((w) => w.cut);
  const who = own ? `${esc(p.name)}（あなた）` : esc(p.name);
  return `<div class="seat ${turn ? "turn" : ""}">
    <div class="seat-h">${avatar(p.seat)}<b>${who}</b><span class="pill">${esc(cpuLabel(p) ?? CHARACTERS[p.seat % 5].name)}</span>
      ${turn ? `<span class="pill">${g.phase === "setup" ? "番号札" : "手番"}</span>` : ""}
      ${p.usedDouble ? `<span class="pill">W済</span>` : ""}${empty ? `<span class="pill">完了</span>` : ""}
      ${S.room && !S.local && S.room.members.find((m) => m.id === p.id)?.connected === false ? `<span class="pill off">接続待ち</span>` : ""}</div>
    ${rackHtml(g, p, own)}</div>`;
}

function orderedSeats(g: GameView): number[] {
  const n = g.players.length;
  const start = g.me >= 0 ? g.me : 0;
  return Array.from({ length: n }, (_, k) => (start + k) % n);
}

function gameScreen(g: GameView): string {
  const { me, myTurn } = myRole(g);
  const cur = g.players[g.turn];
  const nextName = (() => {
    for (let k = 1; k < g.players.length; k++) {
      const p = g.players[(g.turn + k) % g.players.length];
      if (p.wires.some((w) => !w.cut)) return p.name;
    }
    return "";
  })();
  const bar = g.phase === "setup"
    ? `<span>${myTurn ? "あなたが番号札を出す番" : `${esc(cur.name)}が番号札を選んでいます`}</span><span>準備中</span>`
    : `<span>${myTurn ? "あなたの手番" : `${esc(cur.name)}の手番`}</span><span>${nextName ? `次：${esc(nextName)}` : ""}</span>`;
  const seats = orderedSeats(g).map((i) => seatHtml(g, g.players[i], i, i === g.me)).join("");
  const log = g.log.map((l) => `<li class="${l.tone}">${esc(l.text)}</li>`).join("");
  const quit = S.local ? `<div class="quit"><button class="link" data-act="local-quit">ゲームをやめる</button></div>` : "";
  // 狭い画面：盤面 → ログ（折りたたみ）→ 下に固定の操作欄
  // 広い画面：左に盤面、右に操作欄とログ（開いたまま）を並べる
  return `${stripHtml(g)}<div class="turnbar">${bar}</div>
    <div class="game-grid">
      <div class="body board" style="padding-top:6px">
        ${me || S.local ? "" : `<p class="sub" style="margin:8px 0 0">観戦中：全員のコードは裏向きで表示されます。</p>`}
        ${seats}
        <details class="log narrow-only"><summary>ログ（新しい順）</summary><ol>${log}</ol></details>
        <div class="narrow-only">${quit}</div>
      </div>
      <aside class="side">
        ${dockHtml(g, me, myTurn)}
        <section class="sidelog wide-only" aria-label="ログ"><h2>ログ（新しい順）</h2><ol>${log}</ol></section>
        ${me && myTurn ? `<p class="keys wide-only">キー操作：<kbd>1</kbd>〜<kbd>4</kbd> 行動の切り替え　<kbd>Enter</kbd> 確定　<kbd>Esc</kbd> 選び直し</p>` : ""}
        <div class="wide-only">${quit}</div>
      </aside>
    </div>`;
}

function dockHtml(g: GameView, me: PlayerView | null, myTurn: boolean): string {
  const curP = g.players[g.turn];
  if (isCpu(curP.id) && g.phase !== "won" && g.phase !== "lost" && !myTurn) {
    return `<div class="dock"><p class="guide" style="margin:0">${esc(curP.name)}（CPU）が考えています…</p></div>`;
  }
  if (!me) return "";
  if (!myTurn) {
    const cur = g.players[g.turn];
    const away = S.room && !S.local && S.room.members.find((m) => m.id === cur.id)?.connected === false;
    const host = S.room?.hostId === S.room?.you;
    const skip = away
      ? host
        ? `<button class="secondary" data-act="skip" style="margin-top:8px">${esc(cur.name)}さんの番を飛ばす</button>`
        : `<p class="guide" style="margin:6px 0 0;color:var(--ink2)">戻ってこない場合は、ホストがこの番を飛ばせます。</p>`
      : "";
    return `<div class="dock"><p class="guide" style="margin:0">${esc(cur.name)}の${g.phase === "setup" ? "番号札" : "手番"}を待っています。${away ? `${esc(cur.name)}さんの接続が切れています。同じ端末で開き直すと続きから戻れます。` : "相談は自由、自分の数字をそのまま言うのは禁止です。"}</p>${skip}</div>`;
  }
  if (g.phase === "setup") {
    const mode = g.config.tokenMode === "parity" ? "偶奇だけが" : "数字が";
    const sel = me.wires.find((w) => w.id === S.mine);
    const guide = sel ? `「${wireLabel(sel)}」に番号札を出します（仲間には${mode}見えます）` : `番号札を出す自分の青いコードを1本タップしてください`;
    return `<div class="dock"><p class="guide">${esc(guide)}</p>
      <button class="primary" data-act="confirm" aria-disabled="${!sel || S.pending}">${S.pending ? "送信中…" : "番号札を出す"}</button></div>`;
  }

  const doubleOk = g.config.doubleAllowed && !me.usedDouble;
  const soloOk = me.wires.some((w) => soloable(g, me, w));
  const redOk = canRevealRedView(me);
  const tab = (t: Tab, lab: string, avail: boolean) =>
    `<button class="${S.tab === t ? "on" : ""} ${avail || t === "ask" ? "" : "off"}" data-act="tab:${t}" role="tab" aria-selected="${S.tab === t}">${lab}${avail && t !== "ask" ? `<span class="dot" aria-label="使える"></span>` : ""}</button>`;
  const tabs = `<div class="tabs" role="tablist">${tab("ask", "指して聞く", true)}${tab("double", "ダブル探知", doubleOk)}${tab("solo", "ソロ切断", soloOk)}${tab("red", "赤を公開", redOk)}</div>`;

  const mineW = me.wires.find((w) => w.id === S.mine);
  const say = mineW ? wireLabel(mineW) : "";
  const ownerOf = (id: number) => g.players.find((p) => p.wires.some((w) => w.id === id));
  let guide = "";
  let btn = "";
  let ready = false;
  let steps = "";
  if (S.tab === "ask") {
    const step = !mineW ? 1 : S.targets.length === 0 ? 2 : 3;
    steps = `<div class="steps">${["1 自分", "2 仲間", "3 確定"].map((s, i) => `<span class="${i < step ? "on" : ""}">${s}</span>`).join("")}</div>`;
    if (!mineW) guide = "自分のコードを1本タップしてください（赤では聞けません）";
    else if (!S.targets.length) guide = `「${say}」を選択中。次に、仲間のコードを1本タップ`;
    else guide = `${ownerOf(S.targets[0])?.name ?? ""}のこのコードは「${say}」？`;
    btn = mineW ? `「${say}」？と聞く` : "聞く";
    ready = !!mineW && S.targets.length === 1;
  } else if (S.tab === "double") {
    if (!g.config.doubleAllowed) guide = "このミッションではダブル探知は使えません";
    else if (me.usedDouble) guide = "ダブル探知はもう使いました";
    else if (!mineW) guide = "自分の青いコードを1本タップ。そのあと同じ仲間のコードを2本指します";
    else if (S.targets.length < 2) guide = `「${say}」を選択中。同じ仲間のコードをあと${2 - S.targets.length}本タップ`;
    else guide = `${ownerOf(S.targets[0])?.name ?? ""}のこの2本のどちらかが「${say}」？（1人1回）`;
    btn = mineW ? `2本で「${say}」？と聞く` : "2本で聞く";
    ready = doubleOk && !!mineW && S.targets.length === 2;
  } else if (S.tab === "solo") {
    if (!soloOk) guide = "残りが全部手元にそろっている数字がないので、今は使えません";
    else if (!mineW) guide = "緑の枠のコードは、残りが全部あなたの手元にあります。1本タップ";
    else guide = `「${say}」を手元からまとめて切断します`;
    btn = mineW ? `「${say}」をソロ切断` : "ソロ切断";
    ready = soloOk && !!mineW;
  } else {
    guide = redOk ? "残りは赤だけです。公開してコード立てを空にします" : "赤以外のコードが残っているので、今は使えません";
    btn = "赤を公開";
    ready = redOk;
  }
  return `<div class="dock">${tabs}${steps}<p class="guide">${esc(guide)}</p>
    <button class="primary" data-act="confirm" aria-disabled="${!ready || S.pending}">${S.pending ? "送信中…" : esc(btn)}</button></div>`;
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
    ${g.log[0] ? `<p style="font-size:12px;color:var(--ink2);margin:0;max-width:360px">直前：${esc(g.log[0].text)}</p>` : ""}
    <button class="link" data-act="local-quit">ゲームをやめる</button>
  </div>`;
}

function resultScreen(g: GameView): string {
  const won = g.phase === "won";
  const local = !!S.local;
  const host = local || S.room?.hostId === S.room?.you;
  const cleared = local ? S.localCleared : S.room?.cleared ?? 0;
  const canNext = won && g.config.mission !== null && g.config.mission < 10 && g.config.mission + 1 <= cleared + 1;
  const seats = g.players
    .map((p) => `<div class="seat"><div class="seat-h">${avatar(p.seat)}<b>${esc(p.name)}</b></div>${rackHtml(g, p, false, true)}</div>`)
    .join("");
  const buttons = host
    ? `${canNext ? `<button class="primary" data-act="next">次のミッションへ</button><div style="height:8px"></div>` : ""}
       <button class="${canNext ? "secondary" : "primary"}" data-act="again">もう一度</button>
       <div style="text-align:center">${local ? `<button class="link" data-act="local-quit">ホームへ</button>` : `<button class="link" data-act="toLobby">ロビーへ戻る</button>`}</div>`
    : `<p class="sub" style="text-align:center">ホストが次を選ぶのを待っています</p>`;
  return `<div class="body">
    <div class="result-head">
      <div class="stack" style="justify-content:center">${g.players.map((p) => avatar(p.seat)).join("")}</div>
      <div class="big ${won ? "ok" : "ng"}">${won ? "解除成功" : "爆発…"}</div>
      <p class="sub" style="margin:0">${esc(g.result?.reason ?? "")}<br>ミス ${g.mistakes}/${g.config.mistakeLimit}・${g.turnsUsed}手</p>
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
    S.tab = act.slice(4) as Tab;
    S.mine = null;
    S.targets = [];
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
