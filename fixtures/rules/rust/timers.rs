use std::thread;
use std::thread::sleep as nap;
use std::time::Duration;
use tokio::time::sleep;

fn wait_a_bit() {
    std::thread::sleep(Duration::from_millis(10));
    thread::sleep(Duration::from_millis(10));
    nap(Duration::from_millis(10));
}

async fn wait_async() {
    tokio::time::sleep(Duration::from_millis(10)).await;
    sleep(Duration::from_millis(10)).await;
}
