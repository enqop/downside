//! Solves the empty board, then checks the proof without trusting the search.
//!
//!     cargo run --release --bin prove
//!
//! The checker replays the winner's strategy against every legal reply using only
//! the rules in `board.rs`. It never reads a search score.

use downside_engine::{board::*, net::*, search::*};
use std::collections::HashMap;

struct Check { s: Search, seen: HashMap<Pos2, (u8, u8)> }
type Pos2 = (u64, u64, u8);

impl Check {
    /// True when the player to move wins within `plies` against every defence.
    fn wins(&mut self, p: &Pos, plies: i32) -> bool {
        if p.legal().any(|m| p.play(m).unwrap().1 == Outcome::Mover) { return true; }
        if plies < 3 { return false; }
        let key = (p.me, p.op, p.last);
        if self.seen.get(&key).is_some_and(|d| d.0 as i32 <= plies) { return true; }
        let mv = self.s.think(p, plies, u64::MAX).mv;
        let Some((q, Outcome::Open)) = p.play(mv) else { return false };
        for r in 0..24 {
            match q.play(r) {
                None => {}
                Some((_, Outcome::Other)) => {}
                Some((n, Outcome::Open)) => if !self.wins(&n, plies - 2) { return false },
                Some(_) => return false,
            }
        }
        self.seen.insert(key, (plies as u8, mv));
        true
    }
}

fn main() {
    let clock = std::time::Instant::now();
    let mut s = Search::new(Net::zero(), 25);
    let start = Pos::start();
    let r = s.think(&start, 17, u64::MAX);
    println!("within 18 moves: {}", if r.score == 0 { "nobody can force a win" } else { "someone can force a win" });
    let r = s.think(&start, 36, u64::MAX);
    println!("solved at depth {}: first player wins on move {}  ({} nodes, {:.1?})", r.depth, WIN - r.score, r.nodes, clock.elapsed());
    println!("perfect play: {:?}", r.line);
    for lane in 0..3 {
        let (q, _) = start.play(lane).unwrap();
        let v = -s.think(&q, 22, 3_000_000_000).score;
        println!("opening in lane {lane}: {}", if v > PROVEN { format!("wins on move {}", WIN - v + 1) } else if v < -PROVEN { format!("loses on move {}", WIN + v + 1) } else { "not decided within 23 moves".into() });
    }
    let mut c = Check { s, seen: HashMap::new() };
    let ok = c.wins(&start, WIN - r.score);
    println!("proof checked: {ok}, {} positions in the winning strategy, {:.1?}", c.seen.len(), clock.elapsed());
    // Past this depth the search finds the win by itself in a few milliseconds.
    let mut book: Vec<_> = c.seen.iter().map(|(k, v)| (Pos { me: k.0, op: k.1, last: k.2 }, v.1)).filter(|(p, _)| p.ply() <= 6).collect();
    book.sort_by_key(|(p, _)| (p.ply(), p.me, p.op, p.last));
    let bytes: Vec<u8> = book.iter().flat_map(|(p, m)| record(p, *m)).collect();
    std::fs::write("book.bin", &bytes).unwrap();
    println!("book.bin: {} positions, {} bytes", book.len(), bytes.len());
}
