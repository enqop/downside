import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import puzzles from '../src/data/puzzles.json'
import { puzzleFor } from '../src/daily'
import { choose } from '../src/opponents'
import { guess, learn, STRANGER } from '../src/reader'
import { decode, emptyBoard, encode, legalMoves, moveId, moveOf, play, sideOpen, type Board, type Move } from '../src/rules'
import { Engine, PROVEN, toWords, WIN } from '../src/wasm'

let engine: Engine
beforeAll(async () => { engine = await Engine.load(readFileSync(new URL('../src/data/engine.wasm', import.meta.url))) })

const random = (seed: number) => () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff }

describe('rules', () => {
  it('agree with the engine on every move of 300 random games', () => {
    const rnd = random(1)
    for (let g = 0; g < 300; g++) {
      let b = emptyBoard()
      for (;;) {
        const legal = legalMoves(b).map(moveId)
        for (let id = 0; id < 24; id++) expect(engine.play(b, id).outcome >= 0).toBe(legal.includes(id))
        if (!legal.length) break
        const id = legal[Math.floor(rnd() * legal.length)]
        const p = play(b, moveOf(id)), e = engine.play(b, id)
        // 0 open, 1 the mover wins, 2 the other player wins, 3 full
        expect(e.outcome).toBe(p.winner ? (p.winner === b.turn ? 1 : 2) : p.full ? 3 : 0)
        expect(e.words).toEqual(toWords(p.board).slice(0, 4))
        if (p.winner || p.full) break
        b = p.board
      }
    }
  })

  it('never let you tip the board straight back', () => {
    const b = play(emptyBoard(), { side: 0, lane: 2 }).board
    expect([0, 1, 2, 3].map((s) => sideOpen(b, s as Move['side']))).toEqual([true, true, false, true])
  })

  it('open with a tic-tac-toe position only a sideways drop can win', () => {
    const b: Board = { n: 3, k: 3, cells: Uint8Array.from([2, 0, 1, 2, 0, 1, 0, 1, 2]), last: null, turn: 1 }
    expect(legalMoves(b).filter((m) => play(b, m).winner === 1)).toEqual([{ side: 1, lane: 0 }])
  })

  it('survive a trip through a link', () => {
    const moves: Move[] = [{ side: 0, lane: 2 }, { side: 1, lane: 5 }, { side: 1, lane: 0 }]
    expect(decode(encode(moves))).toEqual(moves)
    expect(decode('am')).toBeNull()
    expect(decode('zz')).toBeNull()
  })
})

describe('opponents', () => {
  it('Solved loses to the proof when it goes second', () => {
    let b = emptyBoard(), plies = 0
    for (;;) {
      const known = engine.book(b)
      const id = b.turn === 1 ? (known >= 0 ? known : engine.think(b, 36, 2e7).move) : choose(engine, 'solved', b, STRANGER, null)
      const p = play(b, moveOf(id))
      plies++
      if (p.winner || p.full) { expect(p.winner).toBe(1); break }
      b = p.board
    }
    expect(plies).toBeLessThanOrEqual(19)
  }, 30_000)

  it('2019 takes a win and misses nothing it used to see', () => {
    // Three in a column with the fourth on top.
    let b = emptyBoard()
    for (const id of [0, 5, 0, 5, 0, 4]) b = play(b, moveOf(id)).board
    expect(play(b, moveOf(choose(engine, 'original', b, STRANGER, null))).winner).toBe(1)
  })
})

describe('the mind reader', () => {
  it('learns a habit', () => {
    // Someone who always drops in lane 1 from wherever the board was last tipped.
    const rnd = random(4)
    let w = [...STRANGER], early = 0, late = 0
    for (let i = 0; i < 160; i++) {
      let b = emptyBoard()
      for (let k = 0; k < 6; k++) { const l = legalMoves(b), p = play(b, l[Math.floor(rnd() * l.length)]); if (p.winner) break; b = p.board }
      const did = legalMoves(b).find((m) => m.side === b.last && m.lane === 0)
      if (!did) continue
      const scores = engine.moves(b, 2)
      const hit = guess(w, b, scores, { side: b.last!, lane: 0 }).move === moveId(did)
      if (i < 40) early += +hit
      if (i >= 120) late += +hit
      w = learn(w, b, scores, { side: b.last!, lane: 0 }, moveId(did))
    }
    expect(late).toBeGreaterThan(early)
    expect(late).toBeGreaterThan(24)
  })
})

describe('daily puzzles', () => {
  it('each have exactly one first move that wins in time', () => {
    const total = puzzles.reduce((a, l) => a + l.length, 0)
    const seen = new Set<string>()
    for (let day = 0; seen.size < total && day < 3000; day++) {
      const p = puzzleFor(day), key = p.board.cells.join('')
      if (seen.has(key)) continue
      seen.add(key)
      const within = p.marks * 2 - 1
      const wins = engine.moves(p.board, within).flatMap((s, i) => (s !== null && s > PROVEN && WIN - s <= within ? [i] : []))
      expect(wins).toEqual([p.answer])
    }
    expect(seen.size).toBe(total)
  }, 60_000)
})
