import type { Opponent } from './opponents'
import type { Weights } from './reader'
import type { Board, Move } from './rules'
import type { Thought } from './wasm'
import type { Request } from './worker'

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>()
let next = 0

worker.onmessage = ({ data }: MessageEvent<{ id: number; out?: never; error?: string }>) => {
  const w = waiting.get(data.id)
  waiting.delete(data.id)
  if (data.error) w?.no(new Error(data.error))
  else w?.ok(data.out as never)
}

const ask = <T>(req: Request) => new Promise<T>((ok, no) => {
  const id = next++
  waiting.set(id, { ok: ok as (v: never) => void, no })
  worker.postMessage({ id, req })
})

export const engine = {
  choose: (who: Opponent['id'], board: Board, weights: Weights, humanLast: Move | null) => ask<number>({ do: 'choose', who, board, weights, humanLast }),
  moves: (board: Board, depth: number) => ask<(number | null)[]>({ do: 'moves', board, depth }),
  think: (board: Board, depth: number, nodes: number) => ask<Thought>({ do: 'think', board, depth, nodes }),
  clear: () => ask<void>({ do: 'clear' }),
}
