/**
 * The rules of Downside for a board of any size.
 *
 * The engine has its own copy in Rust, written for speed. This one is written to be
 * read, and it also tells the scene where every single mark goes.
 */

export type Mark = 1 | 2
export type Side = 0 | 1 | 2 | 3
export const TOP = 0, RIGHT = 1, BOTTOM = 2, LEFT = 3
export const SIDES: Side[] = [TOP, RIGHT, BOTTOM, LEFT]
export const SIDE_NAMES = ['top', 'right', 'bottom', 'left'] as const

export interface Move { side: Side; lane: number }

export interface Board {
  n: number
  /** Marks in a row needed to win. */
  k: number
  /** Row by row from the top left. 0 is empty. */
  cells: Uint8Array
  /** The side of the previous drop, or null before the first. */
  last: Side | null
  turn: Mark
}

export interface Played {
  board: Board
  /** Where each mark went: `[from, to]` cell indices. */
  slides: [number, number][]
  /** Where the new mark came to rest. */
  rest: number
  winner: Mark | 0
  line: number[]
  full: boolean
}

export const opposite = (s: Side) => (s ^ 2) as Side
export const other = (m: Mark) => (3 - m) as Mark

export function emptyBoard(n = 6, k = 4): Board {
  return { n, k, cells: new Uint8Array(n * n), last: null, turn: 1 }
}

/** The cell `height` steps up from the floor of a lane when dropping from `side`. */
export function cellAt(n: number, side: Side, lane: number, height: number): number {
  const deep = n - 1 - height
  switch (side) {
    case TOP: return deep * n + lane
    case RIGHT: return lane * n + height
    case BOTTOM: return height * n + lane
    default: return lane * n + deep
  }
}

/** You may drop from any side except the one that would tip the board straight back. */
export const sideOpen = (b: Board, side: Side) => b.last === null || side !== opposite(b.last)

export function isLegal(b: Board, m: Move): boolean {
  if (!sideOpen(b, m.side) || m.lane < 0 || m.lane >= b.n) return false
  for (let h = 0; h < b.n; h++) if (!b.cells[cellAt(b.n, m.side, m.lane, h)]) return true
  return false
}

export function legalMoves(b: Board): Move[] {
  return SIDES.flatMap((side) => Array.from({ length: b.n }, (_, lane) => ({ side, lane }))).filter((m) => isLegal(b, m))
}

/** Everything falls away from `side`. */
export function tip(b: Board, side: Side): { cells: Uint8Array; slides: [number, number][]; heights: number[] } {
  const cells = new Uint8Array(b.cells.length)
  const slides: [number, number][] = []
  const heights: number[] = []
  for (let lane = 0; lane < b.n; lane++) {
    let rest = 0
    for (let h = 0; h < b.n; h++) {
      const from = cellAt(b.n, side, lane, h)
      if (!b.cells[from]) continue
      const to = cellAt(b.n, side, lane, rest++)
      cells[to] = b.cells[from]
      slides.push([from, to])
    }
    heights.push(rest)
  }
  return { cells, slides, heights }
}

export function findLine(b: Pick<Board, 'n' | 'k' | 'cells'>, who: Mark): number[] {
  const { n, k, cells } = b
  const line = new Set<number>()
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const ex = x + dx * (k - 1), ey = y + dy * (k - 1)
    if (ex >= n || ey < 0 || ey >= n) continue
    const run = Array.from({ length: k }, (_, i) => (y + dy * i) * n + x + dx * i)
    if (run.every((c) => cells[c] === who)) run.forEach((c) => line.add(c))
  }
  return [...line]
}

export function play(b: Board, m: Move): Played {
  if (!isLegal(b, m)) throw new Error('That move is not allowed')
  const { cells, slides, heights } = tip(b, m.side)
  const rest = cellAt(b.n, m.side, m.lane, heights[m.lane])
  cells[rest] = b.turn
  const next: Board = { ...b, cells, last: m.side, turn: other(b.turn) }
  // If one tip lines up both players, the one who tipped wins.
  let winner: Mark | 0 = 0
  let line = findLine(next, b.turn)
  if (line.length) winner = b.turn
  else if ((line = findLine(next, next.turn)).length) winner = next.turn
  return { board: next, slides, rest, winner, line, full: !cells.includes(0) }
}

export const moveId = (m: Move) => m.side * 6 + m.lane
export const moveOf = (id: number): Move => ({ side: Math.floor(id / 6) as Side, lane: id % 6 })

/** A game as text, one letter a move, for links. */
export const encode = (moves: Move[]) => moves.map((m) => String.fromCharCode(97 + moveId(m))).join('')

export function decode(text: string): Move[] | null {
  const moves: Move[] = []
  let b = emptyBoard()
  for (const c of text) {
    const id = c.charCodeAt(0) - 97
    if (id < 0 || id > 23) return null
    const m = moveOf(id)
    if (!isLegal(b, m)) return null
    const p = play(b, m)
    moves.push(m)
    if (p.winner && moves.length !== text.length) return null
    b = p.board
  }
  return moves
}
