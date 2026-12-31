/**
 * The board as an object you can tip.
 *
 * World axes: x runs right, z runs towards the viewer, one unit is one cell. The tray
 * tilts and every mark is a body on a one-dimensional track along the fall, pushed by
 * gravity and stopped by the wall or by the mark ahead. The rules decide where marks
 * end up, and the physics only decides how they get there.
 */
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { cellAt, isLegal, tip, type Board, type Mark, type Move, type Played, type Side } from './rules'
import { sound } from './sound'

export interface Theme { page: string; tile: string; gap: string; x: string; o: string; ink: string }

const TILT = 0.42
const REST_TILT = 0.045
const HOVER_TILT = 0.085
const PULL = 95

interface Body {
  mesh: THREE.Mesh
  mark: Mark
  cell: number
  /** Position along the fall: 0 at the open edge, n - 1 at the far wall. */
  u: number
  v: number
  lane: number
  home: THREE.Vector3
}

const down: Record<Side, [number, number]> = { 0: [0, 1], 1: [-1, 0], 2: [0, -1], 3: [1, 0] }

function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y).absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false)
  s.lineTo(x + w, y + h - r).absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false)
  s.lineTo(x + r, y + h).absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false)
  s.lineTo(x, y + r).absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false)
  return s
}

const flat = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2)

function crossGeometry(): THREE.BufferGeometry {
  // A plus with rounded ends and softened inner corners, turned to make an X.
  const a = 0.135, len = 0.44, f = 0.05
  const s = new THREE.Shape()
  for (let i = 0; i < 4; i++) {
    const t = (i * Math.PI) / 2, c = Math.cos(t), d = Math.sin(t)
    const p = (x: number, y: number): [number, number] => [x * c - y * d, x * d + y * c]
    if (i === 0) s.moveTo(...p(a + f, -a))
    s.lineTo(...p(len - a, -a))
    s.absarc(...p(len - a, 0), a, t - Math.PI / 2, t + Math.PI / 2, false)
    s.lineTo(...p(a + f, a))
    s.quadraticCurveTo(...p(a, a), ...p(a, a + f))
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelSize: 0.045, bevelThickness: 0.06, bevelSegments: 5, curveSegments: 10 })
  g.translate(0, 0, 0.06)
  g.rotateZ(Math.PI / 4)
  return flat(g)
}

function ringGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape()
  s.absarc(0, 0, 0.375, 0, Math.PI * 2, false)
  const hole = new THREE.Path()
  hole.absarc(0, 0, 0.195, 0, Math.PI * 2, true)
  s.holes.push(hole)
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.06, bevelSegments: 5, curveSegments: 40 })
  g.translate(0, 0, 0.06)
  return flat(g)
}

export class Scene {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(26, 1, 0.1, 100)
  private tray = new THREE.Group()
  private furniture = new THREE.Group()
  private latch: THREE.Mesh
  private bodies: Body[] = []
  private falling: { mesh: THREE.Mesh; v: THREE.Vector3; spin: THREE.Vector3; t: number }[] = []
  private ghost: THREE.Mesh | null = null
  private spot: THREE.Mesh
  private geo = { 1: crossGeometry(), 2: ringGeometry() } as Record<Mark, THREE.BufferGeometry>
  private mat: Record<Mark, THREE.MeshPhysicalMaterial>
  private dim!: Record<Mark, THREE.MeshPhysicalMaterial>
  private tile = new THREE.MeshStandardMaterial({ roughness: 0.75, envMapIntensity: 0.55 })
  private frame = new THREE.MeshStandardMaterial({ roughness: 0.6, envMapIntensity: 0.6 })
  private dark = new THREE.MeshPhysicalMaterial({ roughness: 0.8, specularIntensity: 0.15, envMapIntensity: 0.3 })
  private faint = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false })
  private sun = new THREE.DirectionalLight(0xffffff, 2)
  private lean = { x: 0, z: 0 }
  private leanTo = { x: 0, z: 0 }
  private pull: Side | null = null
  private arriving: Body | null = null
  private settled: (() => void) | null = null
  private flip = 0
  private hops: { body: Body; at: number; i: number; rung: boolean; won: boolean }[] = []
  private clock = performance.now()
  private time = 0
  private awake = 30
  private latchTo = { x: 0, z: 0, up: 0 }
  private bump = 0
  private pad = { left: 0, right: 0, top: 0, bottom: 0 }
  board: Board
  calm = matchMedia('(prefers-reduced-motion: reduce)').matches

  constructor(private canvas: HTMLCanvasElement, board: Board, theme: Theme) {
    this.board = board
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    const pm = new THREE.PMREMGenerator(this.renderer)
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environmentIntensity = 0.42
    this.mat = {
      1: new THREE.MeshPhysicalMaterial({ roughness: 0.36, specularIntensity: 0.45, envMapIntensity: 0.4 }),
      2: new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.15, envMapIntensity: 0.75 }),
    }
    this.dim = { 1: this.mat[1].clone(), 2: this.mat[2].clone() }
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    this.sun.shadow.radius = 5
    this.sun.shadow.normalBias = 0.02
    this.scene.add(this.sun, new THREE.AmbientLight(0xffffff, 0.5), this.tray)
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.26 }))
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -2.1
    ground.receiveShadow = true
    this.scene.add(ground)
    this.latch = new THREE.Mesh(new THREE.BufferGeometry(), this.frame)
    this.latch.castShadow = true
    this.spot = new THREE.Mesh(new THREE.BufferGeometry(), this.faint)
    this.tray.add(this.furniture)
    this.build()
    this.setTheme(theme, true)
    this.reset(board)
    new ResizeObserver(() => this.resize()).observe(canvas)
    this.resize()
    this.renderer.setAnimationLoop(() => this.step())
  }

  private get n() { return this.board.n }

  /** Tray, tiles and rim for the current board size. */
  private build() {
    const n = this.n
    this.furniture.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose() })
    this.furniture.clear()
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(g, m)
      mesh.position.set(x, y, z)
      mesh.castShadow = mesh.receiveShadow = true
      this.furniture.add(mesh)
      return mesh
    }
    const slab = flat(new THREE.ExtrudeGeometry(roundedRect(n + 0.5, n + 0.5, 0.34), { depth: 0.3, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 4, curveSegments: 10 }))
    add(slab, this.dark, 0, -0.42, 0)
    const tile = flat(new THREE.ExtrudeGeometry(roundedRect(0.9, 0.9, 0.09), { depth: 0.05, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2, curveSegments: 5 }))
    const tiles = new THREE.InstancedMesh(tile, this.tile, n * n)
    tiles.receiveShadow = true
    const at = new THREE.Matrix4()
    for (let i = 0; i < n * n; i++) tiles.setMatrixAt(i, at.makeTranslation((i % n) - (n - 1) / 2, -0.07, Math.floor(i / n) - (n - 1) / 2))
    this.furniture.add(tiles)
    // A low rim of short posts between the lanes, so every gate is a real gap.
    const post = flat(new THREE.ExtrudeGeometry(roundedRect(0.07, 0.2, 0.035), { depth: 0.12, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.03, bevelSegments: 3, curveSegments: 5 }))
    const e = n / 2 + 0.13
    for (let i = 1; i < n; i++) {
      const p = i - n / 2
      add(post, this.frame, p, -0.09, -e)
      add(post, this.frame, p, -0.09, e)
      const side = post.clone().rotateY(Math.PI / 2)
      add(side, this.frame, -e, -0.09, p)
      add(side, this.frame, e, -0.09, p)
    }
    this.latch.geometry.dispose()
    this.latch.geometry = flat(new THREE.ExtrudeGeometry(roundedRect(n - 0.06, 0.13, 0.06), { depth: 0.22, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.03, bevelSegments: 3, curveSegments: 5 }))
    this.latch.position.set(0, -0.6, 0)
    this.latch.visible = false
    this.tray.add(this.latch, this.spot)
    this.sun.position.set(-n * 0.55, n * 1.7, -n * 0.5)
    const s = this.sun.shadow.camera, r = n * 0.95
    s.left = s.bottom = -r; s.right = s.top = r; s.near = 0.1; s.far = n * 4
    s.updateProjectionMatrix()
  }

  setTheme(t: Theme, now = false) {
    const to: [THREE.Color, string][] = [[this.tile.color, t.tile], [this.frame.color, t.tile], [this.dark.color, t.gap], [this.mat[1].color, t.x], [this.mat[2].color, t.o], [this.faint.color, t.ink]]
    if (now || this.calm) { to.forEach(([c, v]) => c.set(v)); this.wake(); return }
    const from = to.map(([c]) => c.clone()), goal = to.map(([, v]) => new THREE.Color(v)), t0 = performance.now()
    const run = () => {
      const k = Math.min(1, (performance.now() - t0) / 500)
      to.forEach(([c], i) => c.lerpColors(from[i], goal[i], k * k * (3 - 2 * k)))
      this.wake()
      if (k < 1) requestAnimationFrame(run)
    }
    run()
  }

  /** Room taken by the interface around the board, in CSS pixels. */
  setPadding(p: Scene['pad']) { this.pad = p; this.resize() }

  private resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    if (!w || !h) return
    this.renderer.setSize(w, h, false)
    const { left, right, top, bottom } = this.pad
    const iw = Math.max(120, w - left - right), ih = Math.max(120, h - top - bottom)
    // Fit the board and a ring of gates into the free rectangle, then shift the view onto it.
    const span = this.n + 2.7
    const half = Math.tan((this.camera.fov * Math.PI) / 360)
    const dist = Math.max((span * h) / ih, (span * h) / iw) / (2 * half)
    this.camera.aspect = w / h
    this.camera.setViewOffset(w, h, (right - left) / 2, (bottom - top) / 2, w, h)
    const angle = 0.24
    this.camera.position.set(0, Math.cos(angle) * dist, Math.sin(angle) * dist)
    this.camera.lookAt(0, 0, 0)
    this.camera.updateProjectionMatrix()
    this.wake()
  }

  wake() { this.awake = 20 }

  private place(cell: number) {
    const o = (this.n - 1) / 2
    return new THREE.Vector3((cell % this.n) - o, 0, Math.floor(cell / this.n) - o)
  }

  private body(mark: Mark, cell: number): Body {
    const mesh = new THREE.Mesh(this.geo[mark], this.mat[mark])
    mesh.castShadow = mesh.receiveShadow = true
    this.tray.add(mesh)
    const home = this.place(cell)
    mesh.position.copy(home)
    return { mesh, mark, cell, u: 0, v: 0, lane: 0, home }
  }

  /** Show a board at once, with nothing moving. */
  reset(board: Board) {
    const size = board.n !== this.board.n
    this.board = board
    if (size) { this.build(); this.resize() }
    this.bodies.forEach((b) => this.tray.remove(b.mesh))
    this.bodies = []
    board.cells.forEach((c, i) => { if (c) this.bodies.push(this.body(c as Mark, i)) })
    this.hops = []
    this.pull = null
    this.arriving = null
    this.settled = null
    this.aim(null)
    this.restLean()
    this.lock()
    this.wake()
  }

  private restLean() { this.leanFor(this.board.last, REST_TILT) }

  private leanFor(side: Side | null, amount: number) {
    const [dx, dz] = side === null ? [0, 0] : down[side]
    const a = this.calm ? Math.min(amount, 0.12) : amount
    this.leanTo = { x: dz * a, z: -dx * a }
    this.wake()
  }

  /** The bar that stops you tipping the board straight back. */
  private lock() {
    const last = this.board.last
    if (last === null) { this.latchTo.up = 0; return }
    const [dx, dz] = down[last], e = this.n / 2 + 0.13
    const x = dx * e, z = dz * e
    if (this.latchTo.x !== x || this.latchTo.z !== z || !this.latchTo.up) {
      this.latch.position.set(x, -0.6, z)
      this.latch.rotation.y = dx ? Math.PI / 2 : 0
    }
    this.latch.visible = true
    this.latchTo = { x, z, up: 1 }
  }

  refuse() { this.bump = 1; sound.latch(); this.wake() }

  /** Which gate the pointer means, or null near the middle. */
  gateAt(clientX: number, clientY: number): Move | null {
    const r = this.canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2), this.camera)
    const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3())
    if (!p || Math.max(Math.abs(p.x), Math.abs(p.z)) < 0.75) return null
    const across = Math.abs(p.x) > Math.abs(p.z)
    const side: Side = across ? (p.x > 0 ? 1 : 3) : p.z < 0 ? 0 : 2
    const lane = Math.round((across ? p.z : p.x) + (this.n - 1) / 2)
    return { side, lane: Math.max(0, Math.min(this.n - 1, lane)) }
  }

  /** Where a gate is on screen, for the tests. */
  screenOf(m: Move): [number, number] {
    const v = this.gate(m, 0.9).project(this.camera), r = this.canvas.getBoundingClientRect()
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height]
  }

  private gate(m: Move, out: number): THREE.Vector3 {
    const [dx, dz] = down[m.side], o = (this.n - 1) / 2, l = m.lane - o
    const e = o + out
    return new THREE.Vector3(dx ? -dx * e : l, 0, dz ? -dz * e : l)
  }

  /** Float a mark over a gate and show where it would come to rest. */
  aim(m: Move | null, showRest = true) {
    if (this.pull !== null) return
    const ok = m && isLegal(this.board, m)
    if (!ok) {
      if (this.ghost) { this.tray.remove(this.ghost); this.ghost = null }
      this.spot.visible = false
      if (!m) this.restLean()
      this.wake()
      return
    }
    const mark = this.board.turn
    if (!this.ghost || this.ghost.geometry !== this.geo[mark]) {
      if (this.ghost) this.tray.remove(this.ghost)
      this.ghost = new THREE.Mesh(this.geo[mark], this.mat[mark])
      this.ghost.castShadow = true
      this.ghost.position.copy(this.gate(m, 1.15)).setY(0.45)
      this.tray.add(this.ghost)
    }
    this.ghost.userData.to = this.gate(m, 1.15).setY(0.35)
    this.spot.visible = showRest
    this.spot.geometry = this.geo[mark]
    const { heights } = tip(this.board, m.side)
    this.spot.position.copy(this.place(cellAt(this.n, m.side, m.lane, heights[m.lane]))).setY(-0.05)
    this.spot.scale.set(1, 0.05, 1)
    this.leanFor(m.side, HOVER_TILT)
  }

  get aiming() { return this.ghost !== null }

  /** Tip the board and let everything fall. Holding keeps the new mark waiting at the gate. */
  hold(m: Move) {
    this.pull = m.side
    this.spot.visible = false
    this.leanFor(m.side, TILT)
    const [dx, dz] = down[m.side], o = (this.n - 1) / 2
    for (const b of this.bodies) {
      b.lane = Math.round((dx ? b.home.z : b.home.x) + o)
      b.u = (dx ? b.home.x * dx : b.home.z * dz) + o
      b.v = 0
    }
  }

  /** Slide the waiting mark along to another gate on the same side. */
  shift(m: Move) {
    if (this.ghost) this.ghost.userData.to = this.gate(m, 1.15).setY(0.35)
    this.wake()
  }

  get holding() { return this.pull }

  /** Let go without dropping: everything goes back to where it was. */
  release() {
    if (this.pull === null) return
    this.pull = null
    this.settled = null
    this.restLean()
    this.wake()
  }

  /** Drop the mark and play the whole fall. Resolves when everything has come to rest. */
  async drop(m: Move, played: Played): Promise<void> {
    const mark = this.board.turn
    if (this.pull !== m.side) this.hold(m)
    const from = this.ghost?.position.clone() ?? this.gate(m, 1.15).setY(0.35)
    if (this.ghost) { this.tray.remove(this.ghost); this.ghost = null }
    const b = this.body(mark, played.rest)
    b.mesh.position.copy(from)
    b.lane = m.lane
    b.u = -1.15
    b.v = this.calm ? 8 : 1
    this.bodies.push(b)
    this.arriving = b
    this.wake()
    await new Promise<void>((done) => { this.settled = done })
    const to = new Map(played.slides)
    for (const q of this.bodies) {
      q.cell = q === b ? played.rest : to.get(q.cell)!
      q.home = this.place(q.cell)
    }
    this.board = played.board
    this.arriving = null
    this.pull = null
    this.settled = null
    this.restLean()
    this.lock()
  }

  /** Lift the winning marks one by one and let the rest fade into the board. */
  celebrate(line: number[], won: boolean) {
    const sorted = [...line].sort((a, b) => a - b)
    sorted.forEach((c, i) => {
      const body = this.bodies.find((b) => b.cell === c)
      if (body) this.hops.push({ body, at: this.time + 0.1 + i * 0.13, i, rung: false, won })
    })
    for (const b of this.bodies) {
      if (line.includes(b.cell)) continue
      this.dim[b.mark].color.copy(this.mat[b.mark].color).lerp(this.tile.color, b.mark === 1 ? 0.5 : 0.62)
      b.mesh.material = this.dim[b.mark]
    }
    this.latchTo.up = 0
    this.wake()
  }

  /** Turn the tray over, spill the marks, and come back with another board. */
  async spill(board: Board): Promise<void> {
    this.aim(null)
    this.pull = null
    if (!this.bodies.length || this.calm) { this.reset(board); return }
    this.flip = 0.0001
    const size = board.n !== this.board.n
    await new Promise<void>((done) => {
      const t0 = performance.now()
      let spilled = false
      const run = () => {
        const k = Math.min(1, (performance.now() - t0) / 820)
        this.flip = k
        this.wake()
        if (k > 0.3 && !spilled) {
          spilled = true
          for (const b of this.bodies) {
            this.scene.attach(b.mesh)
            this.falling.push({ mesh: b.mesh, v: new THREE.Vector3((Math.random() - 0.5) * 7 + b.home.x, 1 + Math.random() * 5, (Math.random() - 0.5) * 7 + b.home.z), spin: new THREE.Vector3(Math.random() * 9 - 4.5, Math.random() * 9 - 4.5, Math.random() * 9 - 4.5), t: 0 })
          }
          this.bodies = []
          this.latch.visible = false
          this.latchTo.up = 0
          sound.latch()
        }
        if (k > 0.5 && size && this.board.n !== board.n) { this.reset(board) }
        if (k < 1) requestAnimationFrame(run)
        else done()
      }
      run()
    })
    this.flip = 0
    this.reset(board)
  }

  private step() {
    const now = performance.now()
    const dt = Math.min(0.033, (now - this.clock) / 1000)
    this.clock = now
    if (this.awake <= 0 && !this.hops.length) return
    this.awake--
    this.time += dt

    const k = 1 - Math.exp(-dt * (this.pull !== null ? 17 : 9))
    const px = this.lean.x, pz = this.lean.z
    this.lean.x += (this.leanTo.x - px) * k
    this.lean.z += (this.leanTo.z - pz) * k
    if (Math.abs(this.lean.x - px) + Math.abs(this.lean.z - pz) > 0.0002) this.wake()
    const f = this.flip, turn = f ? (f < 0.5 ? 4 * f * f * f : 1 - (2 - 2 * f) ** 3 / 2) * Math.PI * 2 : 0
    this.tray.rotation.set(this.lean.x - turn, 0, this.lean.z)
    this.tray.position.y = f ? Math.sin(f * Math.PI) * 1.2 : 0

    // Three short steps a frame keep fast marks from passing through each other.
    let speed = 0
    if (this.pull !== null) {
      for (let i = 0; i < 3; i++) speed = this.fall(dt / 3)
      this.wake()
    } else {
      for (const b of this.bodies) {
        if (this.hops.some((h) => h.body === b)) continue
        const d = b.home.distanceTo(b.mesh.position)
        if (d > 0.0005) { b.mesh.position.lerp(b.home, 1 - Math.exp(-dt * 16)); this.wake() }
      }
    }
    sound.slide(speed)

    if (this.ghost) {
      const to = this.ghost.userData.to as THREE.Vector3
      this.ghost.position.lerp(to, 1 - Math.exp(-dt * 22))
      this.ghost.position.y = to.y + (this.calm ? 0 : Math.sin(this.time * 3.2) * 0.05)
      this.wake()
    }

    this.bump = Math.max(0, this.bump - dt * 3)
    const ly = (this.latchTo.up ? 0.02 : -0.6) + Math.sin(this.bump * 18) * this.bump * 0.12
    if (Math.abs(this.latch.position.y - ly) > 0.001) { this.latch.position.y += (ly - this.latch.position.y) * (1 - Math.exp(-dt * 16)); this.wake() }

    for (const h of this.hops) {
      const t = this.time - h.at
      if (t < 0) continue
      if (!h.rung) { h.rung = true; sound.chime(h.i, h.won) }
      const rise = this.calm ? 0.2 : t < 0.5 ? Math.sin(t * Math.PI) * 0.8 : 0.3 + 0.5 * Math.exp(-(t - 0.5) * 6) + Math.sin(t * 3 - h.i * 0.6) * 0.06
      h.body.mesh.position.set(h.body.home.x, rise, h.body.home.z)
      if (!this.calm) h.body.mesh.rotation.y = h.body.mark === 1 ? Math.min(t, 0.7) / 0.7 * Math.PI : 0
      this.wake()
    }

    for (const q of this.falling) {
      q.t += dt
      q.v.y -= 26 * dt
      q.mesh.position.addScaledVector(q.v, dt)
      q.mesh.rotation.x += q.spin.x * dt
      q.mesh.rotation.y += q.spin.y * dt
      q.mesh.rotation.z += q.spin.z * dt
      if (q.t > 0.55) q.mesh.scale.setScalar(Math.max(0, 1 - (q.t - 0.55) * 4))
      if (q.t > 0.85) this.scene.remove(q.mesh)
      this.wake()
    }
    this.falling = this.falling.filter((q) => q.t <= 0.85)
    this.renderer.render(this.scene, this.camera)
  }

  /** One physics step along the fall. Returns the total speed on the board. */
  private fall(dt: number): number {
    const side = this.pull!, [dx, dz] = down[side], o = (this.n - 1) / 2
    const lean = this.calm ? 1 : Math.min(1, Math.abs(dx ? this.lean.z : this.lean.x) / TILT)
    let speed = 0, still = true
    for (let lane = 0; lane < this.n; lane++) {
      const row = this.bodies.filter((b) => b.lane === lane).sort((a, b) => b.u - a.u)
      let ahead: Body | null = null
      for (const b of row) {
        const limit: number = ahead ? ahead.u - 1 : this.n - 1
        b.v += PULL * lean * lean * dt
        b.u += b.v * dt
        if (b.u >= limit) {
          b.u = limit
          const hit: number = b.v - (ahead?.v ?? 0)
          if (hit > 2.2) {
            sound.hit(b.mark, Math.min(1, hit / 26), lane, (dx ? b.u * dx - o * dx : lane - o) / 4)
            navigator.vibrate?.(Math.min(14, 3 + hit / 2))
          }
          b.v = (ahead?.v ?? 0) - (hit > 5 ? hit * 0.2 : 0)
        } else still = false
        if (Math.abs(b.v) > 1.5) still = false
        speed += Math.abs(b.v)
        const y = b === this.arriving && b.u < 0 ? 0.35 * Math.min(1, -b.u * 1.6) : 0
        b.mesh.position.set(dx ? (b.u - o) * dx : lane - o, y, dz ? (b.u - o) * dz : lane - o)
        ahead = b
      }
    }
    if (still && this.arriving && lean > 0.9) this.settled?.()
    return still ? 0 : speed
  }
}
