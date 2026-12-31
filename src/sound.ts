/**
 * Every sound is synthesised. Marks are struck objects: an X is wood, an O is glazed
 * clay, and each lane is a note, so a cascade of marks plays a little run.
 */
import type { Mark } from './rules'

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16]
const note = (step: number, base = 220) => base * 2 ** (SCALE[((step % 8) + 8) % 8] / 12)

let ctx: AudioContext | null = null
let master: GainNode
let room: GainNode
let rumble: GainNode
let rumbleTone: BiquadFilterNode
let noise: AudioBuffer
let muted = (() => { try { return localStorage.getItem('downside.muted') === '1' } catch { return false } })()
let lastHits: number[] = []

function start(): AudioContext {
  if (ctx) return ctx
  ctx = new AudioContext()
  master = ctx.createGain()
  master.gain.value = muted ? 0 : 0.8
  const squeeze = ctx.createDynamicsCompressor()
  squeeze.threshold.value = -16
  squeeze.ratio.value = 5
  master.connect(squeeze).connect(ctx.destination)

  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
  const n = noise.getChannelData(0)
  for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1

  // A small wooden room.
  const tail = ctx.createBuffer(2, ctx.sampleRate * 0.9, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = tail.getChannelData(c)
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 4
  }
  const hall = ctx.createConvolver()
  hall.buffer = tail
  room = ctx.createGain()
  room.gain.value = 0.22
  room.connect(hall).connect(master)

  // Marks sliding across the board: one loop, louder and brighter with speed.
  const slide = ctx.createBufferSource()
  slide.buffer = noise
  slide.loop = true
  rumbleTone = ctx.createBiquadFilter()
  rumbleTone.type = 'bandpass'
  rumbleTone.Q.value = 0.7
  rumbleTone.frequency.value = 300
  rumble = ctx.createGain()
  rumble.gain.value = 0
  slide.connect(rumbleTone).connect(rumble).connect(master)
  slide.start()
  return ctx
}

function out(pan: number, level: number): GainNode {
  const g = ctx!.createGain()
  g.gain.value = level
  const p = ctx!.createStereoPanner()
  p.pan.value = Math.max(-0.7, Math.min(0.7, pan))
  g.connect(p)
  p.connect(master)
  p.connect(room)
  return g
}

function ring(to: AudioNode, at: number, freq: number, level: number, decay: number, type: OscillatorType = 'sine') {
  const o = ctx!.createOscillator()
  o.type = type
  o.frequency.value = freq
  const g = ctx!.createGain()
  g.gain.setValueAtTime(0, at)
  g.gain.linearRampToValueAtTime(level, at + 0.002)
  g.gain.exponentialRampToValueAtTime(0.0001, at + decay)
  o.connect(g).connect(to)
  o.start(at)
  o.stop(at + decay + 0.02)
}

function tick(to: AudioNode, at: number, freq: number, level: number, decay: number) {
  const s = ctx!.createBufferSource()
  s.buffer = noise
  const f = ctx!.createBiquadFilter()
  f.type = 'bandpass'
  f.frequency.value = freq
  f.Q.value = 1.2
  const g = ctx!.createGain()
  g.gain.setValueAtTime(level, at)
  g.gain.exponentialRampToValueAtTime(0.0001, at + decay)
  s.connect(f).connect(g).connect(to)
  s.start(at, Math.random())
  s.stop(at + decay + 0.02)
}

export const sound = {
  get muted() { return muted },
  setMuted(m: boolean) {
    muted = m
    try { localStorage.setItem('downside.muted', m ? '1' : '0') } catch { /* private window */ }
    if (ctx) master.gain.setTargetAtTime(m ? 0 : 0.8, ctx.currentTime, 0.02)
  },
  /** Browsers allow sound only after a gesture. */
  wake() { void start().resume() },

  /** Two things meet. `force` is 0 to 1, `lane` picks the note. */
  hit(mark: Mark, force: number, lane: number, pan: number) {
    if (!ctx || muted) return
    const now = ctx.currentTime
    lastHits = lastHits.filter((t) => now - t < 0.03)
    if (lastHits.length > 5) return
    lastHits.push(now)
    const g = out(pan, 0.12 + 0.5 * force)
    if (mark === 1) {
      const f = note(lane, 247)
      ring(g, now, f, 0.7, 0.13)
      ring(g, now, f * 2.76, 0.32, 0.07)
      ring(g, now, f * 5.4, 0.12, 0.035)
      tick(g, now, 1500 + 1500 * force, 0.7, 0.025)
    } else {
      const f = note(lane, 494)
      ring(g, now, f, 0.45, 0.3)
      ring(g, now, f * 2.32, 0.25, 0.17)
      ring(g, now, f * 4.25, 0.12, 0.09)
      tick(g, now, 4200, 0.4, 0.014)
    }
  },
  /** `speed` is the total speed of everything on the board. */
  slide(speed: number) {
    if (!ctx) return
    const v = Math.min(1, speed / 90)
    rumble.gain.setTargetAtTime(v * 0.16, ctx.currentTime, 0.02)
    rumbleTone.frequency.setTargetAtTime(240 + v * 700, ctx.currentTime, 0.03)
  },
  hover(lane: number) {
    if (!ctx || muted) return
    ring(out(0, 0.05), ctx.currentTime, note(lane, 494), 0.5, 0.05)
  },
  latch() {
    if (!ctx || muted) return
    const g = out(0, 0.5)
    ring(g, ctx.currentTime, 98, 0.8, 0.12, 'triangle')
    tick(g, ctx.currentTime, 700, 0.8, 0.05)
  },
  /** One of the winning marks lifts. */
  chime(i: number, won: boolean) {
    if (!ctx || muted) return
    const f = won ? [392, 493.9, 587.3, 784][i % 4] : [392, 349.2, 293.7, 220][i % 4]
    const g = out((i - 1.5) / 3, 0.4)
    const now = ctx.currentTime
    ring(g, now, f, 0.6, 1.5)
    ring(g, now, f * 2.005, 0.22, 0.9)
    ring(g, now, f * 3.01, 0.1, 0.5)
  },
  card(called: boolean) {
    if (!ctx || muted) return
    const g = out(0.4, 0.22)
    const now = ctx.currentTime
    tick(g, now, 2600, 0.9, 0.05)
    if (called) { ring(g, now + 0.05, 330, 0.6, 0.18, 'triangle'); ring(g, now + 0.13, 330, 0.6, 0.25, 'triangle') }
  },
}
