// No console window behind the app on Windows release builds.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

fn main() {
    // iOS: keep data inside the app container (Library/Application Support is backed up and never cleaned)
    #[cfg(target_os = "ios")]
    if let Some(h) = std::env::var_os("HOME") { nebulix_core::store::set_data_dir(std::path::PathBuf::from(h).join("Library/Application Support/Nebulix")); }
    // "Web" mode of the launcher: `nebulix --web <url>` is the website window (see src/web.rs)
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        let args: Vec<String> = std::env::args().collect();
        if let Some(i) = args.iter().position(|a| a == "--web") {
            let url = args.get(i + 1).cloned().unwrap_or_else(|| format!("{}/#/home", nebulix_core::DEFAULT_SERVER));
            if let Some(d) = std::env::var_os("NEBULIX_DATA_DIR") { nebulix_core::store::set_data_dir(d.into()); }
            if let Err(e) = nebulix_app::web::run_window(url) { eprintln!("Nebulix web could not start: {e}"); std::process::exit(1); }
            return;
        }
        // "Exact website" remembered in the launcher: straight to the website window
        if let Some(url) = nebulix_app::direct_web() {
            if nebulix_app::web::run_window(url).is_ok() { return; }
        }
    }
    if let Err(e) = nebulix_app::run() {
        eprintln!("Nebulix could not start: {e}");
        std::process::exit(1);
    }
}
