/**
 * The mind reader: a small model of one particular player.
 *
 * Before every move of yours it gives each legal move a probability, writes down its
 * favourite, and then learns from what you actually did. It is a softmax over a dozen
 * features, trained one move at a time in your browser. It starts out expecting a
 * sensible stranger and drifts towards you.
 */
import { isLegal, moveOf, type Board, type Move } from './rules'
import { PROVEN } from './wasm'

export const FEATURES = 16
export type Weights = number[]

export const STRANGER: Weights = [1.4, 5, -3, 0.35, 0, 0, 0, 0, 0, 0, 0.3, 0, 0.3, 0.1, 0.1, 0]

function features(b: Board, m: Move, score: number, best: number, mine: Move | null): number[] {
  const f = new Array<number>(FEATURES).fill(0)
  f[0] = -Math.min(3, (best - Math.max(-600, Math.min(600, score))) / 150)
  f[1] = score > PROVEN ? 1 : 0
  f[2] = score < -PROVEN ? 1 : 0
  if (b.last !== null) {
    f[3] = m.side === b.last ? 1 : 0
    f[4] = m.side === (b.last + 1) % 4 ? 1 : 0
    f[5] = m.side === (b.last + 3) % 4 ? 1 : 0
  }
  f[6 + m.side] = 1
  f[10] = 1 - Math.abs(m.lane - 2.5) / 2.5
  f[11] = m.lane === 0 || m.lane === 5 ? 1 : 0
  if (mine) {
    f[12] = m.side === mine.side ? 1 : 0
    f[13] = m.lane === mine.lane ? 1 : 0
    f[14] = Math.abs(m.lane - mine.lane) === 1 ? 1 : 0
    f[15] = m.side === mine.side && m.lane === mine.lane ? 1 : 0
  }
  return f
}

export interface Guess { probs: number[]; move: number }

/** `scores` is the engine's quick look at all 24 moves. `mine` is your previous move. */
export function guess(w: Weights, b: Board, scores: (number | null)[], mine: Move | null): Guess {
  const best = Math.min(600, Math.max(...scores.map((s) => s ?? -Infinity)))
  const logits = scores.map((s, i) => (s === null || !isLegal(b, moveOf(i)) ? -Infinity : features(b, moveOf(i), s, best, mine).reduce((a, f, k) => a + f * w[k], 0)))
  const top = Math.max(...logits)
  const exp = logits.map((l) => Math.exp(l - top))
  const sum = exp.reduce((a, e) => a + e, 0)
  return { probs: exp.map((e) => e / sum), move: logits.indexOf(top) }
}

/** One step of gradient ascent on the move you really made. */
export function learn(w: Weights, b: Board, scores: (number | null)[], mine: Move | null, did: number, rate = 0.12): Weights {
  const { probs } = guess(w, b, scores, mine)
  const best = Math.min(600, Math.max(...scores.map((s) => s ?? -Infinity)))
  const g = new Array<number>(FEATURES).fill(0)
  scores.forEach((s, i) => {
    if (s === null) return
    const f = features(b, moveOf(i), s, best, mine)
    const d = (i === did ? 1 : 0) - probs[i]
    f.forEach((v, k) => { g[k] += d * v })
  })
  return w.map((v, k) => v + rate * g[k] - 0.002 * (v - STRANGER[k]))
}
