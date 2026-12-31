/** Plays the built game in a real browser. Set CHROME to the browser's path if it is not found. */
import { readFileSync } from 'node:fs'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import { preview, type PreviewServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest'
import type { Board, Move } from '../../src/rules'
import { Engine } from '../../src/wasm'

interface State { mode: string; busy: boolean; over: boolean; moves: string; cells: number[]; n: number; turn: 1 | 2; me: 1 | 2; last: Board['last']; asked: number; called: number }
declare global { interface Window { downside: { state: State; at(side: number, lane: number): [number, number]; legal(): Move[] }; peak: number } }

let server: PreviewServer, browser: Browser, engine: Engine, url: string

beforeAll(async () => {
  server = await preview({ preview: { port: 5311 } })
  url = server.resolvedUrls!.local[0]
  browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  engine = await Engine.load(readFileSync(new URL('../../src/data/engine.wasm', import.meta.url)))
}, 30_000)
afterAll(async () => { await browser?.close(); await server?.close() })

type Done = TestContext['onTestFinished']
async function open(done: Done, saved: object | null, options: BrowserContextOptions = {}, path = '') {
  const context = await browser.newContext({ viewport: { width: 900, height: 560 }, permissions: ['clipboard-read', 'clipboard-write'], ...options })
  done(() => context.close())
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  if (saved) await page.addInitScript((s) => { if (!localStorage.downside) localStorage.downside = s }, JSON.stringify(saved))
  await page.goto(url + path)
  await page.waitForFunction(() => window.downside && !window.downside.state.busy)
  return { page, errors }
}
const state = (p: Page) => p.evaluate(() => window.downside.state)
const ready = (p: Page) => p.waitForFunction(() => { const s = window.downside.state; return s.over || (!s.busy && (s.mode !== 'foe' && s.mode !== 'daily' || s.turn === s.me)) }, null, { timeout: 20_000 })
async function drop(p: Page, m: Move) {
  const [x, y] = await p.evaluate((v) => window.downside.at(v.side, v.lane), m)
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.up()
}
const boardOf = (s: State): Board => ({ n: s.n, k: s.n === 3 ? 3 : 4, cells: Uint8Array.from(s.cells), last: s.last, turn: s.turn })
const best = (s: State): Move => { const id = engine.think(boardOf(s), 12, 300_000).move; return { side: Math.floor(id / 6) as Move['side'], lane: id % 6 } }
async function playOut(p: Page) {
  for (;;) {
    await ready(p)
    const s = await state(p)
    if (s.over) return s
    await drop(p, best(s))
    await p.waitForFunction((n) => window.downside.state.moves.length > n, s.moves.length)
  }
}

describe.concurrent('in the browser', () => {
  it('opens with the trick, then deals the real board', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, null)
    expect((await state(page)).n).toBe(3)
    // A wrong side explains itself and resets.
    await drop(page, { side: 0, lane: 1 })
    await page.getByText('Not that way').waitFor()
    await page.waitForFunction(() => window.downside.state.moves === '' && !window.downside.state.busy)
    await drop(page, { side: 1, lane: 0 })
    await page.getByRole('button', { name: 'Play' }).click()
    await ready(page)
    expect(await state(page)).toMatchObject({ n: 6, mode: 'foe' })
    expect(errors).toEqual([])
  }, 40_000)

  it('can beat 2019, look back, and play on from the middle', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, { met: true })
    await page.evaluate(() => {
      const connect = AudioNode.prototype.connect
      window.peak = 0
      AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
        if (to === this.context.destination) {
          const a = this.context.createAnalyser(), d = new Float32Array(2048)
          a.fftSize = 2048
          connect.call(this, a as never)
          setInterval(() => { a.getFloatTimeDomainData(d); for (const v of d) window.peak = Math.max(window.peak, Math.abs(v)) }, 20)
        }
        return connect.call(this, to as never)
      } as unknown as typeof connect
    })
    await playOut(page)
    await page.getByRole('heading', { name: 'You win' }).waitFor()
    await page.getByText('1 won, 0 lost').waitFor({ state: 'attached' })
    const peak = await page.evaluate(() => window.peak)
    expect(peak).toBeGreaterThan(0.02)
    expect(peak).toBeLessThan(1)
    const scrub = page.locator('#scrub')
    await scrub.waitFor()
    await scrub.focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
    await page.getByRole('button', { name: 'Play from here' }).click()
    expect((await state(page)).over).toBe(false)
    expect(errors).toEqual([])
  }, 90_000)

  it('solves the daily puzzle', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, { met: true })
    await page.getByText('Daily').click()
    await page.waitForFunction(() => window.downside.state.mode === 'daily' && !window.downside.state.busy)
    await playOut(page)
    await page.getByRole('heading', { name: 'Solved' }).waitFor()
    await page.getByText('First try').waitFor()
    expect(errors).toEqual([])
  }, 60_000)

  it('carries a game in a link', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, { met: true })
    await page.getByText('By link').click()
    await page.waitForFunction(() => window.downside.state.mode === 'link' && !window.downside.state.busy)
    await drop(page, { side: 3, lane: 2 })
    await page.getByRole('button', { name: 'Share link' }).waitFor()
    const link = page.url()
    expect(link).toContain('#game-u')
    const friend = await open(done, null, {}, link.slice(url.length))
    await friend.page.waitForFunction(() => window.downside.state.moves === 'u' && !window.downside.state.busy)
    expect((await state(friend.page)).turn).toBe(2)
    expect([...errors, ...friend.errors]).toEqual([])
  }, 60_000)

  it('plays from the keyboard and refuses the closed side', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, { met: true })
    await page.locator('#board').focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.getByText('Drop from the top, lane 5').waitFor()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.downside.state.moves.length === 2)
    await ready(page)
    const s = await state(page), closed = (s.last! ^ 2) as Move['side']
    await drop(page, { side: closed, lane: 3 })
    await page.getByText('Pick another side').waitFor()
    expect((await state(page)).moves).toHaveLength(2)
    expect(errors).toEqual([])
  }, 40_000)

  it('fits a phone', async ({ onTestFinished: done }) => {
    const { page, errors } = await open(done, { met: true }, { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true })
    await ready(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
    for (const [side, lane] of [[0, 0], [1, 5], [2, 5], [3, 0]]) {
      const [x, y] = await page.evaluate(([s, l]) => window.downside.at(s, l), [side, lane])
      expect(x).toBeGreaterThan(0)
      expect(x).toBeLessThan(360)
      // Every gate is on the board, not under a button.
      expect(await page.evaluate(([a, b]) => document.elementFromPoint(a, b)?.id, [x, y])).toBe('board')
    }
    expect(errors).toEqual([])
  }, 30_000)
})
