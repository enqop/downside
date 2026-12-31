//! Plays every opponent against every other and fits Elo ratings.
//!
//!     cargo run --release --bin ladder -- <pairs>

use downside_engine::{board::*, net::*, original, search::*};
use std::sync::{atomic::{AtomicUsize, Ordering}, Mutex};

#[derive(Clone, Copy)]
enum Who { Random, Original, Think(i32, u64, bool) }

fn rnd(s: &mut u64) -> usize { *s ^= *s << 13; *s ^= *s >> 7; *s ^= *s << 17; (*s >> 16) as usize }

fn pick(w: Who, s: &mut [Search; 2], p: &Pos, seed: &mut u64) -> u8 {
    let ms: Vec<u8> = p.legal().collect();
    match w {
        Who::Random => ms.get(rnd(seed) % ms.len().max(1)).copied().unwrap_or(255),
        Who::Original => original::reply(p),
        Who::Think(d, n, net) => s[net as usize].think(p, d, n).mv,
    }
}

fn main() {
    let pairs: usize = std::env::args().nth(1).map_or(40, |a| a.parse().unwrap());
    let brain = std::fs::read("brain.bin").unwrap();
    let field: Vec<(&str, Who)> = vec![
        ("random", Who::Random), ("2019 minimax", Who::Original), ("network, no search", Who::Think(1, u64::MAX, true)),
        ("network, depth 2", Who::Think(2, u64::MAX, true)), ("network, depth 3", Who::Think(3, u64::MAX, true)), ("network, depth 5", Who::Think(5, u64::MAX, true)),
        ("no network, 100k", Who::Think(36, 100_000, false)), ("network, 100k", Who::Think(36, 100_000, true)), ("network, 1M", Who::Think(36, 1_000_000, true)),
    ];
    let n = field.len();
    let jobs: Vec<(usize, usize)> = (0..n).flat_map(|i| (0..i).map(move |j| (i, j))).collect();
    let next = AtomicUsize::new(0);
    let table = Mutex::new(vec![vec![(0.0, 0usize); n]; n]);
    std::thread::scope(|sc| for _ in 0..std::thread::available_parallelism().unwrap().get() { sc.spawn(|| {
        let mut s = [Search::new(Net::zero(), 17), Search::new(Net::from_bytes(&brain), 17)];
        loop {
            let k = next.fetch_add(1, Ordering::SeqCst);
            if k >= jobs.len() * pairs { break; }
            let (i, j) = jobs[k % jobs.len()];
            let mut seed = 0x1234_5678_9ABC_u64.wrapping_mul(k as u64 / jobs.len() as u64 * 2 + 3);
            let open = 'o: loop { let mut p = Pos::start(); for _ in 0..4 { let ms: Vec<u8> = p.legal().collect(); let (q, o) = p.play(ms[rnd(&mut seed) % ms.len()]).unwrap(); if o != Outcome::Open { continue 'o } p = q } break p };
            for first in [i, j] {
                let (mut p, mut w) = (open, first);
                s[0].clear(); s[1].clear();
                let pts = loop {
                    let m = pick(field[w].1, &mut s, &p, &mut seed);
                    let Some((q, o)) = p.play(m) else { break 0.5 };
                    match o { Outcome::Mover => break (w == i) as u8 as f64, Outcome::Other => break (w != i) as u8 as f64, Outcome::Full => break 0.5, _ => {} }
                    p = q; w = i + j - w;
                };
                let mut t = table.lock().unwrap();
                t[i][j].0 += pts; t[i][j].1 += 1; t[j][i].0 += 1.0 - pts; t[j][i].1 += 1;
            }
        }
    }); });
    let t = table.into_inner().unwrap();
    // Bradley-Terry by gradient ascent, with one virtual draw per pair to keep it finite.
    let mut r = vec![0f64; n];
    for _ in 0..20_000 { for i in 0..n { let g: f64 = (0..n).filter(|&j| j != i).map(|j| t[i][j].0 + 0.5 - (t[i][j].1 as f64 + 1.0) / (1.0 + 10f64.powf((r[j] - r[i]) / 400.0))).sum(); r[i] += g * 0.5; } }
    let base = r[0];
    println!("{:<22}{:>6}   score against each, %", "", "Elo");
    for i in 0..n { print!("{:<22}{:>6.0}  ", field[i].0, r[i] - base); for j in 0..n { if i == j { print!("   ·") } else { print!("{:>4.0}", t[i][j].0 / t[i][j].1 as f64 * 100.0) } } println!(); }
}
