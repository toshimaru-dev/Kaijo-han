// 解除班のルール処理。画面描画や通信から切り離した純粋関数だけを置く。
// サーバー（オンライン）とブラウザ（ローカルモード）の両方から使う。

export type Color = "blue" | "yellow" | "red";

export type Token =
  | { kind: "value"; value: number }
  | { kind: "yellow" }
  | { kind: "parity"; parity: "even" | "odd" };

export interface Wire {
  id: number;
  color: Color;
  /** 並び順を決める値。青は 1〜N の整数、黄・赤は青と重ならない小数 */
  value: number;
  cut: boolean;
  token?: Token;
}

/**
 * 外したときに本人が口にした値。「その値を持っている」ことだけが全員に知られ、どのコードかは伏せる。
 * 本人がその値のコードを切るまで有効（cutAt は宣言した時点で切っていた本数）
 */
export interface Claim {
  token: Token;
  cutAt: number;
}

export interface PlayerState {
  id: string;
  name: string;
  /** キャラクター（席）番号 0〜4 */
  seat: number;
  wires: Wire[];
  usedDouble: boolean;
  claims?: Claim[];
}

export type TokenMode = "value" | "parity" | "none";

/**
 * 赤の手がかり。赤は数字のすき間（3と4の間など）に入る。
 * exact：赤があるすき間をそのまま公開／among：本物に偽の候補を混ぜて candidates か所を公開／none：なし
 */
export type RedHint = { kind: "exact" } | { kind: "among"; candidates: number } | { kind: "none" };

export interface GameConfig {
  mission: number | null;
  name: string;
  maxBlue: number;
  red: number;
  yellow: number;
  /** この回数に達すると爆発 */
  mistakeLimit: number;
  tokenMode: TokenMode;
  turnLimit: number | null;
  doubleAllowed: boolean;
  tokenOnMiss: boolean;
  /** 古い保存データには無い（＝手がかりなし） */
  redHint?: RedHint;
}

export interface LogEntry {
  n: number;
  text: string;
  tone: "ok" | "ng" | "info";
}

export type Phase = "setup" | "playing" | "won" | "lost";

export interface GameState {
  phase: Phase;
  config: GameConfig;
  players: PlayerState[];
  /** 手番（setup 中は番号札を出す人）の players 添字 */
  turn: number;
  mistakes: number;
  turnsUsed: number;
  log: LogEntry[];
  logSeq: number;
  result?: { reason: string };
  /** 赤の手がかりとして全員に見せる「すき間」。g なら g と g+1 の間（重なりあり・小さい順） */
  redGaps?: number[];
  /** 直前の行動に関わったコード（画面で強調する） */
  lastAction?: { actor: number; wires: number[]; tone: LogEntry["tone"] };
}

export type Action =
  | { type: "token"; wire: number }
  | { type: "ask"; mine: number; target: number }
  | { type: "double"; mine: number; targets: [number, number] }
  | { type: "solo"; mine: number }
  | { type: "revealRed" };

export type ActionResult = { ok: true; state: GameState } | { ok: false; error: string };

// ---------------------------------------------------------------- ミッション

export interface MissionDef {
  no: number;
  name: string;
  summary: string;
  maxBlue: number;
  red: number;
  yellow: number;
  /** 人数に足す値（ミス許容 = 人数 + delta、最小1） */
  mistakeDelta: number;
  tokenMode: TokenMode;
  turnLimit: boolean;
  doubleAllowed: boolean;
  tokenOnMiss: boolean;
  redHint: RedHint;
}

const EXACT: RedHint = { kind: "exact" };
const among = (candidates: number): RedHint => ({ kind: "among", candidates });
const NONE: RedHint = { kind: "none" };

const M = (
  no: number,
  name: string,
  summary: string,
  maxBlue: number,
  red: number,
  yellow: number,
  mistakeDelta: number,
  redHint: RedHint,
  extra: Partial<Pick<MissionDef, "tokenMode" | "turnLimit" | "doubleAllowed" | "tokenOnMiss">> = {},
): MissionDef => ({
  no, name, summary, maxBlue, red, yellow, mistakeDelta, redHint,
  tokenMode: extra.tokenMode ?? "value",
  turnLimit: extra.turnLimit ?? false,
  doubleAllowed: extra.doubleAllowed ?? true,
  tokenOnMiss: extra.tokenOnMiss ?? true,
});

export const MISSIONS: MissionDef[] = [
  M(1, "訓練", "青1〜6だけ。まずは流れをつかもう", 6, 0, 0, 1, NONE),
  M(2, "初出動", "赤が1本まぎれている。赤の場所は分かっている", 12, 1, 0, 0, EXACT),
  M(3, "黄色いコード", "黄は黄どうしで一致する。赤の場所は分かっている", 12, 1, 2, 0, EXACT),
  M(4, "二重の罠", "赤が2本。赤の候補は3か所", 12, 2, 2, 0, among(3)),
  M(5, "手がかりなし", "開始時の番号札がない。赤の候補は3か所", 12, 1, 2, 0, among(3), { tokenMode: "none" }),
  M(6, "偶数か奇数か", "開始時の番号札は偶奇だけ。赤の候補は4か所", 12, 2, 2, 0, among(4), { tokenMode: "parity" }),
  M(7, "時間切れ", "全員の手番の合計に上限がある。赤の候補は4か所", 12, 2, 2, 0, among(4), { turnLimit: true }),
  M(8, "壊れた計器", "ダブル探知なし、外しても番号札がつかない。赤の候補は4か所", 12, 2, 2, 0, among(4), { doubleAllowed: false, tokenOnMiss: false }),
  M(9, "不安定な起爆装置", "赤3本、ミス許容が1つ減る。赤の候補は5か所", 12, 3, 2, -1, among(5)),
  M(10, "最終任務", "番号札なし、手番上限あり、赤3・黄4。赤の手がかりなし", 12, 3, 4, -1, NONE, { tokenMode: "none", turnLimit: true }),
];

export interface CustomSettings {
  maxBlue: number;
  red: number;
  yellow: number;
  mistakeLimit: number;
  /** 赤の手がかり：0＝場所が分かる、1〜3＝偽の候補をその数だけ混ぜる、-1＝なし */
  redHint: number;
}

export function clampCustom(c: Partial<CustomSettings>): CustomSettings {
  const n = (v: unknown, lo: number, hi: number, d: number) => {
    const x = Math.round(Number(v));
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  return {
    maxBlue: n(c.maxBlue, 6, 12, 12),
    red: n(c.red, 0, 3, 1),
    yellow: n(c.yellow, 0, 4, 2),
    mistakeLimit: n(c.mistakeLimit, 1, 8, 3),
    redHint: n(c.redHint, -1, 3, 0),
  };
}

/** 手番上限（MS-03）：赤以外の本数÷2（切り上げ）＋人数＋2 */
export function turnLimitFor(maxBlue: number, yellow: number, players: number): number {
  return Math.ceil((maxBlue * 4 + yellow) / 2) + players + 2;
}

export function resolveConfig(
  sel: { mission: number } | { custom: Partial<CustomSettings> },
  players: number,
): GameConfig {
  if ("mission" in sel) {
    const m = MISSIONS.find((x) => x.no === sel.mission) ?? MISSIONS[0];
    return {
      mission: m.no,
      name: m.name,
      maxBlue: m.maxBlue,
      red: m.red,
      yellow: m.yellow,
      mistakeLimit: Math.max(1, players + m.mistakeDelta),
      tokenMode: m.tokenMode,
      turnLimit: m.turnLimit ? turnLimitFor(m.maxBlue, m.yellow, players) : null,
      doubleAllowed: m.doubleAllowed,
      tokenOnMiss: m.tokenOnMiss,
      redHint: m.redHint,
    };
  }
  const { redHint, ...c } = clampCustom(sel.custom);
  return {
    mission: null,
    name: "カスタム",
    ...c,
    redHint: redHint < 0 ? NONE : redHint === 0 ? EXACT : among(c.red + redHint),
    tokenMode: "value",
    turnLimit: null,
    doubleAllowed: true,
    tokenOnMiss: true,
  };
}

// ---------------------------------------------------------------- 配る

export type Rng = () => number;

function shuffle<T>(arr: T[], rng: Rng): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 黄・赤に使う、青と重ならない小数の値を作る */
function specialValues(count: number, maxBlue: number, taken: Set<number>, rng: Rng): number[] {
  const out: number[] = [];
  let guard = 0;
  while (out.length < count && guard++ < 10000) {
    const base = 1 + Math.floor(rng() * Math.max(1, maxBlue - 1));
    const v = Math.round((base + (1 + Math.floor(rng() * 9)) / 10) * 10) / 10;
    if (!taken.has(v)) {
      taken.add(v);
      out.push(v);
    }
  }
  return out;
}

/** 赤の手がかりとして見せるすき間を決める（本物は必ず含む） */
export function redGapsFor(config: GameConfig, redValues: number[], rng: Rng): number[] {
  const hint = config.redHint ?? { kind: "none" };
  if (hint.kind === "none" || redValues.length === 0) return [];
  const real = redValues.map((v) => Math.floor(v));
  if (hint.kind === "exact") return real.sort((a, b) => a - b);
  const set = new Set(real);
  const pool = shuffle(
    Array.from({ length: Math.max(0, config.maxBlue - 1) }, (_, i) => i + 1).filter((g) => !set.has(g)),
    rng,
  );
  while (set.size < hint.candidates && pool.length) set.add(pool.pop()!);
  return [...set].sort((a, b) => a - b);
}

export function newGame(
  members: { id: string; name: string }[],
  config: GameConfig,
  rng: Rng = Math.random,
): GameState {
  if (members.length < 2 || members.length > 5) throw new Error("2〜5人で開始してください");
  const order = shuffle(members, rng);
  const wires: Omit<Wire, "id">[] = [];
  for (let v = 1; v <= config.maxBlue; v++) for (let k = 0; k < 4; k++) wires.push({ color: "blue", value: v, cut: false });
  const taken = new Set<number>();
  for (const v of specialValues(config.yellow, config.maxBlue, taken, rng)) wires.push({ color: "yellow", value: v, cut: false });
  for (const v of specialValues(config.red, config.maxBlue, taken, rng)) wires.push({ color: "red", value: v, cut: false });

  const dealt = shuffle(wires, rng).map((w, i) => ({ ...w, id: i + 1 }));
  const hands: Wire[][] = order.map(() => []);
  dealt.forEach((w, i) => hands[i % order.length].push(w));

  const players: PlayerState[] = order.map((m, i) => ({
    id: m.id,
    name: m.name,
    seat: i,
    wires: hands[i].sort((a, b) => a.value - b.value),
    usedDouble: false,
  }));

  const state: GameState = {
    phase: "setup",
    config,
    players,
    turn: 0,
    mistakes: 0,
    turnsUsed: 0,
    log: [],
    logSeq: 0,
    redGaps: redGapsFor(config, wires.filter((w) => w.color === "red").map((w) => w.value), rng),
  };
  addLog(state, `${config.mission ? `ミッション${config.mission}「${config.name}」` : "カスタム設定"}を開始`, "info");
  const first = config.tokenMode === "none" ? null : nextSetupPlayer(state, -1);
  if (first === null) startPlaying(state);
  else state.turn = first;
  return state;
}

// ---------------------------------------------------------------- 補助

export function isSame(a: Wire, b: Wire): boolean {
  if (a.color === "yellow" && b.color === "yellow") return true;
  return a.color === "blue" && b.color === "blue" && a.value === b.value;
}

export function label(w: Pick<Wire, "color" | "value">): string {
  return w.color === "yellow" ? "黄" : w.color === "red" ? "赤" : String(w.value);
}

export function tokenLabel(t: Token): string {
  return t.kind === "value" ? String(t.value) : t.kind === "yellow" ? "黄" : t.parity === "even" ? "偶" : "奇";
}

function findWire(state: GameState, id: number): { p: number; w: Wire } | null {
  for (let p = 0; p < state.players.length; p++) {
    const w = state.players[p].wires.find((x) => x.id === id);
    if (w) return { p, w };
  }
  return null;
}

function addLog(state: GameState, text: string, tone: LogEntry["tone"]) {
  state.logSeq += 1;
  state.log.unshift({ n: state.logSeq, text, tone });
  if (state.log.length > 40) state.log.length = 40;
}

export function remaining(p: PlayerState): Wire[] {
  return p.wires.filter((w) => !w.cut);
}

function nextSetupPlayer(state: GameState, from: number): number | null {
  for (let i = from + 1; i < state.players.length; i++) {
    if (state.players[i].wires.some((w) => w.color === "blue")) return i;
  }
  return null;
}

function startPlaying(state: GameState) {
  state.phase = "playing";
  state.turn = -1;
  advanceTurn(state);
}

function advanceTurn(state: GameState) {
  const n = state.players.length;
  for (let k = 1; k <= n; k++) {
    const i = (((state.turn + k) % n) + n) % n;
    if (remaining(state.players[i]).length > 0) {
      state.turn = i;
      return;
    }
  }
}

/** 値ごとの本数（全体） */
function totalOf(state: GameState, w: Wire): number {
  if (w.color === "yellow") return state.config.yellow;
  if (w.color === "red") return state.config.red;
  return 4;
}

/** 公開情報だけで分かる「切断済みの本数」 */
export function cutCounts(state: Pick<GameState, "players">): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of state.players)
    for (const w of p.wires) if (w.cut && w.color !== "red") c[label(w)] = (c[label(w)] ?? 0) + 1;
  return c;
}

export function canSolo(state: GameState, p: number, w: Wire): boolean {
  if (w.cut || w.color === "red") return false;
  const all = state.players.flatMap((x) => x.wires).filter((x) => isSame(x, w));
  const uncut = all.filter((x) => !x.cut);
  return uncut.length > 0 && uncut.length === totalOf(state, w) - (all.length - uncut.length) &&
    uncut.every((x) => state.players[p].wires.includes(x));
}

export function canRevealRed(p: PlayerState): boolean {
  const r = remaining(p);
  return r.length > 0 && r.every((w) => w.color === "red");
}

function checkEnd(state: GameState): boolean {
  const all = state.players.flatMap((p) => p.wires);
  if (all.every((w) => w.cut || w.color === "red")) {
    state.phase = "won";
    state.result = { reason: "赤以外のコードをすべて切りました" };
    addLog(state, "解除成功！", "ok");
    return true;
  }
  if (state.mistakes >= state.config.mistakeLimit) {
    state.phase = "lost";
    state.result = { reason: "起爆装置が上限に達しました" };
    addLog(state, "起爆装置が上限に達して爆発", "ng");
    return true;
  }
  if (state.config.turnLimit !== null && state.turnsUsed >= state.config.turnLimit) {
    state.phase = "lost";
    state.result = { reason: "手番の上限に達しました（時間切れ）" };
    addLog(state, "時間切れで爆発", "ng");
    return true;
  }
  return false;
}

function explode(state: GameState, reason: string) {
  state.phase = "lost";
  state.result = { reason };
  addLog(state, reason, "ng");
}

function tokenFor(w: Wire): Token {
  return w.color === "yellow" ? { kind: "yellow" } : { kind: "value", value: w.value };
}

const tokenKey = (t: Token) => (t.kind === "value" ? String(t.value) : t.kind === "yellow" ? "Y" : t.parity);
const wireKey = (w: Wire) => (w.color === "yellow" ? "Y" : w.color === "red" ? "R" : String(w.value));
const cutCountOf = (p: PlayerState, key: string) => p.wires.filter((w) => w.cut && wireKey(w) === key).length;

/** 外したときの宣言を残す（同じ値の宣言がまだ有効なら増やさない） */
function addClaim(p: PlayerState, w: Wire) {
  const token = tokenFor(w);
  const key = tokenKey(token);
  if (activeClaims(p).some((t) => tokenKey(t) === key)) return;
  p.claims = [...(p.claims ?? []), { token, cutAt: cutCountOf(p, key) }];
}

/** まだ有効な宣言：宣言のあと、本人がその値のコードを切っていないもの */
export function activeClaims(p: PlayerState): Token[] {
  return (p.claims ?? []).filter((c) => cutCountOf(p, tokenKey(c.token)) === c.cutAt).map((c) => c.token);
}

// ---------------------------------------------------------------- 行動

export function applyAction(prev: GameState, playerId: string, action: Action): ActionResult {
  const state: GameState = structuredClone(prev);
  const fail = (error: string): ActionResult => ({ ok: false, error });
  if (state.phase === "won" || state.phase === "lost") return fail("ゲームは終了しています");
  const me = state.players.findIndex((p) => p.id === playerId);
  if (me < 0) return fail("このゲームの参加者ではありません");
  if (state.turn !== me) return fail("あなたの手番ではありません");
  const player = state.players[me];

  if (state.phase === "setup") {
    if (action.type !== "token") return fail("先に番号札を出してください");
    const f = findWire(state, action.wire);
    if (!f || f.p !== me || f.w.color !== "blue") return fail("自分の青いコードを選んでください");
    state.lastAction = { actor: me, wires: [f.w.id], tone: "info" };
    f.w.token =
      state.config.tokenMode === "parity"
        ? { kind: "parity", parity: f.w.value % 2 === 0 ? "even" : "odd" }
        : { kind: "value", value: f.w.value };
    addLog(state, `${player.name}が番号札「${tokenLabel(f.w.token)}」を出した`, "info");
    const next = nextSetupPlayer(state, me);
    if (next === null) startPlaying(state);
    else state.turn = next;
    return { ok: true, state };
  }

  if (action.type === "token") return fail("番号札を出す段階は終わっています");

  if (action.type === "ask") {
    const mine = findWire(state, action.mine);
    const tgt = findWire(state, action.target);
    if (!mine || mine.p !== me || mine.w.cut) return fail("自分の切られていないコードを選んでください");
    if (mine.w.color === "red") return fail("赤のコードでは聞けません");
    if (!tgt || tgt.p === me || tgt.w.cut) return fail("仲間の切られていないコードを指してください");
    const who = state.players[tgt.p].name;
    const say = label(mine.w);
    state.turnsUsed += 1;
    state.lastAction = { actor: me, wires: [mine.w.id, tgt.w.id], tone: isSame(mine.w, tgt.w) ? "ok" : "ng" };
    if (isSame(mine.w, tgt.w)) {
      mine.w.cut = true;
      tgt.w.cut = true;
      addLog(state, `${player.name}→${who}「${say}」？ 当たり、2本切断`, "ok");
    } else if (tgt.w.color === "red") {
      explode(state, `${player.name}が${who}の赤を指して爆発`);
      return { ok: true, state };
    } else {
      state.mistakes += 1;
      addClaim(player, mine.w);
      if (state.config.tokenOnMiss) tgt.w.token = tokenFor(tgt.w);
      addLog(
        state,
        `${player.name}→${who}「${say}」？ 外れ${state.config.tokenOnMiss ? `（正解は「${label(tgt.w)}」）` : ""}、起爆装置+1`,
        "ng",
      );
    }
    if (!checkEnd(state)) advanceTurn(state);
    return { ok: true, state };
  }

  if (action.type === "double") {
    if (!state.config.doubleAllowed) return fail("このミッションではダブル探知は使えません");
    if (player.usedDouble) return fail("ダブル探知はもう使いました");
    const mine = findWire(state, action.mine);
    if (!mine || mine.p !== me || mine.w.cut || mine.w.color !== "blue") return fail("自分の青いコードを選んでください");
    const [a, b] = action.targets.map((id) => findWire(state, id));
    if (!a || !b || a.w.id === b.w.id) return fail("仲間のコードを2本指してください");
    if (a.p === me || a.p !== b.p) return fail("同じ仲間のコードを2本指してください");
    if (a.w.cut || b.w.cut) return fail("切られていないコードを指してください");
    player.usedDouble = true;
    state.turnsUsed += 1;
    const who = state.players[a.p].name;
    const hit = [a, b].find((x) => isSame(mine.w, x.w));
    state.lastAction = { actor: me, wires: [mine.w.id, a.w.id, b.w.id], tone: hit ? "ok" : "ng" };
    if (hit) {
      mine.w.cut = true;
      hit.w.cut = true;
      addLog(state, `${player.name}がダブル探知で${who}に「${label(mine.w)}」？ 当たり、2本切断`, "ok");
    } else if (a.w.color === "red" && b.w.color === "red") {
      explode(state, `${player.name}のダブル探知が赤2本に当たって爆発`);
      return { ok: true, state };
    } else {
      state.mistakes += 1;
      addClaim(player, mine.w);
      addLog(state, `${player.name}がダブル探知で${who}に「${label(mine.w)}」？ 外れ、起爆装置+1`, "ng");
    }
    if (!checkEnd(state)) advanceTurn(state);
    return { ok: true, state };
  }

  if (action.type === "solo") {
    const mine = findWire(state, action.mine);
    if (!mine || mine.p !== me) return fail("自分のコードを選んでください");
    if (!canSolo(state, me, mine.w)) return fail("その値は全部が手元にそろっていません");
    const same = player.wires.filter((w) => !w.cut && isSame(w, mine.w));
    same.forEach((w) => (w.cut = true));
    state.turnsUsed += 1;
    state.lastAction = { actor: me, wires: same.map((w) => w.id), tone: "ok" };
    addLog(state, `${player.name}がソロ切断で「${label(mine.w)}」を${same.length}本切断`, "ok");
    if (!checkEnd(state)) advanceTurn(state);
    return { ok: true, state };
  }

  if (action.type === "revealRed") {
    if (!canRevealRed(player)) return fail("赤以外のコードが残っています");
    const reds = remaining(player);
    reds.forEach((w) => (w.cut = true));
    state.turnsUsed += 1;
    state.lastAction = { actor: me, wires: reds.map((w) => w.id), tone: "info" };
    addLog(state, `${player.name}が赤${reds.length}本を公開`, "info");
    if (!checkEnd(state)) advanceTurn(state);
    return { ok: true, state };
  }

  return fail("不明な行動です");
}

/**
 * 不在の人の番を飛ばす。番号札の段階なら番号札なしで次の人へ、進行中なら行動なしで次の手番へ。
 * 手番上限には数えない（不在の人がいるだけで不利にならないように）
 */
export function skipTurn(prev: GameState, byName: string): ActionResult {
  const state: GameState = structuredClone(prev);
  if (state.phase === "won" || state.phase === "lost") return { ok: false, error: "ゲームは終了しています" };
  const skipped = state.players[state.turn];
  const before = state.turn;
  if (state.phase === "setup") {
    const next = nextSetupPlayer(state, state.turn);
    if (next === null) startPlaying(state);
    else state.turn = next;
  } else {
    advanceTurn(state);
    if (state.turn === before) return { ok: false, error: "ほかに手番を回せる人がいません" };
  }
  state.lastAction = undefined;
  addLog(state, `${byName}が${skipped.name}の${prev.phase === "setup" ? "番号札" : "番"}を飛ばした`, "info");
  return { ok: true, state };
}

// ---------------------------------------------------------------- 見え方

export interface WireView {
  id: number;
  cut: boolean;
  /** 見えているときだけ入る */
  color?: Color;
  value?: number;
  token?: Token;
}

export interface PlayerView {
  id: string;
  name: string;
  seat: number;
  wires: WireView[];
  usedDouble: boolean;
  /** 外したときに口にした値（持っていることだけが分かる。位置は伏せる） */
  claims: Token[];
}

export interface GameView extends Omit<GameState, "players"> {
  players: PlayerView[];
  /** 見ている人の players 添字（観戦者は -1） */
  me: number;
}

/** 見ている人に見せてよい情報だけにする。viewerId が null なら観戦者 */
export function viewFor(state: GameState, viewerId: string | null): GameView {
  const ended = state.phase === "won" || state.phase === "lost";
  const me = state.players.findIndex((p) => p.id === viewerId);
  return {
    ...state,
    me,
    players: state.players.map((p, i) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      usedDouble: p.usedDouble,
      claims: ended ? [] : activeClaims(p),
      wires: p.wires.map((w) =>
        ended || w.cut || i === me
          ? { id: w.id, cut: w.cut, color: w.color, value: w.value, token: w.token }
          : { id: w.id, cut: false, token: w.token },
      ),
    })),
  };
}
