import { test } from "node:test";
import assert from "node:assert/strict";
import { applyAction, newGame, resolveConfig, viewFor, MISSIONS, type GameState } from "./rules.js";
import { chooseAction, estimate, type CpuLevel } from "./cpu.js";

/** 再現できる乱数 */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** CPU だけで1ゲーム遊ぶ。反則手が出たら例外 */
function playOut(mission: number, players: number, level: CpuLevel, seed: number): GameState {
  const rng = seeded(seed);
  const members = Array.from({ length: players }, (_, i) => ({ id: `cpu-${level}-${i}aaaaaaa`, name: `C${i}` }));
  let g = newGame(members, resolveConfig({ mission }, players), rng);
  for (let step = 0; step < 500 && g.phase !== "won" && g.phase !== "lost"; step++) {
    const who = g.players[g.turn].id;
    const action = chooseAction(viewFor(g, who), level, rng);
    const r = applyAction(g, who, action);
    if (!r.ok) throw new Error(`反則手（ミッション${mission}・${players}人・seed ${seed}）: ${r.error} ${JSON.stringify(action)}`);
    g = r.state;
  }
  assert.ok(g.phase === "won" || g.phase === "lost", "ゲームが終わらない");
  return g;
}

test("CPU：全ミッション・2〜5人で反則手を出さずに最後まで遊べる", () => {
  for (const m of MISSIONS)
    for (let n = 2; n <= 5; n++)
      for (let seed = 1; seed <= 6; seed++) playOut(m.no, n, seed % 2 ? "normal" : "easy", seed * 97 + m.no * 13 + n);
});

test("CPU：見えていない情報は使わない（仲間のコードの中身を書き換えても手が変わらない）", () => {
  const rng = seeded(7);
  const members = [0, 1, 2].map((i) => ({ id: `cpu-normal-${i}xxxxxxx`, name: `C${i}` }));
  let g = newGame(members, resolveConfig({ mission: 3 }, 3), rng);
  while (g.phase === "setup") {
    const who = g.players[g.turn].id;
    g = (applyAction(g, who, chooseAction(viewFor(g, who), "normal", seeded(1))) as { ok: true; state: GameState }).state;
  }
  const who = g.players[g.turn].id;
  const a1 = chooseAction(viewFor(g, who), "normal", seeded(3));
  // 仲間の裏向きのコードの中身をこっそり変える
  const tampered: GameState = structuredClone(g);
  tampered.players.forEach((p, i) => {
    if (i === g.turn) return;
    p.wires.forEach((w) => {
      if (!w.cut && !w.token) w.value = 99;
    });
  });
  const a2 = chooseAction(viewFor(tampered, who), "normal", seeded(3));
  assert.deepEqual(a1, a2);
});

test("推理：番号札で挟まれた裏向きのコードは、その間の数字だけが候補になる", () => {
  const rng = seeded(11);
  const members = [0, 1].map((i) => ({ id: `cpu-normal-${i}xxxxxxx`, name: `C${i}` }));
  const g = newGame(members, resolveConfig({ mission: 2 }, 2), rng);
  // 仲間のコード立ての 1本目と 3本目に番号札を置いた状態を作る
  const other = g.players[1];
  other.wires = [
    { id: 901, color: "blue", value: 5, cut: false, token: { kind: "value", value: 5 } },
    { id: 902, color: "blue", value: 6, cut: false },
    { id: 903, color: "blue", value: 7, cut: false, token: { kind: "value", value: 7 } },
  ];
  g.phase = "playing";
  const b = estimate(viewFor(g, g.players[0].id));
  const dist = b.probs.get(902)!;
  const keys = [...dist.keys()].filter((k) => dist.get(k)! > 0);
  assert.ok(keys.every((k) => ["5", "6", "7", "Y", "R"].includes(k)), keys.join(","));
});

test("CPU の勝率（参考値）：ふつうはやさしいより勝てる", () => {
  const rate = (level: CpuLevel, mission: number) => {
    let won = 0;
    const N = 60;
    for (let s = 1; s <= N; s++) if (playOut(mission, 4, level, s * 31 + mission).phase === "won") won++;
    return won / N;
  };
  const lines: string[] = [];
  let normalSum = 0;
  let easySum = 0;
  for (const m of [1, 2, 3, 5, 7, 9]) {
    const n = rate("normal", m);
    const e = rate("easy", m);
    normalSum += n;
    easySum += e;
    lines.push(`M${m}: ふつう ${(n * 100).toFixed(0)}% / やさしい ${(e * 100).toFixed(0)}%`);
  }
  console.log("CPU 4人の勝率\n" + lines.join("\n"));
  assert.ok(normalSum >= easySum, "ふつうの方が勝率が低い");
});
