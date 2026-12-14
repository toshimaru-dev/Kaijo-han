// CPU プレイヤーの考え方。
// 受け取るのは「その CPU から見える盤面」（viewFor の結果）だけなので、仲間の裏向きのコードは見えない。
import type { Action, GameView, PlayerView, WireView } from "./rules.js";

export type CpuLevel = "easy" | "normal";
export const CPU_LEVEL_LABEL: Record<CpuLevel, string> = { easy: "やさしい", normal: "ふつう" };

/** コードの中身の候補。青は数字、黄は "Y"、赤は "R" */
type Cand = number | "Y" | "R";

type Rng = () => number;

/** 見えている中身（見えなければ null）。番号札も手がかりにする */
function knownOf(w: WireView): Cand | null {
  if (w.color === "blue") return w.value!;
  if (w.color === "yellow") return "Y";
  if (w.color === "red") return "R";
  if (w.token?.kind === "value") return w.token.value;
  if (w.token?.kind === "yellow") return "Y";
  return null;
}

/** 並び順の手がかりに使える正確な値（見えなければ null） */
function exactValue(w: WireView): number | null {
  if (w.value !== undefined) return w.value;
  if (w.token?.kind === "value") return w.token.value;
  return null;
}

const key = (c: Cand) => String(c);

export interface Beliefs {
  /** まだどこにあるか分からない本数 */
  unseen: Map<string, number>;
  /** 仲間の裏向きのコードごとの、中身の確率 */
  probs: Map<number, Map<string, number>>;
}

/** 二項分布で「L 回中 j 回以上」の確率 */
function binomAtLeast(L: number, p: number, j: number): number {
  let sum = 0;
  let c = 1; // C(L, k)
  for (let k = 0; k <= L; k++) {
    if (k >= j) sum += c * p ** k * (1 - p) ** (L - k);
    c = (c * (L - k)) / (k + 1);
  }
  return Math.min(1, Math.max(0, sum));
}

interface Atom { pos: number; key: string; w: number }

/**
 * 見えている情報から、裏向きのコードの中身を確率で見積もる。
 * 手がかりで挟まれた裏向きのコードの並びを「その範囲の残りから取り出して小さい順に並べたもの」とみなし、
 * 何番目かに応じた確率（順序統計）を出す
 */
export function estimate(g: GameView): Beliefs {
  const maxBlue = g.config.maxBlue;
  const unseen = new Map<string, number>();
  for (let v = 1; v <= maxBlue; v++) unseen.set(key(v), 4);
  unseen.set("Y", g.config.yellow);
  unseen.set("R", g.config.red);
  for (const p of g.players)
    for (const w of p.wires) {
      const k = knownOf(w);
      if (k !== null) unseen.set(key(k), (unseen.get(key(k)) ?? 0) - 1);
    }
  const u = (k: string) => Math.max(0, unseen.get(k) ?? 0);
  const gaps = Math.max(1, maxBlue - 1);
  // 赤の手がかりがあれば、赤はそのすき間にだけあるとみなす（候補が多いときは均等に割る）
  const hintGaps = g.redGaps ?? [];
  const redShare = (gp: number) =>
    hintGaps.length === 0 ? 1 / gaps : hintGaps.filter((x) => x === gp).length / hintGaps.length;

  const probs = new Map<number, Map<string, number>>();
  g.players.forEach((p, pi) => {
    if (pi === g.me) return;
    const ws = p.wires;
    let i = 0;
    while (i < ws.length) {
      if (knownOf(ws[i]) !== null || ws[i].cut) {
        i++;
        continue;
      }
      // 裏向きが続く区間 [i, j)
      let j = i;
      while (j < ws.length && knownOf(ws[j]) === null && !ws[j].cut) j++;
      let lo = 1;
      for (let k = i - 1; k >= 0; k--) {
        const v = exactValue(ws[k]);
        if (v !== null) { lo = Math.max(lo, v); break; }
      }
      let hi = maxBlue;
      for (let k = j; k < ws.length; k++) {
        const v = exactValue(ws[k]);
        if (v !== null) { hi = Math.min(hi, v); break; }
      }
      // 範囲内の候補（黄・赤は数字のすき間に均等に散らばっているとみなす）
      const atoms: Atom[] = [];
      for (let v = Math.ceil(lo); v <= Math.floor(hi); v++) atoms.push({ pos: v, key: key(v), w: u(key(v)) });
      for (let gp = 1; gp < maxBlue; gp++) {
        const pos = gp + 0.5;
        if (pos <= lo || pos >= hi) continue;
        atoms.push({ pos, key: "Y", w: u("Y") / gaps }, { pos, key: "R", w: u("R") * redShare(gp) });
      }
      atoms.sort((a, b) => a.pos - b.pos);
      const W = atoms.reduce((a, b) => a + b.w, 0);
      const L = j - i;
      for (let n = 0; n < L; n++) {
        const w = ws[i + n];
        const m = new Map<string, number>();
        if (W <= 0) {
          atoms.forEach((a) => m.set(a.key, (m.get(a.key) ?? 0) + 1 / atoms.length));
        } else {
          let cum = 0;
          let prevAtMost = 0;
          for (const a of atoms) {
            cum += a.w;
            const atMost = binomAtLeast(L, Math.min(1, cum / W), n + 1);
            m.set(a.key, (m.get(a.key) ?? 0) + Math.max(0, atMost - prevAtMost));
            prevAtMost = atMost;
          }
        }
        // 偶奇の番号札があれば、それに合う青だけに絞る
        if (w.token?.kind === "parity") {
          const want = w.token.parity === "even" ? 0 : 1;
          for (const k2 of [...m.keys()]) if (k2 === "Y" || k2 === "R" || Number(k2) % 2 !== want) m.delete(k2);
        }
        const total = [...m.values()].reduce((a, b) => a + b, 0);
        if (total > 0) for (const [k2, v] of m) m.set(k2, v / total);
        probs.set(w.id, m);
      }
      i = j;
    }
    // 外したときの宣言：その人はその値を少なくとも1本持っている（位置は分からない）
    for (const t of p.claims ?? []) {
      const k = t.kind === "value" ? String(t.value) : t.kind === "yellow" ? "Y" : null;
      if (!k) continue;
      const hidden = ws.filter((w) => probs.has(w.id) && (probs.get(w.id)!.get(k) ?? 0) > 0);
      const sum = hidden.reduce((a, w) => a + probs.get(w.id)!.get(k)!, 0);
      if (sum <= 0 || sum >= 1) continue;
      for (const w of hidden) {
        const m = probs.get(w.id)!;
        const pk = Math.min(0.95, m.get(k)! / sum);
        const rest = 1 - m.get(k)!;
        for (const [k2, v] of m) m.set(k2, k2 === k ? pk : rest > 0 ? (v * (1 - pk)) / rest : 0);
      }
    }
  });
  return { unseen, probs };
}

function pick<T>(arr: T[], rng: Rng): T {
  return arr[Math.floor(rng() * arr.length)];
}

const RED_FEAR = 3;

/** CPU の手を決める。g は CPU 自身から見た盤面（g.me が CPU） */
export function chooseAction(g: GameView, level: CpuLevel, rng: Rng = Math.random): Action {
  const me = g.players[g.me];
  const mine = me.wires.filter((w) => !w.cut);

  // 番号札：ふつうは真ん中あたりの青、やさしいは適当な青
  if (g.phase === "setup") {
    const blues = me.wires.filter((w) => w.color === "blue");
    const w = level === "normal" ? blues[Math.floor(blues.length / 2)] : pick(blues, rng);
    return { type: "token", wire: w.id };
  }

  // 残りが赤だけなら公開
  if (mine.length > 0 && mine.every((w) => w.color === "red")) return { type: "revealRed" };

  const b = estimate(g);
  const knownElsewhere = (c: string) =>
    g.players.some((p, pi) => pi !== g.me && p.wires.some((w) => !w.cut && knownOf(w) !== null && key(knownOf(w)!) === c));

  // ソロ切断：その値の残りが全部手元にあるなら、ノーリスクで進める
  for (const w of mine) {
    if (w.color === "red") continue;
    const c = key(knownOf(w)!);
    if ((b.unseen.get(c) ?? 0) === 0 && !knownElsewhere(c)) return { type: "solo", mine: w.id };
  }

  // 指して聞く候補をすべて評価する
  interface Option { mine: number; target: number; p: number; red: number; score: number; owner: number }
  const options: Option[] = [];
  for (const m of mine) {
    if (m.color === "red") continue;
    const c = key(knownOf(m)!);
    g.players.forEach((p, pi) => {
      if (pi === g.me) return;
      for (const t of p.wires) {
        if (t.cut) continue;
        const k = knownOf(t);
        let pr: number;
        let red: number;
        if (k !== null) {
          if (key(k) !== c) continue;
          pr = 1;
          red = 0;
        } else {
          const dist = b.probs.get(t.id);
          pr = dist?.get(c) ?? 0;
          red = dist?.get("R") ?? 0;
        }
        options.push({ mine: m.id, target: t.id, p: pr, red, score: pr - RED_FEAR * red, owner: pi });
      }
    });
  }

  if (options.length === 0) {
    // 聞ける相手がいない（ふつうは起きない）
    const w = mine.find((x) => x.color !== "red");
    return w ? { type: "solo", mine: w.id } : { type: "revealRed" };
  }

  options.sort((a, b2) => b2.score - a.score || b2.p - a.p);
  const best = options[0];
  if (best.p >= 0.999) return { type: "ask", mine: best.mine, target: best.target };

  if (level === "easy") {
    // やさしい：ときどき、赤の心配が小さい中から適当に聞く
    if (rng() < 0.35) {
      const safe = options.filter((o) => o.red < 0.2);
      const o = pick(safe.length ? safe : options, rng);
      return { type: "ask", mine: o.mine, target: o.target };
    }
    return { type: "ask", mine: best.mine, target: best.target };
  }

  // ダブル探知：1本では心もとないが、2本なら見込みが大きく上がるとき
  if (g.config.doubleAllowed && !me.usedDouble && best.p < 0.5) {
    let bestDouble: { mine: number; targets: [number, number]; score: number } | null = null;
    for (const m of mine) {
      if (m.color !== "blue") continue;
      const c = key(m.value!);
      g.players.forEach((p, pi) => {
        if (pi === g.me) return;
        const cands = p.wires
          .filter((t) => !t.cut && knownOf(t) === null)
          .map((t) => ({ t, p: b.probs.get(t.id)?.get(c) ?? 0, red: b.probs.get(t.id)?.get("R") ?? 0 }))
          .sort((x, y) => y.p - y.red - (x.p - x.red));
        if (cands.length < 2) return;
        const [x, y] = cands;
        const any = 1 - (1 - x.p) * (1 - y.p);
        const score = any - RED_FEAR * x.red * y.red;
        if (!bestDouble || score > bestDouble.score) bestDouble = { mine: m.id, targets: [x.t.id, y.t.id], score };
      });
    }
    const d = bestDouble as { mine: number; targets: [number, number]; score: number } | null;
    if (d && d.score > best.score + 0.15) return { type: "double", mine: d.mine, targets: d.targets };
  }

  // 同点の中から少しだけ揺らす（毎回同じ人ばかり指さないように）
  const top = options.filter((o) => o.score >= best.score - 1e-9);
  const o = pick(top, rng);
  return { type: "ask", mine: o.mine, target: o.target };
}

/** CPU かどうかと強さ（プレイヤーID の決まりで見分ける） */
export function cpuLevelOf(id: string): CpuLevel | null {
  const m = /^cpu-(easy|normal)-/.exec(id);
  return m ? (m[1] as CpuLevel) : null;
}

export function newCpuId(level: CpuLevel): string {
  return `cpu-${level}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 表示用：プレイヤーが CPU なら強さの名前 */
export function cpuLabel(p: Pick<PlayerView, "id">): string | null {
  const l = cpuLevelOf(p.id);
  return l ? `CPU・${CPU_LEVEL_LABEL[l]}` : null;
}
