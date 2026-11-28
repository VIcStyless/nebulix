//! Keeps a local test emulator up for manual adb checks (the in-app website on Android, touch flows):
//!   NEBULIX_DATA_DIR=<dir> NEBULIX_ANDROID_SDK=<sdk> NEBULIX_EMU_HEADLESS=1 emu up      → prints "<id> <serial>"
//!   … emu down <id>
use nebulix_local::android;
use std::time::{Duration, Instant};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    match a.get(1).map(String::as_str) {
        Some("up") => {
            let d = android::create(android::Device { id: String::new(), name: "Web check".into(), api: 34, profile: "phone".into(), cpus: 2, ram_mb: 3072, storage_gb: 4, created: 0 }).expect("create");
            android::start(&d.id, true).expect("start");
            let t = Instant::now();
            while !android::booted(&d.id) { assert!(t.elapsed() < Duration::from_secs(300), "boot timeout"); std::thread::sleep(Duration::from_secs(3)); }
            println!("{} {}", d.id, android::serial_of(&d.id).unwrap_or_default());
        }
        Some("down") => {
            let id = &a[2];
            let _ = android::stop(id);
            let t = Instant::now(); while android::serial_of(id).is_some() && t.elapsed() < Duration::from_secs(60) { std::thread::sleep(Duration::from_secs(2)); }
            let _ = android::delete(id);
        }
        _ => eprintln!("usage: emu up | emu down <id>"),
    }
}
