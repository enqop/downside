//! A bare WebAssembly interface: numbers in, numbers out through one shared buffer.

use crate::{board::*, net::*, original, search::*};

static mut OUT: [i32; 64] = [0; 64];
static mut ENGINE: Option<Search> = None;
static BRAIN: &[u8] = include_bytes!("../brain.bin");
static BOOK: &[u8] = include_bytes!("../book.bin");

#[allow(static_mut_refs)]
fn engine() -> &'static mut Search {
    unsafe { ENGINE.get_or_insert_with(|| Search::new(Net::from_bytes(BRAIN), 19)) }
}

fn pos(ml: u32, mh: u32, ol: u32, oh: u32, last: u32) -> Pos {
    Pos { me: ml as u64 | (mh as u64) << 32, op: ol as u64 | (oh as u64) << 32, last: last as u8 }
}

#[allow(static_mut_refs)]
#[no_mangle]
pub extern "C" fn out() -> *const i32 { unsafe { OUT.as_ptr() } }

#[no_mangle]
pub extern "C" fn clear() { engine().clear() }

/// Writes `[move, score, depth, nodes, length, line...]`.
#[no_mangle]
pub extern "C" fn think(ml: u32, mh: u32, ol: u32, oh: u32, last: u32, depth: i32, nodes: u32) {
    let r = engine().think(&pos(ml, mh, ol, oh, last), depth, nodes as u64);
    unsafe {
        OUT[0] = r.mv as i32; OUT[1] = r.score; OUT[2] = r.depth as i32; OUT[3] = r.nodes as i32; OUT[4] = r.line.len() as i32;
        for (i, m) in r.line.iter().enumerate() { OUT[5 + i] = *m as i32; }
    }
}

/// Writes the score of each of the 24 moves, or `i32::MIN` where it is not legal.
#[no_mangle]
pub extern "C" fn moves(ml: u32, mh: u32, ol: u32, oh: u32, last: u32, depth: i32) {
    let r = engine().moves(&pos(ml, mh, ol, oh, last), depth);
    unsafe { for i in 0..24 { OUT[i] = r[i].unwrap_or(i32::MIN); } }
}

#[no_mangle]
pub extern "C" fn reply_2019(ml: u32, mh: u32, ol: u32, oh: u32, last: u32) -> i32 {
    original::reply(&pos(ml, mh, ol, oh, last)) as i32
}

/// The proven move for the first player, or -1 outside the book.
#[no_mangle]
pub extern "C" fn book(ml: u32, mh: u32, ol: u32, oh: u32, last: u32) -> i32 {
    lookup(BOOK, &pos(ml, mh, ol, oh, last)).map_or(-1, |m| m as i32)
}

/// Used by the tests to compare these rules with the ones in TypeScript.
#[no_mangle]
pub extern "C" fn play(ml: u32, mh: u32, ol: u32, oh: u32, last: u32, mv: u32) -> i32 {
    match pos(ml, mh, ol, oh, last).play(mv as u8) {
        None => -1,
        Some((q, o)) => {
            unsafe { OUT[0] = q.me as i32; OUT[1] = (q.me >> 32) as i32; OUT[2] = q.op as i32; OUT[3] = (q.op >> 32) as i32; }
            o as i32
        }
    }
}
