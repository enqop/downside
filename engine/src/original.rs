//! The opponent from the 2019 game, ported line for line to the new rules.
//!
//! The original minimax has two quirks, and both are kept. A branch that runs out
//! of depth scores as a loss, so it believes every future it cannot see is a bad
//! one. And it only checks for the human's four on the human's turn, so it notices
//! a loss one move late.

use crate::board::*;

struct Board { human: u64, computer: u64, last: u8 }

fn minimax(b: &Board, depth: i32, computer: bool) -> (i32, u8) {
    let (player, _) = if computer { (b.computer, b.human) } else { (b.human, b.computer) };
    if has_line(player) || depth >= 5 {
        return (depth - 100, 255);
    } else if has_line(b.computer) {
        return (100 - depth, 255);
    }
    let pos = if computer { Pos { me: b.computer, op: b.human, last: b.last } } else { Pos { me: b.human, op: b.computer, last: b.last } };
    let mut best = (if computer { -10_000 } else { 10_000 }, 255);
    for mv in 0..24 {
        let Some((q, _)) = pos.play(mv) else { continue };
        let next = if computer { Board { computer: q.op, human: q.me, last: q.last } } else { Board { human: q.op, computer: q.me, last: q.last } };
        // Every child of a depth-four node is a cut-off worth the same.
        let s = if depth == 4 { depth + 1 - 100 } else { minimax(&next, depth + 1, !computer).0 };
        if if computer { s > best.0 } else { s < best.0 } {
            best = (s, mv);
        }
        if depth == 4 { break; }
    }
    if best.1 == 255 { (0, 255) } else { best }
}

/// The 2019 AI's reply. The player to move is the computer.
pub fn reply(p: &Pos) -> u8 {
    minimax(&Board { human: p.op, computer: p.me, last: p.last }, 0, true).1
}
