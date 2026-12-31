//! Mines self-play for positions with exactly one way to win in 2, 3 or 4 marks.
//!
//!     cargo run --release --bin puzzles -- <per length> <out.json> <seconds>
//!
//! A puzzle is kept only when the network, playing on instinct, would miss it.

use downside_engine::{board::*, net::*, search::*};
use std::{collections::HashSet, sync::Mutex};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let want: usize = a[1].parse().unwrap();
    let (clock, limit) = (std::time::Instant::now(), a[3].parse::<u64>().unwrap());
    let brain = std::fs::read("brain.bin").unwrap();
    let found: Mutex<[Vec<(usize, Pos, u8)>; 3]> = Mutex::new(Default::default());
    let seen = Mutex::new(HashSet::new());
    std::thread::scope(|sc| for t in 0..std::thread::available_parallelism().unwrap().get() {
        let (found, seen, brain) = (&found, &seen, &brain);
        sc.spawn(move || {
            let mut seed = 0xBEEF_1234u64 + t as u64 * 0x9E37_79B9_7F4A;
            let mut rnd = move || { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; (seed >> 16) as usize };
            let mut s = Search::new(Net::from_bytes(brain), 18);
            loop {
                if found.lock().unwrap().iter().all(|v| v.len() >= want) || clock.elapsed().as_secs() >= limit { break; }
                s.clear();
                let mut p = Pos::start();
                loop {
                    let ms: Vec<u8> = p.legal().collect();
                    if ms.is_empty() { break; }
                    let r = s.think(&p, 7, 200_000);
                    let d = WIN - r.score;
                    if p.ply() >= 7 && r.score > PROVEN && (d == 3 || d == 5 || d == 7) {
                        let all = s.moves(&p, d);
                        if all.iter().flatten().filter(|&&v| v > PROVEN && WIN - v <= d).count() == 1 {
                            // How far down the network's own list the answer sits.
                            let gut = s.moves(&p, 1);
                            let rank = gut.iter().flatten().filter(|&&v| v > gut[r.mv as usize].unwrap()).count();
                            let k = (d as usize - 3) / 2;
                            if rank >= 2 && seen.lock().unwrap().insert((p.me, p.op)) {
                                let mut f = found.lock().unwrap();
                                if f[k].len() < want { f[k].push((rank, p, r.mv)); }
                            }
                        }
                        break;
                    }
                    if r.score.abs() > PROVEN { break; }
                    let m = if rnd() % 100 < 22 { ms[rnd() % ms.len()] } else { r.mv };
                    let (q, o) = p.play(m).unwrap();
                    if o != Outcome::Open { break; }
                    p = q;
                }
            }
        });
    });
    let mut out = vec![];
    for (k, mut v) in found.into_inner().unwrap().into_iter().enumerate() {
        v.sort_by_key(|x| (x.0, x.1.me, x.1.op));
        println!("win in {}: {} puzzles, answer ranked {}..{} by instinct", k + 2, v.len(), v[0].0 + 1, v[v.len() - 1].0 + 1);
        out.push(format!("[{}]", v.iter().map(|(_, p, m)| format!("[{},{},{},{}]", p.me, p.op, p.last, m)).collect::<Vec<_>>().join(",")));
    }
    std::fs::write(&a[2], format!("[{}]\n", out.join(",\n"))).unwrap();
}
