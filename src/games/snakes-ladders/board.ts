/** Pure board logic for Snakes & Ladders: layouts, square coordinates and moves. No timers or networking. */
export type Jump = [from: number, to: number];
export interface Board { snakes: Jump[]; ladders: Jump[] }

export const SIZE = 10;
export const LAST = SIZE * SIZE;

/** A traditional layout: nine ladders and ten snakes. */
export const CLASSIC: Board = {
  ladders: [[1, 38], [4, 14], [9, 31], [21, 42], [28, 84], [36, 44], [51, 67], [71, 91], [80, 99]],
  snakes: [[16, 6], [47, 26], [49, 11], [56, 53], [62, 19], [64, 60], [87, 24], [93, 73], [95, 75], [98, 78]],
};

export interface Rules {
  /** Need the exact number to land on 100; overshoot bounces back. */
  exact: boolean;
  /** Rolling a 6 earns another roll. */
  sixAgain: boolean;
  /** Three 6s in a row sends you back to where your turn started (needs sixAgain). */
  threeSixes: boolean;
  /** A freshly shuffled board instead of the classic one. */
  randomBoard: boolean;
  /** Landing on someone's square sends them back to the start. */
  bump: boolean;
  turnSec: number;
}
export const DEFAULT_RULES: Rules = { exact: true, sixAgain: true, threeSixes: true, randomBoard: false, bump: false, turnSec: 15 };
export const TURN_SECS = [10, 15, 30] as const;
export const RULE_INFO: { key: "exact" | "sixAgain" | "threeSixes" | "randomBoard" | "bump"; name: string; desc: string }[] = [
  { key: "exact", name: "Exact finish", desc: "You need the exact roll to land on 100. Overshoot and you bounce back." },
  { key: "sixAgain", name: "Six rolls again", desc: "Roll a 6 and you get another go." },
  { key: "threeSixes", name: "Three sixes", desc: "Three 6s in a row and you go back to where your turn began." },
  { key: "randomBoard", name: "Random board", desc: "Shuffle the snakes and ladders into a brand new board." },
  { key: "bump", name: "Bump", desc: "Land on someone's square and they go back to the start." },
];

/** Centre of a square on a 10x10 grid, in square units with (0,0) at the top left. Numbering snakes back and forth from the bottom left. */
export function cellXY(n: number): { x: number; y: number } {
  if (n <= 0) return { x: -0.7, y: SIZE - 0.5 }; // waiting just off the board, by square 1
  const row = Math.floor((n - 1) / SIZE), i = (n - 1) % SIZE;
  const col = row % 2 === 0 ? i : SIZE - 1 - i;
  return { x: col + 0.5, y: SIZE - 1 - row + 0.5 };
}

export interface Move {
  roll: number;
  from: number;
  /** Squares stepped through, in order, ending on the square the die says. */
  steps: number[];
  /** Square reached by walking, before any snake or ladder. */
  landed: number;
  /** Where the pawn ends up. */
  to: number;
  via: "snake" | "ladder" | null;
  bounced: boolean;
}

export function move(board: Board, from: number, roll: number, exact: boolean): Move {
  const steps: number[] = [];
  let p = from, dir = 1, bounced = false;
  for (let k = 0; k < roll; k++) {
    if (p === LAST && exact) { dir = -1; bounced = true; }
    if (p === LAST && !exact) break;
    p += dir;
    steps.push(p);
  }
  const landed = p;
  const ladder = board.ladders.find(([a]) => a === landed);
  const snake = board.snakes.find(([a]) => a === landed);
  const to = ladder ? ladder[1] : snake ? snake[1] : landed;
  return { roll, from, steps, landed, to, via: ladder ? "ladder" : snake ? "snake" : null, bounced };
}

/**
 * A random but fair board: 8-9 ladders and 9-10 snakes, no square used twice, nothing on 1 or 100,
 * no snake head in the last row's final squares that would be impossible to dodge, and every jump spanning at least one row.
 */
export function randomBoard(rand: () => number): Board {
  for (let attempt = 0; attempt < 200; attempt++) {
    const used = new Set<number>([1, LAST]);
    const ri = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
    const pick = (lo: number, hi: number, minSpan: number, up: boolean): Jump | null => {
      for (let t = 0; t < 60; t++) {
        const a = ri(lo, hi);
        const b = up ? ri(a + minSpan, Math.min(LAST - 1, a + 55)) : ri(Math.max(2, a - 55), a - minSpan);
        if (b < 2 || b > LAST - 1 || used.has(a) || used.has(b)) continue;
        if (Math.floor((a - 1) / SIZE) === Math.floor((b - 1) / SIZE)) continue;
        used.add(a); used.add(b);
        return [a, b];
      }
      return null;
    };
    const ladders: Jump[] = [], snakes: Jump[] = [];
    const nl = ri(8, 9), ns = ri(9, 10);
    for (let k = 0; k < nl; k++) { const j = pick(2, 80, 10, true); if (j) ladders.push(j); }
    for (let k = 0; k < ns; k++) { const j = pick(15, 99, 10, false); if (j) snakes.push(j); }
    // Too many snakes in a row near the end would make the finish a lottery.
    const lateSnakes = snakes.filter(([a]) => a > 90).length;
    if (ladders.length >= 7 && snakes.length >= 8 && lateSnakes <= 3) return { ladders, snakes };
  }
  return CLASSIC;
}

/** Bezier for drawing a snake from head (higher square) to tail, with a lazy S-bend. Points are in square units. */
export function snakeCurve(from: number, to: number, wiggle: number): [number, number][] {
  const a = cellXY(from), b = cellXY(to);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len, amp = Math.min(1.6, 0.35 + len * 0.18) * wiggle;
  const c1 = { x: a.x + dx * 0.3 + nx * amp, y: a.y + dy * 0.3 + ny * amp };
  const c2 = { x: a.x + dx * 0.7 - nx * amp, y: a.y + dy * 0.7 - ny * amp };
  const pts: [number, number][] = [];
  const n = Math.max(24, Math.round(len * 14));
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([
      u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
      u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
    ]);
  }
  return pts;
}
