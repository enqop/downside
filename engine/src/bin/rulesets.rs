//! Why Downside has the rules it has.
//!
//!     cargo run --release --bin rulesets -- <games>
//!
//! Plays every variant of "everything falls the way you dropped" against itself at a
//! fixed depth, from openings of four random moves, with a hand-written score in place
//! of a network. This ran before the real engine existed and shares no code with it.
use std::collections::HashMap;
#[derive(Clone, Copy)]
struct R {
    n: usize,
    k: usize,
    ban: u8,
    tie: u8,
    name: &'static str,
}
// ban: 0 none, 1 may not repeat last side, 2 may not reverse, 3 neither(only quarter turns)
// tie: 0 mover wins on double line, 1 draw, 2 mover loses
type B = [u64; 2];
struct Rng(u64);
impl Rng {
    fn n(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}
fn bit(r: &R, x: usize, y: usize) -> u64 {
    1 << (y * (r.n + 1) + x)
}
// side 0=drop from top(falls to y=n-1),1=from right(falls x=0),2=from bottom,3=from left
fn cell(r: &R, s: usize, l: usize, h: usize) -> u64 {
    let n = r.n - 1;
    match s {
        0 => bit(r, l, n - h),
        1 => bit(r, h, l),
        2 => bit(r, l, h),
        _ => bit(r, n - h, l),
    }
}
fn slide(r: &R, b: &B, s: usize) -> (B, [usize; 8]) {
    let mut o = [0; 2];
    let mut hs = [0; 8];
    for l in 0..r.n {
        let mut h = 0;
        for i in 0..r.n {
            let c = cell(r, s, l, i);
            for p in 0..2 {
                if b[p] & c != 0 {
                    o[p] |= cell(r, s, l, h);
                    h += 1
                }
            }
        }
        hs[l] = h
    }
    (o, hs)
}
fn line(r: &R, b: u64) -> bool {
    let w = r.n + 1;
    for d in [1, w, w + 1, w - 1] {
        let mut m = b;
        for i in 1..r.k {
            m &= b >> (d * i)
        }
        if m != 0 {
            return true;
        }
    }
    false
}
fn ev(r: &R, b: &B) -> i32 {
    let w = r.n + 1;
    let mut full = 0;
    for y in 0..r.n {
        for x in 0..r.n {
            full |= bit(r, x, y)
        }
    }
    let mut s = 0;
    for d in [1, w, w + 1, w - 1] {
        for p in 0..2 {
            let ok = full & !b[1 - p];
            let mut m = ok;
            for i in 1..r.k {
                m &= ok >> (d * i)
            }
            let mut t = m;
            while t != 0 {
                let i = t.trailing_zeros() as usize;
                t &= t - 1;
                let mut c = 0;
                for j in 0..r.k {
                    c += (b[p] >> (i + d * j) & 1) as i32
                }
                s += [0, 1, 4, 12, 0, 0][c as usize] * (if p == 0 { 1 } else { -1 })
            }
        }
    }
    s
}
struct S {
    tt: HashMap<(u64, u64, u8), (i8, i32, i8, u8)>,
    r: R,
}
fn allowed(r: &R, last: u8, s: u8) -> bool {
    last > 3
        || match r.ban {
            0 => true,
            1 => s != last,
            2 => s != (last ^ 2),
            _ => s != last && s != (last ^ 2),
        }
}
fn outcome(r: &R, b: &B) -> Option<i32> {
    let a = line(r, b[0]);
    let c = line(r, b[1]);
    match (a, c) {
        (true, true) => Some(match r.tie {
            0 => 1,
            1 => 0,
            _ => -1,
        }),
        (true, false) => Some(1),
        (false, true) => Some(-1),
        _ => None,
    }
}
fn moves(r: &R, b: &B, last: u8) -> Vec<(u8, B)> {
    let mut v = vec![];
    for s in 0..4u8 {
        if !allowed(r, last, s) {
            continue;
        }
        let (o, h) = slide(r, b, s as usize);
        for l in 0..r.n {
            if h[l] < r.n {
                let mut q = o;
                q[0] |= cell(r, s as usize, l, h[l]);
                v.push((s * 8 + l as u8, q))
            }
        }
    }
    v
}
impl S {
    fn go(&mut self, b: &B, last: u8, d: i8, mut a: i32, be: i32) -> (i32, u8) {
        let r = self.r;
        let ms = moves(&r, b, last);
        if ms.is_empty() {
            return (0, 255);
        }
        let mut best = -99999;
        let mut bm = ms[0].0;
        let mut rest: Vec<(i32, u8, B)> = vec![];
        for (m, q) in &ms {
            match outcome(&r, q) {
                Some(1) => return (10000 + d as i32, *m),
                Some(o) => {
                    let v = o * (10000 + d as i32);
                    if v > best {
                        best = v;
                        bm = *m
                    }
                }
                None => rest.push((ev(&r, q), *m, *q)),
            }
        }
        if d <= 1 {
            for (v, m, _) in rest {
                if v > best {
                    best = v;
                    bm = m
                }
            }
            return (best, bm);
        }
        let key = (b[0], b[1], if r.ban == 0 { 9 } else { last });
        let mut hm = 255;
        if let Some(&(td, tv, tf, tm)) = self.tt.get(&key) {
            hm = tm;
            if td >= d && (tf == 0 || (tf > 0 && tv >= be) || (tf < 0 && tv <= a)) {
                return (tv, tm);
            }
        }
        rest.sort_by_key(|x| -(x.0 + if x.1 == hm { 100000 } else { 0 }));
        let a0 = a;
        a = a.max(best);
        for (_, m, q) in rest {
            if a >= be {
                break;
            }
            let v = -self.go(&[q[1], q[0]], m / 8, d - 1, -be, -a).0;
            if v > best {
                best = v;
                bm = m
            }
            a = a.max(v)
        }
        self.tt.insert(
            key,
            (
                d,
                best,
                if best <= a0 {
                    -1
                } else if best >= be {
                    1
                } else {
                    0
                },
                bm,
            ),
        );
        (best, bm)
    }
}
fn play(r: R, dx: i8, dy: i8, open: usize, rng: &mut Rng) -> (i32, usize, usize, bool) {
    // result for first player, plies, lead flips, own-goal
    let mut b = [0u64; 2];
    let mut last = 9;
    let mut ply = 0;
    let mut flips = 0;
    let mut lead = 0;
    loop {
        let ms = moves(&r, &b, last);
        if ms.is_empty() {
            return (0, ply, flips, false);
        }
        let me = ply % 2;
        let mut s = S { tt: HashMap::new(), r };
        let (v, m) = if ply < open {
            (0, ms[(rng.n() % ms.len() as u64) as usize].0)
        } else {
            s.go(&b, last, if me == 0 { dx } else { dy }, -99999, 99999)
        };
        let vv = if me == 0 { v } else { -v };
        let l = if vv > 25 {
            1
        } else if vv < -25 {
            -1
        } else {
            0
        };
        if l != 0 {
            if lead != 0 && l != lead {
                flips += 1
            }
            lead = l
        }
        let q = ms.iter().find(|x| x.0 == m).unwrap().1;
        ply += 1;
        if let Some(o) = outcome(&r, &q) {
            return (if me == 0 { o } else { -o }, ply, flips, o < 0);
        }
        b = [q[1], q[0]];
        last = m / 8
    }
}
fn main() {
    let g: usize = std::env::args().nth(1).and_then(|x| x.parse().ok()).unwrap_or(60);
    let mut v = vec![];
    for (n, k) in [(6, 4), (7, 4)] {
        for (ban, bn) in [(0, "free"), (1, "no-repeat"), (2, "no-reverse"), (3, "quarter")] {
            v.push(R {
                n,
                k,
                ban,
                tie: 0,
                name: bn,
            })
        }
    }
    for t in [1, 2] {
        v.push(R {
            n: 6,
            k: 4,
            ban: 0,
            tie: t,
            name: if t == 1 {
                "free,double=draw"
            } else {
                "free,double=loses"
            },
        })
    }
    println!(
        "{:<26}{:>6}{:>6}{:>6}{:>7}{:>7}{:>7}{:>9}",
        "rules", "1st%", "2nd%", "draw%", "plies", "p10-90", "flips", "deep>shal"
    );
    let v = std::sync::Arc::new(v);
    let ix = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let hs: Vec<_> = (0..4)
        .map(|_| {
            let v = v.clone();
            let ix = ix.clone();
            std::thread::spawn(move || loop {
                let i = ix.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if i >= v.len() {
                    break;
                }
                let r = v[i];
                let mut rng = Rng(99 + i as u64 * 7919);
                let mut w = [0; 3];
                let mut len = vec![];
                let mut fl = 0;
                for _ in 0..g {
                    let (o, p, f, _) = play(r, 5, 5, 4, &mut rng);
                    w[(1 - o) as usize] += 1;
                    len.push(p);
                    fl += f
                }
                let mut deep = 0.0;
                for j in 0..g / 2 {
                    let (o, ..) = if j % 2 == 0 {
                        play(r, 5, 3, 4, &mut rng)
                    } else {
                        let q = play(r, 3, 5, 4, &mut rng);
                        (-q.0, q.1, q.2, q.3)
                    };
                    deep += (o + 1) as f64 / 2.0
                }
                len.sort();
                let p = |x: usize| x as f64 * 100.0 / g as f64;
                println!(
                    "{:<26}{:>6.0}{:>6.0}{:>6.0}{:>7.1}{:>7}{:>7.2}{:>9.0}",
                    format!("{}x{} line{} {}", r.n, r.n, r.k, r.name),
                    p(w[0]),
                    p(w[2]),
                    p(w[1]),
                    len.iter().sum::<usize>() as f64 / g as f64,
                    format!("{}-{}", len[g / 10], len[g * 9 / 10]),
                    fl as f64 / g as f64,
                    deep * 100.0 / (g / 2) as f64
                )
            })
        })
        .collect();
    for h in hs {
        h.join().unwrap()
    }
}
