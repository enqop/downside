//! Teaches the network Downside from nothing but its own games.
//!
//!     cargo run --release --bin train -- <generations> <games per generation> <out.bin> [resume.bin]
//!
//! Generation zero has no opinion about any position: it only sees forced wins.
//! Every later generation is trained on games played by the ones before it.

use downside_engine::{board::*, net::*, search::*};
use std::sync::atomic::{AtomicUsize, Ordering};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 }
    fn below(&mut self, n: usize) -> usize { (self.next() >> 16) as usize % n }
    fn unit(&mut self) -> f32 { (self.next() >> 40) as f32 / (1u64 << 24) as f32 }
}

#[derive(Clone, Copy)]
struct Sample { p: Pos, score: f32, z: f32 }

fn threads<T: Send>(f: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let n = std::thread::available_parallelism().unwrap().get();
    std::thread::scope(|s| { let hs: Vec<_> = (0..n).map(|i| { let f = &f; s.spawn(move || f(i)) }).collect(); hs.into_iter().map(|h| h.join().unwrap()).collect() })
}

fn opening(rng: &mut Rng, plies: usize) -> Pos {
    'again: loop {
        let mut p = Pos::start();
        for _ in 0..plies {
            let ms: Vec<u8> = p.legal().collect();
            let (q, o) = p.play(ms[rng.below(ms.len())]).unwrap();
            if o != Outcome::Open { continue 'again; }
            p = q;
        }
        return p;
    }
}

fn self_play(params: &[f32], blank: bool, games: usize, seed: u64) -> Vec<Sample> {
    let left = AtomicUsize::new(games);
    threads(|t| {
        let mut s = Search::new(if blank { Net::zero() } else { Net::from_params(params) }, 16);
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9).wrapping_add(t as u64 * 77_777_777 + 1));
        let mut out = vec![];
        while left.try_update(Ordering::SeqCst, Ordering::SeqCst, |x| x.checked_sub(1)).is_ok() {
            s.clear();
            let plies = rng.below(9);
            let mut p = opening(&mut rng, plies);
            let mut game: Vec<Sample> = vec![];
            let z = loop {
                let r = s.think(&p, 6, 12_000);
                if r.mv == 255 { break 0.0; }
                if r.score.abs() > PROVEN { break if r.score > 0 { 1.0 } else { -1.0 }; }
                game.push(Sample { p, score: r.score as f32 / SCALE, z: 0.0 });
                let mv = if rng.unit() < 0.08 { let ms: Vec<u8> = p.legal().collect(); ms[rng.below(ms.len())] } else { r.mv };
                let (q, o) = p.play(mv).unwrap();
                match o { Outcome::Mover => { p = q; break -1.0 } Outcome::Other => { p = q; break 1.0 } Outcome::Full => { p = q; break 0.0 } _ => {} }
                p = q;
            };
            // `z` is from the view of whoever was to move when the game stopped.
            let end = p.ply();
            for g in game.iter_mut() { g.z = if (end - g.p.ply()) % 2 == 0 { z } else { -z }; }
            out.extend(game);
        }
        out
    }).concat()
}

fn flipped(p: &Pos) -> Pos {
    let f = |b: u64| (0..6).fold(0, |o, x| o | (b >> x & 0x0810204081) << (5 - x)) & FULL;
    Pos { me: f(p.me), op: f(p.op), last: if p.last == 1 || p.last == 3 { p.last ^ 2 } else { p.last } }
}

/// Forward and backward for one sample. Returns the loss.
fn learn(w: &[f32], g: &mut [f32], s: &Sample) -> f32 {
    let (o_same, o_bias, o_w2) = (72 * HIDDEN, 73 * HIDDEN, 74 * HIDDEN);
    let o_b2 = o_w2 + HEAD * HIDDEN;
    let (o_w3, o_b3) = (o_b2 + HEAD, o_b2 + 2 * HEAD);
    let mut acc = [[0f32; HIDDEN]; 4];
    let mut on = [[0usize; 37]; 4];
    let mut cnt = [0; 4];
    let mut n = 0;
    let mut pool = [0f32; HIDDEN];
    for side in 0..4 {
        if !s.p.side_open(side) { continue; }
        let (a, b) = slide(s.p.me, s.p.op, side);
        if landings(a | b, side) == 0 { continue; }
        acc[n].copy_from_slice(&w[o_bias..o_bias + HIDDEN]);
        for (owner, b) in [upright(a, side), upright(b, side)].into_iter().enumerate() {
            for y in 0..6 { for x in 0..6 { if b >> (y * 7 + x) & 1 == 1 { on[n][cnt[n]] = owner * 36 + y * 6 + x; cnt[n] += 1; } } }
        }
        if side == s.p.last { on[n][cnt[n]] = o_same / HIDDEN; cnt[n] += 1; }
        for &i in &on[n][..cnt[n]] { let r = &w[i * HIDDEN..(i + 1) * HIDDEN]; for h in 0..HIDDEN { acc[n][h] += r[h]; } }
        for h in 0..HIDDEN { pool[h] += acc[n][h].max(0.0); }
        n += 1;
    }
    let mut mid = [0f32; HEAD];
    let mut out = w[o_b3];
    for j in 0..HEAD {
        let r = &w[o_w2 + j * HIDDEN..][..HIDDEN];
        mid[j] = w[o_b2 + j] + r.iter().zip(&pool).map(|(a, b)| a * b).sum::<f32>();
        out += w[o_w3 + j] * mid[j].max(0.0);
    }
    let sig = |x: f32| 1.0 / (1.0 + (-x).exp());
    let target = 0.6 * (s.z * 0.5 + 0.5) + 0.4 * sig(s.score);
    let q = sig(out);
    let d = q - target;
    g[o_b3] += d;
    let mut dp = [0f32; HIDDEN];
    for j in 0..HEAD {
        if mid[j] <= 0.0 { continue; }
        g[o_w3 + j] += d * mid[j];
        let dj = d * w[o_w3 + j];
        g[o_b2 + j] += dj;
        for h in 0..HIDDEN { g[o_w2 + j * HIDDEN + h] += dj * pool[h]; dp[h] += dj * w[o_w2 + j * HIDDEN + h]; }
    }
    for t in 0..n {
        let mut da = [0f32; HIDDEN];
        for h in 0..HIDDEN { if acc[t][h] > 0.0 { da[h] = dp[h]; } g[o_bias + h] += da[h]; }
        for &i in &on[t][..cnt[t]] { for h in 0..HIDDEN { g[i * HIDDEN + h] += da[h]; } }
    }
    d * d
}

struct Adam { m: Vec<f32>, v: Vec<f32>, t: i32 }

fn train(w: &mut Vec<f32>, opt: &mut Adam, data: &[Sample], epochs: usize, lr: f32, rng: &mut Rng) -> f32 {
    let batch = 2048;
    let steps = data.len() * epochs / batch;
    let mut last = 0.0;
    for step in 0..steps {
        let seeds: Vec<u64> = (0..64).map(|_| rng.next()).collect();
        let parts = threads(|t| {
            let mut g = vec![0f32; PARAMS];
            let mut loss = 0.0;
            let mut r = Rng(seeds[t]);
            let n = batch / std::thread::available_parallelism().unwrap().get();
            for _ in 0..n {
                let mut s = data[r.below(data.len())];
                if r.next() & 1 << 20 != 0 { s.p = flipped(&s.p); }
                loss += learn(w, &mut g, &s);
            }
            (g, loss)
        });
        opt.t += 1;
        let (c1, c2) = (1.0 - 0.9f32.powi(opt.t), 1.0 - 0.999f32.powi(opt.t));
        let rate = lr * (1.0 - 0.9 * step as f32 / steps as f32);
        for i in 0..PARAMS {
            let g = parts.iter().map(|p| p.0[i]).sum::<f32>() / batch as f32;
            opt.m[i] = 0.9 * opt.m[i] + 0.1 * g;
            opt.v[i] = 0.999 * opt.v[i] + 0.001 * g * g;
            w[i] -= rate * (opt.m[i] / c1) / ((opt.v[i] / c2).sqrt() + 1e-8) + rate * 1e-3 * w[i];
        }
        let l = parts.iter().map(|p| p.1).sum::<f32>() / batch as f32;
        last = if step == 0 { l } else { 0.98 * last + 0.02 * l };
    }
    last
}

/// Share of points `a` takes from `b`, each opening played from both chairs.
fn duel(a: &dyn Fn() -> Net, b: &dyn Fn() -> Net, pairs: usize, nodes: u64, seed: u64) -> f64 where {
    let nets: Vec<(std::sync::Mutex<Option<Net>>, std::sync::Mutex<Option<Net>>)> = (0..std::thread::available_parallelism().unwrap().get()).map(|_| (std::sync::Mutex::new(Some(a())), std::sync::Mutex::new(Some(b())))).collect();
    let left = AtomicUsize::new(pairs);
    let parts = threads(|t| {
        let mut s = [Search::new(nets[t].0.lock().unwrap().take().unwrap(), 16), Search::new(nets[t].1.lock().unwrap().take().unwrap(), 16)];
        let mut rng = Rng(seed + 1000 * t as u64 + 3);
        let mut pts = 0.0;
        while left.try_update(Ordering::SeqCst, Ordering::SeqCst, |x| x.checked_sub(1)).is_ok() {
            let open = opening(&mut rng, 4);
            for first in 0..2 {
                let (mut p, mut who) = (open, first);
                s[0].clear(); s[1].clear();
                pts += loop {
                    let r = s[who].think(&p, 30, nodes);
                    if r.mv == 255 { break 0.5; }
                    let (q, o) = p.play(r.mv).unwrap();
                    let a_moved = who == 0;
                    match o { Outcome::Mover => break a_moved as u8 as f64, Outcome::Other => break !a_moved as u8 as f64, Outcome::Full => break 0.5, _ => {} }
                    p = q;
                    who ^= 1;
                };
            }
        }
        pts
    });
    parts.iter().sum::<f64>() / (2 * pairs) as f64
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (gens, games) = (a[1].parse::<usize>().unwrap(), a[2].parse::<usize>().unwrap());
    let mut rng = Rng(20190922);
    let mut w: Vec<f32> = match a.get(4) {
        Some(f) => unpack(&std::fs::read(f).unwrap()),
        None => (0..PARAMS).map(|i| (rng.unit() - 0.5) * if i < 74 * HIDDEN { 0.2 } else { 0.25 }).collect(),
    };
    let mut blank = a.get(4).is_none();
    let mut opt = Adam { m: vec![0.0; PARAMS], v: vec![0.0; PARAMS], t: 0 };
    let mut pool: Vec<Vec<Sample>> = vec![];
    let clock = std::time::Instant::now();
    for g in 0..gens {
        let new = self_play(&w, blank, games, 1 + g as u64 + clock.elapsed().subsec_nanos() as u64);
        let fresh = new.len();
        pool.push(new);
        if pool.len() > 6 || g == 3 { pool.remove(0); }
        let data = pool.concat();
        let before = w.clone();
        let was_blank = blank;
        let loss = train(&mut w, &mut opt, &data, if g == 0 { 12 } else { 5 }, if g + 4 > gens { 5e-4 } else { 1.5e-3 }, &mut rng);
        blank = false;
        let packed = pack(&w);
        std::fs::write(&a[3], &packed).unwrap();
        let now = || Net::from_bytes(&packed);
        let prev = duel(&now, &|| if was_blank { Net::zero() } else { Net::from_params(&before) }, 60, 4000, g as u64 * 31);
        let zero = duel(&now, &Net::zero, 60, 4000, g as u64 * 37);
        println!("gen {g:>2}  +{fresh} positions  loss {loss:.4}  vs previous {:.0}%  vs no network {:.0}%  {:.0?}", prev * 100.0, zero * 100.0, clock.elapsed());
    }
}
