//! Downside: the rules, the search and the network.
pub mod board;
pub mod net;
pub mod original;
pub mod search;
#[cfg(target_arch = "wasm32")]
mod wasm;
