//! BriefDesk — Standalone Windows tray app bridging Google Workspace (gws), WhatsApp Linked Device,
//! and unified read-only MCP + VS Code skills for Claude Code & OpenAI Codex.

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod config;
mod engine;
mod qr_view;
mod tray;
mod ui;
mod views;

extern crate gpui_kit as gpui;

use crate::config::{DEFAULT_IPC_PORT, DesktopConfig, SingleInstanceLock};
use crate::engine::{
    BriefCalendarSection, BriefEmailsSection, BriefPreview, BriefTasksSection, BriefWaSection,
    CalendarPreviewEvent, ChatItem, EmailPreviewItem, EngineStatus, GwsAuthStatus,
    GwsVerifyResult, OnboardingPrereqs, ProbeResult, StoreStats, VsCodeAgentsStatus,
    WaGuardrailsState, WaStatusSnapshot, WaUnreadPreview,
};
use crate::tray::{Tray, TrayAction, TrayMood};
use crate::ui::{Pal, Tone};
use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, mpsc};
use std::time::{Duration, Instant};

fn brand_icon_image() -> Arc<Image> {
    static IMG: OnceLock<Arc<Image>> = OnceLock::new();
    Arc::clone(IMG.get_or_init(|| {
        Arc::new(Image::from_bytes(
            ImageFormat::Png,
            include_bytes!("../../../assets/briefdesk.png").to_vec(),
        ))
    }))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Page {
    #[default]
    Overview,
    GoogleWorkspace,
    WhatsApp,
    VsCodeSkills,
}

#[derive(Clone, Debug)]
pub struct Toast {
    pub text: String,
    pub tone: Tone,
    pub at: Instant,
}

pub enum AppAction {
    RefreshStatus,
    RefreshChats,
    RefreshLogs,
    FetchBriefPreview,
    InstallGws,
    ImportGwsSecret,
    LaunchGwsLogin,
    VerifyGws,
    ReconnectWhatsApp,
    RequestPairingCode(String),
    UnlinkWhatsApp,
    ToggleChatMute { jid: String, muted: bool },
    ToggleBlockAllGroups(bool),
    ToggleSendBlocked { jid: String, name: String, blocked: bool },
    ToggleGroupSendAllowed { jid: String, allowed: bool },
    WireVsCode(String),
    ExportSkillBundle,
}

pub enum WorkerEvent {
    Status(Result<EngineStatus, String>),
    Chats(Vec<ChatItem>),
    Guardrails(WaGuardrailsState),
    Logs(Vec<String>),
    BriefPreview(Result<BriefPreview, String>),
    GwsVerify(Result<GwsVerifyResult, String>),
    ActionDone {
        scope: &'static str,
        result: Result<String, String>,
    },
}

pub struct AppState {
    pub cfg: DesktopConfig,
    pub page: Page,
    pub demo_mode: bool,
    pub autostart: bool,
    pub engine_online: bool,
    pub engine_error: Option<String>,
    pub status: Option<EngineStatus>,
    pub chats: Vec<ChatItem>,
    pub guardrails: WaGuardrailsState,
    pub chat_filter: String,
    pub logs: Vec<String>,
    pub preview: Option<BriefPreview>,
    pub gws_verify: Option<GwsVerifyResult>,
    pub phone_input: String,
    pub busy_preview: bool,
    pub busy_gws: bool,
    pub busy_wa: bool,
    pub busy_wire: bool,
    pub toast: Option<Toast>,
    pub worker_rx: mpsc::Receiver<WorkerEvent>,
    pub worker_tx: mpsc::Sender<WorkerEvent>,
}
impl Global for AppState {}

struct TrayGlobal(Option<Tray>);
impl Global for TrayGlobal {}

struct MainWindow(Option<AnyWindowHandle>);
impl Global for MainWindow {}

static SHOW_REQUESTED: AtomicBool = AtomicBool::new(false);

gpui_kit::actions!(
    briefdesk,
    [GoOverview, GoGws, GoWhatsApp, GoVsCode, RefreshAll, QuitApp]
);

pub fn go(cx: &mut App, page: Page) {
    cx.global_mut::<AppState>().page = page;
    if page == Page::WhatsApp {
        dispatch_action(cx, AppAction::RefreshChats);
    } else if page == Page::VsCodeSkills {
        dispatch_action(cx, AppAction::RefreshLogs);
    }
    cx.refresh_windows();
}

pub fn notify(cx: &mut App, tone: Tone, text: impl Into<String>) {
    cx.global_mut::<AppState>().toast = Some(Toast {
        text: text.into(),
        tone,
        at: Instant::now(),
    });
    cx.refresh_windows();
}

pub fn dispatch_action(cx: &mut App, action: AppAction) {
    let port = cx.global::<AppState>().cfg.engine_port;
    let tx = cx.global::<AppState>().worker_tx.clone();

    match &action {
        AppAction::FetchBriefPreview => cx.global_mut::<AppState>().busy_preview = true,
        AppAction::InstallGws
        | AppAction::ImportGwsSecret
        | AppAction::LaunchGwsLogin
        | AppAction::VerifyGws => cx.global_mut::<AppState>().busy_gws = true,
        AppAction::ReconnectWhatsApp
        | AppAction::RequestPairingCode(_)
        | AppAction::UnlinkWhatsApp => cx.global_mut::<AppState>().busy_wa = true,
        AppAction::WireVsCode(_) | AppAction::ExportSkillBundle => {
            cx.global_mut::<AppState>().busy_wire = true
        }
        _ => {}
    }
    cx.refresh_windows();

    std::thread::spawn(move || match action {
        AppAction::RefreshStatus => {
            if let Err(err) = engine::ensure_engine_spawned(port) {
                let _ = tx.send(WorkerEvent::Status(Err(err)));
                return;
            }
            let res = engine::fetch_status(port);
            let _ = tx.send(WorkerEvent::Status(res));
        }
        AppAction::RefreshChats => {
            if let Ok(chats) = engine::fetch_chats(port) {
                let _ = tx.send(WorkerEvent::Chats(chats));
            }
            if let Ok(gr) = engine::fetch_guardrails(port) {
                let _ = tx.send(WorkerEvent::Guardrails(gr));
            }
        }
        AppAction::RefreshLogs => {
            if let Ok(logs) = engine::fetch_logs(port) {
                let _ = tx.send(WorkerEvent::Logs(logs));
            }
        }
        AppAction::FetchBriefPreview => {
            let res = engine::fetch_brief_preview(port, true);
            let _ = tx.send(WorkerEvent::BriefPreview(res));
        }
        AppAction::InstallGws => {
            let res = engine::install_gws(port);
            let _ = tx.send(WorkerEvent::ActionDone { scope: "gws", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::ImportGwsSecret => {
            let picked = rfd::FileDialog::new()
                .set_title("Select Google OAuth client_secret.json")
                .add_filter("JSON", &["json"])
                .pick_file();
            let res = match picked {
                Some(path) => engine::import_gws_secret(port, &path.to_string_lossy()),
                None => Err("File selection cancelled".into()),
            };
            let _ = tx.send(WorkerEvent::ActionDone { scope: "gws", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::LaunchGwsLogin => {
            let res = engine::launch_gws_login(port);
            let _ = tx.send(WorkerEvent::ActionDone { scope: "gws", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::VerifyGws => {
            let res = engine::verify_gws(port);
            let _ = tx.send(WorkerEvent::GwsVerify(res));
        }
        AppAction::ReconnectWhatsApp => {
            let res = engine::reconnect_whatsapp(port).map(|_| "Requested fresh WhatsApp session".into());
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::RequestPairingCode(phone) => {
            let res = engine::request_pairing_code(port, &phone)
                .map(|code| format!("Pairing code ready: {code}"));
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::UnlinkWhatsApp => {
            let res = engine::unlink_whatsapp(port)
                .map(|_| "Unlinked WhatsApp and wiped local message cache".into());
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
            let _ = tx.send(WorkerEvent::Chats(Vec::new()));
        }
        AppAction::ToggleChatMute { jid, muted } => {
            let res = engine::set_chat_muted(port, &jid, muted)
                .map(|_| if muted { "Muted group from daily briefs".into() } else { "Included group in daily briefs".into() });
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            if let Ok(chats) = engine::fetch_chats(port) {
                let _ = tx.send(WorkerEvent::Chats(chats));
            }
        }
        AppAction::ToggleBlockAllGroups(enabled) => {
            let res = engine::set_block_all_groups_default(port, enabled).map(|_| {
                if enabled {
                    "All WhatsApp groups are now blocked from sending by default".into()
                } else {
                    "Global group send block disabled (per-chat blocklist still active)".into()
                }
            });
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            if let Ok(gr) = engine::fetch_guardrails(port) {
                let _ = tx.send(WorkerEvent::Guardrails(gr));
            }
        }
        AppAction::ToggleSendBlocked { jid, name, blocked } => {
            let msg = if blocked {
                format!("Blocked sending to {name} via Claude/Codex")
            } else {
                format!("Removed {name} from Send Blocklist")
            };
            let res = engine::set_send_blocked(port, &jid, &name, blocked).map(|_| msg);
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            if let Ok(chats) = engine::fetch_chats(port) {
                let _ = tx.send(WorkerEvent::Chats(chats));
            }
            if let Ok(gr) = engine::fetch_guardrails(port) {
                let _ = tx.send(WorkerEvent::Guardrails(gr));
            }
        }
        AppAction::ToggleGroupSendAllowed { jid, allowed } => {
            let msg = if allowed {
                "Enabled sending to this specific WhatsApp group".into()
            } else {
                "Revoked sending permission for this WhatsApp group".into()
            };
            let res = engine::set_group_send_allowed(port, &jid, allowed).map(|_| msg);
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wa", result: res });
            if let Ok(chats) = engine::fetch_chats(port) {
                let _ = tx.send(WorkerEvent::Chats(chats));
            }
            if let Ok(gr) = engine::fetch_guardrails(port) {
                let _ = tx.send(WorkerEvent::Guardrails(gr));
            }
        }
        AppAction::WireVsCode(target) => {
            let res = engine::wire_vscode(port, &target);
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wire", result: res });
            let _ = tx.send(WorkerEvent::Status(engine::fetch_status(port)));
        }
        AppAction::ExportSkillBundle => {
            let picked = rfd::FileDialog::new()
                .set_title("Choose destination folder for BriefDesk skill bundle")
                .pick_folder();
            let res = match picked {
                Some(dir) => engine::export_skill_bundle(port, &dir.to_string_lossy()),
                None => Err("Export cancelled".into()),
            };
            let _ = tx.send(WorkerEvent::ActionDone { scope: "wire", result: res });
        }
    });
}

fn apply_theme(cx: &mut App, dark: bool) {
    let mode = if dark { ThemeMode::Dark } else { ThemeMode::Light };
    Theme::change(mode, None, cx);
    cx.refresh_windows();
}

struct MainView;

impl Render for MainView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let st = cx.global::<AppState>();
        let p = if st.cfg.dark_mode { Pal::dark() } else { Pal::light() };
        let current_page = st.page;
        let dark_mode = st.cfg.dark_mode;
        let toast = st
            .toast
            .as_ref()
            .filter(|t| t.at.elapsed() < Duration::from_secs(5))
            .cloned();

        let nav_item = |page: Page, icon_name: &str, label: &str, badge: Option<(&str, Tone)>| {
            let active = current_page == page;
            div()
                .id(ui::sid(format!("nav-{label}")))
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .h(px(36.))
                .px(px(10.))
                .rounded(px(8.))
                .cursor_pointer()
                .bg(if active { p.accent_soft } else { ui::ca(0x00000000) })
                .text_color(if active { p.accent_text } else { p.text2 })
                .hover(move |s| s.bg(if active { p.accent_soft } else { p.surface2 }))
                .on_click(move |_, _, cx| go(cx, page))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(9.))
                        .child(ui::icon(icon_name, 15., if active { p.accent_text } else { p.text3 }))
                        .child(
                            div()
                                .text_size(px(13.))
                                .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                .child(label.to_string()),
                        ),
                )
                .when_some(badge, |d, (b_lbl, b_tone)| {
                    d.child(ui::pill(&p, b_tone, b_lbl.to_string(), false))
                })
        };

        let gws_ok = st
            .status
            .as_ref()
            .map(|s| s.gws.is_ready())
            .unwrap_or(false);
        let wa_state = st
            .status
            .as_ref()
            .map(|s| s.whatsapp.state.as_str())
            .unwrap_or("...");
        let wa_badge = if wa_state == "connected" {
            Some(("Live", Tone::Ok))
        } else if wa_state == "qr_ready" {
            Some(("QR", Tone::Info))
        } else {
            Some(("Off", Tone::Warn))
        };

        let content = match current_page {
            Page::Overview => views::render_overview(&p, st),
            Page::GoogleWorkspace => views::render_gws_wizard(&p, st),
            Page::WhatsApp => {
                // Clone lightweight snapshot to satisfy borrow checker when text_input mutates App
                let snap_cfg = st.cfg.clone();
                let snap_status = st.status.clone();
                let snap_chats = st.chats.clone();
                let snap_guardrails = st.guardrails.clone();
                let snap_chat_filter = st.chat_filter.clone();
                let snap_phone = st.phone_input.clone();
                let snap_busy_wa = st.busy_wa;
                let mut temp_dummy = AppState {
                    cfg: snap_cfg,
                    page: current_page,
                    demo_mode: st.demo_mode,
                    autostart: st.autostart,
                    engine_online: st.engine_online,
                    engine_error: st.engine_error.clone(),
                    status: snap_status,
                    chats: snap_chats,
                    guardrails: snap_guardrails,
                    chat_filter: snap_chat_filter,
                    logs: Vec::new(),
                    preview: None,
                    gws_verify: None,
                    phone_input: snap_phone,
                    busy_preview: false,
                    busy_gws: false,
                    busy_wa: snap_busy_wa,
                    busy_wire: false,
                    toast: None,
                    worker_rx: mpsc::channel().1,
                    worker_tx: mpsc::channel().0,
                };
                let _ = &mut temp_dummy;
                views::render_whatsapp(window, cx, &p, &temp_dummy)
            }
            Page::VsCodeSkills => views::render_vscode_skills(&p, st),
        };

        let sidebar = div()
            .w(px(230.))
            .flex_none()
            .h_full()
            .bg(p.side)
            .border_r_1()
            .border_color(p.line)
            .p(px(14.))
            .flex()
            .flex_col()
            .justify_between()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(16.))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(10.))
                            .px(px(6.))
                            .child(
                                img(ImageSource::Image(brand_icon_image()))
                                    .size(px(32.))
                                    .flex_none(),
                            )
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .child(
                                        div()
                                            .text_size(px(15.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(p.text)
                                            .child("BriefDesk"),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(11.))
                                            .text_color(p.text3)
                                            .child(format!("v{} · Read-Only", env!("CARGO_PKG_VERSION"))),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(4.))
                            .child(nav_item(Page::Overview, "activity", "Overview", None))
                            .child(nav_item(
                                Page::GoogleWorkspace,
                                "calendar",
                                "Google Workspace",
                                Some(if gws_ok { ("OK", Tone::Ok) } else { ("Setup", Tone::Warn) }),
                            ))
                            .child(nav_item(Page::WhatsApp, "message-square", "WhatsApp", wa_badge))
                            .child(nav_item(Page::VsCodeSkills, "terminal", "VS Code & Skills", None)),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .border_t_1()
                    .border_color(p.line)
                    .pt(px(12.))
                    .child(ui::btn(
                        &p,
                        "toggle-theme",
                        ui::BtnKind::Ghost,
                        Some(if dark_mode { "sun" } else { "moon" }),
                        if dark_mode { "Light Mode" } else { "Dark Mode" },
                        false,
                        |_, cx| {
                            let next = !cx.global::<AppState>().cfg.dark_mode;
                            cx.global_mut::<AppState>().cfg.dark_mode = next;
                            config::save_desktop_config(&cx.global::<AppState>().cfg);
                            apply_theme(cx, next);
                        },
                    ))
                    .child(
                        div()
                            .px(px(6.))
                            .text_size(px(11.))
                            .text_color(p.text3)
                            .child("Close minimizes to tray. Use tray menu to quit."),
                    ),
            );

        div()
            .size_full()
            .bg(p.bg)
            .font_family(ui::sans())
            .text_color(p.text)
            .flex()
            .flex_row()
            .child(sidebar)
            .child(
                div()
                    .id(ui::sid("main-scroll"))
                    .flex_1()
                    .min_w(px(0.))
                    .h_full()
                    .overflow_y_scroll()
                    .overflow_x_hidden()
                    .p(px(24.))
                    .child(div().w_full().min_w(px(0.)).child(content))
                    .when_some(toast, |d, t| {
                        let (fg, bg) = p.tone(t.tone);
                        d.child(
                            div()
                                .mt(px(16.))
                                .p(px(12.))
                                .rounded(px(8.))
                                .bg(bg)
                                .border_1()
                                .border_color(fg)
                                .text_color(fg)
                                .text_size(px(12.5))
                                .child(t.text),
                        )
                    }),
            )
    }
}

pub fn show_main_window(cx: &mut App) {
    if let Some(h) = cx.global::<MainWindow>().0
        && h.update(cx, |_, win, _| win.activate_window()).is_ok()
    {
        return;
    }

    let opts = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
            None,
            size(px(1080.), px(740.)),
            cx,
        ))),
        window_min_size: Some(size(px(840.), px(580.))),
        titlebar: Some(TitlebarOptions {
            title: Some("BriefDesk".into()),
            appears_transparent: false,
            traffic_light_position: None,
        }),
        app_id: Some("dev.briefdesk.app".into()),
        window_background: WindowBackgroundAppearance::Opaque,
        ..Default::default()
    };

    match gpui_kit::open_window(opts, cx, |window, cx| {
        // Always minimize to tray on close (zero popup prompt)
        window.on_window_should_close(cx, |_win, _cx| true);
        cx.new(|_| MainView)
    }) {
        Ok((h, _)) => {
            cx.global_mut::<MainWindow>().0 = Some(h);
            cx.activate(true);
        }
        Err(e) => eprintln!("briefdesk: failed opening window: {e}"),
    }
}

fn bind_shortcuts(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("ctrl-1", GoOverview, None),
        KeyBinding::new("ctrl-2", GoGws, None),
        KeyBinding::new("ctrl-3", GoWhatsApp, None),
        KeyBinding::new("ctrl-4", GoVsCode, None),
        KeyBinding::new("ctrl-r", RefreshAll, None),
        KeyBinding::new("ctrl-q", QuitApp, None),
    ]);
    cx.on_action(|_: &GoOverview, cx| go(cx, Page::Overview));
    cx.on_action(|_: &GoGws, cx| go(cx, Page::GoogleWorkspace));
    cx.on_action(|_: &GoWhatsApp, cx| go(cx, Page::WhatsApp));
    cx.on_action(|_: &GoVsCode, cx| go(cx, Page::VsCodeSkills));
    cx.on_action(|_: &RefreshAll, cx| dispatch_action(cx, AppAction::RefreshStatus));
    cx.on_action(|_: &QuitApp, cx| {
        engine::shutdown_engine();
        cx.quit();
    });
}

fn start_ui_loop(cx: &mut App) {
    cx.spawn(async move |cx| {
        let mut last_poll = Instant::now() - Duration::from_secs(10);
        loop {
            cx.background_executor()
                .timer(Duration::from_millis(120))
                .await;

            let _ = cx.update(|cx| {
                if SHOW_REQUESTED.swap(false, Ordering::SeqCst) {
                    show_main_window(cx);
                }

                // Poll tray icon & menu actions
                let actions = cx
                    .global::<TrayGlobal>()
                    .0
                    .as_ref()
                    .map(|t| t.poll())
                    .unwrap_or_default();
                for act in actions {
                    match act {
                        TrayAction::OpenWindow => show_main_window(cx),
                        TrayAction::RefreshNow => dispatch_action(cx, AppAction::RefreshStatus),
                        TrayAction::ToggleAutostart => {
                            let next = !cx.global::<AppState>().autostart;
                            match config::set_autostart(next) {
                                Ok(()) => {
                                    cx.global_mut::<AppState>().autostart = next;
                                    cx.global_mut::<AppState>().cfg.start_at_login = next;
                                    config::save_desktop_config(&cx.global::<AppState>().cfg);
                                    notify(
                                        cx,
                                        Tone::Ok,
                                        if next {
                                            "BriefDesk will start at Windows login"
                                        } else {
                                            "Removed BriefDesk from Windows login startup"
                                        },
                                    );
                                }
                                Err(e) => notify(cx, Tone::Err, format!("Autostart error: {e}")),
                            }
                        }
                        TrayAction::OpenDataFolder => config::open_folder(&config::data_dir()),
                        TrayAction::Quit => {
                            engine::shutdown_engine();
                            cx.quit();
                        }
                    }
                }

                // Drain worker channel
                let mut dirty = false;
                while let Ok(ev) = cx.global::<AppState>().worker_rx.try_recv() {
                    dirty = true;
                    match ev {
                        WorkerEvent::Status(res) => match res {
                            Ok(status) => {
                                let st = cx.global_mut::<AppState>();
                                st.engine_online = true;
                                st.engine_error = None;
                                st.status = Some(status);
                            }
                            Err(err) => {
                                let st = cx.global_mut::<AppState>();
                                st.engine_online = false;
                                st.engine_error = Some(err);
                            }
                        },
                        WorkerEvent::Chats(chats) => {
                            cx.global_mut::<AppState>().chats = chats;
                        }
                        WorkerEvent::Guardrails(gr) => {
                            cx.global_mut::<AppState>().guardrails = gr;
                        }
                        WorkerEvent::Logs(logs) => {
                            cx.global_mut::<AppState>().logs = logs;
                        }
                        WorkerEvent::BriefPreview(res) => {
                            cx.global_mut::<AppState>().busy_preview = false;
                            match res {
                                Ok(b) => {
                                    cx.global_mut::<AppState>().preview = Some(b);
                                    notify(cx, Tone::Ok, "Fetched live Today's Brief via BriefDesk engine");
                                }
                                Err(e) => notify(cx, Tone::Err, e),
                            }
                        }
                        WorkerEvent::GwsVerify(res) => {
                            cx.global_mut::<AppState>().busy_gws = false;
                            match res {
                                Ok(v) => {
                                    let ok = v.calendar.ok && v.gmail.ok;
                                    cx.global_mut::<AppState>().gws_verify = Some(v);
                                    notify(
                                        cx,
                                        if ok { Tone::Ok } else { Tone::Warn },
                                        if ok {
                                            "Google Workspace read-only probes passed!"
                                        } else {
                                            "Some Google Workspace probes reported errors"
                                        },
                                    );
                                }
                                Err(e) => notify(cx, Tone::Err, e),
                            }
                        }
                        WorkerEvent::ActionDone { scope, result } => {
                            let st = cx.global_mut::<AppState>();
                            match scope {
                                "gws" => st.busy_gws = false,
                                "wa" => st.busy_wa = false,
                                "wire" => st.busy_wire = false,
                                _ => {}
                            }
                            match result {
                                Ok(msg) => notify(cx, Tone::Ok, msg),
                                Err(err) => notify(cx, Tone::Err, err),
                            }
                        }
                    }
                }

                // Periodic background status refresh (skipped in static demo screenshot mode)
                if !cx.global::<AppState>().demo_mode {
                    let poll_interval = {
                        let st = cx.global::<AppState>();
                        let awaiting_qr = st
                            .status
                            .as_ref()
                            .map(|s| {
                                matches!(
                                    s.whatsapp.state.as_str(),
                                    "connecting" | "qr_ready" | "pairing_code"
                                )
                            })
                            .unwrap_or(true);
                        if awaiting_qr {
                            Duration::from_secs(2)
                        } else {
                            Duration::from_secs(6)
                        }
                    };
                    if last_poll.elapsed() >= poll_interval {
                        last_poll = Instant::now();
                        dispatch_action(cx, AppAction::RefreshStatus);
                    }
                }

                // Sync tray mood + tooltip
                let (mood, tip, autostart) = {
                    let st = cx.global::<AppState>();
                    let gws_ok = st
                        .status
                        .as_ref()
                        .map(|s| s.gws.is_ready())
                        .unwrap_or(false);
                    let wa_ok = st
                        .status
                        .as_ref()
                        .map(|s| s.whatsapp.state == "connected")
                        .unwrap_or(false);
                    let m = if !st.engine_online {
                        if st.status.is_some() {
                            TrayMood::Offline
                        } else {
                            TrayMood::Starting
                        }
                    } else if gws_ok && wa_ok {
                        TrayMood::Ready
                    } else {
                        TrayMood::NeedsSetup
                    };
                    let t = format!(
                        "BriefDesk — GWS: {} | WhatsApp: {}",
                        if gws_ok { "Ready" } else { "Setup" },
                        st.status
                            .as_ref()
                            .map(|s| s.whatsapp.state.as_str())
                            .unwrap_or("starting")
                    );
                    (m, t, st.autostart)
                };
                if let Some(tray) = cx.global_mut::<TrayGlobal>().0.as_mut() {
                    tray.sync(mood, &tip, autostart);
                }

                if dirty {
                    cx.refresh_windows();
                }
            });
        }
    })
    .detach();
}

fn build_demo_state(page: Page) -> (EngineStatus, BriefPreview, GwsVerifyResult, Vec<ChatItem>, Vec<String>) {
    let gws = GwsAuthStatus {
        installed: true,
        binary_path: Some(r"C:\Users\alex\AppData\Roaming\npm\node_modules\@googleworkspace\cli\bin\gws.exe".into()),
        authenticated: true,
        token_valid: true,
        user: Some("alex.morgan@meridiangroup.example".into()),
        project_id: Some("meridian-workspace".into()),
        scopes: vec![
            "calendar.readonly".into(),
            "gmail.readonly".into(),
            "tasks.readonly".into(),
            "drive.readonly".into(),
        ],
        client_config_path: r"C:\Users\alex\.config\gws\client_secret.json".into(),
        client_config_exists: true,
        error: None,
    };

    let wa = if page == Page::WhatsApp {
        WaStatusSnapshot {
            state: "qr_ready".into(),
            qr: Some("2@MeridianGroupSampleLinkedDeviceQRPayloadForBriefDeskShowcase0123456789ABCDEF".into()),
            qr_generated_at: Some(1_765_860_000_000),
            pairing_code: None,
            phone_number: None,
            self_name: None,
            self_jid: None,
            connected_since: None,
            last_error: None,
            stats: StoreStats::default(),
        }
    } else {
        WaStatusSnapshot {
            state: "connected".into(),
            qr: None,
            qr_generated_at: None,
            pairing_code: None,
            phone_number: None,
            self_name: Some("Alex Morgan".into()),
            self_jid: Some("15550101234@s.whatsapp.net".into()),
            connected_since: Some(1_765_850_000_000),
            last_error: None,
            stats: StoreStats {
                chat_count: 148,
                message_count: 4210,
                unread_chat_count: 3,
                unread_message_total: 6,
            },
        }
    };

    let status = EngineStatus {
        version: env!("CARGO_PKG_VERSION").into(),
        mcp_url: "http://127.0.0.1:4829/mcp".into(),
        data_dir: r"C:\Users\alex\AppData\Local\BriefDesk".into(),
        prereqs: OnboardingPrereqs {
            node_installed: true,
            node_version: Some("v24.22.3".into()),
            npm_installed: true,
            gcloud_installed: true,
            gws_status: gws.clone(),
        },
        gws,
        whatsapp: wa,
        vscode: Some(VsCodeAgentsStatus {
            claude_installed: true,
            claude_cli_found: true,
            claude_wired: true,
            codex_installed: true,
            codex_wired: true,
            claude_commands_dir: r"C:\Users\alex\.claude\commands".into(),
            codex_skills_dir: r"C:\Users\alex\.codex\skills".into(),
            codex_config_path: r"C:\Users\alex\.codex\config.toml".into(),
        }),
    };

    let preview = BriefPreview {
        generated_at: "2026-12-16T09:00:00Z".into(),
        calendar: BriefCalendarSection {
            count: 3,
            events: vec![
                CalendarPreviewEvent {
                    summary: "Platform Standup (Engineering)".into(),
                    start: "09:30 AM".into(),
                    end: "09:50 AM".into(),
                    location: Some("Google Meet".into()),
                },
                CalendarPreviewEvent {
                    summary: "Q1 Release Architecture Review".into(),
                    start: "11:30 AM".into(),
                    end: "12:15 PM".into(),
                    location: Some("Google Meet".into()),
                },
                CalendarPreviewEvent {
                    summary: "Design Sync — Meridian Mobile".into(),
                    start: "03:00 PM".into(),
                    end: "03:45 PM".into(),
                    location: Some("Room 4B".into()),
                },
            ],
        },
        emails: BriefEmailsSection {
            unread_estimate: 12,
            messages: vec![
                EmailPreviewItem {
                    id: "m1".into(),
                    from: "Priya Nair".into(),
                    subject: "Sign-off needed: v2.4 rollout checklist".into(),
                    date: "08:42 AM".into(),
                },
                EmailPreviewItem {
                    id: "m2".into(),
                    from: "Jordan Lee".into(),
                    subject: "Updated latency benchmarks for India relay".into(),
                    date: "08:15 AM".into(),
                },
                EmailPreviewItem {
                    id: "m3".into(),
                    from: "Finance Ops".into(),
                    subject: "AWS reserved instance renewal summary".into(),
                    date: "Yesterday".into(),
                },
            ],
        },
        tasks: BriefTasksSection { count: 4 },
        whatsapp: BriefWaSection {
            unread_chat_count: 3,
            unread_message_total: 6,
            direct_messages: vec![WaUnreadPreview {
                chat_name: "Rohan Verma".into(),
                unread_count: 2,
                waiting_minutes: 18,
            }],
            groups: vec![],
        },
    };

    let verify = GwsVerifyResult {
        calendar: ProbeResult { ok: true, count: Some(3), error: None },
        gmail: ProbeResult { ok: true, count: Some(12), error: None },
        tasks: ProbeResult { ok: true, count: Some(4), error: None },
    };

    let logs = vec![
        "[09:00:01] BriefDesk engine starting (port=4829, read-only=true)".into(),
        "[09:00:01] Listening on http://127.0.0.1:4829 (MCP: /mcp)".into(),
        "[09:00:02] Reused existing gws CLI session (alex.morgan@meridiangroup.example)".into(),
        "[09:00:03] WhatsApp Linked Device connected as Alex Morgan.".into(),
        "[09:00:04] WhatsApp history sync: 148 chats, 4210 messages cached.".into(),
        "[09:00:05] Wired Claude Code MCP & Codex MCP (/today, /pending, /brief).".into(),
    ];

    (status, preview, verify, Vec::new(), logs)
}

fn main() {
    config::enable_dpi_awareness();
    let args: Vec<String> = std::env::args().collect();
    let background = args.iter().any(|a| a == "--background");
    let demo_mode = args.iter().any(|a| a == "--demo-state");
    let initial_page = args
        .iter()
        .find_map(|a| a.strip_prefix("--page="))
        .map(|p| match p {
            "gws" => Page::GoogleWorkspace,
            "whatsapp" => Page::WhatsApp,
            "vscode" => Page::VsCodeSkills,
            _ => Page::Overview,
        })
        .unwrap_or(Page::Overview);

    let _mutex_guard = if demo_mode {
        None
    } else {
        let lock = match SingleInstanceLock::acquire(DEFAULT_IPC_PORT) {
            Ok(l) => l,
            Err(()) => {
                if !background {
                    SingleInstanceLock::notify_existing(DEFAULT_IPC_PORT, "show");
                }
                return;
            }
        };
        let (guard, listener_opt) = lock.split();
        if let Some(listener) = listener_opt {
            std::thread::spawn(move || {
                for _conn in listener.incoming().flatten() {
                    SHOW_REQUESTED.store(true, Ordering::SeqCst);
                }
            });
        }
        Some(guard)
    };

    let cfg = if demo_mode {
        DesktopConfig::default()
    } else {
        config::load_desktop_config()
    };
    let autostart = if demo_mode {
        true
    } else {
        config::sync_autostart_on_boot(&cfg)
    };
    let initial_engine_err = if demo_mode {
        None
    } else {
        engine::ensure_engine_spawned(cfg.engine_port).err()
    };

    let (worker_tx, worker_rx) = mpsc::channel::<WorkerEvent>();

    application()
        .with_assets(assets::AllAssets)
        .run(move |cx| {
            init(cx);
            cx.set_quit_mode(if demo_mode {
                QuitMode::LastWindowClosed
            } else {
                QuitMode::Explicit
            });

            let tray = if demo_mode { None } else { Tray::new(autostart) };
            let dark_mode = cfg.dark_mode;

            let (status, preview, gws_verify, chats, logs, engine_online) = if demo_mode {
                let (s, pr, v, ch, lg) = build_demo_state(initial_page);
                (Some(s), Some(pr), Some(v), ch, lg, true)
            } else {
                (None, None, None, Vec::new(), Vec::new(), false)
            };

            cx.set_global(AppState {
                cfg,
                page: initial_page,
                demo_mode,
                autostart,
                engine_online,
                engine_error: initial_engine_err,
                status,
                chats,
                guardrails: WaGuardrailsState {
                    block_all_groups_default: true,
                    downloads_dir: config::data_dir().join("downloads").to_string_lossy().to_string(),
                    ..Default::default()
                },
                chat_filter: String::new(),
                logs,
                preview,
                gws_verify,
                phone_input: String::new(),
                busy_preview: false,
                busy_gws: false,
                busy_wa: false,
                busy_wire: false,
                toast: None,
                worker_rx,
                worker_tx,
            });
            cx.set_global(TrayGlobal(tray));
            cx.set_global(MainWindow(None));

            bind_shortcuts(cx);
            apply_theme(cx, dark_mode);
            start_ui_loop(cx);

            if !background {
                show_main_window(cx);
            }
        });
}
