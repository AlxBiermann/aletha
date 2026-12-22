#[cfg(not(clippy))]
fn hidden(a: u8, b: u8, c: u8, d: u8, e: u8) -> u8 {
    a + b + c + d + e
}

#[cfg_attr(not(clippy), path = "real.rs")]
mod swapped;

#[clippy::cognitive_complexity = "99"]
fn raised() {}
