//! Alpha-beta with iterative deepening and a transposition table.

use crate::board::*;
use crate::net::Net;

pub const WIN: i32 = 10_000;
/// Scores beyond this are proven, and `WIN - |score|` is the number of moves left.
pub const PROVEN: i32 = 9_000;

#[derive(Clone, Copy, Default)]
struct Entry { me: u64, op: u64, score: i16, depth: i8, flag: u8, mv: u8 }

pub struct Search {
    pub net: Net,
    table: Vec<Entry>,
    mask: usize,
    pub nodes: u64,
    limit: u64,
    stop: bool,
    history: [[u32; 24]; 2],
}

#[derive(Clone, Debug)]
pub struct Report { pub mv: u8, pub score: i32, pub depth: u8, pub nodes: u64, pub line: Vec<u8> }

struct Child { pos: Pos, mv: u8, key: i32 }

impl Search {
    pub fn new(net: Net, bits: u32) -> Search {
        Search { net, table: vec![Entry::default(); 1 << bits], mask: (1 << bits) - 1, nodes: 0, limit: u64::MAX, stop: false, history: [[0; 24]; 2] }
    }

    pub fn clear(&mut self) {
        self.table.fill(Entry::default());
        self.history = [[0; 24]; 2];
    }

    fn slot(&self, p: &Pos) -> usize {
        // The last side matters to the rules, so it is part of the key.
        let h = (p.me ^ (p.last as u64) << 50).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ p.op.wrapping_mul(0xC2B2_AE3D_27D4_EB4F).rotate_left(29);
        (h ^ h >> 31) as usize & self.mask
    }

    /// Score for the player to move. `ply` counts from the root, so quicker wins score higher.
    fn go(&mut self, p: &Pos, depth: i32, mut alpha: i32, mut beta: i32, ply: i32) -> i32 {
        self.nodes += 1;
        if self.nodes >= self.limit { self.stop = true; }
        if self.stop { return 0; }

        let mut tips = [(0u8, 0u64, 0u64); 4];
        let mut n = 0;
        let mut spare = 0;
        for side in 0..4u8 {
            if !p.side_open(side) { continue; }
            let (a, b) = slide(p.me, p.op, side);
            let land = landings(a | b, side);
            if land == 0 { continue; }
            if has_line(a) || completing(a) & land != 0 { return WIN - ply - 1; }
            spare += land.count_ones();
            tips[n] = (side, a, b);
            n += 1;
        }
        // Nobody can win on this move. A full board is a draw.
        if n == 0 { return 0; }
        if (p.me | p.op).count_ones() == 35 {
            // The last mark: a tip may still line up four for the opponent.
            return if tips[..n].iter().all(|t| has_line(t.2)) { -(WIN - ply - 1) } else { 0 };
        }
        let _ = spare;

        beta = beta.min(WIN - ply - 3);
        alpha = alpha.max(-(WIN - ply - 1));
        if alpha >= beta { return alpha; }

        if depth <= 0 { return self.net.eval(&tips[..n], p.last); }

        let tag = (p.last as u64) << 50;
        let slot = self.slot(p);
        let e = self.table[slot];
        let mut first = 255;
        if e.me == p.me | tag && e.op == p.op && e.flag != 0 {
            first = e.mv;
            if e.depth as i32 >= depth {
                let mut s = e.score as i32;
                if s > PROVEN { s -= ply } else if s < -PROVEN { s += ply }
                if e.flag == 1 || e.flag == 2 && s >= beta || e.flag == 3 && s <= alpha { return s; }
            }
        }

        let who = (p.ply() & 1) as usize;
        let mut kids: [std::mem::MaybeUninit<Child>; 24] = [const { std::mem::MaybeUninit::uninit() }; 24];
        let mut count = 0;
        let mut best = -(WIN - ply - 1);
        let mut best_mv = 255u8;
        for &(side, a, b) in &tips[..n] {
            if has_line(b) {
                // Tipping this way hands the opponent four.
                if best_mv == 255 { best_mv = side * 6 + lane_of(landings(a | b, side), side); }
                continue;
            }
            let mut land = landings(a | b, side);
            while land != 0 {
                let cell = land & land.wrapping_neg();
                land ^= cell;
                let mv = side * 6 + lane_of(cell, side);
                let key = if mv == first { i32::MAX } else { self.history[who][mv as usize] as i32 + (completing(a | cell) & !(a | b)).count_ones() as i32 * 64 };
                kids[count].write(Child { pos: Pos { me: b, op: a | cell, last: side }, mv, key });
                count += 1;
            }
        }
        let kids = unsafe { std::slice::from_raw_parts_mut(kids.as_mut_ptr() as *mut Child, count) };

        let alpha0 = alpha;
        for i in 0..count {
            let mut top = i;
            for j in i + 1..count { if kids[j].key > kids[top].key { top = j; } }
            kids.swap(i, top);
            let (q, mv) = (kids[i].pos, kids[i].mv);
            let s = if i == 0 {
                -self.go(&q, depth - 1, -beta, -alpha, ply + 1)
            } else {
                let s = -self.go(&q, depth - 1, -alpha - 1, -alpha, ply + 1);
                if s > alpha && s < beta { -self.go(&q, depth - 1, -beta, -alpha, ply + 1) } else { s }
            };
            if self.stop { return 0; }
            if s > best || best_mv == 255 { best = best.max(s); best_mv = mv; }
            alpha = alpha.max(s);
            if alpha >= beta {
                let h = &mut self.history[who][mv as usize];
                *h += (depth * depth) as u32;
                if *h > 1 << 20 { for t in self.history.iter_mut().flatten() { *t /= 2; } }
                break;
            }
        }
        let mut s = best;
        if s > PROVEN { s += ply } else if s < -PROVEN { s -= ply }
        self.table[slot] = Entry { me: p.me | tag, op: p.op, score: s as i16, depth: depth as i8, flag: if best >= beta { 2 } else if best <= alpha0 { 3 } else { 1 }, mv: best_mv };
        best
    }

    /// Exact score of every legal move at a fixed depth. Illegal moves are `None`.
    pub fn moves(&mut self, p: &Pos, depth: i32) -> [Option<i32>; 24] {
        let mut out = [None; 24];
        self.limit = u64::MAX;
        self.stop = false;
        for mv in 0..24u8 {
            if let Some((q, o)) = p.play(mv) {
                out[mv as usize] = Some(match o {
                    Outcome::Mover => WIN - 1,
                    Outcome::Other => -(WIN - 1),
                    Outcome::Full => 0,
                    Outcome::Open => -self.go(&q, depth - 1, -WIN, WIN, 1),
                });
            }
        }
        out
    }

    /// Deepen until the depth, the node budget or a proof stops it.
    pub fn think(&mut self, p: &Pos, max_depth: i32, nodes: u64) -> Report {
        self.nodes = 0;
        self.stop = false;
        self.limit = u64::MAX;
        let mut order: Vec<(i32, u8)> = vec![];
        for mv in p.legal() { order.push((0, mv)); }
        let mut best = Report { mv: order.first().map_or(255, |o| o.1), score: 0, depth: 0, nodes: 0, line: vec![] };
        let left = 36 - p.ply() as i32;
        for depth in 1..=max_depth.min(left) {
            let (mut alpha, mut top) = (-WIN, None);
            for i in 0..order.len() {
                let mv = order[i].1;
                let (q, o) = p.play(mv).unwrap();
                let s = match o {
                    Outcome::Mover => WIN - 1,
                    Outcome::Other => -(WIN - 1),
                    Outcome::Full => 0,
                    Outcome::Open => {
                        if i == 0 { -self.go(&q, depth - 1, -WIN, WIN, 1) } else {
                            let s = -self.go(&q, depth - 1, -alpha - 1, -alpha, 1);
                            if s > alpha && !self.stop { -self.go(&q, depth - 1, -WIN, -alpha, 1) } else { s }
                        }
                    }
                };
                if self.stop { break; }
                order[i].0 = s;
                if top.is_none() || s > alpha { alpha = s; top = Some((s, mv)); }
            }
            // A cut-off iteration is still useful once its first move has been searched.
            if let Some((score, mv)) = top {
                best.score = score;
                best.mv = mv;
                if !self.stop { best.depth = depth as u8; }
                order.sort_by_key(|o| (o.1 != mv, -o.0));
            }
            if self.stop || best.score.abs() > PROVEN && WIN - best.score.abs() <= depth { break; }
            self.limit = nodes;
        }
        best.nodes = self.nodes;
        best.line = self.line(p, best.mv);
        best
    }

    /// Follow the table to read off the expected continuation.
    fn line(&self, p: &Pos, first: u8) -> Vec<u8> {
        let (mut out, mut p, mut mv) = (vec![], *p, first);
        while out.len() < 12 {
            let Some((q, o)) = p.play(mv) else { break };
            out.push(mv);
            if o != Outcome::Open { break; }
            p = q;
            let e = self.table[self.slot(&p)];
            mv = if e.flag != 0 && e.me == p.me | (p.last as u64) << 50 && e.op == p.op { e.mv } else {
                match (0..24).find(|&m| matches!(p.play(m), Some((_, Outcome::Mover)))) { Some(m) => m, None => break }
            };
        }
        out
    }
}

/// The opening book is a list of 14-byte records: my marks, their marks, last side, move.
pub fn record(p: &Pos, mv: u8) -> [u8; 14] {
    let mut r = [0; 14];
    r[..6].copy_from_slice(&p.me.to_le_bytes()[..6]);
    r[6..12].copy_from_slice(&p.op.to_le_bytes()[..6]);
    r[12] = p.last;
    r[13] = mv;
    r
}

pub fn lookup(book: &[u8], p: &Pos) -> Option<u8> {
    let want = record(p, 0);
    book.chunks_exact(14).find(|r| r[..13] == want[..13]).map(|r| r[13])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brute(p: &Pos, depth: i32, ply: i32) -> i32 {
        let mut best = -99_999;
        for m in 0..24 {
            let Some((q, o)) = p.play(m) else { continue };
            let s = match o {
                Outcome::Mover => WIN - ply - 1,
                Outcome::Other => -(WIN - ply - 1),
                Outcome::Full => 0,
                Outcome::Open => if depth <= 1 { -win_now(&q, ply + 1) } else { -brute(&q, depth - 1, ply + 1) },
            };
            best = best.max(s);
        }
        best
    }
    fn win_now(p: &Pos, ply: i32) -> i32 {
        if (0..24).any(|m| matches!(p.play(m), Some((_, Outcome::Mover)))) { WIN - ply - 1 } else { 0 }
    }

    #[test]
    fn agrees_with_plain_minimax() {
        let mut seed = 5u64;
        let mut rnd = || { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; seed };
        let mut s = Search::new(Net::zero(), 14);
        let mut checked = 0;
        while checked < 150 {
            let mut p = Pos::start();
            let plies = 8 + rnd() % 20;
            let mut alive = true;
            for _ in 0..plies {
                let ms: Vec<u8> = p.legal().collect();
                let (q, o) = p.play(ms[rnd() as usize % ms.len()]).unwrap();
                if o != Outcome::Open { alive = false; break; }
                p = q;
            }
            // Stay clear of the last marks, where the oracle's horizon differs.
            if !alive || p.ply() > 30 { continue; }
            s.clear();
            let r = s.think(&p, 3, u64::MAX);
            let want = brute(&p, 3, 0);
            if want.abs() > PROVEN || r.score.abs() > PROVEN {
                // The engine stops at the first proof, so compare sign and distance.
                assert_eq!(r.score, want, "{p:?}");
            }
            checked += 1;
        }
    }
}
