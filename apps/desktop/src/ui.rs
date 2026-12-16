//! BriefDesk design tokens, verified gpui-kit icons, and reusable UI primitives.

use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::*;
use std::rc::Rc;

pub const MONO: &str = "JetBrains Mono";

/// Every icon referenced anywhere in BriefDesk — verified by unit test against gpui-kit-assets.
#[cfg_attr(not(test), allow(dead_code))]
pub const ALL_USED_ICONS: &[&str] = &[
    "activity",
    "bell",
    "calendar",
    "check",
    "circle-alert",
    "circle-check",
    "code",
    "copy",
    "download",
    "external-link",
    "folder-open",
    "info",
    "log-in",
    "mail",
    "message-square",
    "moon",
    "plug",
    "qr-code",
    "refresh-cw",
    "shield-check",
    "smartphone",
    "sparkles",
    "sun",
    "terminal",
    "trash",
    "triangle-alert",
    "unlink",
    "volume-2",
    "volume-x",
    "x",
    "zap",
];

pub fn sans() -> &'static str {
    static F: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
    F.get_or_init(|| {
        if cfg!(windows) {
            let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
            if std::path::Path::new(&windir)
                .join("Fonts")
                .join("SegUIVar.ttf")
                .exists()
            {
                "Segoe UI Variable Text"
            } else {
                "Segoe UI"
            }
        } else {
            "Inter"
        }
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tone {
    Ok,
    Warn,
    Err,
    Info,
    Accent,
    Neutral,
}

#[derive(Clone, Copy)]
pub struct Pal {
    pub bg: Hsla,
    pub side: Hsla,
    pub surface: Hsla,
    pub surface2: Hsla,
    pub surface3: Hsla,
    pub line: Hsla,
    pub line2: Hsla,
    pub text: Hsla,
    pub text2: Hsla,
    pub text3: Hsla,
    pub accent: Hsla,
    pub accent_fg: Hsla,
    pub accent_soft: Hsla,
    pub accent_text: Hsla,
    pub green: Hsla,
    pub green_soft: Hsla,
    pub amber: Hsla,
    pub amber_soft: Hsla,
    pub red: Hsla,
    pub red_soft: Hsla,
    pub blue: Hsla,
    pub blue_soft: Hsla,
    pub code: Hsla,
}

pub fn c(x: u32) -> Hsla {
    rgb(x).into()
}
pub fn ca(x: u32) -> Hsla {
    rgba(x).into()
}

impl Pal {
    pub fn dark() -> Self {
        Self {
            bg: c(0x0b0e14),
            side: c(0x0f131b),
            surface: c(0x141923),
            surface2: c(0x1a2130),
            surface3: c(0x232c3f),
            line: ca(0xffffff14),
            line2: ca(0xffffff24),
            text: c(0xf3f6fc),
            text2: c(0xc7d0e0),
            text3: c(0x8894ab),
            accent: c(0x10b981),
            accent_fg: c(0x041a12),
            accent_soft: ca(0x10b98122),
            accent_text: c(0x34d399),
            green: c(0x34d399),
            green_soft: ca(0x10b98120),
            amber: c(0xfbbf24),
            amber_soft: ca(0xf59e0b22),
            red: c(0xf87171),
            red_soft: ca(0xef444422),
            blue: c(0x38bdf8),
            blue_soft: ca(0x0ea5e920),
            code: c(0x0a0d12),
        }
    }

    pub fn light() -> Self {
        Self {
            bg: c(0xf6f7fb),
            side: c(0xedf0f7),
            surface: c(0xffffff),
            surface2: c(0xf2f4fa),
            surface3: c(0xe5e9f3),
            line: ca(0x0f172a16),
            line2: ca(0x0f172a28),
            text: c(0x0f172a),
            text2: c(0x334155),
            text3: c(0x64748b),
            accent: c(0x059669),
            accent_fg: c(0xffffff),
            accent_soft: ca(0x05966918),
            accent_text: c(0x047857),
            green: c(0x059669),
            green_soft: ca(0x05966918),
            amber: c(0xb45309),
            amber_soft: ca(0xd977061a),
            red: c(0xdc2626),
            red_soft: ca(0xdc262616),
            blue: c(0x0284c7),
            blue_soft: ca(0x0284c718),
            code: c(0xf1f5f9),
        }
    }

    pub fn tone(&self, t: Tone) -> (Hsla, Hsla) {
        match t {
            Tone::Ok => (self.green, self.green_soft),
            Tone::Warn => (self.amber, self.amber_soft),
            Tone::Err => (self.red, self.red_soft),
            Tone::Info => (self.blue, self.blue_soft),
            Tone::Accent => (self.accent_text, self.accent_soft),
            Tone::Neutral => (self.text2, self.surface3),
        }
    }
}

pub fn sid(s: impl Into<String>) -> ElementId {
    ElementId::Name(SharedString::from(s.into()))
}

pub fn icon(name: &str, size: f32, color: Hsla) -> Svg {
    svg()
        .path(SharedString::from(format!("icons/{name}.svg")))
        .size(px(size))
        .flex_none()
        .text_color(color)
}

pub fn h1(p: &Pal, s: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(21.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(p.text)
        .child(s.into())
}

pub fn h2(p: &Pal, s: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(14.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(p.text)
        .child(s.into())
}

pub fn muted(p: &Pal, s: impl Into<SharedString>) -> Div {
    div().text_size(px(12.5)).text_color(p.text3).child(s.into())
}

pub fn pill(p: &Pal, tone: Tone, label: impl Into<SharedString>, with_dot: bool) -> Div {
    let (fg, bg) = p.tone(tone);
    div()
        .flex()
        .flex_row()
        .flex_none()
        .items_center()
        .gap(px(6.))
        .h(px(22.))
        .px(px(9.))
        .rounded_full()
        .bg(bg)
        .text_color(fg)
        .text_size(px(11.5))
        .font_weight(FontWeight::MEDIUM)
        .when(with_dot, |d| {
            d.child(div().size(px(6.)).rounded_full().bg(fg).flex_none())
        })
        .child(label.into())
}

pub fn card(p: &Pal) -> Div {
    div()
        .w_full()
        .min_w(px(0.))
        .rounded(px(12.))
        .bg(p.surface)
        .border_1()
        .border_color(p.line)
        .p(px(16.))
        .flex()
        .flex_col()
        .gap(px(10.))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BtnKind {
    Primary,
    Secondary,
    Danger,
    Ghost,
}

pub fn btn(
    p: &Pal,
    id: &str,
    kind: BtnKind,
    icon_name: Option<&str>,
    label: &str,
    disabled: bool,
    on_click: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let (bg, fg, border) = match kind {
        BtnKind::Primary => (p.accent, p.accent_fg, p.accent),
        BtnKind::Secondary => (p.surface2, p.text, p.line2),
        BtnKind::Danger => (p.red_soft, p.red, p.red),
        BtnKind::Ghost => (ca(0x00000000), p.text2, ca(0x00000000)),
    };
    let hover_bg = match kind {
        BtnKind::Primary => p.green,
        BtnKind::Secondary => p.surface3,
        BtnKind::Danger => p.red_soft,
        BtnKind::Ghost => p.surface2,
    };

    div()
        .id(sid(id))
        .flex()
        .flex_row()
        .flex_none()
        .items_center()
        .justify_center()
        .gap(px(7.))
        .h(px(32.))
        .px(px(12.))
        .rounded(px(8.))
        .bg(bg)
        .border_1()
        .border_color(border)
        .text_color(fg)
        .text_size(px(12.5))
        .font_weight(FontWeight::MEDIUM)
        .when(disabled, |d| d.opacity(0.5))
        .when(!disabled, |d| {
            d.cursor_pointer()
                .hover(move |s| s.bg(hover_bg))
                .on_click(move |_, win, cx| on_click(win, cx))
        })
        .when_some(icon_name, |d, ic| d.child(icon(ic, 14., fg)))
        .child(label.to_string())
}

pub fn code_block(p: &Pal, lines: &[String], empty_text: &str) -> Div {
    let pp = *p;
    div()
        .w_full()
        .min_w(px(0.))
        .overflow_hidden()
        .bg(p.code)
        .border_1()
        .border_color(p.line)
        .rounded(px(8.))
        .p(px(12.))
        .font_family(MONO)
        .text_size(px(11.5))
        .line_height(px(18.))
        .flex()
        .flex_col()
        .gap(px(2.))
        .when(lines.is_empty(), |d| {
            d.child(div().text_color(pp.text3).child(empty_text.to_string()))
        })
        .children(lines.iter().cloned().map(move |l| {
            let low = l.to_ascii_lowercase();
            let col = if low.contains("error") || low.contains("failed") {
                pp.red
            } else if low.contains("connected") || low.contains("wired") || low.contains("ok") || low.contains("listening") {
                pp.green
            } else {
                pp.text2
            };
            div().text_color(col).child(l)
        }))
}

struct InputHolder {
    input: Entity<InputState>,
    last: String,
    _sub: Subscription,
}

pub fn text_input(
    window: &mut Window,
    cx: &mut App,
    key: &str,
    value: &str,
    placeholder: &str,
    on_change: Rc<dyn Fn(String, &mut App)>,
) -> Entity<InputState> {
    let initial = value.to_string();
    let ph = placeholder.to_string();
    let holder = window.use_keyed_state(
        SharedString::from(format!("bd-in:{key}")),
        cx,
        move |window, cx| {
            let start = initial.clone();
            let input =
                cx.new(|cx| InputState::new(window, cx).default_value(start).placeholder(ph));
            let sub = cx.subscribe(&input, move |_, input, event: &InputEvent, cx| {
                if let InputEvent::Change = event {
                    let v = input.read(cx).value().to_string();
                    on_change(v, cx);
                }
            });
            InputHolder {
                input,
                last: initial,
                _sub: sub,
            }
        },
    );
    let v = value.to_string();
    holder.update(cx, |h, cx| {
        if h.last != v {
            h.last = v.clone();
            if h.input.read(cx).value() != v.as_str() {
                h.input.update(cx, |i, cx| i.set_value(v.clone(), window, cx));
            }
        }
    });
    holder.read(cx).input.clone()
}

pub fn input_el(state: &Entity<InputState>) -> Input {
    Input::new(state).h(px(33.)).focus_bordered(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[core::prelude::v1::test]
    fn every_used_icon_exists_in_gpui_kit_assets() {
        let all = assets::AllAssets;
        for name in ALL_USED_ICONS {
            let path = format!("icons/{name}.svg");
            let loaded = AssetSource::load(&all, &path)
                .expect("asset source load should not error");
            assert!(
                loaded.is_some(),
                "Icon `{name}` is missing from gpui-kit-assets ({path})"
            );
        }
    }
}
