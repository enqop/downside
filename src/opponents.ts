import { moveOf, play, type Board, type Move } from './rules'
import { guess, type Weights } from './reader'
import { PROVEN, WIN, type Engine } from './wasm'

export interface Opponent {
  id: 'original' | 'instinct' | 'foresight' | 'reader' | 'solved'
  name: string
  line: string
}

export const OPPONENTS: Opponent[] = [
  { id: 'original', name: '2019', line: 'The AI from the first version of this game, bugs included. It assumes any future it can’t see is a bad one.' },
  { id: 'instinct', name: 'Instinct', line: 'A tiny neural network that taught itself by playing itself. It plays on feel and barely looks ahead.' },
  { id: 'foresight', name: 'Foresight', line: 'The same network, looking one move deeper.' },
  { id: 'reader', name: 'Reader', line: 'Studies how you play, then picks the move you in particular will get wrong.' },
  { id: 'solved', name: 'Solved', line: 'It has solved the game. Whoever goes first can force a win, so you go first.' },
]

/** Choose a reply. `w` is what the mind reader knows about the human. */
export function choose(e: Engine, id: Opponent['id'], b: Board, w: Weights, humanLast: Move | null): number {
  switch (id) {
    case 'original': return e.reply2019(b)
    case 'instinct': return e.think(b, 1, 1e6).move
    case 'foresight': return e.think(b, 2, 1e6).move
    case 'reader': return trap(e, b, w, humanLast, 100_000, 4)
    case 'solved': {
      const known = e.book(b)
      return known >= 0 ? known : trap(e, b, w, humanLast, 1_500_000, 6)
    }
  }
}

/** Among the moves that are nearly best, take the one this player is likeliest to answer badly. */
function trap(e: Engine, b: Board, w: Weights, humanLast: Move | null, nodes: number, depth: number): number {
  const best = e.think(b, 36, nodes)
  // A forced win needs no trap.
  if (best.score > PROVEN) return best.move
  const scores = e.moves(b, depth)
  const top = Math.max(...scores.map((s) => s ?? -Infinity))
  let pick = best.move, high = -Infinity
  scores.forEach((s, id) => {
    if (s === null) return
    // When every move loses, any that holds out for three more replies is worth a try.
    const near = best.score < -PROVEN ? WIN + s >= 5 : s >= Math.max(top - 90, -PROVEN)
    if (!near && id !== best.move) return
    const p = play(b, moveOf(id))
    if (p.winner || p.full) return
    const replies = e.moves(p.board, 4)
    const { probs } = guess(w, p.board, replies, humanLast)
    const squash = (v: number) => Math.tanh(v / 250)
    const hope = probs.reduce((a, q, i) => a - (replies[i] === null ? 0 : q * squash(replies[i])), 0)
    const value = 0.5 * squash(s) + 0.5 * hope + (id === best.move ? 0.05 : 0)
    if (value > high) { high = value; pick = id }
  })
  return pick
}
