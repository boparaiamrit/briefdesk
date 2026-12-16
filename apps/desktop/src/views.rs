//! The 4 main views of BriefDesk: Overview, Google Workspace Wizard, WhatsApp Linked Device, and VS Code & Skills.

use crate::config;
use crate::engine::BriefPreview;
use crate::qr_view::render_qr_card;
use crate::ui::{self, BtnKind, Pal, Tone};
use crate::{AppAction, AppState, Page, dispatch_action};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::*;
use std::rc::Rc;

fn status_card(
    p: &Pal,
    icon_name: &str,
    title: &str,
    tone: Tone,
    badge: &str,
    detail: &str,
    cta: Option<Stateful<Div>>,
) -> Div {
    let (fg, bg) = p.tone(tone);
    ui::card(p)
        .flex_1()
        .min_w(px(240.))
        .child(
            div()
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .size(px(32.))
                                .rounded(px(8.))
                                .bg(bg)
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(ui::icon(icon_name, 16., fg)),
                        )
                        .child(ui::h2(p, title.to_string())),
                )
                .child(ui::pill(p, tone, badge.to_string(), true)),
        )
        .child(div().text_size(px(12.5)).text_color(p.text2).child(detail.to_string()))
        .when_some(cta, |d, b| d.child(div().pt(px(4.)).flex().flex_row().child(b)))
}

pub fn render_overview(p: &Pal, st: &AppState) -> Div {
    let eng = st.status.as_ref();
    let gws_ok = eng.map(|s| s.gws.is_ready()).unwrap_or(false);
    let wa_state = eng.map(|s| s.whatsapp.state.as_str()).unwrap_or("starting");
    let wa_ok = wa_state == "connected";
    let claude_wired = eng.and_then(|s| s.vscode.as_ref()).map(|v| v.claude_wired).unwrap_or(false);
    let codex_wired = eng.and_then(|s| s.vscode.as_ref()).map(|v| v.codex_wired).unwrap_or(false);

    let gws_detail = if let Some(s) = eng {
        if gws_ok {
            format!(
                "Signed in as {} ({} scopes active)",
                s.gws.user.as_deref().unwrap_or("Google Account"),
                s.gws.scopes.len()
            )
        } else if s.gws.installed {
            "gws CLI detected — click Setup to finish OAuth sign-in.".into()
        } else {
            "gws CLI not installed yet — guided 4-step wizard ready.".into()
        }
    } else {
        "Connecting to local BriefDesk engine...".into()
    };

    let wa_detail = if let Some(s) = eng {
        if wa_ok {
            format!(
                "Connected ({}) · {} chats · {} unread",
                s.whatsapp.self_name.as_deref().unwrap_or("Linked Device"),
                s.whatsapp.stats.chat_count,
                s.whatsapp.stats.unread_chat_count
            )
        } else if wa_state == "qr_ready" {
            "QR code ready — open WhatsApp tab and scan once with your phone.".into()
        } else {
            format!("State: {wa_state} — open WhatsApp tab to link your phone.")
        }
    } else {
        "Starting local Baileys session holder...".into()
    };

    let mcp_detail = if st.engine_online {
        format!(
            "Read-only HTTP MCP on http://127.0.0.1:{}/mcp (Bearer auth)",
            st.cfg.engine_port
        )
    } else if let Some(err) = &st.engine_error {
        err.clone()
    } else {
        "Starting local engine daemon...".into()
    };

    let vscode_detail = format!(
        "Claude Code: {} · Codex: {} · Commands: /today /pending /brief",
        if claude_wired { "Wired" } else { "Not wired" },
        if codex_wired { "Wired" } else { "Not wired" },
    );

    let brief_card = render_brief_preview_card(p, st.preview.as_ref(), st.busy_preview);

    div()
        .flex()
        .flex_col()
        .gap(px(16.))
        .child(
            div()
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(ui::h1(p, "Daily Briefing Hub"))
                        .child(ui::muted(
                            p,
                            "Strictly read-only bridge between Google Workspace (gws), WhatsApp, and VS Code.",
                        )),
                )
                .child(ui::btn(
                    p,
                    "ov-refresh",
                    BtnKind::Secondary,
                    Some("refresh-cw"),
                    "Refresh",
                    false,
                    |_, cx| dispatch_action(cx, AppAction::RefreshStatus),
                )),
        )
        .child(
            div()
                .flex()
                .flex_row()
                .flex_wrap()
                .gap(px(12.))
                .child(status_card(
                    p,
                    "calendar",
                    "Google Workspace",
                    if gws_ok { Tone::Ok } else { Tone::Warn },
                    if gws_ok { "Connected" } else { "Needs Setup" },
                    &gws_detail,
                    Some(ui::btn(
                        p,
                        "ov-go-gws",
                        BtnKind::Secondary,
                        Some("log-in"),
                        if gws_ok { "Manage GWS" } else { "Open GWS Wizard" },
                        false,
                        |_, cx| crate::go(cx, Page::GoogleWorkspace),
                    )),
                ))
                .child(status_card(
                    p,
                    "message-square",
                    "WhatsApp Session",
                    if wa_ok {
                        Tone::Ok
                    } else if wa_state == "qr_ready" {
                        Tone::Info
                    } else {
                        Tone::Warn
                    },
                    if wa_ok {
                        "Linked"
                    } else if wa_state == "qr_ready" {
                        "Scan QR"
                    } else {
                        wa_state
                    },
                    &wa_detail,
                    Some(ui::btn(
                        p,
                        "ov-go-wa",
                        if wa_ok { BtnKind::Secondary } else { BtnKind::Primary },
                        Some("qr-code"),
                        if wa_ok { "Manage WhatsApp" } else { "Scan QR / Pair" },
                        false,
                        |_, cx| crate::go(cx, Page::WhatsApp),
                    )),
                )),
        )
        .child(
            div()
                .flex()
                .flex_row()
                .flex_wrap()
                .gap(px(12.))
                .child(status_card(
                    p,
                    "shield-check",
                    "Unified MCP Server",
                    if st.engine_online { Tone::Ok } else { Tone::Err },
                    if st.engine_online { "Read-Only Live" } else { "Offline" },
                    &mcp_detail,
                    None,
                ))
                .child(status_card(
                    p,
                    "terminal",
                    "VS Code & Skills",
                    if claude_wired || codex_wired { Tone::Ok } else { Tone::Warn },
                    if claude_wired && codex_wired {
                        "Both Wired"
                    } else if claude_wired || codex_wired {
                        "Partially Wired"
                    } else {
                        "Ready to Wire"
                    },
                    &vscode_detail,
                    Some(ui::btn(
                        p,
                        "ov-go-vscode",
                        if claude_wired && codex_wired {
                            BtnKind::Secondary
                        } else {
                            BtnKind::Primary
                        },
                        Some("plug"),
                        if claude_wired && codex_wired {
                            "Skills & MCP"
                        } else {
                            "Wire VS Code"
                        },
                        false,
                        |_, cx| crate::go(cx, Page::VsCodeSkills),
                    )),
                )),
        )
        .child(brief_card)
}

fn render_brief_preview_card(p: &Pal, preview: Option<&BriefPreview>, busy: bool) -> Div {
    let mut card = ui::card(p).child(
        div()
            .flex()
            .flex_row()
            .items_center()
            .justify_between()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(ui::h2(p, "Live Today Brief Preview"))
                    .child(ui::muted(
                        p,
                        "Tests the exact get_today_brief MCP tool payload before you invoke /today in VS Code.",
                    )),
            )
            .child(ui::btn(
                p,
                "ov-preview-brief",
                BtnKind::Primary,
                Some("sparkles"),
                if busy { "Fetching..." } else { "Preview Today's Brief" },
                busy,
                |_, cx| dispatch_action(cx, AppAction::FetchBriefPreview),
            )),
    );

    if let Some(b) = preview {
        card = card
            .child(
                div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .gap(px(10.))
                    .child(ui::pill(
                        p,
                        Tone::Info,
                        format!("{} meetings today", b.calendar.count),
                        false,
                    ))
                    .child(ui::pill(
                        p,
                        Tone::Accent,
                        format!("{} priority unread emails", b.emails.messages.len()),
                        false,
                    ))
                    .child(ui::pill(
                        p,
                        Tone::Ok,
                        format!("{} WhatsApp unread chats", b.whatsapp.unread_chat_count),
                        false,
                    ))
                    .child(ui::pill(
                        p,
                        Tone::Neutral,
                        format!("{} open tasks", b.tasks.count),
                        false,
                    )),
            )
            .when(!b.calendar.events.is_empty(), |d| {
                let items: Vec<Div> = b
                    .calendar
                    .events
                    .iter()
                    .take(4)
                    .map(|ev| {
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(8.))
                            .text_size(px(12.5))
                            .text_color(p.text2)
                            .child(ui::icon("calendar", 13., p.blue))
                            .child(format!("{} — {}", ev.start, ev.summary))
                    })
                    .collect();
                d.child(div().flex().flex_col().gap(px(4.)).children(items))
            })
            .when(!b.emails.messages.is_empty(), |d| {
                let items: Vec<Div> = b
                    .emails
                    .messages
                    .iter()
                    .take(4)
                    .map(|m| {
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(8.))
                            .text_size(px(12.5))
                            .text_color(p.text2)
                            .child(ui::icon("mail", 13., p.accent_text))
                            .child(format!("{} — {}", m.from, m.subject))
                    })
                    .collect();
                d.child(div().flex().flex_col().gap(px(4.)).children(items))
            });
    }

    card
}

pub fn render_gws_wizard(p: &Pal, st: &AppState) -> Div {
    let gws = st.status.as_ref().map(|s| &s.gws);
    let prereqs = st.status.as_ref().map(|s| &s.prereqs);
    let installed = gws.map(|g| g.installed).unwrap_or(false);
    let has_secret = gws.map(|g| g.client_config_exists).unwrap_or(false);
    let authed = gws.map(|g| g.is_ready()).unwrap_or(false);
    let gcloud = prereqs.map(|pr| pr.gcloud_installed).unwrap_or(false);

    let step_row = |num: &str, title: &str, done: bool, desc: String, actions: Div| {
        ui::card(p)
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(10.))
                            .child(
                                div()
                                    .size(px(26.))
                                    .rounded_full()
                                    .bg(if done { p.green_soft } else { p.surface3 })
                                    .text_color(if done { p.green } else { p.text2 })
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(if done { "✓".to_string() } else { num.to_string() }),
                            )
                            .child(ui::h2(p, title.to_string())),
                    )
                    .child(ui::pill(
                        p,
                        if done { Tone::Ok } else { Tone::Warn },
                        if done { "Ready" } else { "Pending" },
                        true,
                    )),
            )
            .child(div().text_size(px(12.5)).text_color(p.text2).child(desc))
            .child(actions)
    };

    let s1_desc = if installed {
        format!(
            "gws CLI detected at {}",
            gws.and_then(|g| g.binary_path.as_deref()).unwrap_or("PATH")
        )
    } else {
        "Install the official Google Workspace CLI (`@googleworkspace/cli`) globally via npm.".into()
    };

    let s2_desc = if has_secret {
        format!(
            "OAuth client credentials found at {}",
            gws.map(|g| g.client_config_path.as_str()).unwrap_or("~/.config/gws/client_secret.json")
        )
    } else {
        "Create a Desktop OAuth Client in Google Cloud Console (enable Gmail, Calendar, Tasks APIs, add yourself as test user, download JSON), then import it below.".into()
    };

    let s3_desc = if authed {
        format!(
            "Reusing existing gws session: {} ({} scopes granted — zero re-login needed!).",
            gws.and_then(|g| g.user.as_deref()).unwrap_or("Connected"),
            gws.map(|g| g.scopes.len()).unwrap_or(0)
        )
    } else {
        "Sign in once via your browser (`gws auth login`) with strictly read-only Calendar, Gmail, and Tasks scopes.".into()
    };

    let verify_line = if let Some(v) = &st.gws_verify {
        format!(
            "Calendar: {} ({}) · Gmail: {} ({}) · Tasks: {} ({})",
            if v.calendar.ok { "PASS" } else { "FAIL" },
            v.calendar.count.unwrap_or(0),
            if v.gmail.ok { "PASS" } else { "FAIL" },
            v.gmail.count.unwrap_or(0),
            if v.tasks.ok { "PASS" } else { "FAIL" },
            v.tasks.count.unwrap_or(0),
        )
    } else {
        "Run a live read-only check against Calendar, Gmail, and Google Tasks.".into()
    };

    div()
        .flex()
        .flex_col()
        .gap(px(14.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(ui::h1(p, "Google Workspace Onboarding (gws CLI)"))
                .child(ui::muted(
                    p,
                    "Automatically reuses an already authenticated gws CLI login, or guides new setups end-to-end.",
                )),
        )
        .child(step_row(
            "1",
            "Install gws CLI",
            installed,
            s1_desc,
            div().flex().flex_row().gap(px(8.)).child(ui::btn(
                p,
                "gws-install",
                if installed { BtnKind::Secondary } else { BtnKind::Primary },
                Some("download"),
                if st.busy_gws {
                    "Installing..."
                } else if installed {
                    "Reinstall / Update gws"
                } else {
                    "Install gws CLI"
                },
                st.busy_gws,
                |_, cx| dispatch_action(cx, AppAction::InstallGws),
            )),
        ))
        .child(step_row(
            "2",
            "Configure Google Cloud OAuth Client",
            has_secret,
            s2_desc,
            div()
                .flex()
                .flex_row()
                .flex_wrap()
                .gap(px(8.))
                .child(ui::btn(
                    p,
                    "gws-import-secret",
                    if has_secret { BtnKind::Secondary } else { BtnKind::Primary },
                    Some("folder-open"),
                    "Import client_secret.json",
                    st.busy_gws,
                    |_, cx| dispatch_action(cx, AppAction::ImportGwsSecret),
                ))
                .child(ui::btn(
                    p,
                    "gws-console",
                    BtnKind::Secondary,
                    Some("external-link"),
                    "Open Google Cloud Console",
                    false,
                    |_, _| config::open_url("https://console.cloud.google.com/apis/credentials"),
                ))
                .when(gcloud, |d| {
                    d.child(ui::pill(p, Tone::Info, "gcloud CLI detected (`gws auth setup` available)", false))
                }),
        ))
        .child(step_row(
            "3",
            "Authorize Google Account",
            authed,
            s3_desc,
            div().flex().flex_row().gap(px(8.)).child(ui::btn(
                p,
                "gws-login",
                if authed { BtnKind::Secondary } else { BtnKind::Primary },
                Some("log-in"),
                if st.busy_gws {
                    "Waiting for browser..."
                } else if authed {
                    "Re-authorize / Switch Account"
                } else {
                    "Authorize with Google"
                },
                st.busy_gws || !installed,
                |_, cx| dispatch_action(cx, AppAction::LaunchGwsLogin),
            )),
        ))
        .child(step_row(
            "4",
            "Verify Read-Only Access",
            st.gws_verify
                .as_ref()
                .map(|v| v.calendar.ok && v.gmail.ok)
                .unwrap_or(false),
            verify_line,
            div().flex().flex_row().gap(px(8.)).child(ui::btn(
                p,
                "gws-verify",
                BtnKind::Primary,
                Some("shield-check"),
                if st.busy_gws { "Checking..." } else { "Run Live Read Test" },
                st.busy_gws || !authed,
                |_, cx| dispatch_action(cx, AppAction::VerifyGws),
            )),
        ))
}

pub fn render_whatsapp(
    window: &mut Window,
    cx: &mut App,
    p: &Pal,
    st: &AppState,
) -> Div {
    let wa = st.status.as_ref().map(|s| &s.whatsapp);
    let state = wa.map(|w| w.state.as_str()).unwrap_or("disconnected");
    let connected = state == "connected";
    let qr_opt = wa.and_then(|w| w.qr.as_deref());
    let pair_code_opt = wa.and_then(|w| w.pairing_code.as_deref());

    let phone_input_state = ui::text_input(
        window,
        cx,
        "wa-phone",
        &st.phone_input,
        "+91 98765 43210",
        Rc::new(|val, cx| {
            cx.global_mut::<AppState>().phone_input = val;
        }),
    );

    let chat_filter_state = ui::text_input(
        window,
        cx,
        "wa-chat-filter",
        &st.chat_filter,
        "Filter people or groups by name...",
        Rc::new(|val, cx| {
            cx.global_mut::<AppState>().chat_filter = val;
            cx.refresh_windows();
        }),
    );

    let mut root = div()
        .w_full()
        .min_w(px(0.))
        .flex()
        .flex_col()
        .gap(px(14.))
        .child(
            div()
                .w_full()
                .min_w(px(0.))
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .gap(px(12.))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(ui::h1(p, "WhatsApp Linked Device"))
                        .child(ui::muted(
                            p,
                            "Connects passively as its own Linked Device. Never sends replies or clears phone unread badges.",
                        )),
                )
                .child(ui::pill(
                    p,
                    if connected {
                        Tone::Ok
                    } else if state == "qr_ready" || state == "pairing_code" || state == "connecting" {
                        Tone::Info
                    } else {
                        Tone::Warn
                    },
                    if state == "connecting" {
                        "Connecting...".to_string()
                    } else {
                        state.to_string()
                    },
                    true,
                )),
        );

    if connected {
        let stats = wa.map(|w| &w.stats);
        root = root.child(
            ui::card(p)
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .child(ui::h2(
                            p,
                            format!(
                                "Connected as {}",
                                wa.and_then(|w| w.self_name.as_deref())
                                    .or_else(|| wa.and_then(|w| w.self_jid.as_deref()))
                                    .unwrap_or("WhatsApp Linked Device")
                            ),
                        ))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap(px(8.))
                                .child(ui::btn(
                                    p,
                                    "wa-reconnect",
                                    BtnKind::Secondary,
                                    Some("refresh-cw"),
                                    "Reconnect",
                                    st.busy_wa,
                                    |_, cx| dispatch_action(cx, AppAction::ReconnectWhatsApp),
                                ))
                                .child(ui::btn(
                                    p,
                                    "wa-unlink",
                                    BtnKind::Danger,
                                    Some("unlink"),
                                    "Unlink & Wipe",
                                    st.busy_wa,
                                    |_, cx| dispatch_action(cx, AppAction::UnlinkWhatsApp),
                                )),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .gap(px(10.))
                        .child(ui::pill(
                            p,
                            Tone::Neutral,
                            format!("{} chats synced", stats.map(|s| s.chat_count).unwrap_or(0)),
                            false,
                        ))
                        .child(ui::pill(
                            p,
                            Tone::Neutral,
                            format!("{} messages cached", stats.map(|s| s.message_count).unwrap_or(0)),
                            false,
                        ))
                        .child(ui::pill(
                            p,
                            Tone::Ok,
                            format!(
                                "{} unread chats ({} msgs)",
                                stats.map(|s| s.unread_chat_count).unwrap_or(0),
                                stats.map(|s| s.unread_message_total).unwrap_or(0)
                            ),
                            false,
                        )),
                ),
        );

        // 1. Human-Only Send Safety & Blocklist Card
        let block_all_groups = st.guardrails.block_all_groups_default;
        let filter_q = st.chat_filter.trim().to_ascii_lowercase();
        let filtered_chats: Vec<_> = st
            .chats
            .iter()
            .filter(|c| {
                filter_q.is_empty()
                    || c.name.to_ascii_lowercase().contains(&filter_q)
                    || c.phone.to_ascii_lowercase().contains(&filter_q)
                    || c.jid.to_ascii_lowercase().contains(&filter_q)
            })
            .take(30)
            .cloned()
            .collect();

        let blocklist_entries = st.guardrails.blocklist.clone();

        root = root.child(
            ui::card(p)
                .child(
                    div()
                        .w_full()
                        .min_w(px(0.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap(px(12.))
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(ui::h2(p, "Send Safety, Blocklist & Brief Noise Filter"))
                                .child(ui::muted(
                                    p,
                                    "Claude/Codex can NEVER send to blocked people/groups or modify this list. Every send still requires explicit confirmation.",
                                )),
                        )
                        .child(ui::btn(
                            p,
                            "wa-refresh-chats",
                            BtnKind::Secondary,
                            Some("refresh-cw"),
                            "Refresh",
                            false,
                            |_, cx| dispatch_action(cx, AppAction::RefreshChats),
                        )),
                )
                .child(
                    div()
                        .w_full()
                        .min_w(px(0.))
                        .p(px(10.))
                        .rounded(px(8.))
                        .bg(p.surface2)
                        .border_1()
                        .border_color(p.line)
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(
                                    div()
                                        .text_size(px(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(p.text)
                                        .child("Block ALL WhatsApp Groups from Sending by Default"),
                                )
                                .child(ui::muted(
                                    p,
                                    "When ON, Claude/Codex cannot message any group unless you explicitly allow that group below.",
                                )),
                        )
                        .child(ui::btn(
                            p,
                            "wa-toggle-block-groups",
                            if block_all_groups { BtnKind::Primary } else { BtnKind::Danger },
                            Some("shield-check"),
                            if block_all_groups { "ON · Groups Blocked" } else { "OFF · Groups Open" },
                            false,
                            move |_, cx| {
                                dispatch_action(cx, AppAction::ToggleBlockAllGroups(!block_all_groups));
                            },
                        )),
                )
                .when(!blocklist_entries.is_empty(), |d| {
                    d.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(6.))
                            .child(ui::muted(
                                p,
                                format!("Permanently Blocked from Sending ({}):", blocklist_entries.len()),
                            ))
                            .children(blocklist_entries.into_iter().enumerate().map(|(i, b)| {
                                let jid = b.jid.clone();
                                let name = b.name.clone();
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .justify_between()
                                    .px(px(10.))
                                    .py(px(6.))
                                    .rounded(px(8.))
                                    .bg(p.red_soft)
                                    .child(
                                        div()
                                            .flex()
                                            .flex_row()
                                            .items_center()
                                            .gap(px(8.))
                                            .child(ui::pill(
                                                p,
                                                Tone::Err,
                                                if b.is_group { "Group" } else { "Person" },
                                                false,
                                            ))
                                            .child(div().text_size(px(12.5)).text_color(p.text).child(b.name.clone())),
                                    )
                                    .child(ui::btn(
                                        p,
                                        &format!("wa-unblock-{i}"),
                                        BtnKind::Secondary,
                                        Some("x"),
                                        "Unblock",
                                        false,
                                        move |_, cx| {
                                            dispatch_action(
                                                cx,
                                                AppAction::ToggleSendBlocked {
                                                    jid: jid.clone(),
                                                    name: name.clone(),
                                                    blocked: false,
                                                },
                                            );
                                        },
                                    ))
                            })),
                    )
                })
                .child(div().w_full().min_w(px(0.)).child(ui::input_el(&chat_filter_state)))
                .when(filtered_chats.is_empty(), |d| {
                    d.child(ui::muted(p, "No matching chats synced yet. Click Refresh to load your chats."))
                })
                .children(filtered_chats.into_iter().enumerate().map(|(idx, ch)| {
                    let jid_mute = ch.jid.clone();
                    let next_muted = !ch.muted_in_brief;
                    let jid_block = ch.jid.clone();
                    let name_block = ch.name.clone();
                    let next_blocked = !ch.send_blocked;
                    let jid_allow = ch.jid.clone();
                    let next_group_allow = !ch.group_send_allowed;

                    div()
                        .w_full()
                        .min_w(px(0.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .py(px(6.))
                        .border_t_1()
                        .border_color(p.line)
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap(px(8.))
                                .child(ui::pill(
                                    p,
                                    if ch.is_group { Tone::Info } else { Tone::Neutral },
                                    if ch.is_group { "Group" } else { "DM" },
                                    false,
                                ))
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w(px(0.))
                                        .flex()
                                        .flex_col()
                                        .child(div().text_size(px(13.)).text_color(p.text).child(ch.name.clone()))
                                        .child(ui::muted(
                                            p,
                                            if !ch.is_group && !ch.phone.is_empty() && ch.phone != ch.name {
                                                format!("{} · {} unread", ch.phone, ch.unread_count)
                                            } else {
                                                format!("{} unread", ch.unread_count)
                                            },
                                        )),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .flex_none()
                                .gap(px(6.))
                                .when(ch.is_group && block_all_groups && !ch.send_blocked, |d| {
                                    d.child(ui::btn(
                                        p,
                                        &format!("wa-grp-allow-{idx}"),
                                        if ch.group_send_allowed { BtnKind::Primary } else { BtnKind::Secondary },
                                        Some("check"),
                                        if ch.group_send_allowed { "Group Send: ON" } else { "Allow Send" },
                                        false,
                                        move |_, cx| {
                                            dispatch_action(
                                                cx,
                                                AppAction::ToggleGroupSendAllowed {
                                                    jid: jid_allow.clone(),
                                                    allowed: next_group_allow,
                                                },
                                            );
                                        },
                                    ))
                                })
                                .child(ui::btn(
                                    p,
                                    &format!("wa-send-block-{idx}"),
                                    if ch.send_blocked { BtnKind::Danger } else { BtnKind::Secondary },
                                    Some("shield-check"),
                                    if ch.send_blocked { "Blocked" } else { "Block Send" },
                                    false,
                                    move |_, cx| {
                                        dispatch_action(
                                            cx,
                                            AppAction::ToggleSendBlocked {
                                                jid: jid_block.clone(),
                                                name: name_block.clone(),
                                                blocked: next_blocked,
                                            },
                                        );
                                    },
                                ))
                                .when(ch.is_group, |d| {
                                    d.child(ui::btn(
                                        p,
                                        &format!("wa-mute-{idx}"),
                                        if ch.muted_in_brief { BtnKind::Secondary } else { BtnKind::Ghost },
                                        Some(if ch.muted_in_brief { "volume-x" } else { "volume-2" }),
                                        if ch.muted_in_brief { "Muted" } else { "In Brief" },
                                        false,
                                        move |_, cx| {
                                            dispatch_action(
                                                cx,
                                                AppAction::ToggleChatMute {
                                                    jid: jid_mute.clone(),
                                                    muted: next_muted,
                                                },
                                            );
                                        },
                                    ))
                                }),
                        )
                })),
        );

        // 2. Safe Downloads Folder & Sent Message Audit Log Card
        let dl_dir_str = if st.guardrails.downloads_dir.is_empty() {
            config::data_dir().join("downloads").to_string_lossy().to_string()
        } else {
            st.guardrails.downloads_dir.clone()
        };
        let dl_dir_open = std::path::PathBuf::from(&dl_dir_str);
        let downloads_preview: Vec<_> = st.guardrails.downloads.iter().take(8).cloned().collect();
        let audit_preview: Vec<_> = st.guardrails.audit_log.iter().take(8).cloned().collect();

        root = root.child(
            ui::card(p)
                .child(
                    div()
                        .w_full()
                        .min_w(px(0.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(ui::h2(p, "Safe Downloads Folder & Send Audit Log"))
                                .child(ui::muted(p, format!("Downloads folder: {dl_dir_str}"))),
                        )
                        .child(ui::btn(
                            p,
                            "wa-open-downloads",
                            BtnKind::Secondary,
                            Some("folder-open"),
                            "Open Downloads Folder",
                            false,
                            move |_, _| config::open_folder(&dl_dir_open),
                        )),
                )
                .when(downloads_preview.is_empty(), |d| {
                    d.child(ui::muted(
                        p,
                        "No WhatsApp attachments downloaded yet. Ask Claude/Codex to download any file from a chat to save & recall it here.",
                    ))
                })
                .children(downloads_preview.into_iter().map(|f| {
                    let kb = (f.size_bytes + 1023) / 1024;
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .py(px(4.))
                        .border_t_1()
                        .border_color(p.line)
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .text_size(px(12.5))
                                .text_color(p.text)
                                .child(format!("{} ({} · {} KB)", f.file_name, f.chat_name, kb)),
                        )
                        .when(!f.warning.is_empty(), |d| {
                            d.child(ui::pill(p, Tone::Warn, "Quarantined", false))
                        })
                }))
                .when(!audit_preview.is_empty(), |d| {
                    d.child(div().h(px(1.)).bg(p.line))
                        .child(ui::muted(p, "Recent Send Audit Log:"))
                        .children(audit_preview.into_iter().map(|a| {
                            let tone = if a.status == "sent" { Tone::Ok } else { Tone::Err };
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .gap(px(8.))
                                .py(px(3.))
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w(px(0.))
                                        .text_size(px(12.))
                                        .text_color(p.text2)
                                        .child(format!("To {} — {}", a.recipient_name, a.body)),
                                )
                                .child(ui::pill(p, tone, a.status, false))
                        }))
                }),
        );
    } else {
        // QR Code + Phone Pairing Code linking card (cleanly centered, zero right-edge overflow)
        let qr_section = div()
            .w_full()
            .min_w(px(0.))
            .flex()
            .flex_row()
            .flex_wrap()
            .gap(px(20.))
            .items_center()
            .justify_center()
            .child(if let Some(qr) = qr_opt {
                render_qr_card(qr, 260.0)
            } else {
                div()
                    .w(px(260.))
                    .h(px(260.))
                    .flex_none()
                    .rounded(px(14.))
                    .bg(p.surface2)
                    .border_1()
                    .border_color(p.line2)
                    .p(px(16.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(10.))
                    .child(ui::icon("qr-code", 34., p.text3))
                    .child(ui::muted(
                        p,
                        if state == "connecting" {
                            "Completing WhatsApp handshake..."
                        } else {
                            "Click Refresh QR to connect"
                        },
                    ))
            })
            .child(
                div()
                    .flex_1()
                    .min_w(px(260.))
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(ui::h2(p, "Option 1 — Scan QR Code (Recommended)"))
                    .child(div().text_size(px(12.5)).text_color(p.text2).child(
                        "1. Open WhatsApp on your phone\n2. Go to Settings -> Linked Devices -> Link a Device\n3. Point your camera at the QR code — BriefDesk persists the session across restarts.",
                    ))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .flex_wrap()
                            .gap(px(8.))
                            .child(ui::btn(
                                p,
                                "wa-gen-qr",
                                BtnKind::Primary,
                                Some("refresh-cw"),
                                if st.busy_wa { "Connecting..." } else { "Refresh / Generate QR" },
                                st.busy_wa,
                                |_, cx| dispatch_action(cx, AppAction::ReconnectWhatsApp),
                            ))
                            .child(ui::btn(
                                p,
                                "wa-wipe-disc",
                                BtnKind::Danger,
                                Some("trash"),
                                "Reset Session",
                                st.busy_wa,
                                |_, cx| dispatch_action(cx, AppAction::UnlinkWhatsApp),
                            )),
                    )
                    .child(div().h(px(1.)).bg(p.line))
                    .child(ui::h2(p, "Option 2 — Link with 8-Digit Phone Code"))
                    .child(
                        div()
                            .w_full()
                            .min_w(px(0.))
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(8.))
                            .child(div().flex_1().min_w(px(0.)).child(ui::input_el(&phone_input_state)))
                            .child(ui::btn(
                                p,
                                "wa-pair-code",
                                BtnKind::Secondary,
                                Some("smartphone"),
                                "Get Code",
                                st.busy_wa,
                                |_, cx| {
                                    let phone = cx.global::<AppState>().phone_input.clone();
                                    dispatch_action(cx, AppAction::RequestPairingCode(phone));
                                },
                            )),
                    )
                    .when_some(pair_code_opt, |d, code| {
                        let code_copy = code.to_string();
                        d.child(
                            div()
                                .p(px(12.))
                                .rounded(px(10.))
                                .bg(p.accent_soft)
                                .border_1()
                                .border_color(p.accent)
                                .flex()
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .font_family(ui::MONO)
                                        .text_size(px(22.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(p.accent_text)
                                        .child(code.to_string()),
                                )
                                .child(ui::btn(
                                    p,
                                    "wa-copy-code",
                                    BtnKind::Secondary,
                                    Some("copy"),
                                    "Copy",
                                    false,
                                    move |_, cx| {
                                        if let Ok(mut cb) = arboard::Clipboard::new() {
                                            let _ = cb.set_text(code_copy.clone());
                                            crate::notify(cx, Tone::Ok, "Copied pairing code");
                                        }
                                    },
                                )),
                        )
                    })
                    .when_some(wa.and_then(|w| w.last_error.as_deref()), |d, err| {
                        d.child(div().text_size(px(12.)).text_color(p.amber).child(err.to_string()))
                    }),
            );

        root = root.child(ui::card(p).child(qr_section));
    }

    root
}

pub fn render_vscode_skills(p: &Pal, st: &AppState) -> Div {
    let vs = st.status.as_ref().and_then(|s| s.vscode.as_ref());
    let claude_wired = vs.map(|v| v.claude_wired).unwrap_or(false);
    let codex_wired = vs.map(|v| v.codex_wired).unwrap_or(false);
    let port = st.cfg.engine_port;

    let mcp_snippet = format!(
        "[mcp_servers.briefdesk]\nurl = \"http://127.0.0.1:{port}/mcp\"\n[mcp_servers.briefdesk.http_headers]\nAuthorization = \"Bearer <from %LOCALAPPDATA%\\BriefDesk\\auth-token>\""
    );

    div()
        .flex()
        .flex_col()
        .gap(px(14.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(ui::h1(p, "VS Code MCP & Distributable Skills"))
                .child(ui::muted(
                    p,
                    "Wire BriefDesk into Claude Code and OpenAI Codex with /today, /pending, and /brief slash commands.",
                )),
        )
        .child(
            ui::card(p)
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .child(ui::h2(p, "One-Click VS Code Wiring"))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap(px(8.))
                                .child(ui::pill(
                                    p,
                                    if claude_wired { Tone::Ok } else { Tone::Warn },
                                    if claude_wired { "Claude Code: Wired" } else { "Claude Code: Pending" },
                                    true,
                                ))
                                .child(ui::pill(
                                    p,
                                    if codex_wired { Tone::Ok } else { Tone::Warn },
                                    if codex_wired { "Codex: Wired" } else { "Codex: Pending" },
                                    true,
                                )),
                        ),
                )
                .child(div().text_size(px(12.5)).text_color(p.text2).child(
                    "Registers the local Bearer-protected HTTP MCP server (`briefdesk`) and installs `/today`, `/pending`, `/brief`, and the `briefdesk` skill cleanly without disturbing existing config.",
                ))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .gap(px(8.))
                        .child(ui::btn(
                            p,
                            "wire-both",
                            BtnKind::Primary,
                            Some("zap"),
                            if st.busy_wire { "Wiring..." } else { "Wire Both (Claude Code + Codex)" },
                            st.busy_wire,
                            |_, cx| dispatch_action(cx, AppAction::WireVsCode("both".into())),
                        ))
                        .child(ui::btn(
                            p,
                            "wire-claude",
                            BtnKind::Secondary,
                            Some("terminal"),
                            "Wire Claude Code",
                            st.busy_wire,
                            |_, cx| dispatch_action(cx, AppAction::WireVsCode("claude".into())),
                        ))
                        .child(ui::btn(
                            p,
                            "wire-codex",
                            BtnKind::Secondary,
                            Some("code"),
                            "Wire Codex",
                            st.busy_wire,
                            |_, cx| dispatch_action(cx, AppAction::WireVsCode("codex".into())),
                        )),
                ),
        )
        .child(
            ui::card(p)
                .child(ui::h2(p, "Share / Release Skill Bundle"))
                .child(ui::muted(
                    p,
                    "Exports a clean, 100% PII-free `briefdesk-skill-bundle/` folder with `install-skill.ps1` ready for teammates or GitHub.",
                ))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .gap(px(8.))
                        .child(ui::btn(
                            p,
                            "export-bundle",
                            BtnKind::Secondary,
                            Some("download"),
                            "Export Skill Bundle...",
                            st.busy_wire,
                            |_, cx| dispatch_action(cx, AppAction::ExportSkillBundle),
                        ))
                        .child(ui::btn(
                            p,
                            "copy-mcp",
                            BtnKind::Secondary,
                            Some("copy"),
                            "Copy MCP Config",
                            false,
                            move |_, cx| {
                                let token = config::read_auth_token().unwrap_or_else(|| "<token>".into());
                                let full = format!(
                                    "[mcp_servers.briefdesk]\nurl = \"http://127.0.0.1:{port}/mcp\"\n[mcp_servers.briefdesk.http_headers]\nAuthorization = \"Bearer {token}\"\n"
                                );
                                if let Ok(mut cb) = arboard::Clipboard::new() {
                                    let _ = cb.set_text(full);
                                    crate::notify(cx, Tone::Ok, "Copied authenticated MCP config");
                                }
                            },
                        ))
                        .child(ui::btn(
                            p,
                            "open-data-dir",
                            BtnKind::Ghost,
                            Some("folder-open"),
                            "Open Data Folder",
                            false,
                            |_, _| config::open_folder(&config::data_dir()),
                        )),
                )
                .child(ui::code_block(
                    p,
                    &mcp_snippet.lines().map(String::from).collect::<Vec<_>>(),
                    "",
                )),
        )
        .child(
            ui::card(p)
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .child(ui::h2(p, "Engine Diagnostics & Logs"))
                        .child(ui::btn(
                            p,
                            "refresh-logs",
                            BtnKind::Ghost,
                            Some("refresh-cw"),
                            "Reload Logs",
                            false,
                            |_, cx| dispatch_action(cx, AppAction::RefreshLogs),
                        )),
                )
                .child(ui::code_block(p, &st.logs, "Waiting for BriefDesk engine logs...")),
        )
}
