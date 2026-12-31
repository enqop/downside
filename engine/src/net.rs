//! The evaluation network.
//!
//! Where the marks sit now matters less than where they will sit after the next
//! tip, so the network looks at the three boards the mover could tip to. Each is
//! turned so gravity points the same way and read by the same first layer; the
//! results are pooled and a small head turns them into one number.

use crate::board::*;

pub const HIDDEN: usize = 48;
pub const HEAD: usize = 16;
/// 72 cell inputs plus one flag for "tips the same way as last time".
pub const INPUTS: usize = 73;
pub const PARAMS: usize = INPUTS * HIDDEN + HIDDEN + HIDDEN * HEAD + HEAD + HEAD + 1;

/// Search scores are `SCALE * logit`.
pub const SCALE: f32 = 100.0;

pub struct Net {
    /// First-layer sums for each half row: `rows[owner][y][bits]`.
    rows: Box<[[[[f32; HIDDEN]; 64]; 6]; 2]>,
    bias: [f32; HIDDEN],
    same: [f32; HIDDEN],
    w2: [[f32; HIDDEN]; HEAD],
    b2: [f32; HEAD],
    w3: [f32; HEAD],
    b3: f32,
    pub blank: bool,
}

/// Turn a settled board so its marks rest on x = 0.
#[inline(always)]
pub fn upright(b: u64, side: u8) -> u64 {
    match side {
        RIGHT => b,
        BOTTOM => transpose(b),
        LEFT => mirror(b),
        _ => mirror(transpose(b)),
    }
}

/// Flip x.
#[inline(always)]
fn mirror(b: u64) -> u64 {
    let c = COL_0;
    (b & c) << 5 | (b & c << 1) << 3 | (b & c << 2) << 1 | (b & c << 3) >> 1 | (b & c << 4) >> 3 | (b & c << 5) >> 5
}
const COL_0: u64 = 1 | 1 << 7 | 1 << 14 | 1 << 21 | 1 << 28 | 1 << 35;

impl Net {
    pub fn zero() -> Net {
        let mut n = Net::from_params(&vec![0.0; PARAMS]);
        n.blank = true;
        n
    }

    pub fn from_params(p: &[f32]) -> Net {
        assert_eq!(p.len(), PARAMS);
        let mut rows: Box<[[[[f32; HIDDEN]; 64]; 6]; 2]> = vec![[[[0f32; HIDDEN]; 64]; 6]; 2].into_boxed_slice().try_into().ok().unwrap();
        for owner in 0..2 {
            for y in 0..6 {
                for bits in 0..64 {
                    for x in 0..6 {
                        if bits >> x & 1 == 1 {
                            let at = (owner * 36 + y * 6 + x) * HIDDEN;
                            for h in 0..HIDDEN {
                                rows[owner][y][bits][h] += p[at + h];
                            }
                        }
                    }
                }
            }
        }
        let mut o = 72 * HIDDEN;
        let mut take = |n: usize| { let s = &p[o..o + n]; o += n; s };
        let same = take(HIDDEN).try_into().unwrap();
        let bias = take(HIDDEN).try_into().unwrap();
        let mut w2 = [[0.0; HIDDEN]; HEAD];
        for r in w2.iter_mut() { r.copy_from_slice(take(HIDDEN)); }
        let b2 = take(HEAD).try_into().unwrap();
        let w3 = take(HEAD).try_into().unwrap();
        let b3 = take(1)[0];
        Net { rows, bias, same, w2, b2, w3, b3, blank: false }
    }

    /// Eight-bit weights with one scale per layer: the shipped format.
    pub fn from_bytes(b: &[u8]) -> Net {
        Net::from_params(&unpack(b))
    }

    /// Score for the player to move, in centilogits.
    pub fn eval(&self, tips: &[(u8, u64, u64)], last: u8) -> i32 {
        if self.blank { return 0; }
        let mut pool = [0f32; HIDDEN];
        for &(side, a, b) in tips {
            let (a, b) = (upright(a, side), upright(b, side));
            let mut acc = self.bias;
            if side == last {
                for h in 0..HIDDEN { acc[h] += self.same[h]; }
            }
            for y in 0..6 {
                let (ra, rb) = (&self.rows[0][y][row(a, y)], &self.rows[1][y][row(b, y)]);
                for h in 0..HIDDEN { acc[h] += ra[h] + rb[h]; }
            }
            for h in 0..HIDDEN { pool[h] += acc[h].max(0.0); }
        }
        let mut out = self.b3;
        for j in 0..HEAD {
            let w = &self.w2[j];
            // Four lanes, so both SSE and wasm SIMD vectorise the sum.
            let mut s = [0f32; 4];
            for c in 0..HIDDEN / 4 { for k in 0..4 { s[k] += w[c * 4 + k] * pool[c * 4 + k]; } }
            out += self.w3[j] * (self.b2[j] + s[0] + s[1] + s[2] + s[3]).max(0.0);
        }
        (out * SCALE).clamp(-3000.0, 3000.0) as i32
    }
}

const LAYERS: [usize; 6] = [INPUTS * HIDDEN, HIDDEN, HIDDEN * HEAD, HEAD, HEAD, 1];

pub fn pack(p: &[f32]) -> Vec<u8> {
    let (mut out, mut o) = (vec![], 0);
    for n in LAYERS {
        let s = &p[o..o + n];
        let scale = s.iter().fold(1e-9f32, |m, v| m.max(v.abs())) / 127.0;
        out.extend(scale.to_le_bytes());
        out.extend(s.iter().map(|v| (v / scale).round() as i8 as u8));
        o += n;
    }
    out
}

pub fn unpack(b: &[u8]) -> Vec<f32> {
    let (mut out, mut o) = (vec![], 0);
    for n in LAYERS {
        let scale = f32::from_le_bytes(b[o..o + 4].try_into().unwrap());
        out.extend(b[o + 4..o + 4 + n].iter().map(|&v| v as i8 as f32 * scale));
        o += 4 + n;
    }
    out
}
