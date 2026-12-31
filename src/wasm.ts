/** Thin wrapper over the engine's numbers-only interface. Runs in the worker and in tests. */
import type { Board } from './rules'

interface Exports {
  memory: WebAssembly.Memory
  out(): number
  clear(): void
  think(ml: number, mh: number, ol: number, oh: number, last: number, depth: number, nodes: number): void
  moves(ml: number, mh: number, ol: number, oh: number, last: number, depth: number): void
  reply_2019(ml: number, mh: number, ol: number, oh: number, last: number): number
  book(ml: number, mh: number, ol: number, oh: number, last: number): number
  play(ml: number, mh: number, ol: number, oh: number, last: number, mv: number): number
}

export interface Thought { move: number; score: number; depth: number; nodes: number; line: number[] }

export const WIN = 10_000
export const PROVEN = 9_000

type Words = [number, number, number, number, number]

/** The mover's marks, the opponent's marks and the last side, as the engine wants them. */
export function toWords(b: Board): Words {
  const w = [0, 0, 0, 0]
  b.cells.forEach((c, i) => {
    if (!c) return
    const bit = Math.floor(i / 6) * 7 + (i % 6)
    w[(c === b.turn ? 0 : 2) + (bit >> 5)] |= 1 << (bit & 31)
  })
  return [w[0], w[1], w[2], w[3], b.last ?? 4]
}

export class Engine {
  private constructor(private x: Exports) {}

  static async load(bytes: BufferSource): Promise<Engine> {
    const { instance } = await WebAssembly.instantiate(bytes, {})
    return new Engine(instance.exports as unknown as Exports)
  }

  private read(n: number) { return Array.from(new Int32Array(this.x.memory.buffer, this.x.out(), n)) }

  clear() { this.x.clear() }

  think(b: Board, depth: number, nodes: number): Thought {
    this.x.think(...toWords(b), depth, nodes)
    const o = this.read(40)
    return { move: o[0], score: o[1], depth: o[2], nodes: o[3], line: o.slice(5, 5 + o[4]) }
  }

  /** The score of all 24 moves, null where a move is not allowed. */
  moves(b: Board, depth: number): (number | null)[] {
    this.x.moves(...toWords(b), depth)
    return this.read(24).map((v) => (v === -2147483648 ? null : v))
  }

  reply2019(b: Board) { return this.x.reply_2019(...toWords(b)) }
  book(b: Board) { return this.x.book(...toWords(b)) }

  play(b: Board, move: number) {
    const outcome = this.x.play(...toWords(b), move)
    return { outcome, words: this.read(4) }
  }
}
