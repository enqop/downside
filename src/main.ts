import './styles.css'
import { puzzleFor, today, type Puzzle } from './daily'
import { engine } from './engine'
import { OPPONENTS, type Opponent } from './opponents'
import { guess, learn, type Guess } from './reader'
import { decode, emptyBoard, encode, isLegal, legalMoves, moveId, moveOf, other, play, sideOpen, SIDE_NAMES, type Board, type Move, type Played } from './rules'
import { Scene } from './scene'
import { sound } from './sound'
import { save, saved } from './store'
import { THEMES } from './themes'

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const canvas = $<HTMLCanvasElement>('board')

/** Inside another page there is no address of our own to share. */
const framed = window.self !== window.top
const address = (hash: string) => { if (!framed) history.replaceState(null, '', location.pathname + location.search + hash) }

type Mode = 'hook' | 'foe' | 'pass' | 'link' | 'daily'

/** The first thing anyone sees: tic-tac-toe with no winning square, until you tip it. */
const HOOK: Board = { n: 3, k: 3, cells: Uint8Array.from([2, 0, 1, 2, 0, 1, 0, 1, 2]), last: null, turn: 1 }

let mode: Mode = saved.met ? 'foe' : 'hook'
let foe: Opponent = OPPONENTS.find((o) => o.id === saved.foe) ?? OPPONENTS[0]
let boards: Board[] = [mode === 'hook' ? HOOK : emptyBoard()]
let moves: Move[] = []
/** The human's mark in games against an opponent. */
let me: 1 | 2 = 1
let busy = false
let over = false
let games = 0
/** The loser of the last game goes first in the next one. */
let youStart = true
/** Goes up whenever a new game starts, so replies to an abandoned game are dropped. */
let round = 0
let puzzle: Puzzle | null = null
let sealed: Promise<{ g: Guess; scores: (number | null)[] }> | null = null
let called = 0, asked = 0
let from: number | null = null
/** Replaying from the middle is for learning, so it stays off the record. */
let rewound = false

const board = () => boards[boards.length - 1]
const theme = () => THEMES[mode === 'daily' ? 'daily' : mode === 'pass' || mode === 'link' ? 'friends' : mode === 'hook' ? 'original' : foe.id]
const scene = (() => {
  try { return new Scene(canvas, board(), theme()) } catch (error) {
    $('title').textContent = 'The board can’t be drawn'
    $('sub').textContent = 'Downside needs WebGL, which this browser has switched off. Turn on hardware acceleration or try another browser.'
    throw error
  }
})()
const myTurn = () => !busy && !over && (mode === 'foe' || mode === 'daily' ? board().turn === me : true)
const myLast = (at = moves.length) => moves[at - 2] ?? null

// ---------- words ----------

interface Action { text: string; run: () => void; quiet?: boolean }

function say(title: string, sub = '', actions: Action[] = []) {
  $('title').textContent = title
  $('sub').textContent = sub
  $('actions').replaceChildren(...actions.map((a) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = a.quiet ? 'quiet' : 'primary'
    b.textContent = a.text
    b.onclick = a.run
    return b
  }))
  layout()
}

const spoken = (m: Move) => `from the ${SIDE_NAMES[m.side]}, lane ${m.lane + 1}`

function paint() {
  const t = theme(), night = t.ink === '#ffffff', s = document.documentElement.style
  s.setProperty('--page', t.page)
  s.setProperty('--ink', t.ink)
  s.setProperty('--soft', night ? 'rgb(255 255 255 / 0.7)' : 'rgb(26 11 2 / 0.78)')
  s.setProperty('--chip', night ? 'rgb(255 255 255 / 0.12)' : 'rgb(26 11 2 / 0.1)')
  s.setProperty('--solid', night ? '#ff6600' : '#1a0b02')
  s.setProperty('--on-solid', night ? '#120600' : '#ffffff')
  document.querySelector('meta[name=theme-color]')!.setAttribute('content', t.page)
  scene.setTheme(t)
  $('where').textContent = mode === 'foe' ? `You’re ${me === 1 ? 'X' : 'O'} against ${foe.name}` : mode === 'daily' ? `Daily puzzle ${puzzle!.number}` : mode === 'pass' ? 'Two players' : mode === 'link' ? 'By link' : ''
  menu()
}

function menu() {
  const item = (name: string, note: string, on: boolean, run: () => void) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'foe'
    b.setAttribute('aria-current', String(on))
    b.innerHTML = '<b></b><small></small>'
    b.children[0].textContent = name
    b.children[1].textContent = note
    b.onclick = run
    return b
  }
  const gap = () => Object.assign(document.createElement('span'), { className: 'gap' })
  const d = saved.daily, now = today()
  $('foes').hidden = mode === 'hook'
  $('foes').replaceChildren(
    ...OPPONENTS.map((o) => {
      const [w, l] = saved.record[o.id] ?? [0, 0]
      return item(o.name, w + l ? `${w} won, ${l} lost` : 'New', mode === 'foe' && foe === o, () => challenge(o))
    }),
    gap(),
    item('Daily', d.day === now && d.solved ? 'Solved' : `Win in ${puzzleFor(now).marks}`, mode === 'daily', startDaily),
    item('Two players', 'One screen', mode === 'pass', () => startFriends('pass')),
    ...(framed ? [] : [item('By link', 'Send a move', mode === 'link', () => startFriends('link'))]),
  )
  const on = $('foes').querySelector<HTMLElement>('[aria-current=true]')
  if (on) $('foes').scrollTo({ left: on.offsetLeft - innerWidth / 2 + on.offsetWidth / 2 })
}

/** Give the board whatever room the words leave. */
function layout() {
  const tall = matchMedia('(max-width: 899px), (max-aspect-ratio: 11/10)').matches
  const w = innerWidth, h = innerHeight
  if (tall) {
    const top = $('sub').getBoundingClientRect().bottom + 6
    const below = [$('seal'), $('after'), $('actions'), $('foes')].filter((e) => !e.hidden && e.getBoundingClientRect().height > 0).map((e) => h - e.getBoundingClientRect().top)
    scene.setPadding({ left: 0, right: 0, top: Math.max(120, top), bottom: Math.max(90, ...below) + 6 })
  } else {
    const side = Math.min(360, w * 0.26)
    scene.setPadding({ left: side, right: side, top: 28, bottom: mode === 'hook' ? 28 : 84 })
  }
}
addEventListener('resize', layout)

// ---------- the sealed guess ----------

function seal() {
  const b = board(), mine = myLast(), r = round
  $('seal').hidden = false
  const card = $('card')
  card.classList.remove('open', 'dealt')
  void card.offsetWidth
  card.classList.add('dealt')
  $('cardsay').textContent = asked ? `Called ${called} of ${asked}` : 'It has written down your next move.'
  sealed = engine.moves(b, 3).then((scores) => {
    const g = guess(saved.you, b, scores, mine)
    // Drawn only once the card is face down, and never changed after that.
    if (r === round) setTimeout(() => { if (r === round && !card.classList.contains('open')) drawGuess(g.move) }, 300)
    return { g, scores }
  })
}

function drawGuess(id: number, did?: number) {
  const arrow = (mv: number, color: string, w: number) => {
    const m = moveOf(mv), at = 8.3 + m.lane * 16.7
    const [x, y, dx, dy] = m.side === 0 ? [at, -10, 0, 1] : m.side === 1 ? [110, at, -1, 0] : m.side === 2 ? [at, 110, 0, -1] : [-10, at, 1, 0]
    const tx = x + dx * 34, ty = y + dy * 34
    return `<path d="M${x} ${y}L${tx} ${ty}M${tx - dx * 11 - dy * 9} ${ty - dy * 11 - dx * 9}L${tx} ${ty}L${tx - dx * 11 + dy * 9} ${ty - dy * 11 + dx * 9}" stroke="${color}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
  }
  let grid = ''
  for (let i = 0; i < 36; i++) grid += `<rect x="${(i % 6) * 16.7 + 1.5}" y="${Math.floor(i / 6) * 16.7 + 1.5}" width="13.6" height="13.6" rx="2.5" fill="#e4e1dc"/>`
  $('cardmap').innerHTML = grid + (did !== undefined && did !== id ? arrow(did, '#a8a29a', 6) : '') + arrow(id, '#e04e00', 8)
}

async function reveal(b: Board, mine: Move | null, m: Move, r: number) {
  if (!sealed) return
  const { g, scores } = await sealed
  sealed = null
  if (r !== round) return
  const hit = g.move === moveId(m)
  asked++
  if (hit) called++
  saved.read[1]++
  if (hit) saved.read[0]++
  saved.you = learn(saved.you, b, scores, mine, moveId(m))
  save()
  drawGuess(g.move, moveId(m))
  $('card').classList.add('open')
  sound.card(hit)
  $('cardsay').textContent = hit ? 'It called that.' : 'It didn’t see that.'
}

// ---------- playing ----------

async function begin(b: Board, spill = true) {
  const r = ++round
  busy = true
  over = false
  boards = [b]
  moves = []
  called = asked = 0
  sealed = null
  from = null
  rewound = false
  $('after').hidden = true
  $('seal').hidden = true
  paint()
  void engine.clear()
  if (spill) await scene.spill(b)
  else scene.reset(b)
  if (r !== round) return
  busy = false
  next()
}

function next() {
  const b = board()
  if (over) return
  if (mode === 'foe') {
    if (b.turn !== me) { void reply(); return }
    const first = moves.length < 2
    say('Your drop', first && games < 2 ? 'Drop from any side and everything falls that way. Four in a row wins.' : first ? foe.line : moves.length < 4 && games < 2 ? 'The bar marks the side that’s closed: you can’t tip straight back.' : '')
    seal()
    layout()
  } else if (mode === 'daily') {
    if (b.turn !== me) { void reply(); return }
    const left = puzzle!.marks - Math.floor(moves.length / 2)
    say(`Win in ${left}`, moves.length ? '' : `You’re X. There is exactly one first move that forces it.`)
  } else if (mode === 'pass') say(`${b.turn === 1 ? 'X' : 'O'} to drop`, moves.length ? '' : 'Drop from any side and everything falls that way. Four in a row wins.')
  else if (mode === 'link') say(`${b.turn === 1 ? 'X' : 'O'} to drop`, moves.length ? 'Make your move, then send it back.' : 'Make the first move, then send the link to a friend.')
}

async function drop(m: Move) {
  const b = board(), r = round
  if (busy || over || !isLegal(b, m)) { scene.release(); return }
  busy = true
  const mine = myLast(), human = mode === 'foe'
  const p = play(b, m)
  boards.push(p.board)
  moves.push(m)
  const shown = human ? sealed?.then(() => wait(120)).then(() => reveal(b, mine, m, r)) : undefined
  await scene.drop(m, p)
  await shown
  if (r !== round) return
  busy = false
  if (mode === 'hook') return hooked(p)
  if (finish(p)) return
  if (mode === 'link') return send()
  next()
}

async function reply() {
  busy = true
  const r = round, b = board(), t0 = performance.now()
  say(mode === 'daily' ? 'It defends' : `${foe.name} is thinking`)
  const id = mode === 'daily' ? (await engine.think(b, 36, 250_000)).move : await engine.choose(foe.id, b, saved.you, moves[moves.length - 1] ?? null)
  await wait(Math.max(0, 420 - (performance.now() - t0)))
  if (r !== round) return
  const m = moveOf(id)
  scene.aim(m, false)
  await wait(scene.calm ? 150 : 380)
  if (r !== round) return
  const p = play(b, m)
  boards.push(p.board)
  moves.push(m)
  await scene.drop(m, p)
  if (r !== round) return
  $('sub').textContent = `It dropped ${spoken(m)}.`
  busy = false
  if (!finish(p)) next()
}

function finish(p: Played): boolean {
  const spent = mode === 'daily' && !p.winner && moves.length >= puzzle!.marks * 2 - 1
  if (!p.winner && !p.full && !spent) return false
  over = true
  games++
  const mover = other(p.board.turn), won = p.winner === me
  if (p.winner) scene.celebrate(p.line, mode === 'pass' || mode === 'link' || won)
  if (mode === 'daily') { dailyOver(won); return true }
  if (mode === 'foe') {
    if (p.winner && !rewound) {
      const rec = (saved.record[foe.id] ??= [0, 0])
      rec[won ? 0 : 1]++
      youStart = !won
      save()
      menu()
    }
    const nextFoe = OPPONENTS[OPPONENTS.indexOf(foe) + 1]
    const again: Action = { text: 'Again', run: () => challenge(foe) }
    const title = !p.winner ? 'Nobody wins' : won ? 'You win' : `${foe.name} wins`
    const gift = p.winner && p.winner !== mover ? (won ? 'It lined up four for you. ' : 'That drop lined up four for them. ') : ''
    const reading = rewound ? 'Replayed, so it stays off the record.' : asked ? (called ? `It called ${called} of your ${asked} moves.` : `It didn’t guess any of your ${asked} moves.`) : ''
    say(title, won && foe.id === 'solved' ? `${gift}You just beat a solved game. ${reading}` : gift + reading,
      won && nextFoe ? [{ text: `Face ${nextFoe.name}`, run: () => challenge(nextFoe) }, { ...again, quiet: true }] : [again])
    void review()
    return true
  }
  const name = p.winner === 1 ? 'X wins' : p.winner === 2 ? 'O wins' : 'Nobody wins'
  say(name, '', mode === 'link' ? [{ text: 'Send the result', run: () => void share() }, { text: 'New game', run: () => startFriends('link'), quiet: true }] : [{ text: 'Again', run: () => startFriends('pass') }])
  void review()
  return true
}

function challenge(o: Opponent) {
  mode = 'foe'
  if (foe !== o) youStart = true
  foe = o
  saved.foe = o.id
  save()
  // X always goes first. Against a solved game, first is the only fair seat.
  me = youStart || o.id === 'solved' ? 1 : 2
  address('')
  void begin(emptyBoard())
}

// ---------- looking back ----------

async function review() {
  const r = round, seat = mode === 'foe' ? me : 1
  const list = boards.slice(0, -1)
  const chances: number[] = []
  for (const b of list) {
    const { score } = await engine.think(b, 14, 60_000)
    if (r !== round) return
    const mine = b.turn === seat ? score : -score
    chances.push(1 / (1 + Math.exp(-Math.max(-600, Math.min(600, mine)) / 110)))
  }
  const p = play(list[list.length - 1], moves[moves.length - 1])
  chances.push(p.winner ? (p.winner === seat ? 1 : 0) : 0.5)
  // Whoever just moved always looks a little better off, so unproven positions are averaged in pairs.
  for (let i = chances.length - 2; i > 0; i--) if ([i, i - 1].every((k) => chances[k] > 0.01 && chances[k] < 0.99)) chances[i] = (chances[i] + chances[i - 1]) / 2
  $('chartlabel').textContent = mode === 'foe' ? 'Your chances, move by move' : 'X’s chances, move by move'
  const scrub = $<HTMLInputElement>('scrub')
  scrub.max = String(chances.length - 1)
  scrub.value = scrub.max
  const draw = () => {
    const n = chances.length, at = Number(scrub.value)
    $('bars').setAttribute('viewBox', `0 0 ${n * 10} 100`)
    $('bars').innerHTML = chances.map((c, i) => {
      const h = Math.max(3, Math.abs(c - 0.5) * 100)
      return `<rect x="${i * 10 + 1}" y="${c >= 0.5 ? 50 - h : 50}" width="8" height="${h}" rx="1.5" fill="var(--ink)" opacity="${i === at ? 1 : 0.38}"/>`
    }).join('')
    scrub.setAttribute('aria-valuetext', `Move ${at}, ${Math.round(chances[at] * 100)} percent`)
  }
  // The turning point is the human move that gave away the most.
  let worst = -1, cost = 0.18
  if (mode === 'foe') list.forEach((b, i) => { if (b.turn === me && chances[i] - chances[i + 1] > cost) { cost = chances[i] - chances[i + 1]; worst = i } })
  const turning = $('turning')
  turning.textContent = worst >= 0 && p.winner !== me ? `It turned on move ${worst + 1}. Drag back and try it again.` : 'Drag to look back.'
  scrub.oninput = () => {
    if (r !== round) return
    const i = Number(scrub.value)
    draw()
    from = i
    scene.reset(boards[i])
    if (i === boards.length - 1) scene.celebrate(p.line, true)
    const end = i === boards.length - 1 || mode === 'link'
    if (!end) turning.textContent = i === worst ? 'This is where it turned.' : `After ${i} ${i === 1 ? 'move' : 'moves'}`
    const has = document.getElementById('resume')
    if (end) has?.remove()
    else if (!has) {
      const b = Object.assign(document.createElement('button'), { type: 'button', id: 'resume', className: 'quiet', textContent: 'Play from here', onclick: resume })
      $('actions').append(b)
    }
    layout()
  }
  draw()
  $('seal').hidden = true
  $('after').hidden = false
  layout()
}

function resume() {
  if (from === null) return
  round++
  rewound = true
  over = false
  busy = false
  boards = boards.slice(0, from + 1)
  moves = moves.slice(0, from)
  called = asked = 0
  $('after').hidden = true
  scene.reset(board())
  next()
}

// ---------- the opening trick ----------

function hook() {
  mode = 'hook'
  boards = [HOOK]
  moves = []
  over = false
  busy = false
  paint()
  scene.reset(HOOK)
  say('You’re X. Win this.', 'No square will do it. Try dropping in from the side.')
}

async function hooked(p: Played) {
  if (p.winner === 1) {
    over = true
    scene.celebrate(p.line, true)
    say('Everything falls the way you drop', 'That’s the game. Now with more room, four in a row, and someone who drops back.', [{ text: 'Play', run: () => { saved.met = true; save(); challenge(OPPONENTS[0]) } }])
    return
  }
  busy = true
  say('Not that way', 'Try another side.')
  await wait(750)
  if (mode !== 'hook') return
  boards = [HOOK]
  moves = []
  scene.reset(HOOK)
  busy = false
}

// ---------- daily ----------

function startDaily() {
  mode = 'daily'
  me = 1
  const day = today()
  puzzle = puzzleFor(day)
  if (saved.daily.day !== day) { saved.daily = { ...saved.daily, day, tries: 0, solved: false }; save() }
  void begin(puzzle.board)
}

function dailyOver(won: boolean) {
  const d = saved.daily, day = today()
  if (!d.solved) d.tries++
  if (won && !d.solved) {
    d.solved = true
    d.streak = d.last === day - 1 ? d.streak + 1 : 1
    d.last = day
  }
  save()
  menu()
  const again: Action = { text: won ? 'Play it again' : 'Try again', run: startDaily, quiet: won }
  if (!won) { say('Not this time', 'There’s one first move that forces it.', [again]); return }
  const tries = d.tries === 1 ? 'First try' : `Solved in ${d.tries} tries`
  say('Solved', `${tries}. ${d.streak > 1 ? `${d.streak} days in a row.` : 'A new one tomorrow.'}`, [
    { text: 'Share', run: () => void send({ text: `Downside ${puzzle!.number}: win in ${puzzle!.marks}. ${tries}.`, url: framed ? '' : location.origin + location.pathname }) }, again])
}

// ---------- friends ----------

function startFriends(kind: 'pass' | 'link') {
  mode = kind
  address('')
  void begin(emptyBoard())
}

const linkNow = () => `${location.origin}${location.pathname}#game-${encode(moves)}`

async function share(data = { text: 'Your move.', url: linkNow() }): Promise<string> {
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share(data); return 'Sent' } catch { return '' }
  }
  try { await navigator.clipboard.writeText(`${data.text} ${data.url}`.trim()); return 'Copied' } catch { return '' }
}

function send(data?: { text: string; url: string }) {
  if (data) {
    void share(data).then((done) => { const b = $('actions').querySelector('button'); if (b && done) b.textContent = done })
    return
  }
  busy = true
  address(`#game-${encode(moves)}`)
  say('Send your move', 'The whole game is in the link. Your friend opens it and drops next.', [{ text: 'Share link', run: () => void share().then((done) => {
    const b = $('actions').querySelector('button')
    if (b && done) b.textContent = done
    if (!done) $('sub').textContent = 'Copy the address of this page and send that.'
  }) }])
}

function openLink(): boolean {
  const code = /^#game-([a-x]+)$/.exec(location.hash)?.[1]
  const list = code ? decode(code) : null
  if (!list?.length) return false
  mode = 'link'
  round++
  over = false
  moves = list.slice(0, -1)
  boards = [emptyBoard()]
  for (const m of moves) boards.push(play(board(), m).board)
  const m = list[list.length - 1], p = play(board(), m)
  busy = true
  paint()
  scene.reset(board())
  say('Your friend dropped')
  const r = round
  void wait(700).then(async () => {
    if (r !== round) return
    scene.aim(m, false)
    await wait(350)
    boards.push(p.board)
    moves.push(m)
    await scene.drop(m, p)
    busy = false
    if (!finish(p)) next()
  })
  return true
}
addEventListener('hashchange', openLink)

// ---------- hands ----------

/** Until the first touch, a mark wanders round the edge to show that every side is a way in. */
let shy = true
let stop = 0
setInterval(() => {
  if (!shy || !myTurn() || document.hidden) return
  const n = board().n
  for (let i = 0; i < 4 * n; i++) {
    stop = (stop + (n === 3 ? 1 : 2)) % (4 * n)
    const side = Math.floor(stop / n) as Move['side'], lane = side > 1 ? n - 1 - (stop % n) : stop % n
    if (isLegal(board(), { side, lane })) { scene.aim({ side, lane }, false); return }
  }
}, 900)
const bold = () => { if (shy) { shy = false; scene.aim(null) } }

let aimed: Move | null = null
let pressed = false

function point(m: Move | null) {
  if (m?.side !== aimed?.side || m?.lane !== aimed?.lane) if (m && isLegal(board(), m)) sound.hover(m.lane)
  aimed = m
}

canvas.addEventListener('pointermove', (e) => {
  bold()
  if (!myTurn()) return
  if (!pressed && e.pointerType !== 'mouse') return
  const m = scene.gateAt(e.clientX, e.clientY)
  point(m)
  if (!pressed) { scene.aim(m); return }
  const legal = m && isLegal(board(), m)
  if (!legal) { scene.release(); scene.aim(null); return }
  if (scene.holding === m.side) scene.shift(m)
  else { scene.release(); scene.aim(m); scene.hold(m) }
})

canvas.addEventListener('pointerdown', (e) => {
  sound.wake()
  bold()
  if (!myTurn() || e.button) return
  const m = scene.gateAt(e.clientX, e.clientY)
  if (m && !sideOpen(board(), m.side)) { scene.refuse(); $('sub').textContent = 'You can’t tip it straight back. Pick another side.'; return }
  if (!m || !isLegal(board(), m)) return
  pressed = true
  canvas.setPointerCapture(e.pointerId)
  point(m)
  scene.aim(m)
  scene.hold(m)
})

canvas.addEventListener('pointerup', (e) => {
  if (!pressed) return
  pressed = false
  const m = scene.gateAt(e.clientX, e.clientY)
  if (m && scene.holding === m.side && isLegal(board(), m)) void drop(m)
  else { scene.release(); scene.aim(null) }
})
canvas.addEventListener('pointercancel', () => { pressed = false; scene.release(); scene.aim(null) })
canvas.addEventListener('pointerleave', () => { if (!pressed && myTurn()) { aimed = null; scene.aim(null) } })

addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || $<HTMLDialogElement>('rules').open) return
  if (e.target instanceof HTMLElement && e.target !== document.body && e.target !== canvas) return
  if (e.key === 'Escape') { aimed = null; scene.release(); scene.aim(null); return }
  if (!myTurn()) return
  const n = board().n
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    sound.wake()
    if (!aimed) return
    if (!isLegal(board(), aimed)) { scene.refuse(); return }
    scene.aim(aimed)
    void drop(aimed)
    return
  }
  const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key]
  if (!dir) return
  bold()
  e.preventDefault()
  if (!aimed) { const start = ([0, 1, 2, 3] as const).find((s) => sideOpen(board(), s))!; aimed = { side: start, lane: Math.floor(n / 2) } } else {
    const flat = aimed.side % 2 === 0
    const along = flat ? dir[0] : dir[1], out = flat ? dir[1] : dir[0]
    let { side, lane } = aimed
    if (along) {
      lane += along
      // Walking off a corner turns onto the next side.
      if (lane < 0 || lane >= n) { const high = lane >= n; lane = side === 1 || side === 2 ? n - 1 : 0; side = flat ? (high ? 1 : 3) : high ? 2 : 0; if (flat) lane = aimed.side === 0 ? 0 : n - 1; else lane = aimed.side === 3 ? 0 : n - 1 }
    } else if (out) side = flat ? (out > 0 ? 2 : 0) : out > 0 ? 1 : 3
    aimed = { side, lane }
  }
  sound.hover(aimed.lane)
  scene.aim(aimed)
  const closed = !sideOpen(board(), aimed.side)
  $('sub').textContent = closed ? `The ${SIDE_NAMES[aimed.side]} is closed.` : !isLegal(board(), aimed) ? `Lane ${aimed.lane + 1} is full.` : `Drop ${spoken(aimed)}`
})

const mute = () => { $('sound').textContent = sound.muted ? 'Sound off' : 'Sound on'; $('sound').setAttribute('aria-pressed', String(!sound.muted)) }
$('sound').onclick = () => { sound.wake(); sound.setMuted(!sound.muted); mute() }
$('how').onclick = () => $<HTMLDialogElement>('rules').showModal()
mute()

document.fonts.ready.then(layout)
if (!openLink()) {
  if (saved.met) { paint(); next() } else hook()
}

// For the browser tests: read-only access to where things stand.
Object.assign(window, { downside: { get state() { return { mode, busy, over, moves: encode(moves), cells: [...board().cells], n: board().n, turn: board().turn, me, last: board().last, foe: foe.id, called, asked } }, at: (side: Move['side'], lane: number) => scene.screenOf({ side, lane }), legal: () => legalMoves(board()) } })
