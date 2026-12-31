/** Everything the game remembers, kept in this browser only. */
import { FEATURES, STRANGER, type Weights } from './reader'
import type { Opponent } from './opponents'

export interface Saved {
  met: boolean
  record: Partial<Record<Opponent['id'], [won: number, lost: number]>>
  foe: Opponent['id']
  you: Weights
  read: [called: number, moves: number]
  daily: { day: number; tries: number; solved: boolean; streak: number; last: number }
}

const fresh = (): Saved => ({ met: false, record: {}, foe: 'original', you: [...STRANGER], read: [0, 0], daily: { day: -9, tries: 0, solved: false, streak: 0, last: -9 } })

function load(): Saved {
  try {
    const s = { ...fresh(), ...JSON.parse(localStorage.getItem('downside') ?? '{}') } as Saved
    if (s.you.length !== FEATURES || s.you.some((v) => !Number.isFinite(v))) s.you = [...STRANGER]
    return s
  } catch { return fresh() }
}

export const saved = load()
export function save() { try { localStorage.setItem('downside', JSON.stringify(saved)) } catch { /* private window */ } }
