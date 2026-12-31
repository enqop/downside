import type { Opponent } from './opponents'
import type { Theme } from './scene'

const day = { x: '#17120f', o: '#ffffff', ink: '#1a0b02' }
export const THEMES: Record<Opponent['id'] | 'daily' | 'friends', Theme> = {
  // The first version was black with #ff6600 tiles. It still is.
  original: { ...day, page: '#ff7d26', tile: '#ff6600', gap: '#3a1500' },
  instinct: { ...day, page: '#ff9dbb', tile: '#fb7ba2', gap: '#4d0f27' },
  foresight: { ...day, page: '#5ccf93', tile: '#33b574', gap: '#06331d' },
  reader: { ...day, page: '#ffcb2e', tile: '#f2ae00', gap: '#4a3200' },
  solved: { page: '#101012', tile: '#222227', gap: '#050506', x: '#ff5a00', o: '#f3f0ea', ink: '#ffffff' },
  daily: { ...day, page: '#83bffb', tile: '#4f9df0', gap: '#08284a' },
  friends: { ...day, page: '#c3c9d1', tile: '#a3acb8', gap: '#262c35' },
}
