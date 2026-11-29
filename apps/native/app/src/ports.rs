//! Native ports of website sections (page 9 of app.slint, drawn by ui/sections.slint).
//!
//! Each section is a pair of plain functions over the same API the website uses:
//!   build(client, state) -> blocks       what to show (runs on a worker thread)
//!   act(client, state, block, action)     what a button does; the page is then built again
//! `state` keeps per-section choices (tab, open item) and the text typed in forms ("block.field").
//! Blocks are plain Rust values here and become Slint models on the UI thread.
use crate::app::{model, task, toast, Ctx};
use crate::i18n::{lang, t, tv};
use crate::util::{n, s, thousands, when};
use crate::{AppWindow, SAction, SBlock, SCell, SField, Sec};
use nebulix_core::Client;
use serde_json::{json, Value};
use slint::{Color, ComponentHandle};
use std::collections::HashMap;
use std::sync::Mutex;

/// Website routes with a native port here.
pub const PORTED: &[&str] = &[
    "season", "progress", "word", "notes", "calendar", "events", "forum", "echo", "leagues", "ranked", "live", "work",
    "perks", "life", "tournaments", "clans", "squads", "links", "shop", "recruit",
    "invest", "discover", "boss", "market", "vault", "library", "downloads", "matches", "cups", "profile", "nova",
];
const PAGE: i32 = 9;

static ROUTE: Mutex<String> = Mutex::new(String::new());
static STATE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub fn page_for(route: &str) -> Option<i32> { PORTED.contains(&route).then_some(PAGE) }
pub fn route_for(page: i32) -> &'static str {
    if page != PAGE { return "home"; }
    let r = ROUTE.lock().unwrap().clone();
    PORTED.iter().find(|x| **x == r).copied().unwrap_or("home")
}

fn st_get(k: &str) -> String { STATE.lock().unwrap().as_ref().and_then(|m| m.get(k).cloned()).unwrap_or_default() }
fn st_set(k: &str, v: &str) { STATE.lock().unwrap().get_or_insert_with(HashMap::new).insert(k.to_string(), v.to_string()); }
fn st_clear_prefix(p: &str) { if let Some(m) = STATE.lock().unwrap().as_mut() { m.retain(|k, _| !k.starts_with(p)); } }

/// A ported section was opened from the catalog: header from the catalog, then its data.
pub fn opened(ctx: &Ctx, ui: &AppWindow, page: i32) {
    if page != PAGE { return; }
    let route = ROUTE.lock().unwrap().clone();
    let sec = ui.global::<Sec>();
    if let Some(a) = crate::catalog::APPS.iter().find(|a| a.0 == route) {
        sec.set_title(t(a.1).into());
        sec.set_desc(t(a.6).into());
        sec.set_icon(a.2.into());
        sec.set_c1(hex(a.4));
        sec.set_c2(hex(a.5));
    }
    sec.set_route(route.into());
    sec.set_blocks(model(vec![]));
    load(ctx);
}
pub fn open(ctx: &Ctx, ui: &AppWindow, route: &str) {
    *ROUTE.lock().unwrap() = route.to_string();
    opened(ctx, ui, PAGE);
}

pub fn load(ctx: &Ctx) {
    let route = ROUTE.lock().unwrap().clone();
    if let Some(ui) = ctx.ui.upgrade() { ui.global::<Sec>().set_loading(true); }
    task(ctx, false, move |c| { let cl = c.client(); build(&route, &cl).map(|b| (route, b)) }, |ui, _c, (route, blocks)| {
        let sec = ui.global::<Sec>();
        sec.set_loading(false);
        if sec.get_route().as_str() != route { return; }
        sec.set_blocks(model(blocks.into_iter().map(B::into_slint).collect()));
    });
    // a failed load leaves the spinner on; clear it with the error
    let w = ctx.ui.clone();
    slint::Timer::single_shot(std::time::Duration::from_secs(20), move || { if let Some(ui) = w.upgrade() { ui.global::<Sec>().set_loading(false); } });
}

pub fn field(block: &str, f: &str, v: &str) { st_set(&format!("{block}.{f}"), v); }

pub fn action(ctx: &Ctx, block: String, act: String) {
    let route = ROUTE.lock().unwrap().clone();
    if let Some(r) = web_route_for_action(&route, &act) { crate::web::open(ctx, r); return; }
    if act == "visit" {
        #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
        crate::desktop::open_url(&block);
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        crate::web::open(ctx, route);
        return;
    }
    task(ctx, true, move |c| { let cl = c.client(); act_on(&route, &cl, &block, &act) }, |ui, c, msg| {
        if let Some(m) = msg { if !m.is_empty() { toast(ui, &m); } }
        crate::app::refresh(c);
        load(c);
        let _ = ui;
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks

#[derive(Default, Clone)]
pub struct B {
    kind: &'static str, id: String, title: String, sub: String, meta: String, body: String, icon: String,
    c1: String, c2: String, tag: String, tone: String, progress: f32, cols: i32,
    actions: Vec<(String, String, &'static str)>, fields: Vec<(String, String, String, &'static str)>,
    cells: Vec<(String, String, String, bool, String)>,
}
impl B {
    fn new(kind: &'static str, id: impl Into<String>) -> B { B { kind, id: id.into(), progress: -1.0, c1: "#7c5cff".into(), c2: "#22d3ee".into(), ..Default::default() } }
    fn heading(t: impl Into<String>) -> B { B::new("heading", "").title(t) }
    fn empty(t: impl Into<String>) -> B { B::new("empty", "").title(t) }
    fn text(title: impl Into<String>, body: impl Into<String>) -> B { let mut b = B::new("text", ""); b.title = title.into(); b.body = body.into(); b }
    fn item(id: impl Into<String>, title: impl Into<String>) -> B { B::new("item", id).title(title) }
    fn title(mut self, v: impl Into<String>) -> B { self.title = v.into(); self }
    fn sub(mut self, v: impl Into<String>) -> B { self.sub = v.into(); self }
    fn meta(mut self, v: impl Into<String>) -> B { self.meta = v.into(); self }
    fn body(mut self, v: impl Into<String>) -> B { self.body = v.into(); self }
    fn icon(mut self, i: &str, c1: &str, c2: &str) -> B { self.icon = i.into(); self.c1 = c1.into(); self.c2 = c2.into(); self }
    fn tag(mut self, v: impl Into<String>, tone: &str) -> B { self.tag = v.into(); self.tone = tone.into(); self }
    fn progress(mut self, p: f64) -> B { self.progress = p.clamp(0.0, 1.0) as f32; self }
    fn act(mut self, id: &str, label: impl Into<String>, kind: &'static str) -> B { self.actions.push((id.into(), label.into(), kind)); self }
    fn field(mut self, id: &str, label: impl Into<String>, kind: &'static str) -> B {
        let v = st_get(&format!("{}.{id}", self.id));
        self.fields.push((id.into(), label.into(), v, kind)); self
    }
    fn cell(mut self, id: impl Into<String>, label: impl Into<String>, value: impl Into<String>, active: bool, tone: &str) -> B { self.cells.push((id.into(), label.into(), value.into(), active, tone.into())); self }
    fn into_slint(self) -> SBlock {
        SBlock {
            kind: self.kind.into(), id: self.id.into(), title: self.title.into(), sub: self.sub.into(), meta: self.meta.into(), body: self.body.into(),
            icon: self.icon.into(), c1: hex(&self.c1), c2: hex(&self.c2), tag: self.tag.into(), tone: hex(if self.tone.is_empty() { "#9aa0bf" } else { &self.tone }),
            progress: self.progress, cols: self.cols,
            actions: model(self.actions.into_iter().map(|(id, label, kind)| SAction { id: id.into(), label: label.into(), kind: kind.into() }).collect()),
            fields: model(self.fields.into_iter().map(|(id, label, value, kind)| SField { id: id.into(), label: label.into(), value: value.into(), kind: kind.into() }).collect()),
            cells: model(self.cells.into_iter().map(|(id, label, value, active, tone)| SCell { id: id.into(), label: label.into(), value: value.into(), active, tone: hex(if tone.is_empty() { "#7c5cff" } else { &tone }) }).collect()),
        }
    }
}
fn tabs(id: &str, cur: &str, items: &[(&str, String)]) -> B {
    let mut b = B::new("tabs", id);
    for (k, label) in items { b = b.cell(*k, label.clone(), "", *k == cur, ""); }
    b
}
fn stats(items: &[(String, String)]) -> B {
    let mut b = B::new("stats", "");
    for (l, v) in items { b = b.cell("", l.clone(), v.clone(), false, ""); }
    b
}

fn hex(s: &str) -> Color {
    let v = u32::from_str_radix(s.trim().trim_start_matches('#'), 16).unwrap_or(0x7c5cff);
    Color::from_rgb_u8((v >> 16) as u8, (v >> 8) as u8, v as u8)
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers over the website's JSON

type R<T> = Result<T, String>;
fn get(c: &Client, p: &str) -> R<Value> { c.get::<Value>(p).map_err(|e| crate::util::err_text(&e)) }
fn post(c: &Client, p: &str, b: Value) -> R<Value> { c.post::<Value, _>(p, &b).map_err(|e| crate::util::err_text(&e)) }
fn del(c: &Client, p: &str) -> R<Value> { c.delete::<Value>(p).map_err(|e| crate::util::err_text(&e)) }
fn patch(c: &Client, p: &str, b: Value) -> R<Value> { c.patch::<Value, _>(p, &b).map_err(|e| crate::util::err_text(&e)) }
fn arr(v: &Value, k: &str) -> Vec<Value> { v.get(k).and_then(Value::as_array).cloned().unwrap_or_default() }
fn b(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn f(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
/// The website's bilingual names: ["English", "Español"] or a plain string.
fn nm(v: &Value) -> String {
    match v {
        Value::Array(a) => { let i = if lang() == "es" && a.len() > 1 { 1 } else { 0 }; a.get(i).and_then(Value::as_str).unwrap_or("").to_string() }
        Value::String(x) => t(x),
        _ => String::new(),
    }
}
fn nmk(v: &Value, k: &str) -> String { v.get(k).map(nm).unwrap_or_default() }
fn coins(x: i64) -> String { tv("{n} coins", &[("n", &thousands(x))]) }
fn user(v: &Value) -> String { let u = v.get("owner").or_else(|| v.get("by")).or_else(|| v.get("user")).unwrap_or(&Value::Null); let d = s(u, "displayName"); if d.is_empty() { format!("@{}", s(u, "username")) } else { format!("{d} · @{}", s(u, "username")) } }
fn fv(block: &str, k: &str) -> String { st_get(&format!("{block}.{k}")).trim().to_string() }
fn left(ms: i64) -> String {
    let d = (ms - crate::util::now_ms()).max(0) / 1000;
    if d >= 86400 { tv("{n} d", &[("n", &(d / 86400).to_string())]) } else if d >= 3600 { format!("{} h {} min", d / 3600, (d % 3600) / 60) } else { format!("{} min", (d / 60).max(1)) }
}
fn date(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local.timestamp_millis_opt(ms).single().map(|d| d.format("%d/%m/%Y %H:%M").to_string()).unwrap_or_default()
}
const RARITY: &[(&str, &str)] = &[("common", "#94a3b8"), ("uncommon", "#22c55e"), ("rare", "#3b82f6"), ("epic", "#a855f7"), ("legendary", "#f59e0b"), ("mythic", "#ef4444")];
fn rarity(r: &str) -> &'static str { RARITY.iter().find(|x| x.0 == r).map(|x| x.1).unwrap_or("#94a3b8") }

// ---------------------------------------------------------------------------------------------------------------
// Sections

fn build(route: &str, c: &Client) -> R<Vec<B>> {
    match route {
        "season" => season(c),
        "progress" => progress(c),
        "word" => word(c),
        "notes" => notes(c),
        "calendar" => calendar(c),
        "events" => events(c),
        "forum" => forum(c),
        "echo" => echo(c),
        "leagues" => leagues(c),
        "ranked" => ranked(c),
        "live" => live(c),
        "work" => work(c),
        "perks" => perks(c),
        "life" => life(c),
        "tournaments" => tournaments(c),
        "clans" => clans(c),
        "squads" => squads(c),
        "links" => links(c),
        "shop" => shop(c),
        "recruit" => recruit(c),
        "invest" => invest(c),
        "discover" => discover(c),
        "boss" => boss(c),
        "market" => market(c),
        "vault" => vault(c),
        "library" => library(c),
        "downloads" => downloads(c),
        "matches" => matches(c),
        "cups" => cups(c),
        "profile" => profile(c),
        "nova" => nova(c),
        _ => Ok(vec![B::empty(t("This section is not ported yet"))]),
    }
}

fn act_on(route: &str, c: &Client, block: &str, act: &str) -> R<Option<String>> {
    // tabs and "open"/"close" only change what is shown
    if let Some(k) = block.strip_prefix("tab:") { st_set(&format!("{route}:{k}"), act); return Ok(None); }
    if act == "open" { st_set(&format!("{route}:open"), block); return Ok(None); }
    if act == "close" { st_set(&format!("{route}:open"), ""); return Ok(None); }
    let ok = |m: &str| Ok(Some(t(m)));
    match (route, act) {
        ("season", "claim") => { post(c, "/api/season/claim", json!({ "tier": block.parse::<i64>().unwrap_or(0) }))?; ok("Claimed!") }
        ("season" | "progress", "quest") => { post(c, &format!("/api/progress/quests/{block}/claim"), json!({}))?; ok("Claimed!") }
        ("word", "guess") => {
            let w = fv("guess", "w").to_lowercase();
            if w.chars().count() != 5 { return Err(t("Not enough letters")); }
            post(c, "/api/word/guess", json!({ "w": w }))?; st_set("guess.w", ""); Ok(None)
        }
        ("notes", "new") => { let r = post(c, "/api/notes", json!({ "title": fv("new", "title"), "body": fv("new", "body") }))?; st_clear_prefix("new."); st_set("notes:open", &s(&r["note"], "id")); ok("Saved") }
        ("notes", "save") => { patch(c, &format!("/api/notes/{block}"), json!({ "title": fv(block, "title"), "body": fv(block, "body") }))?; ok("Saved") }
        ("notes", "pin") | ("notes", "unpin") => { patch(c, &format!("/api/notes/{block}"), json!({ "pinned": act == "pin" }))?; Ok(None) }
        ("notes", "delete") => { del(c, &format!("/api/notes/{block}"))?; st_set("notes:open", ""); ok("Deleted") }
        ("calendar", "task") => {
            let title = fv("qt", "title"); if title.is_empty() { return Err(t("Give the task a title")); }
            post(c, "/api/calendar/tasks", json!({ "title": title, "prio": 0 }))?; st_set("qt.title", ""); Ok(None)
        }
        ("calendar", "done") | ("calendar", "undo") => {
            let d = get(c, "/api/calendar")?;
            let mut k = arr(&d, "tasks").into_iter().find(|x| s(x, "id") == block).ok_or_else(|| t("Not found"))?;
            k["done"] = json!(act == "done");
            post(c, "/api/calendar/tasks", k)?; Ok(None)
        }
        ("calendar", "deltask") => { del(c, &format!("/api/calendar/tasks/{block}"))?; ok("Deleted") }
        ("calendar", "delevent") => { del(c, &format!("/api/calendar/events/{block}"))?; ok("Deleted") }
        ("calendar", "event") => {
            let title = fv("ne", "title"); if title.is_empty() { return Err(t("Give the event a title")); }
            let start = parse_when(&fv("ne", "when")).ok_or_else(|| t("Use the date format DD/MM/YYYY HH:MM"))?;
            post(c, "/api/calendar/events", json!({ "title": title, "start": start, "end": start + 3600000, "allDay": false, "place": fv("ne", "place") }))?; st_clear_prefix("ne."); ok("Saved")
        }
        ("events", "go") | ("events", "leave") => { post(c, &format!("/api/events/{block}/rsvp"), json!({ "going": act == "go" }))?; Ok(None) }
        ("events", "delete") => { del(c, &format!("/api/events/{block}"))?; ok("Deleted") }
        ("events", "create") => {
            let at = parse_when(&fv("ev", "when")).ok_or_else(|| t("Use the date format DD/MM/YYYY HH:MM"))?;
            post(c, "/api/events", json!({ "title": fv("ev", "title"), "game": fv("ev", "game"), "at": at, "dur": 60, "cap": fv("ev", "cap").parse::<i64>().unwrap_or(10), "link": "", "desc": fv("ev", "desc") }))?;
            st_clear_prefix("ev."); ok("Event created")
        }
        ("forum", "up") | ("forum", "down") => { post(c, &format!("/api/forum/p/{block}/vote"), json!({ "v": if act == "up" { 1 } else { -1 } }))?; Ok(None) }
        ("forum", "comment") => { let tx = fv("fc", "text"); if tx.is_empty() { return Ok(None); } post(c, &format!("/api/forum/p/{}/comment", st_get("forum:post")), json!({ "text": tx }))?; st_set("fc.text", ""); Ok(None) }
        ("forum", "post") => {
            let sub = { let x = st_get("forum:sub"); if x.is_empty() || x == "all" { "general".to_string() } else { x } };
            let r = post(c, "/api/forum", json!({ "sub": sub, "title": fv("fp", "title"), "body": fv("fp", "body"), "link": "" }))?;
            st_clear_prefix("fp."); st_set("forum:open", &s(&r["post"], "id")); ok("Posted")
        }
        ("forum", "delete") => { del(c, &format!("/api/forum/p/{block}"))?; st_set("forum:open", ""); ok("Deleted") }
        ("echo", "post") => { let tx = fv("ep", "text"); if tx.is_empty() { return Ok(None); } post(c, "/api/echo", json!({ "text": tx }))?; st_set("ep.text", ""); ok("Posted") }
        ("echo", "like") => { post(c, &format!("/api/echo/{block}/like"), json!({}))?; Ok(None) }
        ("echo", "repost") => { post(c, &format!("/api/echo/{block}/repost"), json!({}))?; Ok(None) }
        ("echo", "delete") => { del(c, &format!("/api/echo/{block}"))?; ok("Deleted") }
        ("work", "shift") => { let r = post(c, "/api/work/shift", json!({}))?; Ok(Some(tv("+{n} coins", &[("n", &thousands(n(&r, "pay").max(n(&r, "earned"))))]))) }
        ("work", "apply") => { post(c, "/api/work/apply", json!({ "job": block }))?; ok("Hired!") }
        ("perks", "boost") => { post(c, "/api/perks/boost", json!({ "id": block }))?; ok("Activated") }
        ("perks", "upgrade") => { post(c, "/api/perks/upgrade", json!({ "id": block }))?; ok("Upgraded") }
        ("life", "act") => { post(c, "/api/life/act", json!({ "id": block }))?; ok("Done") }
        ("life", "study") => { post(c, "/api/life/study", json!({ "id": block }))?; ok("Classes started") }
        ("life", "collect") => { post(c, "/api/life/rent/collect", json!({}))?; ok("Collected") }
        ("tournaments", "join") => { post(c, &format!("/api/tournaments/{block}/join"), json!({}))?; ok("Joined") }
        ("clans", "join") => { post(c, &format!("/api/clans/{block}/join"), json!({}))?; ok("Joined") }
        ("clans", "leave") => { post(c, "/api/clan/leave", json!({}))?; ok("You left the clan") }
        ("clans", "create") => {
            post(c, "/api/clans", json!({ "name": fv("nc", "name"), "tag": fv("nc", "tag").to_uppercase(), "desc": fv("nc", "desc"), "color": "#8b5cf6", "open": true }))?;
            st_clear_prefix("nc."); ok("Clan created")
        }
        ("squads", "join") => { post(c, &format!("/api/squads/{block}/join"), json!({}))?; ok("Joined") }
        ("squads", "leave") => { post(c, &format!("/api/squads/{block}/leave"), json!({}))?; Ok(None) }
        ("squads", "delete") => { del(c, &format!("/api/squads/{block}"))?; ok("Deleted") }
        ("squads", "create") => {
            post(c, "/api/squads", json!({ "game": or(fv("sq", "game"), "other"), "title": fv("sq", "title"), "desc": fv("sq", "desc"), "size": fv("sq", "size").parse::<i64>().unwrap_or(4), "platform": "any", "region": "any", "mic": false }))?;
            st_clear_prefix("sq."); ok("Squad created")
        }
        ("links", "create") => { post(c, "/api/links", json!({ "path": fv("nl", "dest"), "code": fv("nl", "code") }))?; st_clear_prefix("nl."); ok("Link created") }
        ("links", "delete") => { del(c, &format!("/api/links/{block}"))?; ok("Deleted") }
        ("links", "check") => { post(c, "/api/links/check", json!({}))?; ok("Checked") }
        ("shop", "buy") => { post(c, "/api/shop/buy", json!({ "id": block }))?; ok("Bought!") }
        ("shop", "equip") => { let (slot, id) = block.split_once('|').unwrap_or(("", block)); post(c, "/api/locker/equip", json!({ "slot": slot, "id": id }))?; ok("Equipped") }
        ("shop", "unequip") => { post(c, "/api/locker/equip", json!({ "slot": block, "id": Value::Null }))?; Ok(None) }
        ("recruit", "interest") => { post(c, &format!("/api/recruit/{block}/interest"), json!({}))?; ok("Sent") }
        ("recruit", "delete") => { del(c, &format!("/api/recruit/{block}"))?; ok("Deleted") }
        ("invest", "buy") | ("invest", "sell") => {
            let q: f64 = fv(block, "qty").replace(',', ".").parse().unwrap_or(0.0);
            if q <= 0.0 { return Err(t("Enter how many shares")); }
            post(c, "/api/invest/trade", json!({ "sym": block, "side": act, "qty": (q * 10000.0).round() / 10000.0 }))?;
            Ok(Some(tv(if act == "buy" { "Bought {q} {s}" } else { "Sold {q} {s}" }, &[("q", &q.to_string()), ("s", block)])))
        }
        ("invest", "pick") => { st_set("invest:sel", block); Ok(None) }
        ("boss", "power") => { let r = post(c, "/api/boss/power", json!({ "id": block }))?; Ok(Some(tv("-{n} HP", &[("n", &thousands(n(&r, "dmg").max(n(&r, "hit"))))]))) }
        ("boss", "summon") => { post(c, "/api/boss/summon", json!({}))?; ok("Summoned!") }
        ("market", "buy") => { post(c, "/api/market/buy", json!({ "id": block }))?; ok("Bought!") }
        ("market", "equip") => { let (slot, id) = block.split_once('|').unwrap_or(("", block)); post(c, "/api/market/equip", json!({ "slot": slot, "id": id }))?; ok("Equipped") }
        ("vault", "buy") => { post(c, &format!("/api/vault/{block}/buy"), json!({}))?; ok("Added to your library") }
        ("vault", "wish") => { post(c, &format!("/api/vault/{block}/wish"), json!({}))?; Ok(None) }
        ("library", "add") => { let name = fv("lg", "name"); if name.is_empty() { return Ok(None); } post(c, "/api/library", json!({ "name": name }))?; st_set("lg.name", ""); Ok(None) }
        ("library", "delete") => { del(c, &format!("/api/library/{block}"))?; ok("Deleted") }
        ("library", st) if ["backlog", "playing", "done", "dropped"].contains(&st) => { patch(c, &format!("/api/library/{block}"), json!({ "status": st }))?; Ok(None) }
        ("downloads", "add") => { let u = fv("dl", "url"); if !u.starts_with("http") { return Err(t("Paste an http(s) address")); } post(c, "/api/downloads", json!({ "url": u }))?; st_set("dl.url", ""); ok("Download started") }
        ("downloads", "delete") => { del(c, &format!("/api/downloads/{block}"))?; ok("Deleted") }
        ("matches", "add") => {
            let num = |k: &str| fv("mt", k).parse::<i64>().unwrap_or(0);
            post(c, "/api/matches", json!({ "game": or(fv("mt", "game"), "other"), "gameName": "", "mode": "casual", "result": or(fv("mt", "result").to_lowercase(), "win"), "kills": num("kills"), "deaths": num("deaths"), "assists": num("assists"), "score": 0, "place": 0, "minutes": 0, "map": "", "hero": "", "rank": "", "drill": "", "notes": fv("mt", "notes"), "at": crate::util::now_ms() }))?;
            st_clear_prefix("mt."); ok("Saved")
        }
        ("matches", "delete") => { del(c, &format!("/api/matches/{block}"))?; ok("Deleted") }
        ("cups", "join") => { post(c, &format!("/api/cups/{block}/join"), json!({}))?; ok("Joined") }
        ("nova", "send") => nova_send(c),
        ("nova", "new") => { st_set("nova:chat", ""); Ok(None) }
        ("nova", "openchat") => { st_set("nova:chat", block); Ok(None) }
        ("nova", "delete") => { del(c, &format!("/api/ai/chats/{block}"))?; if st_get("nova:chat") == block { st_set("nova:chat", ""); } ok("Deleted") }
        _ => Err(t("Not available")),
    }
}

/// Nova AI: the same chat the website uses. The answer comes as an event stream (`data: {"d": "…"}` lines); the
/// conversation is then saved to the account (`PUT /api/ai/chats/:id`), so it shows on the web too.
fn nova_send(c: &Client) -> R<Option<String>> {
    let text = fv("nv", "text");
    if text.is_empty() { return Ok(None); }
    let mut id = st_get("nova:chat");
    let mut msgs: Vec<Value> = if id.is_empty() { vec![] } else { arr(&get(c, &format!("/api/ai/chats/{id}"))?["chat"], "msgs") };
    let now = crate::util::now_ms();
    msgs.push(json!({ "role": "user", "content": text, "t": now }));
    let send: Vec<Value> = msgs.iter().map(|m| json!({ "role": s(m, "role"), "content": s(m, "content") })).collect();
    let raw = c.post_text("/api/ai/chat", &json!({ "messages": send, "mode": "chat", "model": "auto" })).map_err(|e| crate::util::err_text(&e))?;
    let (mut answer, mut model, mut err) = (String::new(), String::new(), String::new());
    for line in raw.lines() {
        let Some(j) = line.strip_prefix("data: ") else { continue };
        let Ok(ev) = serde_json::from_str::<Value>(j) else { continue };
        if let Some(d) = ev.get("d").and_then(Value::as_str) { answer.push_str(d); }
        if ev.get("done").is_some() { model = s(&ev, "model"); }
        if let Some(e) = ev.get("error").and_then(Value::as_str) { err = e.to_string(); }
    }
    if answer.is_empty() && !err.is_empty() { return Err(err); }
    msgs.push(json!({ "role": "assistant", "content": answer, "t": crate::util::now_ms(), "model": model }));
    if id.is_empty() { id = format!("n{:x}", now).chars().take(16).collect(); }
    let title: String = s(&msgs[0], "content").chars().take(60).collect();
    let _ = c.put::<Value, _>(&format!("/api/ai/chats/{id}"), &json!({ "title": title, "msgs": msgs, "mode": "chat", "model": "auto" }));
    st_set("nova:chat", &id);
    st_set("nv.text", "");
    Ok(None)
}
fn or(v: String, d: &str) -> String { if v.is_empty() { d.into() } else { v } }

/// "28/11/2026 21:30" (or "2026-11-28 21:30") in local time → epoch ms.
fn parse_when(x: &str) -> Option<i64> {
    use chrono::{Local, NaiveDateTime, TimeZone};
    let x = x.trim();
    ["%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M", "%d/%m/%Y", "%Y-%m-%d"].iter().find_map(|fmt| {
        NaiveDateTime::parse_from_str(x, fmt).ok().or_else(|| chrono::NaiveDate::parse_from_str(x, fmt).ok().and_then(|d| d.and_hms_opt(12, 0, 0)))
    }).and_then(|d| Local.from_local_datetime(&d).single()).map(|d| d.timestamp_millis())
}

fn season(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/season")?;
    let mut out = vec![
        B::heading(nmk(&d, "name")).sub(tv("Ends in {t}", &[("t", &left(n(&d, "endsAt")))])),
        stats(&[(t("Tier"), format!("{} / {}", n(&d, "tier"), n(&d, "tiers"))), (t("Season points"), thousands(n(&d, "sp"))), (t("To next tier"), format!("{} / {}", n(&d, "into"), n(&d, "tierSp")))]),
        B::item("", tv("Tier {n}", &[("n", &(n(&d, "tier") + 1).to_string())])).icon("star", "#f59e0b", "#ef4444").progress(f(&d, "into") / f(&d, "tierSp").max(1.0)).meta(t("Play, chat and complete quests to earn season points.")),
    ];
    let p = get(c, "/api/progress")?;
    out.push(B::heading(t("Daily quests")).sub(tv("New quests in {t}", &[("t", &left(n(&p, "resetAt")))])));
    out.extend(quests(&p));
    out.push(B::heading(t("Rewards")));
    for r in arr(&d, "rewards") {
        let tier = n(&r, "tier");
        let mut what = coins(n(&r, "coins"));
        if n(&r, "gems") > 0 { what += &format!(" · {} {}", n(&r, "gems"), t("gems")); }
        let mut it = B::item(tier.to_string(), tv("Tier {n}", &[("n", &tier.to_string())])).sub(what).icon(if n(&r, "gems") > 0 { "gem" } else { "coins" }, "#f59e0b", "#ef4444");
        it = if b(&r, "claimed") { it.tag(t("Claimed"), "#22c55e") } else if b(&r, "ready") { it.act("claim", t("Claim"), "primary") } else { it.tag(t("Locked"), "#9aa0bf") };
        out.push(it);
    }
    Ok(out)
}
fn quests(p: &Value) -> Vec<B> {
    arr(p, "quests").into_iter().map(|q| {
        let goal = n(&q, "goal").max(1);
        let name = t(&s(&q, "name")).replace("{n}", &goal.to_string());
        let mut it = B::item(s(&q, "id"), name).icon("target", "#7c5cff", "#22d3ee").progress(n(&q, "n") as f64 / goal as f64)
            .sub(format!("{} / {} · {} · {} XP", n(&q, "n").min(goal), goal, coins(n(&q, "coins")), n(&q, "xp")));
        it = if b(&q, "claimed") { it.tag(t("Claimed"), "#22c55e") } else if n(&q, "n") >= goal { it.act("quest", t("Claim"), "primary") } else { it };
        it
    }).collect()
}

fn progress(c: &Client) -> R<Vec<B>> {
    let p = get(c, "/api/progress")?;
    let l = &p["level"];
    let mut out = vec![
        stats(&[(t("Level"), n(l, "level").to_string()), (t("XP"), thousands(n(l, "xp"))), (t("To next level"), format!("{} / {}", n(l, "into"), n(l, "need")))]),
        B::item("", tv("Level {n}", &[("n", &(n(l, "level") + 1).to_string())])).icon("trophy", "#f59e0b", "#7c5cff").progress(f(l, "into") / f(l, "need").max(1.0)),
        B::heading(t("Daily quests")).sub(tv("New quests in {t}", &[("t", &left(n(&p, "resetAt")))])),
    ];
    out.extend(quests(&p));
    let ach = arr(&p, "achievements");
    out.push(B::heading(t("Achievements")).sub(tv("{n} unlocked", &[("n", &ach.len().to_string())])));
    if ach.is_empty() { out.push(B::empty(t("Play games and use Nebulix to unlock achievements."))); }
    for a in ach.iter().take(60) {
        let name = if a.is_string() { a.as_str().unwrap_or("").to_string() } else { or(nmk(a, "n"), &s(a, "name")) };
        out.push(B::item("", name).icon("medal", "#f59e0b", "#ef4444").sub(nmk(a, "d")));
    }
    Ok(out)
}

fn word(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/word")?;
    let guesses = arr(&d, "guesses");
    let typing = fv("guess", "w").to_uppercase();
    let mut board = B::new("tiles", "board");
    board.cols = 5;
    for row in 0..6 {
        let g = guesses.get(row);
        for col in 0..5 {
            match g {
                Some(g) => {
                    let ch = s(g, "w").chars().nth(col).map(|x| x.to_uppercase().to_string()).unwrap_or_default();
                    let r = g.get("r").and_then(|r| r.get(col)).and_then(Value::as_i64).unwrap_or(0);
                    board = board.cell("", "", ch, true, match r { 2 => "#22c55e", 1 => "#eab308", _ => "#475569" });
                }
                None => {
                    let ch = if row == guesses.len() && !b(&d, "done") { typing.chars().nth(col).map(|x| x.to_string()).unwrap_or_default() } else { String::new() };
                    board = board.cell("", "", ch, false, "");
                }
            }
        }
    }
    let st = &d["stats"];
    let mut out = vec![
        B::heading(tv("Word of the day #{n}", &[("n", &n(&d, "day").to_string())])).sub(t("Guess the 5-letter word in 6 tries. Green: right place. Yellow: in the word.")),
        board,
    ];
    if b(&d, "done") {
        out.push(if b(&d, "won") { B::item("", tv("You got it in {n}!", &[("n", &guesses.len().to_string())])).icon("trophy", "#22c55e", "#16a34a").sub(coins(n(&d, "coins"))) }
                 else { B::item("", tv("The word was {w}", &[("w", &s(&d, "answer").to_uppercase())])).icon("x", "#ef4444", "#b91c1c") });
        out.push(B::text("", tv("New word in {t}", &[("t", &left(n(&d, "next")))])));
    } else {
        let prize = d.get("prize").and_then(|p| p.get(guesses.len())).and_then(Value::as_i64).unwrap_or(0);
        out.push(B::new("form", "guess").field("w", t("Your guess"), "text").act("guess", t("Guess"), "primary").sub(tv("Guess now for {n}", &[("n", &coins(prize))])));
    }
    out.push(stats(&[(t("Played"), n(st, "played").to_string()), (t("Won"), n(st, "won").to_string()), (t("Streak"), n(st, "streak").to_string()), (t("Best"), n(st, "best").to_string())]));
    Ok(out)
}

fn notes(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/notes")?;
    let mut list = arr(&d, "notes");
    list.sort_by_key(|x| (!b(x, "pinned"), -n(x, "updated")));
    let open = st_get("notes:open");
    let mut out = vec![];
    if let Some(cur) = list.iter().find(|x| s(x, "id") == open) {
        let id = s(cur, "id");
        if st_get(&format!("{id}.title")).is_empty() && st_get(&format!("{id}.body")).is_empty() { st_set(&format!("{id}.title"), &s(cur, "title")); st_set(&format!("{id}.body"), &s(cur, "body")); }
        out.push(B::new("form", id.clone()).title(t("Edit note")).sub(tv("Edited {t}", &[("t", &when(n(cur, "updated")))]))
            .field("title", t("Title"), "text").field("body", t("Note"), "multiline")
            .act("close", t("Close"), "").act(if b(cur, "pinned") { "unpin" } else { "pin" }, if b(cur, "pinned") { t("Unpin") } else { t("Pin") }, "").act("delete", t("Delete"), "danger").act("save", t("Save"), "primary"));
    } else {
        out.push(B::new("form", "new").title(t("New note")).field("title", t("Title"), "text").field("body", t("Note"), "multiline").act("new", t("Create"), "primary"));
    }
    out.push(B::heading(tv("{n} notes", &[("n", &list.len().to_string())])));
    if list.is_empty() { out.push(B::empty(t("No notes yet."))); }
    for x in &list {
        let body: String = s(x, "body").chars().take(160).collect();
        let mut it = B::item(s(x, "id"), or(s(x, "title"), &t("Untitled"))).body(body).meta(when(n(x, "updated"))).icon("note", "#eab308", "#f97316").act("open", t("Open"), "");
        if b(x, "pinned") { it = it.tag(t("Pinned"), "#7c5cff"); }
        out.push(it);
    }
    Ok(out)
}

fn calendar(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/calendar")?;
    let view = or(st_get("calendar:view"), "agenda");
    let mut out = vec![tabs("tab:view", &view, &[("agenda", t("Agenda")), ("tasks", t("Tasks"))])];
    if view == "tasks" {
        out.push(B::new("form", "qt").field("title", t("New task"), "text").act("task", t("Add"), "primary"));
        let mut tasks = arr(&d, "tasks");
        tasks.sort_by_key(|x| (b(x, "done"), -n(x, "prio"), n(x, "created")));
        if tasks.is_empty() { out.push(B::empty(t("No tasks. Add one above."))); }
        for k in tasks {
            let id = s(&k, "id");
            let prio = n(&k, "prio");
            let mut it = B::item(id, s(&k, "title")).sub(format!("{}{}", t(&s(&k, "project")), if n(&k, "due") > 0 { format!(" · {}", date(n(&k, "due"))) } else { String::new() }))
                .icon(if b(&k, "done") { "check" } else { "clip" }, if b(&k, "done") { "#22c55e" } else { ["#64748b", "#3b82f6", "#f59e0b", "#ef4444"][prio.clamp(0, 3) as usize] }, "#334155");
            it = if b(&k, "done") { it.tag(t("Done"), "#22c55e").act("undo", t("Reopen"), "") } else { it.act("done", t("Done"), "primary") };
            out.push(it.act("deltask", t("Delete"), "danger"));
        }
    } else {
        out.push(B::new("form", "ne").title(t("New event")).field("title", t("Title"), "text").field("when", t("When (DD/MM/YYYY HH:MM)"), "text").field("place", t("Place"), "text").act("event", t("Save"), "primary"));
        let now = crate::util::now_ms() - 3600000;
        let mut evs: Vec<Value> = arr(&d, "events").into_iter().filter(|e| n(e, "end").max(n(e, "start")) >= now || s(e, "repeat") != "none").collect();
        evs.sort_by_key(|e| n(e, "start"));
        out.push(B::heading(t("Upcoming")));
        if evs.is_empty() { out.push(B::empty(t("Nothing planned."))); }
        for e in evs.iter().take(80) {
            let rep = s(e, "repeat");
            out.push(B::item(s(e, "id"), s(e, "title")).sub(format!("{}{}", if b(e, "allDay") { date(n(e, "start")).split(' ').next().unwrap_or("").to_string() } else { date(n(e, "start")) }, if s(e, "place").is_empty() { String::new() } else { format!(" · {}", s(e, "place")) }))
                .icon("calendar", &or(s(e, "color"), "#8b7bff"), "#334155").meta(if rep != "none" && !rep.is_empty() { t(&rep) } else { String::new() }).act("delevent", t("Delete"), "danger"));
        }
        let inv = arr(&d, "invited");
        if !inv.is_empty() { out.push(B::heading(t("Invitations"))); for e in inv { out.push(B::item("", s(&e, "title")).sub(date(n(&e, "start"))).icon("mail", "#3b82f6", "#334155").tag(t(&s(&e, "st")), "#3b82f6")); } }
    }
    Ok(out)
}

fn events(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/events")?;
    let mut out = vec![B::new("form", "ev").title(t("New event")).field("title", t("Title"), "text").field("game", t("Game"), "text").field("when", t("When (DD/MM/YYYY HH:MM)"), "text").field("cap", t("Places"), "number").field("desc", t("Description"), "multiline").act("create", t("Create"), "primary")];
    let list = arr(&d, "events");
    out.push(B::heading(tv("{n} events", &[("n", &list.len().to_string())])));
    if list.is_empty() { out.push(B::empty(t("No events planned. Create the first one."))); }
    for e in list {
        let id = s(&e, "id");
        let mut it = B::item(id, s(&e, "title")).sub(format!("{} · {} · {}", date(n(&e, "at")), s(&e, "game"), user(&e))).body(s(&e, "desc"))
            .meta(tv("{a} / {b} going", &[("a", &n(&e, "going").to_string()), ("b", &n(&e, "cap").to_string())])).icon("calendar", "#2563eb", "#7c3aed")
            .progress(n(&e, "going") as f64 / n(&e, "cap").max(1) as f64);
        it = if b(&e, "me") { it.tag(t("Going"), "#22c55e").act("leave", t("Leave"), "") } else if b(&e, "full") { it.tag(t("Full"), "#ef4444") } else { it.act("go", t("Join"), "primary") };
        if b(&e, "mine") { it = it.act("delete", t("Delete"), "danger"); }
        out.push(it);
    }
    Ok(out)
}

fn forum(c: &Client) -> R<Vec<B>> {
    let open = st_get("forum:open");
    if !open.is_empty() {
        let d = get(c, &format!("/api/forum/p/{open}"))?;
        let p = &d["post"];
        let mut it = B::item(open.clone(), s(p, "title")).sub(format!("{} · {} · {}", s(p, "sub"), user(p), when(n(p, "created")))).body(s(p, "body")).icon("chat", "#f97316", "#eab308")
            .tag(format!("{} {}", n(p, "score"), t("points")), "#f97316")
            .act("close", t("Back"), "").act("up", "+1", if n(p, "vote") > 0 { "primary" } else { "" }).act("down", "-1", if n(p, "vote") < 0 { "primary" } else { "" });
        if b(p, "canDelete") { it = it.act("delete", t("Delete"), "danger"); }
        let mut out = vec![it, B::new("form", "fc").field("text", t("Write a comment"), "multiline").act("comment", t("Comment"), "primary")];
        let thread = arr(p, "thread");
        out.push(B::heading(tv("{n} comments", &[("n", &n(p, "comments").to_string())])));
        fn walk(list: &[Value], depth: usize, out: &mut Vec<B>) {
            for x in list {
                out.push(B::item("", format!("{}{}", "  ".repeat(depth), user(x))).body(s(x, "text")).meta(format!("{} · {} {}", when(n(x, "created")), n(x, "score"), t("points"))));
                walk(&arr(x, "replies"), depth + 1, out);
            }
        }
        walk(&thread, 0, &mut out);
        st_set("forum:post", &open);
        return Ok(out);
    }
    let subs = get(c, "/api/forum/subs")?;
    let sub = or(st_get("forum:sub"), "all");
    let sort = or(st_get("forum:sort"), "hot");
    let mut sub_tabs: Vec<(&str, String)> = vec![("all", t("All"))];
    let list = arr(&subs, "subs");
    let names: Vec<(String, String)> = list.iter().map(|x| (s(x, "id"), t(&s(x, "title")))).collect();
    for (id, title) in &names { sub_tabs.push((id.as_str(), title.clone())); }
    let q = format!("/api/forum?sort={sort}{}", if sub != "all" { format!("&sub={}", nebulix_core::api::enc(&sub)) } else { String::new() });
    let d = get(c, &q)?;
    let mut out = vec![
        tabs("tab:sub", &sub, &sub_tabs),
        tabs("tab:sort", &sort, &[("hot", t("Hot")), ("new", t("New")), ("top", t("Top"))]),
        B::new("form", "fp").title(t("New post")).field("title", t("Title"), "text").field("body", t("Text"), "multiline").act("post", t("Post"), "primary"),
    ];
    let posts = arr(&d, "posts");
    if posts.is_empty() { out.push(B::empty(t("No posts here yet."))); }
    for p in posts {
        let body: String = s(&p, "body").chars().take(220).collect();
        out.push(B::item(s(&p, "id"), s(&p, "title")).sub(format!("{} · {} · {}", s(&p, "sub"), user(&p), when(n(&p, "created")))).body(body)
            .meta(tv("{a} points · {b} comments", &[("a", &n(&p, "score").to_string()), ("b", &n(&p, "comments").to_string())])).icon("chat", "#f97316", "#eab308")
            .act("up", "+1", if n(&p, "vote") > 0 { "primary" } else { "" }).act("open", t("Open"), ""));
    }
    Ok(out)
}

fn echo(c: &Client) -> R<Vec<B>> {
    let tab = or(st_get("echo:tab"), "foryou");
    let d = get(c, &format!("/api/echo?tab={tab}"))?;
    let mut out = vec![
        tabs("tab:tab", &tab, &[("foryou", t("For you")), ("following", t("Following")), ("latest", t("Latest"))]),
        B::new("form", "ep").field("text", t("What's happening?"), "multiline").act("post", t("Post"), "primary"),
    ];
    let items = arr(&d, "items");
    if items.is_empty() { out.push(B::empty(t("Nothing here yet."))); }
    for p in items {
        let p = if p.get("post").is_some() { p["post"].clone() } else { p };
        let id = s(&p, "id");
        let mut it = B::item(id, user(&p)).body(s(&p, "text")).meta(format!("{} · {}", when(n(&p, "created")), tv("{n} replies", &[("n", &n(&p, "replies").to_string())])))
            .icon("activity", "#3b82f6", "#06b6d4")
            .act("like", if b(&p, "liked") { tv("Liked · {n}", &[("n", &n(&p, "likes").to_string())]) } else { tv("Like · {n}", &[("n", &n(&p, "likes").to_string())]) }, if b(&p, "liked") { "primary" } else { "" })
            .act("repost", tv("Repost · {n}", &[("n", &n(&p, "reposts").to_string())]), if b(&p, "reposted") { "primary" } else { "" });
        if b(&p, "canDelete") { it = it.act("delete", t("Delete"), "danger"); }
        out.push(it);
    }
    Ok(out)
}

fn leagues(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/leagues")?;
    let tiers = arr(&d, "tiers");
    let my = tiers.get(n(&d, "tier") as usize).cloned().unwrap_or(Value::Null);
    let mut out = vec![
        B::item("", nmk(&my, "n")).icon("medal", &or(s(&my, "color"), "#b45309"), "#334155").sub(tv("Ends in {t}", &[("t", &left(n(&d, "ends")))]))
            .meta(tv("Top {u} go up, bottom {d} go down", &[("u", &n(&d, "up").to_string()), ("d", &n(&d, "down").to_string())])),
        stats(&[(t("League XP"), thousands(n(&d, "xp"))), (t("Rank"), if d["rank"].is_null() { "—".into() } else { format!("#{}", n(&d, "rank")) }), (t("Players"), n(&d, "players").to_string()), (t("Best"), thousands(n(&d, "best")))]),
        B::heading(t("This week")),
    ];
    for r in arr(&d, "board") {
        let rank = n(&r, "rank");
        out.push(B::item("", format!("#{rank}  {}", user(&r))).meta(format!("{} XP", thousands(n(&r, "xp")))).tag(if rank as i64 <= n(&d, "up") { t("Promotion") } else { String::new() }, "#22c55e"));
    }
    out.push(B::heading(t("Divisions")));
    for x in tiers { out.push(B::item("", nmk(&x, "n")).icon("medal", &or(s(&x, "color"), "#64748b"), "#334155").meta(tv("Top {n} XP", &[("n", &thousands(n(&x, "top")))]))); }
    Ok(out)
}

fn ranked(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/ranked")?;
    let mode = or(st_get("ranked:mode"), "royale");
    let se = &d["season"];
    let mut out = vec![B::heading(tv("Season {n}", &[("n", &n(se, "n").to_string())])).sub(tv("Ends in {t}", &[("t", &left(n(se, "end")))]))];
    if let Some(m) = d["modes"].as_object() {
        for (k, v) in m {
            out.push(B::item("", format!("{} · {}", t(match k.as_str() { "royale" => "Battle royale", "ops" => "5 vs 5", "duel" => "Duels", x => x }), nmk(v, "n")))
                .icon("trophy", &or(s(v, "c"), "#c2763c"), "#334155").progress((n(v, "rp") - n(v, "from")) as f64 / (n(v, "next") - n(v, "from")).max(1) as f64)
                .sub(tv("{rp} RP · {g} games · {w} wins", &[("rp", &n(v, "rp").to_string()), ("g", &n(v, "g").to_string()), ("w", &n(v, "w").to_string())]))
                .meta(if v["pos"].is_null() { String::new() } else { tv("Position #{n}", &[("n", &n(v, "pos").to_string())]) }));
        }
    }
    out.push(tabs("tab:mode", &mode, &[("royale", t("Battle royale")), ("ops", t("5 vs 5")), ("duel", t("Duels"))]));
    let board = get(c, &format!("/api/ranked/board?mode={mode}"))?;
    let rows = arr(&board, "board").into_iter().chain(arr(&board, "top")).collect::<Vec<_>>();
    if rows.is_empty() { out.push(B::empty(t("No ranked games this season yet."))); }
    for (i, r) in rows.iter().enumerate().take(100) {
        let pos = if n(r, "pos") > 0 { n(r, "pos") } else { i as i64 + 1 };
        out.push(B::item("", format!("#{pos}  {}", user(r))).meta(format!("{} RP · {}", n(r, "rp"), nmk(r, "n"))));
    }
    out.push(B::new("actions", "").act("play", t("Play ranked on the web"), "primary"));
    Ok(out)
}

fn live(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/feed?n=100")?;
    let items = arr(&d, "items");
    let mut out = vec![];
    if items.is_empty() { out.push(B::empty(t("Nothing happening right now. Check back soon."))); }
    for x in items {
        let text = or(s(&x, "text"), &or(nmk(&x, "msg"), &s(&x, "t")));
        out.push(B::item("", text).sub(user(&x)).meta(when(n(&x, "at").max(n(&x, "created")).max(n(&x, "time")))).icon("activity", "#ef4444", "#f97316"));
    }
    Ok(out)
}

fn work(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/work")?;
    let jobs = arr(&d, "jobs");
    let cur = d["job"].as_str().map(str::to_string).or_else(|| d["job"].get("id").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    let mut out = vec![stats(&[(t("Level"), n(&d, "level").to_string()), (t("Shifts"), thousands(n(&d, "shifts"))), (t("Earned"), thousands(n(&d, "earned")))])];
    if let Some(j) = jobs.iter().find(|j| s(j, "id") == cur) {
        let ready = n(&d, "readyAt");
        let wait = ready > 1_000_000_000_000 && ready > crate::util::now_ms();
        let mut it = B::item("", nmk(j, "n")).icon("clip", "#0d9488", "#22c55e").sub(tv("Salary {n} per shift", &[("n", &coins(n(j, "salary")))])).progress(f(j, "xp") / f(j, "next").max(1.0));
        it = if wait { it.act("shift", tv("Next shift in {t}", &[("t", &left(ready))]), "off") } else { it.act("shift", t("Work a shift"), "primary") };
        out.push(it);
    } else { out.push(B::empty(t("Pick a job to start earning coins."))); }
    out.push(B::heading(t("Jobs")));
    for j in jobs {
        let id = s(&j, "id");
        let mut it = B::item(id.clone(), nmk(&j, "n")).sub(tv("Salary {n} per shift", &[("n", &coins(n(&j, "salary")))])).icon("clip", "#0d9488", "#22c55e");
        it = if id == cur { it.tag(t("Your job"), "#22c55e") } else if b(&j, "locked") { it.tag(tv("Level {n}", &[("n", &n(&j, "req").to_string())]), "#9aa0bf") } else { it.act("apply", t("Apply"), "") };
        out.push(it);
    }
    Ok(out)
}

fn perks(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/perks")?;
    let mut out = vec![B::heading(t("Boosts")).sub(t("Temporary advantages, paid with coins."))];
    for x in arr(&d, "boosts") {
        let mut it = B::item(s(&x, "id"), nmk(&x, "n")).body(nmk(&x, "d")).icon("zap", "#f59e0b", "#ef4444").sub(tv("{n} · {h} h", &[("n", &coins(n(&x, "price"))), ("h", &n(&x, "hours").to_string())]));
        it = if b(&x, "on") { it.tag(tv("Active · {t}", &[("t", &left(n(&x, "until")))]), "#22c55e") } else { it.act("boost", t("Activate"), "primary") };
        out.push(it);
    }
    out.push(B::heading(t("Upgrades")).sub(t("Permanent, level by level.")));
    for x in arr(&d, "upgrades") {
        let (lv, max) = (n(&x, "level"), n(&x, "max").max(1));
        let mut it = B::item(s(&x, "id"), nmk(&x, "n")).body(nmk(&x, "d")).icon("sliders", "#7c3aed", "#ec4899").progress(lv as f64 / max as f64).sub(format!("{} {lv} / {max}", t("Level")));
        it = if lv >= max { it.tag(t("Max"), "#22c55e") } else { it.act("upgrade", coins(n(&x, "price")), "primary") };
        out.push(it);
    }
    Ok(out)
}

fn life(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/life")?;
    let nd = &d["needs"];
    let mut out = vec![
        stats(&[(t("Energy"), format!("{}%", n(nd, "energy"))), (t("Food"), format!("{}%", n(nd, "food"))), (t("Health"), format!("{}%", n(nd, "health"))), (t("Happiness"), format!("{}%", n(nd, "happy")))]),
        B::item("", t("Life score")).icon("heart", "#ef4444", "#ec4899").sub(thousands(n(&d, "score"))).meta(tv("Work pay ×{m}", &[("m", &format!("{:.2}", f(&d, "workMult").max(1.0)))])),
    ];
    if n(&d, "rentDue") > 0 { out.push(B::item("", t("Rent to collect")).sub(coins(n(&d, "rentDue"))).icon("home", "#22c55e", "#16a34a").act("collect", t("Collect"), "primary")); }
    out.push(B::heading(t("Things to do")));
    let now = crate::util::now_ms();
    for a in arr(&d, "acts") {
        let ready = n(&a, "readyAt");
        let wait = ready > 1_000_000_000_000 && ready > now;
        let fx = a["fx"].as_object().map(|m| m.iter().map(|(k, v)| format!("{}{} {}", if v.as_i64().unwrap_or(0) >= 0 { "+" } else { "" }, v, t(match k.as_str() { "food" => "Food", "energy" => "Energy", "health" => "Health", "happy" => "Happiness", x => x }))).collect::<Vec<_>>().join(" · ")).unwrap_or_default();
        let mut it = B::item(s(&a, "id"), nmk(&a, "n")).sub(if n(&a, "price") > 0 { coins(n(&a, "price")) } else { t("Free") }).meta(fx).icon("heart", "#ef4444", "#ec4899");
        it = if wait { it.act("act", left(ready), "off") } else { it.act("act", t("Do it"), "primary") };
        out.push(it);
    }
    out.push(B::new("actions", "").act("homes", t("Homes, cars and studies on the web"), ""));
    Ok(out)
}

fn tournaments(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/tournaments")?;
    let mut out = vec![B::heading(t("Live now")).sub(t("Join, then play the game on the web: your best score counts."))];
    for x in arr(&d, "live") {
        let id = s(&x, "id");
        let prizes = arr(&x, "prizes").iter().filter_map(Value::as_i64).map(thousands).collect::<Vec<_>>().join(" / ");
        let mut it = B::item(id, format!("{} · {}", s(&x, "gname"), t(match s(&x, "kind").as_str() { "hourly" => "Hourly", "daily" => "Daily", "weekly" => "Weekly", _ => "Special" })))
            .sub(tv("Ends in {t} · {p} players · pool {c}", &[("t", &left(n(&x, "end"))), ("p", &n(&x, "players").to_string()), ("c", &thousands(n(&x, "pool")))]))
            .meta(format!("{} {}{}", t("Prizes:"), prizes, if n(&x, "myBest") > 0 { format!(" · {} {}", t("Your best:"), thousands(n(&x, "myBest"))) } else { String::new() }))
            .icon("trophy", "#b45309", "#eab308");
        it = if b(&x, "joined") { it.tag(t("Joined"), "#22c55e") } else { it.act("join", if n(&x, "fee") > 0 { tv("Join · {n}", &[("n", &coins(n(&x, "fee")))]) } else { t("Join free") }, "primary") };
        out.push(it);
    }
    let past = arr(&d, "past");
    if !past.is_empty() { out.push(B::heading(t("Finished"))); for x in past.iter().take(20) { out.push(B::item("", s(x, "gname")).sub(date(n(x, "end"))).icon("trophy", "#64748b", "#334155")); } }
    Ok(out)
}

fn clans(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/clans")?;
    let mut out = vec![];
    if let Some(m) = d.get("mine").filter(|m| !m.is_null()) {
        out.push(B::item("", format!("[{}] {}", s(m, "tag"), s(m, "name"))).icon("shield", &or(s(m, "color"), "#8b5cf6"), "#334155").body(s(m, "desc"))
            .sub(tv("{n} members · bank {c}", &[("n", &arr(m, "members").len().max(n(m, "count") as usize).to_string()), ("c", &thousands(n(m, "bank")))])).act("leave", t("Leave"), "danger"));
        out.push(B::new("actions", "").act("manage", t("Manage the clan on the web"), ""));
    } else {
        out.push(B::new("form", "nc").title(t("Create a clan")).sub(tv("Costs {n}", &[("n", &coins(n(&d, "cost")))])).field("name", t("Name"), "text").field("tag", t("Tag (2-5 letters)"), "text").field("desc", t("Description"), "text").act("create", t("Create"), "primary"));
    }
    out.push(B::heading(t("Clan War")).sub(tv("Ends in {t} · prizes {p}", &[("t", &left(n(&d, "warEnds"))), ("p", &arr(&d, "prizes").iter().filter_map(Value::as_i64).map(thousands).collect::<Vec<_>>().join(" / "))])));
    for (i, x) in arr(&d, "war").iter().enumerate() { out.push(B::item("", format!("#{} [{}] {}", i + 1, s(x, "tag"), s(x, "name"))).meta(tv("{n} points", &[("n", &thousands(n(x, "pts").max(n(x, "score"))))]))); }
    out.push(B::heading(t("Find a clan")));
    let browse = arr(&d, "browse");
    if browse.is_empty() { out.push(B::empty(t("No clans yet. Create the first one."))); }
    for x in browse {
        let mut it = B::item(s(&x, "id"), format!("[{}] {}", s(&x, "tag"), s(&x, "name"))).body(s(&x, "desc")).icon("shield", &or(s(&x, "color"), "#8b5cf6"), "#334155").sub(tv("{n} members", &[("n", &n(&x, "count").max(n(&x, "members")).to_string())]));
        if d.get("mine").map(Value::is_null).unwrap_or(true) { it = it.act("join", if b(&x, "open") || x.get("open").is_none() { t("Join") } else { t("Ask to join") }, "primary"); }
        out.push(it);
    }
    Ok(out)
}

fn squads(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/squads")?;
    let mut out = vec![B::new("form", "sq").title(t("New squad")).field("title", t("Title"), "text").field("game", t("Game"), "text").field("size", t("Players (2-10)"), "number").field("desc", t("Description"), "text").act("create", t("Create"), "primary")];
    let list = arr(&d, "squads");
    out.push(B::heading(tv("{n} squads looking for players", &[("n", &list.len().to_string())])));
    if list.is_empty() { out.push(B::empty(t("No squads right now."))); }
    for x in list {
        let id = s(&x, "id");
        let members = arr(&x, "members");
        let mut it = B::item(id, s(&x, "title")).sub(format!("{} · {} · {}{}", s(&x, "game"), s(&x, "platform"), s(&x, "region"), if b(&x, "mic") { format!(" · {}", t("Mic")) } else { String::new() })).body(s(&x, "desc"))
            .meta(format!("{} · {}", members.iter().map(|m| format!("@{}", s(m, "username"))).collect::<Vec<_>>().join(", "), tv("expires in {t}", &[("t", &left(n(&x, "expires")))])))
            .progress(members.len() as f64 / n(&x, "size").max(1) as f64).icon("target", "#0d9488", "#22c55e").tag(format!("{}/{}", members.len(), n(&x, "size")), "#0d9488");
        it = if b(&x, "mine") { it.act("delete", t("Delete"), "danger") } else if b(&x, "joined") { it.act("leave", t("Leave"), "") } else if b(&x, "full") { it } else { it.act("join", t("Join"), "primary") };
        out.push(it);
    }
    Ok(out)
}

fn links(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/links")?;
    let mut out = vec![B::heading(t("Mirrors")).sub(t("Other addresses where Nebulix opens."))];
    for m in arr(&d, "mirrors") {
        let st = s(&m, "status");
        out.push(B::item("", s(&m, "host")).sub(s(&m, "url")).icon("link", "#0ea5e9", "#6366f1").tag(if b(&m, "main") { t("Main") } else if st.is_empty() { String::new() } else { t(&st) }, if st == "blocked" { "#ef4444" } else { "#22c55e" }));
    }
    out.push(B::new("actions", "").act("check", t("Check mirrors"), ""));
    out.push(B::new("form", "nl").title(t("New short link")).field("dest", t("Destination (route or address)"), "text").field("code", t("Code (optional)"), "text").act("create", t("Create"), "primary"));
    let mine = arr(&d, "mine");
    out.push(B::heading(t("My links")));
    if mine.is_empty() { out.push(B::empty(t("No links yet."))); }
    for l in mine { out.push(B::item(s(&l, "code"), format!("/l/{}", s(&l, "code"))).sub(s(&l, "path")).meta(tv("{n} clicks", &[("n", &n(&l, "clicks").to_string())])).icon("link", "#0ea5e9", "#6366f1").act("delete", t("Delete"), "danger")); }
    Ok(out)
}

fn shop(c: &Client) -> R<Vec<B>> {
    let tab = or(st_get("shop:tab"), "shop");
    let mut out = vec![tabs("tab:tab", &tab, &[("shop", t("Daily Shop")), ("locker", t("Locker"))])];
    if tab == "locker" {
        let d = get(c, "/api/locker")?;
        let eq = &d["eq"];
        out.push(B::heading(tv("{a} of {b} items", &[("a", &arr(&d, "items").len().to_string()), ("b", &n(&d, "total").to_string())])));
        if let Some(m) = eq.as_object() {
            let mut st = B::new("stats", "");
            for (k, v) in m.iter().filter(|(k, _)| *k != "emotes") { st = st.cell("", t(&cap(k)), if v.is_null() { "—".to_string() } else { v.as_str().unwrap_or("").replace('_', " ") }, false, ""); }
            out.push(st);
        }
        let items = arr(&d, "items");
        if items.is_empty() { out.push(B::empty(t("Your locker is empty. Buy items in the Daily Shop."))); }
        for it in items {
            let cat = s(&it, "cat"); let id = s(&it, "id");
            let on = eq.get(slot_of(&cat)).and_then(Value::as_str) == Some(id.as_str());
            let mut b2 = B::item(format!("{}|{id}", slot_of(&cat)), nmk(&it, "n")).sub(t(&cap(&cat))).icon("bag", rarity(&s(&it, "rarity")), "#334155").tag(t(&cap(&s(&it, "rarity"))), rarity(&s(&it, "rarity")));
            b2 = if on { b2.act("unequip", t("Equipped"), "primary") } else { b2.act("equip", t("Equip"), "") };
            if on { b2.id = slot_of(&cat).to_string(); }
            out.push(b2);
        }
        return Ok(out);
    }
    let d = get(c, "/api/shop")?;
    out.push(B::item("", t("Daily Shop")).icon("bag", "#be185d", "#7c3aed").sub(tv("New items in {t}", &[("t", &left(crate::util::now_ms() + n(&d, "resetIn")))])).meta(tv("Market mood: {m} · price index ×{i}", &[("m", &nmk(&d, "mood")), ("i", &format!("{:.2}", f(&d, "index")))])));
    let sect = |title: &str, list: Vec<Value>, out: &mut Vec<B>| {
        if list.is_empty() { return; }
        out.push(B::heading(t(title)));
        for it in list {
            let r = s(&it, "rarity");
            let mut x = B::item(s(&it, "id"), nmk(&it, "n")).sub(format!("{} · {}", t(&cap(&or(s(&it, "cat"), "bundle"))), t(&cap(&r)))).icon("bag", rarity(&r), "#334155").tag(t(&cap(&r)), rarity(&r));
            if n(&it, "base") > n(&it, "price") { x = x.meta(tv("Was {n}", &[("n", &thousands(n(&it, "base")))])); }
            if n(&it, "missing") > 0 { x = x.meta(tv("{n} items · full price {p}", &[("n", &n(&it, "missing").to_string()), ("p", &thousands(n(&it, "full")))])); }
            x = if b(&it, "owned") { x.act("", t("Owned"), "off") } else { x.act("buy", coins(n(&it, "price")), "primary") };
            out.push(x);
        }
    };
    sect("Bundles", arr(&d, "bundles"), &mut out);
    sect("Featured", arr(&d, "featured"), &mut out);
    sect("Daily", arr(&d, "daily"), &mut out);
    sect("Exclusive", arr(&d, "excl"), &mut out);
    sect("Utilities", arr(&d, "util"), &mut out);
    Ok(out)
}
fn cap(s: &str) -> String { let mut c = s.chars(); match c.next() { Some(f) => f.to_uppercase().collect::<String>() + c.as_str(), None => String::new() } }
fn slot_of(cat: &str) -> &str { match cat { "back" | "backpack" => "backpack", "pick" | "pickaxe" => "pickaxe", x => x } }

fn recruit(c: &Client) -> R<Vec<B>> {
    let kind = or(st_get("recruit:kind"), "all");
    let d = get(c, &format!("/api/recruit?{}", if kind == "all" { String::new() } else { format!("kind={kind}") }))?;
    let mut out = vec![tabs("tab:kind", &kind, &[("all", t("All")), ("team", t("Teams looking for players")), ("player", t("Players looking for a team"))])];
    let posts = arr(&d, "posts");
    if posts.is_empty() { out.push(B::empty(t("No posts yet."))); }
    for p in posts {
        let mut it = B::item(s(&p, "id"), s(&p, "title")).sub(format!("{} · {} · {}", or(s(&p, "gameName"), &s(&p, "game")), s(&p, "region"), user(&p))).body(s(&p, "text"))
            .meta(arr(&p, "roles").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).icon("users", "#dc2626", "#db2777");
        it = if b(&p, "mine") { it.act("delete", t("Delete"), "danger") } else if b(&p, "interested") { it.tag(t("Interested"), "#22c55e") } else { it.act("interest", t("I'm interested"), "primary") };
        out.push(it);
    }
    out.push(B::new("actions", "").act("newpost", t("Publish a post on the web"), ""));
    Ok(out)
}

fn invest(c: &Client) -> R<Vec<B>> {
    let m = get(c, "/api/invest/market")?;
    let pf = get(c, "/api/invest/portfolio")?;
    let stocks = arr(&m, "stocks");
    let sel = or(st_get("invest:sel"), &stocks.first().map(|x| s(x, "sym")).unwrap_or_default());
    let pl = f(&pf, "pl");
    let mut out = vec![stats(&[(t("Portfolio"), thousands(f(&pf, "value") as i64)), (t("Invested"), thousands(f(&pf, "cost") as i64)), (t("Profit"), format!("{}{}", if pl >= 0.0 { "+" } else { "" }, thousands(pl as i64))), (t("Coins"), thousands(n(&pf, "coins")))])];
    if let Some(x) = stocks.iter().find(|x| s(x, "sym") == sel) {
        let ch = f(x, "change");
        let held = arr(&pf, "rows").into_iter().find(|r| s(r, "sym") == sel).map(|r| f(&r, "qty")).unwrap_or(0.0);
        out.push(B::new("form", sel.clone()).title(format!("{} · {}", s(x, "name"), s(x, "short")))
            .sub(format!("{:.2} · {}{:.2}%{}", f(x, "price"), if ch >= 0.0 { "+" } else { "" }, ch, if held > 0.0 { format!(" · {} {held}", t("You own")) } else { String::new() }))
            .field("qty", t("Shares"), "number").act("sell", t("Sell"), "danger").act("buy", t("Buy"), "primary"));
    }
    let rows = arr(&pf, "rows");
    if !rows.is_empty() {
        out.push(B::heading(t("Your shares")));
        for r in rows { let p = f(&r, "pl"); out.push(B::item(s(&r, "sym"), format!("{} × {}", s(&r, "sym"), f(&r, "qty"))).sub(tv("Value {v}", &[("v", &thousands(f(&r, "value") as i64))])).tag(format!("{}{}", if p >= 0.0 { "+" } else { "" }, thousands(p as i64)), if p >= 0.0 { "#22c55e" } else { "#ef4444" }).act("pick", t("Trade"), "")); }
    }
    out.push(B::heading(t("Market")).sub(t("Real prices, paid with coins.")));
    for x in stocks {
        let ch = f(&x, "change");
        let sym = s(&x, "sym");
        out.push(B::item(sym.clone(), s(&x, "name")).sub(format!("{} · {:.2}", s(&x, "short"), f(&x, "price"))).icon("chart", if ch >= 0.0 { "#16a34a" } else { "#dc2626" }, "#334155")
            .tag(format!("{}{:.2}%", if ch >= 0.0 { "+" } else { "" }, ch), if ch >= 0.0 { "#22c55e" } else { "#ef4444" }).act("pick", if sym == sel { t("Selected") } else { t("Trade") }, if sym == sel { "primary" } else { "" }));
    }
    Ok(out)
}

fn discover(c: &Client) -> R<Vec<B>> {
    let tab = or(st_get("discover:tab"), "free");
    let mut out = vec![tabs("tab:tab", &tab, &[("free", t("Free games")), ("deals", t("Store deals"))])];
    if tab == "deals" {
        for d in arr(&get(c, "/api/discover/deals?")?, "deals") {
            out.push(B::item(s(&d, "url"), s(&d, "title")).sub(format!("{} · {:.2} $ ({} {:.2} $)", s(&d, "store"), f(&d, "price"), t("was"), f(&d, "normal"))).icon("tag", "#0d9488", "#2563eb").tag(format!("-{}%", n(&d, "savings")), "#22c55e").act("visit", t("Open"), ""));
        }
    } else {
        for g in arr(&get(c, "/api/discover/free?")?, "games").into_iter().take(80) {
            out.push(B::item(s(&g, "url"), s(&g, "title")).sub(format!("{} · {} · {}", s(&g, "genre"), s(&g, "platform"), s(&g, "publisher"))).body(s(&g, "text")).icon("gamepad", "#0d9488", "#2563eb").act("visit", t("Open"), ""));
        }
    }
    Ok(out)
}

fn boss(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/boss")?;
    let mut out = vec![];
    let live = &d["live"];
    if !live.is_null() {
        let bo = &live["boss"];
        out.push(B::item("", nmk(bo, "n")).icon("zap", &or(s(bo, "color"), "#dc2626"), "#9333ea").progress(f(live, "hp") / f(live, "max").max(1.0))
            .sub(format!("{} / {} HP · {}", thousands(n(live, "hp")), thousands(n(live, "max")), tv("Ends in {t}", &[("t", &left(n(live, "end")))])))
            .meta(tv("{n} fighters · your damage {d}", &[("n", &n(live, "fighters").to_string()), ("d", &thousands(n(live, "myDmg")))])));
        out.push(B::heading(t("Powers")).sub(t("Every hit counts: the top fighters share the reward.")));
        for p in arr(&d, "powers") { out.push(B::item(s(&p, "id"), nmk(&p, "n")).sub(tv("{n} damage", &[("n", &thousands(n(&p, "dmg")))])).icon("zap", "#dc2626", "#9333ea").act("power", coins(n(&p, "price")), "primary")); }
        let top = arr(live, "top");
        if !top.is_empty() { out.push(B::heading(t("Top fighters"))); for (i, x) in top.iter().enumerate() { out.push(B::item("", format!("#{} {}", i + 1, user(x))).meta(tv("{n} damage", &[("n", &thousands(n(x, "dmg")))]))); } }
    } else {
        out.push(B::item("", nmk(&d["nextBoss"], "n")).icon("zap", "#dc2626", "#9333ea").sub(tv("Next boss in {t}", &[("t", &left(n(&d, "next")))])).act("summon", t("Summon now"), "primary"));
    }
    Ok(out)
}

fn market(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/market")?;
    let mut out = vec![B::heading(t("Profile cosmetics")).sub(t("Frames, banners, name effects and more for your profile."))];
    let mut cats: Vec<String> = vec![];
    for it in arr(&d, "items") { let k = s(&it, "cat"); if !cats.contains(&k) { cats.push(k); } }
    let cur = or(st_get("market:cat"), &cats.first().cloned().unwrap_or_default());
    let labels: Vec<(String, String)> = cats.iter().map(|k| (k.clone(), t(&cap(k)))).collect();
    let tl: Vec<(&str, String)> = labels.iter().map(|(a, b)| (a.as_str(), b.clone())).collect();
    out.push(tabs("tab:cat", &cur, &tl));
    for it in arr(&d, "items").into_iter().filter(|x| s(x, "cat") == cur) {
        let r = s(&it, "rarity");
        let mut x = B::item(format!("{}|{}", s(&it, "cat"), s(&it, "id")), nmk(&it, "n")).sub(t(&cap(&r))).icon("star", rarity(&r), "#334155").tag(t(&cap(&r)), rarity(&r));
        x = if b(&it, "equipped") { x.act("", t("Equipped"), "off") } else if b(&it, "owned") { x.act("equip", t("Equip"), "") } else { x.act("buy", coins(n(&it, "price")), "primary") };
        if !b(&it, "owned") { x.id = s(&it, "id"); }
        out.push(x);
    }
    Ok(out)
}

fn vault(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/vault")?;
    let mut out = vec![];
    let sec = |title: &str, list: Vec<Value>, out: &mut Vec<B>| {
        if list.is_empty() { return; }
        out.push(B::heading(t(title)));
        for g in list.into_iter().take(24) {
            let sale = &g["sale"];
            let desc: String = s(&g, "desc").chars().take(160).collect();
            let mut x = B::item(s(&g, "id"), s(&g, "title")).sub(format!("{} · {}", user(&g), arr(&g, "tags").iter().filter_map(Value::as_str).take(3).collect::<Vec<_>>().join(", "))).body(desc).icon("gamepad", "#2563eb", "#7c3aed");
            x = if b(sale, "owned") { x.tag(t("In your library"), "#22c55e").act("play", t("Play"), "primary") } else if n(sale, "eff") > 0 { x.act("buy", coins(n(sale, "eff")), "primary") } else { x.act("buy", t("Get free"), "primary") };
            if n(sale, "disc") > 0 { x = x.tag(format!("-{}%", n(sale, "disc")), "#ef4444"); }
            out.push(x);
        }
    };
    sec("Featured", arr(&d, "featured"), &mut out);
    sec("Deals", arr(&d, "deals"), &mut out);
    sec("Top sellers", arr(&d, "top"), &mut out);
    sec("Best rated", arr(&d, "rated"), &mut out);
    sec("New", arr(&d, "fresh"), &mut out);
    sec("Free", arr(&d, "free"), &mut out);
    if out.is_empty() { out.push(B::empty(t("No games in the store yet."))); }
    Ok(out)
}

fn library(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/library")?;
    let mut out = vec![B::new("form", "lg").field("name", t("Add a game"), "text").act("add", t("Add"), "primary")];
    let games = arr(&d, "games");
    if games.is_empty() { out.push(B::empty(t("Keep track of the games you play, finish and want to play."))); }
    for st in ["playing", "backlog", "done", "dropped"] {
        let list: Vec<&Value> = games.iter().filter(|g| s(g, "status") == st).collect();
        if list.is_empty() { continue; }
        out.push(B::heading(format!("{} · {}", t(&cap(st)), list.len())));
        for g in list {
            let mut x = B::item(s(g, "id"), s(g, "name")).sub(format!("{}{}", if n(g, "hours") > 0 { format!("{} h", n(g, "hours")) } else { String::new() }, s(g, "platform"))).icon("gamepad", "#7c3aed", "#ec4899");
            for o in ["playing", "backlog", "done", "dropped"].iter().filter(|o| **o != st) { x = x.act(o, t(&cap(o)), ""); }
            out.push(x.act("delete", t("Delete"), "danger"));
        }
    }
    Ok(out)
}

fn downloads(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/downloads")?;
    let u = &d["usage"];
    let mut out = vec![
        B::item("", t("Cloud downloads")).icon("download", "#0ea5e9", "#22c55e").sub(format!("{} / {}", crate::util::size(n(u, "used")), crate::util::size(n(u, "quota")))).progress(f(u, "used") / f(u, "quota").max(1.0)),
        B::new("form", "dl").field("url", t("Address of the file (https://…)"), "text").act("add", t("Download to Drive"), "primary"),
    ];
    let list = arr(&d, "downloads");
    if list.is_empty() { out.push(B::empty(t("No downloads yet."))); }
    for x in list {
        let st = s(&x, "status");
        let mut it = B::item(s(&x, "id"), or(s(&x, "name"), &s(&x, "url"))).sub(format!("{} · {}", crate::util::size(n(&x, "size").max(n(&x, "got"))), t(&cap(&st)))).icon("download", "#0ea5e9", "#22c55e");
        if n(&x, "size") > 0 && st != "done" { it = it.progress(f(&x, "got") / f(&x, "size")); }
        out.push(it.act("delete", t("Delete"), "danger"));
    }
    Ok(out)
}

fn matches(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/matches")?;
    let list = arr(&d, "entries");
    let (mut w, mut k, mut de) = (0, 0, 0);
    for e in &list { if s(e, "result") == "win" { w += 1; } k += n(e, "kills"); de += n(e, "deaths"); }
    let mut out = vec![
        stats(&[(t("Matches"), list.len().to_string()), (t("Win rate"), if list.is_empty() { "—".into() } else { format!("{}%", w * 100 / list.len()) }), (t("K/D"), if de == 0 { k.to_string() } else { format!("{:.2}", k as f64 / de as f64) }), (t("Kills"), thousands(k))]),
        B::new("form", "mt").title(t("Log a match")).field("game", t("Game"), "text").field("result", t("Result (win, loss, draw)"), "text").field("kills", t("Kills"), "number").field("deaths", t("Deaths"), "number").field("assists", t("Assists"), "number").field("notes", t("Notes"), "text").act("add", t("Save"), "primary"),
    ];
    for e in list.iter().rev().take(100) {
        let r = s(e, "result");
        out.push(B::item(s(e, "id"), format!("{} · {}", or(s(e, "gameName"), &s(e, "game")), t(&cap(&s(e, "mode"))))).sub(format!("{} / {} / {} · {}", n(e, "kills"), n(e, "deaths"), n(e, "assists"), date(n(e, "at")))).body(s(e, "notes"))
            .icon("chart", if r == "win" { "#16a34a" } else if r == "loss" { "#dc2626" } else { "#64748b" }, "#334155").tag(t(&cap(&r)), if r == "win" { "#22c55e" } else if r == "loss" { "#ef4444" } else { "#9aa0bf" }).act("delete", t("Delete"), "danger"));
    }
    Ok(out)
}

fn cups(c: &Client) -> R<Vec<B>> {
    let d = get(c, "/api/cups?")?;
    let list = arr(&d, "cups");
    let mut out = vec![B::heading(tv("{n} cups", &[("n", &n(&d, "total").to_string())])).sub(t("Bracket tournaments made by players."))];
    if list.is_empty() { out.push(B::empty(t("No cups right now. Create one on the web."))); }
    for x in list {
        let players = n(&x, "players").max(arr(&x, "players").len() as i64).max(arr(&x, "entrants").len() as i64);
        let mut it = B::item(s(&x, "id"), s(&x, "title")).sub(format!("{} · Bo{} · {} · {}", s(&x, "game"), n(&x, "bo"), s(&x, "region"), date(n(&x, "start").max(n(&x, "at"))))).icon("trophy", "#d97706", "#dc2626")
            .tag(format!("{}/{}", players, n(&x, "size")), "#d97706").progress(players as f64 / n(&x, "size").max(1) as f64);
        it = if b(&x, "joined") { it.tag(t("Joined"), "#22c55e") } else { it.act("join", t("Join"), "primary") };
        out.push(it.act("bracket", t("Bracket"), ""));
    }
    out.push(B::new("actions", "").act("create", t("Create a cup on the web"), ""));
    Ok(out)
}

fn profile(c: &Client) -> R<Vec<B>> {
    let me = get(c, "/api/me")?;
    let name = s(&me["user"], "username");
    let d = get(c, &format!("/api/users/by-name/{}", nebulix_core::api::enc(&name)))?;
    let u = &d["user"];
    let p = get(c, "/api/progress")?;
    let mut out = vec![
        B::item("", or(s(u, "displayName"), &name)).icon("user", "#6366f1", "#ec4899").sub(format!("@{} · {}", name, t(&cap(&s(u, "role"))))).body(s(u, "bio"))
            .meta(tv("Joined {d}", &[("d", &date(n(u, "created")).split(' ').next().unwrap_or("").to_string())])),
        stats(&[(t("Level"), n(&p["level"], "level").to_string()), (t("Coins"), thousands(n(&me["user"], "coins"))), (t("Gems"), thousands(n(&me["user"], "gems"))), (t("Achievements"), arr(&p, "achievements").len().to_string())]),
    ];
    let badges = arr(u, "badges").iter().filter_map(Value::as_str).map(|x| t(&cap(x))).collect::<Vec<_>>();
    if !badges.is_empty() { out.push(B::text(t("Badges"), badges.join(" · "))); }
    out.push(B::new("actions", "").act("edit", t("Edit profile on the web"), ""));
    Ok(out)
}

fn nova(c: &Client) -> R<Vec<B>> {
    let id = st_get("nova:chat");
    let st = get(c, "/api/ai/status").unwrap_or(Value::Null);
    let mut out = vec![];
    if !st.is_null() { out.push(B::new("actions", "").act("new", t("New chat"), "")); }
    let msgs = if id.is_empty() { vec![] } else { get(c, &format!("/api/ai/chats/{id}")).map(|v| arr(&v["chat"], "msgs")).unwrap_or_default() };
    if msgs.is_empty() { out.push(B::text(t("Hi, I'm Nova"), t("Ask me anything: homework, code, ideas, translations… Your chats are saved in your account and also show on the web."))); }
    for m in &msgs {
        let me = s(m, "role") == "user";
        out.push(B::item("", if me { t("You") } else { or(format!("Nova{}", if s(m, "model").is_empty() { String::new() } else { format!(" · {}", s(m, "model")) }), "Nova") }).body(plain_md(&s(m, "content")))
            .icon(if me { "user" } else { "spark" }, if me { "#334155" } else { "#7c3aed" }, if me { "#475569" } else { "#db2777" }));
    }
    out.push(B::new("form", "nv").field("text", t("Message Nova"), "multiline").act("send", t("Send"), "primary"));
    if let Ok(v) = get(c, "/api/ai/chats") {
        let chats = arr(&v, "chats");
        if !chats.is_empty() {
            out.push(B::heading(t("Your chats")));
            for ch in chats.iter().take(40) {
                let cid = s(ch, "id");
                let mut it = B::item(cid.clone(), or(s(ch, "title"), &t("New chat"))).meta(when(n(ch, "updated"))).icon("chat", "#7c3aed", "#db2777");
                it = if cid == id { it.tag(t("Open"), "#7c3aed") } else { it.act("openchat", t("Open"), "") };
                out.push(it.act("delete", t("Delete"), "danger"));
            }
        }
    }
    Ok(out)
}

/// Markdown from Nova as readable plain text: no **bold**, `code` marks, # headings or ``` fences.
fn plain_md(x: &str) -> String {
    x.lines().filter(|l| !l.trim_start().starts_with("```")).map(|l| {
        let l = l.trim_start_matches('#').trim_start_matches(|c| c == ' ' && l.starts_with('#'));
        let l = if let Some(r) = l.strip_prefix("- ").or_else(|| l.strip_prefix("* ")) { format!("• {r}") } else { l.to_string() };
        l.replace("**", "").replace("__", "").replace('`', "")
    }).collect::<Vec<_>>().join("\n")
}

/// Buttons that continue on the website (playing a game, the clan admin…).
pub fn web_route_for_action(route: &str, act: &str) -> Option<String> {
    match (route, act) {
        ("ranked", "play") => Some("arena".into()),
        ("life", "homes") => Some("life".into()),
        ("clans", "manage") => Some("clans".into()),
        ("recruit", "newpost") => Some("recruit".into()),
        ("vault", "play") => Some("vault".into()),
        ("cups", "bracket") | ("cups", "create") => Some("cups".into()),
        ("profile", "edit") => Some("settings".into()),
        _ => None,
    }
}
