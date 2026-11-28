//! "Web" mode of the launcher: the exact website, inside the app, in the system's own web view.
//!
//! - Windows / macOS / Linux: its own window (WebView2, WKWebView, WebKitGTK through `wry` + `tao`), started as a
//!   second process of the same binary (`nebulix --web <url>`), so the native window and its event loop are untouched.
//! - iOS: a WKWebView placed inside the app window, under a native bar that goes back to the native app.
//! - Android: the system WebView (android/java/WebPanel.java, compiled to classes.dex in the APK), driven through JNI.
//!
//! When the native app is signed in, the web view starts signed in too: the app asks the server for a one-time code
//! (`POST /api/auth/handoff`, 60 s, single use) and the web view opens `/api/auth/handoff?t=<code>&to=#/<route>`.
//! The web view keeps its own cookies afterwards (its profile lives in the data folder, `web/`).
use crate::app::{task, Ctx};
use crate::{Api, AppWindow};
use serde_json::{json, Value};
use slint::ComponentHandle;

/// The address the web view opens: signed in through a hand-off code when possible.
pub fn entry_url(ctx: &Ctx, route: &str) -> String { url_for(&ctx.client(), route) }

pub fn url_for(client: &nebulix_core::Client, route: &str) -> String {
    let base = client.base().trim_end_matches('/').to_string();
    let route = route.trim_start_matches(['#', '/']);
    let to = if route.is_empty() { "#/home".to_string() } else { format!("#/{route}") };
    if client.session().is_some() {
        if let Ok(v) = client.post::<Value, _>("/api/auth/handoff", &json!({})) {
            if let Some(code) = v.get("code").and_then(Value::as_str) {
                return format!("{base}/api/auth/handoff?t={code}&to={}", nebulix_core::api::enc(&to));
            }
        }
    }
    format!("{base}/{to}")
}

/// Open the website (at `route`, e.g. "games" or "" for home) the way this platform does it.
pub fn open(ctx: &Ctx, route: String) {
    task(ctx, true, move |c| Ok(entry_url(c, &route)), |ui, _c, url| show(ui, &url));
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
fn show(ui: &AppWindow, url: &str) {
    let exe = match std::env::current_exe() { Ok(e) => e, Err(e) => { ui.global::<Api>().set_error(e.to_string().into()); return; } };
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--web").arg(url).env("NEBULIX_DATA_DIR", nebulix_core::store::data_dir()).env("NEBULIX_DARK", if ui.global::<crate::Theme>().get_dark() { "1" } else { "0" });
    match cmd.spawn() {
        Ok(child) => { std::thread::spawn(move || { let mut child = child; let _ = child.wait(); }); crate::app::toast(ui, &crate::i18n::t("The website opened in its own window")); }
        Err(e) => ui.global::<Api>().set_error(e.to_string().into()),
    }
}

#[cfg(target_os = "ios")]
thread_local! {
    static VIEW: std::cell::RefCell<Option<wry::WebView>> = const { std::cell::RefCell::new(None) };
    /// follows the window size (rotation, split view) while the website is shown
    static FOLLOW: std::cell::RefCell<Option<slint::Timer>> = const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "ios")]
fn show(ui: &AppWindow, url: &str) {
    use raw_window_handle::HasWindowHandle;
    if VIEW.with(|x| x.borrow().is_some()) { VIEW.with(|x| if let Some(v) = x.borrow().as_ref() { let _ = v.load_url(url); }); ui.global::<Api>().set_web_open(true); return; }
    let wh = ui.window().window_handle();
    let handle = match wh.window_handle() { Ok(h) => h, Err(e) => { ui.global::<Api>().set_error(e.to_string().into()); return; } };
    let made = wry::WebViewBuilder::new().with_url(url).with_user_agent(user_agent()).with_back_forward_navigation_gestures(true).build(&handle);
    match made {
        Ok(v) => {
            VIEW.with(|x| *x.borrow_mut() = Some(v));
            ui.global::<Api>().set_web_open(true);
            layout(ui);
            let t = slint::Timer::default();
            let w = ui.as_weak();
            t.start(slint::TimerMode::Repeated, std::time::Duration::from_millis(400), move || { if let Some(ui) = w.upgrade() { layout(&ui); } });
            FOLLOW.with(|x| *x.borrow_mut() = Some(t));
        }
        Err(e) => ui.global::<Api>().set_error(e.to_string().into()),
    }
}

/// Keep the web view under the native bar (and resize it with the window).
#[cfg(target_os = "ios")]
pub fn layout(ui: &AppWindow) {
    let s = ui.window().scale_factor();
    let size = ui.window().size();
    let bar = (ui.global::<Api>().get_web_bar_height() * s) as u32;
    VIEW.with(|x| if let Some(v) = x.borrow().as_ref() {
        let _ = v.set_bounds(wry::Rect { position: wry::dpi::PhysicalPosition::new(0, bar as i32).into(), size: wry::dpi::PhysicalSize::new(size.width, size.height.saturating_sub(bar)).into() });
    });
}

/// Android: a full-screen dialog with its own native bar (WebPanel.java), so the Slint bar is not used.
#[cfg(target_os = "android")]
fn show(ui: &AppWindow, url: &str) {
    let dark = ui.global::<crate::Theme>().get_dark();
    if let Err(e) = android::call("show", Some((url, &crate::i18n::t("Native app"), dark))) { ui.global::<Api>().set_error(e.into()); }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn close(ui: &AppWindow) {
    #[cfg(target_os = "ios")]
    { FOLLOW.with(|x| *x.borrow_mut() = None); VIEW.with(|x| *x.borrow_mut() = None); }
    #[cfg(target_os = "android")]
    let _ = android::call("hide", None);
    ui.global::<Api>().set_web_open(false);
}
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn close(ui: &AppWindow) { ui.global::<Api>().set_web_open(false); }

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn back(_ui: &AppWindow) {
    #[cfg(target_os = "ios")]
    VIEW.with(|x| if let Some(v) = x.borrow().as_ref() { let _ = v.evaluate_script("history.back()"); });
    #[cfg(target_os = "android")]
    let _ = android::call("back", None);
}
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn back(_ui: &AppWindow) {}

pub fn user_agent() -> String { format!("{} NebulixApp/{} (web)", default_ua(), env!("CARGO_PKG_VERSION")) }
fn default_ua() -> &'static str {
    if cfg!(target_os = "android") { "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36" }
    else if cfg!(target_os = "ios") { "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" }
    else if cfg!(target_os = "windows") { "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0" }
    else if cfg!(target_os = "macos") { "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" }
    else { "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)" }
}

// ---------------------------------------------------------------------------------------------------------------
// Android: JNI calls into dev.nebulix.app.WebPanel (loaded through the activity's class loader, since native threads
// only see the system classes).
#[cfg(target_os = "android")]
pub mod android {
    use jni::objects::{JObject, JValue};
    use jni::JavaVM;
    use std::sync::OnceLock;

    static APP: OnceLock<(usize, usize)> = OnceLock::new();
    /// Called once from `android_main` with the JavaVM and the activity.
    pub fn init(app: &slint::android::AndroidApp) { let _ = APP.set((app.vm_as_ptr() as usize, app.activity_as_ptr() as usize)); }

    pub fn call(what: &str, args: Option<(&str, &str, bool)>) -> Result<(), String> {
        let (vm, act) = *APP.get().ok_or("no activity")?;
        let vm = unsafe { JavaVM::from_raw(vm as *mut _) }.map_err(|e| e.to_string())?;
        let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
        let activity = unsafe { JObject::from_raw(act as jni::sys::jobject) };
        let loader = env.call_method(&activity, "getClassLoader", "()Ljava/lang/ClassLoader;", &[]).and_then(|v| v.l()).map_err(|e| e.to_string())?;
        let name = env.new_string("dev.nebulix.app.WebPanel").map_err(|e| e.to_string())?;
        let cls: jni::objects::JClass = env.call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)]).and_then(|v| v.l()).map_err(|e| e.to_string())?.into();
        let r = match (what, args) {
            ("show", Some((url, label, dark))) => {
                let u = env.new_string(url).map_err(|e| e.to_string())?;
                let ua = env.new_string(super::user_agent()).map_err(|e| e.to_string())?;
                let l = env.new_string(label).map_err(|e| e.to_string())?;
                env.call_static_method(&cls, "show", "(Landroid/app/Activity;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Z)V", &[JValue::Object(&activity), JValue::Object(&u), JValue::Object(&ua), JValue::Object(&l), JValue::Bool(dark as u8)])
            }
            (m, _) => env.call_static_method(&cls, m, "(Landroid/app/Activity;)V", &[JValue::Object(&activity)]),
        };
        std::mem::forget(activity); // owned by android-activity, not by this frame
        r.map(|_| ()).map_err(|e| { let _ = env.exception_clear(); e.to_string() })
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Desktop: the web window process (`nebulix --web <url>`).
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub fn run_window(url: String) -> Result<(), String> {
    use tao::event::{ElementState, Event, KeyEvent, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::keyboard::{Key, ModifiersState};
    use tao::window::{Icon, WindowBuilder};
    use wry::{NewWindowResponse, WebContext, WebViewBuilder};

    #[derive(Debug)]
    enum Ev { Title(String) }
    let ev_loop = EventLoopBuilder::<Ev>::with_user_event().build();
    let proxy = ev_loop.create_proxy();
    let origin = origin_of(&url);
    let dark = std::env::var("NEBULIX_DARK").map(|v| v == "1").unwrap_or(true);
    let window = WindowBuilder::new()
        .with_title("Nebulix")
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(360.0, 480.0))
        .with_window_icon(icon().and_then(|(rgba, w, h)| Icon::from_rgba(rgba, w, h).ok()))
        .with_theme(Some(if dark { tao::window::Theme::Dark } else { tao::window::Theme::Light }))
        .build(&ev_loop).map_err(|e| e.to_string())?;
    let mut ctx = WebContext::new(Some(nebulix_core::store::data_dir().join("web")));
    let o2 = origin.clone();
    let p2 = proxy.clone();
    let builder = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_url(&url)
        .with_user_agent(user_agent())
        .with_background_color(if dark { (14, 15, 23, 255) } else { (244, 245, 251, 255) })
        .with_clipboard(true)
        .with_autoplay(true)
        .with_hotkeys_zoom(true)
        .with_back_forward_navigation_gestures(true)
        .with_document_title_changed_handler(move |t| { let _ = p2.send_event(Ev::Title(t)); })
        // links that open a new window: this site stays in the app, everything else goes to the system browser
        .with_new_window_req_handler(move |u, _| {
            if origin_of(&u) == o2 { NewWindowResponse::Allow } else { if u.starts_with("https://") || u.starts_with("http://") { let _ = open::that_detached(&u); } NewWindowResponse::Deny }
        })
        .with_download_started_handler(|u, path| {
            let name = path.file_name().map(|n| n.to_owned()).unwrap_or_else(|| u.rsplit('/').next().unwrap_or("download").into());
            *path = unique(crate::drive::dirs_download().join(name));
            true
        })
        .with_download_completed_handler(|_, path, ok| {
            if ok { if let Some(p) = path { let _ = notify_rust::Notification::new().appname("Nebulix").summary("Nebulix").body(&format!("{}", p.display())).show(); } }
        });
    #[cfg(target_os = "linux")]
    let webview = { use tao::platform::unix::WindowExtUnix; use wry::WebViewBuilderExtUnix; builder.build_gtk(window.default_vbox().ok_or("no GTK box")?) };
    #[cfg(not(target_os = "linux"))]
    let webview = builder.build(&window);
    let webview = webview.map_err(|e| e.to_string())?;
    let mut mods = ModifiersState::empty();
    let home = format!("{origin}/#/home");
    ev_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Ev::Title(t)) => window.set_title(if t.trim().is_empty() { "Nebulix" } else { t.trim() }),
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            Event::WindowEvent { event: WindowEvent::ModifiersChanged(m), .. } => mods = m,
            Event::WindowEvent { event: WindowEvent::KeyboardInput { event: KeyEvent { logical_key, state: ElementState::Pressed, .. }, .. }, .. } => {
                let ctrl = mods.control_key() || mods.super_key();
                match logical_key {
                    Key::F5 => { let _ = webview.reload(); }
                    Key::F11 => window.set_fullscreen(if window.fullscreen().is_some() { None } else { Some(tao::window::Fullscreen::Borderless(None)) }),
                    Key::Character(ref c) if ctrl && c.eq_ignore_ascii_case("r") => { let _ = webview.reload(); }
                    Key::ArrowLeft if mods.alt_key() => { let _ = webview.evaluate_script("history.back()"); }
                    Key::ArrowRight if mods.alt_key() => { let _ = webview.evaluate_script("history.forward()"); }
                    Key::Home if mods.alt_key() => { let _ = webview.load_url(&home); }
                    _ => {}
                }
            }
            _ => {}
        }
    });
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
fn unique(p: std::path::PathBuf) -> std::path::PathBuf {
    if !p.exists() { return p; }
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    (1..1000).map(|i| p.with_file_name(format!("{stem} ({i}){ext}"))).find(|q| !q.exists()).unwrap_or(p)
}

/// The app icon as RGBA for the web window.
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
fn icon() -> Option<(Vec<u8>, u32, u32)> {
    let dec = png::Decoder::new(std::io::Cursor::new(&include_bytes!("../icons/nebulix.png")[..]));
    let mut r = dec.read_info().ok()?;
    let mut buf = vec![0; r.output_buffer_size()];
    let info = r.next_frame(&mut buf).ok()?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight { return None; }
    buf.truncate(info.buffer_size());
    Some((buf, info.width, info.height))
}

/// "https://host:port" of a URL.
pub fn origin_of(u: &str) -> String {
    let Some((scheme, rest)) = u.split_once("://") else { return String::new() };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    format!("{}://{}", scheme.to_ascii_lowercase(), host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    #[test]
    fn origins() {
        assert_eq!(super::origin_of("https://Nebulix.fly.dev/#/home"), "https://nebulix.fly.dev");
        assert_eq!(super::origin_of("http://localhost:3999/api/auth/handoff?t=x"), "http://localhost:3999");
        assert_ne!(super::origin_of("https://nebulix.fly.dev.evil.com/"), "https://nebulix.fly.dev");
    }
}
