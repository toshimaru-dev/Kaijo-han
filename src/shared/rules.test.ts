import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAction, skipTurn, newGame, resolveConfig, turnLimitFor, viewFor, redGapsFor,
  type GameState, type Wire, type GameConfig, type RedHint,
} from "./rules.js";

const members = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));

/** 決まった手札で始める（配りをテストから切り離す） */
function fixed(hands: Array<Array<[Wire["color"], number]>>, over: Partial<GameConfig> = {}): GameState {
  const config: GameConfig = { ...resolveConfig({ mission: 3 }, hands.length), tokenMode: "none", ...over };
  let id = 1;
  return {
    phase: "playing",
    config,
    players: hands.map((h, i) => ({
      id: `p${i}`, name: `P${i}`, seat: i, usedDouble: false,
      wires: h.map(([color, value]) => ({ id: id++, color, value, cut: false })),
    })),
    turn: 0, mistakes: 0, turnsUsed: 0, log: [], logSeq: 0,
  };
}

const ok = (r: ReturnType<typeof applyAction>) => {
  if (!r.ok) throw new Error(r.error);
  return r.state;
};

test("配り：全コードを配り切り、小さい順に並び、先頭の人から多く配る", () => {
  const cfg = resolveConfig({ mission: 3 }, 3);
  const g = newGame(members(3), cfg);
  const all = g.players.flatMap((p) => p.wires);
  assert.equal(all.length, 12 * 4 + 2 + 1);
  assert.deepEqual(g.players.map((p) => p.wires.length), [17, 17, 17]);
  for (const p of g.players) {
    const vals = p.wires.map((w) => w.value);
    assert.deepEqual(vals, [...vals].sort((a, b) => a - b));
  }
  const g2 = newGame(members(5), resolveConfig({ mission: 2 }, 5));
  assert.deepEqual(g2.players.map((p) => p.wires.length), [10, 10, 10, 10, 9]);
  const specials = all.filter((w) => w.color !== "blue").map((w) => w.value);
  assert.ok(specials.every((v) => !Number.isInteger(v)));
});

test("ミッション設定：ミス許容と手番上限", () => {
  assert.equal(resolveConfig({ mission: 1 }, 3).mistakeLimit, 4);
  assert.equal(resolveConfig({ mission: 9 }, 2).mistakeLimit, 1);
  assert.equal(resolveConfig({ mission: 7 }, 4).turnLimit, turnLimitFor(12, 2, 4));
  assert.equal(turnLimitFor(12, 2, 4), 25 + 4 + 2);
  assert.equal(resolveConfig({ mission: 8 }, 3).doubleAllowed, false);
});

test("番号札：手番順に出し、全員出したら進行中になる", () => {
  let g = newGame(members(2), resolveConfig({ mission: 2 }, 2));
  assert.equal(g.phase, "setup");
  for (let k = 0; k < 2; k++) {
    const p = g.players[g.turn];
    const blue = p.wires.find((w) => w.color === "blue")!;
    g = ok(applyAction(g, p.id, { type: "token", wire: blue.id }));
  }
  assert.equal(g.phase, "playing");
  assert.equal(g.players.filter((p) => p.wires.some((w) => w.token)).length, 2);
});

test("偶奇ミッションでは番号札が偶奇になる", () => {
  let g = newGame(members(2), resolveConfig({ mission: 6 }, 2));
  const p = g.players[g.turn];
  const blue = p.wires.find((w) => w.color === "blue")!;
  g = ok(applyAction(g, p.id, { type: "token", wire: blue.id }));
  const t = g.players.flatMap((x) => x.wires).find((w) => w.id === blue.id)!.token!;
  assert.equal(t.kind, "parity");
});

test("指して聞く：当たりは2本切断して次の手番", () => {
  const g = ok(applyAction(fixed([[["blue", 3], ["blue", 5]], [["blue", 3], ["blue", 5]]]), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.ok(g.players[0].wires[0].cut && g.players[1].wires[0].cut);
  assert.equal(g.turn, 1);
  assert.equal(g.mistakes, 0);
});

test("指して聞く：黄は黄どうしで一致", () => {
  const g = ok(applyAction(fixed([[["yellow", 3.2], ["blue", 5]], [["yellow", 7.4], ["blue", 5]]]), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.ok(g.players[1].wires[0].cut);
});

test("指して聞く：外れは起爆装置+1と正しい番号札", () => {
  const g = ok(applyAction(fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5]]]), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.equal(g.mistakes, 1);
  assert.deepEqual(g.players[1].wires[0].token, { kind: "value", value: 4 });
});

test("壊れた計器：外しても番号札がつかない", () => {
  const g = ok(applyAction(fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5]]], { tokenOnMiss: false }), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.equal(g.players[1].wires[0].token, undefined);
});

test("赤を指すと即爆発", () => {
  const g = ok(applyAction(fixed([[["blue", 3]], [["red", 3.5], ["blue", 3]]]), "p0", { type: "ask", mine: 1, target: 2 }));
  assert.equal(g.phase, "lost");
});

test("起爆装置が上限で爆発", () => {
  const g = ok(applyAction(fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5]]], { mistakeLimit: 1 }), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.equal(g.phase, "lost");
});

test("手番以外・不正な行動は受け付けない", () => {
  const s = fixed([[["blue", 3], ["red", 3.5]], [["blue", 3]]]);
  assert.equal(applyAction(s, "p1", { type: "ask", mine: 3, target: 1 }).ok, false);
  assert.equal(applyAction(s, "p0", { type: "ask", mine: 2, target: 3 }).ok, false);
  assert.equal(applyAction(s, "p0", { type: "ask", mine: 1, target: 2 }).ok, false);
  assert.equal(applyAction(s, "p0", { type: "solo", mine: 1 }).ok, false);
});

test("ダブル探知：どちらかが一致で切断、1人1回", () => {
  let g = fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5], ["blue", 6]]]);
  g = ok(applyAction(g, "p0", { type: "double", mine: 2, targets: [3, 4] }));
  assert.ok(g.players[1].wires[1].cut);
  assert.ok(g.players[0].usedDouble);
  g.turn = 0;
  assert.equal(applyAction(g, "p0", { type: "double", mine: 1, targets: [3, 5] }).ok, false);
});

test("ダブル探知：2本とも赤なら爆発、片方赤なら起爆装置+1", () => {
  const both = ok(applyAction(fixed([[["blue", 3]], [["red", 1.5], ["red", 2.5], ["blue", 3]]]), "p0", { type: "double", mine: 1, targets: [2, 3] }));
  assert.equal(both.phase, "lost");
  const one = ok(applyAction(fixed([[["blue", 3]], [["red", 1.5], ["blue", 2], ["blue", 3]]]), "p0", { type: "double", mine: 1, targets: [2, 3] }));
  assert.equal(one.phase, "playing");
  assert.equal(one.mistakes, 1);
});

test("ソロ切断：残りが全部手元にあればまとめて切れる", () => {
  const s = fixed([[["blue", 2], ["blue", 2], ["blue", 2], ["blue", 2], ["blue", 5]], [["blue", 5]]]);
  const g = ok(applyAction(s, "p0", { type: "solo", mine: 1 }));
  assert.equal(g.players[0].wires.filter((w) => w.cut).length, 4);
});

test("赤を公開：残りが赤だけなら空にでき、全員空で成功", () => {
  let g = fixed([[["red", 2.5]], [["blue", 3]], [["blue", 3]]]);
  g = ok(applyAction(g, "p0", { type: "revealRed" }));
  assert.equal(g.turn, 1);
  g = ok(applyAction(g, "p1", { type: "ask", mine: 2, target: 3 }));
  assert.equal(g.phase, "won");
});

test("コード立てが空の人は手番を飛ばす", () => {
  let g = fixed([[["blue", 3]], [["blue", 3]], [["blue", 5], ["blue", 5], ["blue", 5], ["blue", 5]]]);
  g = ok(applyAction(g, "p0", { type: "ask", mine: 1, target: 2 }));
  assert.equal(g.turn, 2);
  g = ok(applyAction(g, "p2", { type: "solo", mine: 3 }));
  assert.equal(g.phase, "won");
});

test("手番上限に達すると時間切れ", () => {
  const g = ok(applyAction(fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5]]], { turnLimit: 1 }), "p0", { type: "ask", mine: 1, target: 3 }));
  assert.equal(g.phase, "lost");
});

test("見え方：仲間の未切断コードは値も色も隠れる", () => {
  const s = fixed([[["blue", 3], ["red", 3.5]], [["blue", 3], ["yellow", 4.5]]]);
  s.players[1].wires[1].token = { kind: "yellow" };
  const v = viewFor(s, "p0");
  assert.equal(v.me, 0);
  assert.equal(v.players[0].wires[1].color, "red");
  assert.equal(v.players[1].wires[0].value, undefined);
  assert.equal(v.players[1].wires[0].color, undefined);
  assert.deepEqual(v.players[1].wires[1].token, { kind: "yellow" });
  const spectator = viewFor(s, null);
  assert.ok(spectator.players.every((p) => p.wires.every((w) => w.value === undefined)));
});

test("番を飛ばす：進行中は次の手番へ、手番上限には数えない", () => {
  const s = fixed([[["blue", 3]], [["blue", 3]], [["blue", 5], ["blue", 5], ["blue", 5], ["blue", 5]]], { turnLimit: 5 });
  const g = ok(skipTurn(s, "P1"));
  assert.equal(g.turn, 1);
  assert.equal(g.turnsUsed, 0);
  assert.match(g.log[0].text, /P0の番を飛ばした/);
});

test("番を飛ばす：番号札の段階なら番号札なしで次の人へ", () => {
  const s = newGame(members(3), resolveConfig({ mission: 2 }, 3));
  const first = s.turn;
  const g = ok(skipTurn(s, "誰か"));
  assert.equal(g.phase, "setup");
  assert.equal(g.turn, first + 1);
  assert.ok(g.players[first].wires.every((w) => !w.token));
});

test("番を飛ばす：ほかに回せる人がいなければ飛ばせない", () => {
  const s = fixed([[["blue", 3], ["blue", 3]], [["blue", 3], ["blue", 3]]]);
  s.players[1].wires.forEach((w) => (w.cut = true));
  assert.equal(skipTurn(s, "P1").ok, false);
});

test("外したとき：位置は伏せ、持っている値だけを宣言として残す。その値を切ると消える", () => {
  const s0 = fixed([[["blue", 3], ["blue", 5]], [["blue", 4], ["blue", 5]]]);
  const mine3 = s0.players[0].wires[0].id;
  const r = ok(applyAction(s0, "p0", { type: "ask", mine: mine3, target: s0.players[1].wires[0].id }));
  const v = viewFor(r, "p1");
  assert.deepEqual(v.players[0].claims, [{ kind: "value", value: 3 }]);
  // 位置（どのコードか）は他の人に見えない
  assert.equal(v.players[0].wires[0].color, undefined);
  assert.equal(v.players[0].wires[0].value, undefined);
  assert.equal(v.players[0].wires[0].token, undefined);
  // 本人が 3 を切ったら宣言は消える
  const s2 = structuredClone(r);
  s2.players[0].wires[0].cut = true;
  assert.deepEqual(viewFor(s2, "p1").players[0].claims, []);
});

test("赤の手がかり：場所が分かる／候補に本物が必ず入る／なし", () => {
  const cfg = (redHint: RedHint, red = 2): GameConfig => ({ ...resolveConfig({ mission: 4 }, 3), red, redHint });
  for (let seed = 1; seed <= 50; seed++) {
    let x = seed;
    const rng = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    const real = [3.4, 7.2];
    assert.deepEqual(redGapsFor(cfg({ kind: "exact" }), real, rng), [3, 7]);
    const among = redGapsFor(cfg({ kind: "among", candidates: 4 }), real, rng);
    assert.equal(among.length, 4);
    assert.ok(among.includes(3) && among.includes(7));
    assert.ok(among.every((g) => g >= 1 && g <= 11));
    assert.deepEqual(redGapsFor(cfg({ kind: "none" }), real, rng), []);
  }
  // 実際に配ったゲームでも、本物の赤のすき間が候補に入っている
  const g = newGame([{ id: "p0", name: "P0" }, { id: "p1", name: "P1" }, { id: "p2", name: "P2" }], resolveConfig({ mission: 5 }, 3));
  const reds = g.players.flatMap((p) => p.wires).filter((w) => w.color === "red");
  assert.equal(g.redGaps!.length, 3);
  for (const w of reds) assert.ok(g.redGaps!.includes(Math.floor(w.value)));
});
