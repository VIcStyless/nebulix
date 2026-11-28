//! The launcher: native port or the exact website (remembered in settings as "startMode"), and the catalog of every
//! section of the website (src/catalog.rs, generated from the website by tools/native-catalog.py).
use crate::app::{model, Ctx};
use crate::i18n::t;
use crate::{Api, AppGroup, AppTile, AppWindow};
use nebulix_core::store;
use serde_json::json;
use slint::{Color, ComponentHandle};

/// Website routes that have a native screen, and the page index of that screen (see app.slint).
pub fn native_page(route: &str) -> Option<i32> {
    let desktop = cfg!(any(target_os = "windows", target_os = "macos", target_os = "linux"));
    Some(match route {
        "home" => 0,
        "dm" => 1,
        "drive" => 3,
        "wallet" => 4,
        "vm" if desktop => 5,
        "settings" => 7,
        _ => return crate::ports::page_for(route),
    })
}

/// The website route matching a native page, to open "the same thing" on the web.
pub fn route_of_page(page: i32) -> &'static str {
    match page { 0 => "home", 1 => "dm", 2 => "dm", 3 => "drive", 4 => "wallet", 5 => "vm", 7 => "settings", 8 => "home", p => crate::ports::route_for(p) }
}

pub fn start_mode() -> String { store::setting("startMode").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| "ask".into()) }

pub fn init(ui: &AppWindow) {
    let api = ui.global::<Api>();
    let mode = start_mode();
    api.set_start_mode(mode.clone().into());
    api.set_launcher(mode == "ask" || (mode == "web" && !cfg!(any(target_os = "windows", target_os = "macos", target_os = "linux"))));
    #[cfg(target_os = "android")]
    api.set_web_bar_height(56.0);
    api.set_app_count(crate::catalog::APPS.len() as i32);
    api.set_native_count(crate::catalog::APPS.iter().filter(|a| native_page(a.0).is_some()).count() as i32);
    paint(ui, "");
}

/// The catalog grouped like the website's navigation, filtered by `q` (label, description or route).
pub fn paint(ui: &AppWindow, q: &str) {
    let q = q.trim().to_lowercase();
    let mut groups: Vec<(String, Vec<AppTile>)> = vec![];
    for (route, label, icon, group, c1, c2, desc) in crate::catalog::APPS {
        let (l, d) = (t(label), t(desc));
        if !q.is_empty() && !(l.to_lowercase().contains(&q) || d.to_lowercase().contains(&q) || route.contains(&q)) { continue; }
        let tile = AppTile { route: (*route).into(), label: l.into(), desc: d.into(), icon: (*icon).into(), c1: hex(c1), c2: hex(c2), native: native_page(route).is_some() };
        let g = t(group);
        match groups.iter_mut().find(|x| x.0 == g) { Some(x) => x.1.push(tile), None => groups.push((g, vec![tile])) }
    }
    // native sections first inside each group, like a launcher favours what runs best here
    let out: Vec<AppGroup> = groups.into_iter().map(|(name, mut tiles)| { tiles.sort_by_key(|x| !x.native); AppGroup { name: name.into(), tiles: model(tiles) } }).collect();
    ui.global::<Api>().set_app_groups(model(out));
}

fn hex(s: &str) -> Color {
    let v = u32::from_str_radix(s.trim_start_matches('#'), 16).unwrap_or(0x6366f1);
    Color::from_rgb_u8((v >> 16) as u8, (v >> 8) as u8, v as u8)
}

pub fn choose(ctx: &Ctx, ui: &AppWindow, mode: &str, remember: bool) {
    let api = ui.global::<Api>();
    if remember { store::set_setting("startMode", json!(mode)); api.set_start_mode(mode.into()); }
    if mode == "web" {
        // desktop: the website gets its own window and this one stays as the native app; phones show it inside
        crate::web::open(ctx, String::new());
    }
    api.set_launcher(false);
}

pub fn set_start_mode(ui: &AppWindow, mode: &str) {
    store::set_setting("startMode", json!(mode));
    ui.global::<Api>().set_start_mode(mode.into());
    crate::app::toast(ui, &t("Saved"));
}

/// A tile of the catalog: its native screen when there is one, else the website at that section.
pub fn open_app(ctx: &Ctx, ui: &AppWindow, route: &str) {
    match native_page(route) {
        Some(p) => { ui.global::<Api>().set_page(p); if crate::ports::page_for(route).is_some() { crate::ports::open(ctx, ui, route); } }
        None => crate::web::open(ctx, route.to_string()),
    }
}

/// Desktop with "web" remembered: open the website window straight away (no native window), signed in with the
/// saved session. `nebulix --native` always opens the native app.
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub fn direct_web() -> Option<String> {
    if start_mode() != "web" || std::env::args().any(|a| a == "--native") { return None; }
    let server = store::setting("server").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| nebulix_core::DEFAULT_SERVER.into());
    let client = nebulix_core::Client::new(&server);
    if let Some(cookie) = store::get_secret(&store::account_key(client.base(), "session")) { client.set_session(Some(cookie)); }
    Some(crate::web::url_for(&client, ""))
}
