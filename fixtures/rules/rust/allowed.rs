#![allow(dead_code)]

use std::sync::mpsc;
use std::time::Duration;

const URL: &str = "https://example.com/a//b";

#[allow(clippy::needless_return)]
fn first(values: &[u8]) -> u8 {
    // SAFETY: the caller passes a non-empty slice.
    let value = unsafe { *values.get_unchecked(0) };
    return value;
}

fn wait_for(rx: &mpsc::Receiver<u8>) -> Option<u8> {
    rx.recv_timeout(Duration::from_secs(1)).ok()
}

async fn with_deadline() {
    let _ = tokio::time::timeout(Duration::from_secs(1), tokio::task::yield_now()).await;
}

struct Handle(*mut u8);

// SAFETY: the handle is only used from one thread at a time.
unsafe impl Send for Handle {}

#[cfg(clippy)]
fn only_under_clippy() {}

#[cfg_attr(not(test), doc = "not(clippy) in a text hides nothing")]
fn mentioned() {}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg_attr(windows, ignore)]
    fn posix_only() {
        assert_eq!(super::first(&[1]), 1);
    }
}
