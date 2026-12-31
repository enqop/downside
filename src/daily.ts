import puzzles from './data/puzzles.json'
import type { Board, Side } from './rules'

type Raw = [me: number, them: number, last: number, answer: number]

/** Day one is the day the game came back. */
const FIRST = Date.UTC(2026, 11, 31) / 864e5

/** The puzzle turns over at the player's own midnight. */
export function today(now = new Date()): number {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5) - FIRST
}

export interface Puzzle { number: number; marks: number; board: Board; answer: number }

export function puzzleFor(day: number): Puzzle {
  const d = Math.max(0, day)
  const level = d % 3
  const list = (puzzles as unknown as Raw[][])[level]
  // A stride that shares no factor with the list walks through all of it before repeating.
  const [me, them, last, answer] = list[(Math.floor(d / 3) * 37 + 11) % list.length]
  const cells = new Uint8Array(36)
  for (let i = 0; i < 36; i++) {
    const bit = 2 ** (Math.floor(i / 6) * 7 + (i % 6))
    cells[i] = Math.floor(me / bit) % 2 ? 1 : Math.floor(them / bit) % 2 ? 2 : 0
  }
  return { number: d + 1, marks: level + 2, answer, board: { n: 6, k: 4, cells, last: last > 3 ? null : (last as Side), turn: 1 } }
}
