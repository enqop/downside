//! The rules of Downside as bitboards.
//!
//! The board is 6x6 in a 7-bit stride, so every row carries one guard bit and
//! line shifts can never wrap around an edge. `x` runs right, `y` runs down.
//!
//! A move is a side and a lane. Every mark slides away from that side, then the
//! new mark enters through the lane and comes to rest on top of whatever is there.

pub const N: usize = 6;
pub const STRIDE: usize = 7;

const COL0: u64 = 1 | 1 << 7 | 1 << 14 | 1 << 21 | 1 << 28 | 1 << 35;
const ROW0: u64 = 0b111111;
pub const FULL: u64 = COL0 * ROW0;
const COL5: u64 = COL0 << 5;
const ROW5: u64 = ROW0 << 35;

/// The side a mark is dropped from. The opposite of side `s` is `s ^ 2`.
pub const TOP: u8 = 0;
pub const RIGHT: u8 = 1;
pub const BOTTOM: u8 = 2;
pub const LEFT: u8 = 3;
pub const NO_SIDE: u8 = 4;

struct Tables {
    /// `pack[occupied][mine]`: my bits after the row is pushed towards bit 0.
    pack: [[u8; 64]; 64],
    /// A row's bits stood up as a column.
    stand: [u64; 64],
}

static TABLES: Tables = build_tables();

const fn build_tables() -> Tables {
    let mut pack = [[0u8; 64]; 64];
    let mut stand = [0u64; 64];
    let mut occ = 0;
    while occ < 64 {
        let mut mine = 0;
        while mine < 64 {
            let (mut out, mut height, mut i) = (0u8, 0, 0);
            while i < 6 {
                if occ >> i & 1 == 1 {
                    if mine >> i & 1 == 1 {
                        out |= 1 << height;
                    }
                    height += 1;
                }
                i += 1;
            }
            pack[occ][mine] = out;
            mine += 1;
        }
        let mut i = 0;
        while i < 6 {
            if occ >> i & 1 == 1 {
                stand[occ] |= 1 << (i * 7);
            }
            i += 1;
        }
        occ += 1;
    }
    Tables { pack, stand }
}

#[inline(always)]
pub fn row(b: u64, y: usize) -> usize {
    (b >> (y * STRIDE) & 63) as usize
}

#[inline(always)]
pub fn transpose(b: u64) -> u64 {
    let t = &TABLES.stand;
    t[row(b, 0)] | t[row(b, 1)] << 1 | t[row(b, 2)] << 2 | t[row(b, 3)] << 3 | t[row(b, 4)] << 4 | t[row(b, 5)] << 5
}

/// Push both players' marks towards x = 0.
#[inline(always)]
fn push_low(me: u64, op: u64) -> (u64, u64) {
    let (occ, mut a, mut b) = (me | op, 0, 0);
    for y in 0..N {
        let p = &TABLES.pack[row(occ, y)];
        a |= (p[row(me, y)] as u64) << (y * STRIDE);
        b |= (p[row(op, y)] as u64) << (y * STRIDE);
    }
    (a, b)
}

/// Push both players' marks towards x = 5.
#[inline(always)]
fn push_high(me: u64, op: u64) -> (u64, u64) {
    let (occ, mut a, mut b) = (me | op, 0, 0);
    for y in 0..N {
        let o = row(occ, y);
        let p = &TABLES.pack[o];
        let gap = 6 - o.count_ones();
        a |= ((p[row(me, y)] as u64) << gap) << (y * STRIDE);
        b |= ((p[row(op, y)] as u64) << gap) << (y * STRIDE);
    }
    (a, b)
}

/// Every mark falls away from `side`.
#[inline(always)]
pub fn slide(me: u64, op: u64, side: u8) -> (u64, u64) {
    match side {
        RIGHT => push_low(me, op),
        LEFT => push_high(me, op),
        _ => {
            let (a, b) = (transpose(me), transpose(op));
            let (a, b) = if side == TOP { push_high(a, b) } else { push_low(a, b) };
            (transpose(a), transpose(b))
        }
    }
}

/// Where a mark dropped from `side` would rest, one bit per open lane, on a settled board.
#[inline(always)]
pub fn landings(occ: u64, side: u8) -> u64 {
    match side {
        RIGHT => (occ + COL0) & FULL,
        LEFT => (occ >> 1 | COL5) & !occ & FULL,
        TOP => (occ >> 7 | ROW5) & !occ & FULL,
        _ => (occ << 7 | ROW0) & !occ & FULL,
    }
}

#[inline(always)]
pub fn has_line(b: u64) -> bool {
    let line = |d: usize| {
        let m = b & b >> d;
        m & m >> (2 * d) != 0
    };
    line(1) || line(7) || line(8) || line(6)
}

/// Every empty-or-not cell that would complete four for `b`.
#[inline(always)]
pub fn completing(b: u64) -> u64 {
    let mut out = 0;
    for d in [1usize, 7, 8, 6] {
        let (u1, d1) = (b << d, b >> d);
        let (u2, d2) = (u1 << d, d1 >> d);
        let (u3, d3) = (u2 << d, d2 >> d);
        out |= u1 & u2 & u3 | d1 & d2 & d3 | u1 & d1 & (u2 | d2);
    }
    out & FULL
}

/// Lane number of a resting cell for drops from `side`.
#[inline(always)]
pub fn lane_of(cell: u64, side: u8) -> u8 {
    let i = cell.trailing_zeros() as u8;
    if side & 1 == 0 { i % 7 } else { i / 7 }
}

/// A position, always seen by the player about to move.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Pos {
    pub me: u64,
    pub op: u64,
    /// Side of the previous drop, or `NO_SIDE` at the start.
    pub last: u8,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Outcome {
    Open,
    /// The player who just moved has four, or both do.
    Mover,
    /// The move lined up four for the opponent only.
    Other,
    Full,
}

impl Pos {
    pub fn start() -> Pos {
        Pos { me: 0, op: 0, last: NO_SIDE }
    }

    /// You may not tip the board straight back.
    #[inline(always)]
    pub fn side_open(&self, side: u8) -> bool {
        self.last == NO_SIDE || side != self.last ^ 2
    }

    pub fn ply(&self) -> u32 {
        (self.me | self.op).count_ones()
    }

    /// Moves are numbered `side * 6 + lane`. Returns the position for the next player.
    pub fn play(&self, mv: u8) -> Option<(Pos, Outcome)> {
        let (side, lane) = (mv / 6, mv % 6);
        if side > 3 || !self.side_open(side) {
            return None;
        }
        let (a, b) = slide(self.me, self.op, side);
        let strip = if side & 1 == 0 { COL0 << lane } else { ROW0 << (lane * 7) };
        let cell = landings(a | b, side) & strip;
        if cell == 0 {
            return None;
        }
        let a = a | cell;
        let outcome = if has_line(a) {
            Outcome::Mover
        } else if has_line(b) {
            Outcome::Other
        } else if a | b == FULL {
            Outcome::Full
        } else {
            Outcome::Open
        };
        Some((Pos { me: b, op: a, last: side }, outcome))
    }

    pub fn legal(&self) -> impl Iterator<Item = u8> + '_ {
        (0..24).filter(|&m| self.play(m).is_some())
    }

    /// The same position turned a quarter clockwise.
    pub fn turned(&self) -> Pos {
        let t = |b: u64| {
            let mut o = 0;
            for y in 0..N {
                for x in 0..N {
                    o |= (b >> (y * 7 + x) & 1) << (x * 7 + 5 - y);
                }
            }
            o
        };
        Pos { me: t(self.me), op: t(self.op), last: if self.last == NO_SIDE { NO_SIDE } else { (self.last + 1) & 3 } }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rules again, written the slow and obvious way.
    fn slow_play(g: &mut Vec<Vec<u8>>, last: u8, mv: u8, who: u8) -> bool {
        let (side, lane) = (mv / 6, mv as usize % 6);
        if last < 4 && side == last ^ 2 {
            return false;
        }
        let at = |l: usize, h: usize| match side {
            0 => (l, 5 - h),
            1 => (h, l),
            2 => (l, h),
            _ => (5 - h, l),
        };
        if (0..6).all(|h| { let (x, y) = at(lane, h); g[y][x] != 0 }) {
            return false;
        }
        for l in 0..6 {
            let mut stack: Vec<u8> = (0..6).map(|h| { let (x, y) = at(l, h); g[y][x] }).filter(|&v| v != 0).collect();
            if l == lane {
                stack.push(who);
            }
            stack.resize(6, 0);
            for h in 0..6 {
                let (x, y) = at(l, h);
                g[y][x] = stack[h];
            }
        }
        true
    }

    fn slow_line(g: &[Vec<u8>], who: u8) -> bool {
        (0..6i32).any(|y| (0..6i32).any(|x| [(1, 0), (0, 1), (1, 1), (1, -1)].iter().any(|&(dx, dy)| {
            (0..4).all(|i| {
                let (x, y) = (x + dx * i, y + dy * i);
                (0..6).contains(&x) && (0..6).contains(&y) && g[y as usize][x as usize] == who
            })
        })))
    }

    #[test]
    fn matches_the_slow_rules() {
        let mut seed = 7u64;
        let mut rnd = || { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; seed };
        for _ in 0..4000 {
            let (mut p, mut g, mut who) = (Pos::start(), vec![vec![0u8; 6]; 6], 1u8);
            loop {
                for m in 0..24 {
                    assert_eq!(p.play(m).is_some(), slow_play(&mut g.clone(), p.last, m, who));
                }
                let ms: Vec<u8> = p.legal().collect();
                if ms.is_empty() { break; }
                let m = ms[rnd() as usize % ms.len()];
                assert!(slow_play(&mut g, p.last, m, who));
                let (q, o) = p.play(m).unwrap();
                for y in 0..6 { for x in 0..6 {
                    let bit = 1u64 << (y * 7 + x);
                    let v = if q.op & bit != 0 { who } else if q.me & bit != 0 { 3 - who } else { 0 };
                    assert_eq!(v, g[y][x]);
                } }
                let want = if slow_line(&g, who) { Outcome::Mover } else if slow_line(&g, 3 - who) { Outcome::Other }
                    else if q.ply() == 36 { Outcome::Full } else { Outcome::Open };
                assert_eq!(o, want);
                if o != Outcome::Open { break; }
                p = q;
                who = 3 - who;
            }
        }
    }

    #[test]
    fn completing_agrees_with_has_line() {
        let mut seed = 11u64;
        for _ in 0..200_000 {
            seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17;
            let b = seed & (seed >> 21) & FULL;
            if has_line(b) { continue; }
            let c = completing(b);
            for y in 0..6 { for x in 0..6 {
                let bit = 1u64 << (y * 7 + x);
                if b & bit == 0 { assert_eq!(c & bit != 0, has_line(b | bit)); }
            } }
        }
    }
}
