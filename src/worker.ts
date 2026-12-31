import wasmUrl from './data/engine.wasm?url'
import { choose, type Opponent } from './opponents'
import type { Weights } from './reader'
import type { Board, Move } from './rules'
import { Engine } from './wasm'

export type Request =
  | { do: 'choose'; who: Opponent['id']; board: Board; weights: Weights; humanLast: Move | null }
  | { do: 'moves'; board: Board; depth: number }
  | { do: 'think'; board: Board; depth: number; nodes: number }
  | { do: 'clear' }

const ready = fetch(wasmUrl).then((r) => r.arrayBuffer()).then((b) => Engine.load(b))

self.onmessage = async ({ data: { id, req } }: MessageEvent<{ id: number; req: Request }>) => {
  try {
    const e = await ready
    let out: unknown = null
    if (req.do === 'choose') out = choose(e, req.who, req.board, req.weights, req.humanLast)
    else if (req.do === 'moves') out = e.moves(req.board, req.depth)
    else if (req.do === 'think') out = e.think(req.board, req.depth, req.nodes)
    else e.clear()
    self.postMessage({ id, out })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
