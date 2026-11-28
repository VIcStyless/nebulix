//! Native ports of website sections beyond the original screens (see docs/NATIVE-APPS.md, "Native ports").
use crate::app::Ctx;
use crate::AppWindow;

/// Native page index for a website route ported here.
pub fn page_for(_route: &str) -> Option<i32> { None }
/// Website route of a ported native page.
pub fn route_for(_page: i32) -> &'static str { "home" }
/// A ported page was opened: load its data.
pub fn opened(_ctx: &Ctx, _ui: &AppWindow, _page: i32) {}
