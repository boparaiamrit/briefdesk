//! Procedural 32x32 BriefDesk system tray icon and context menu.

use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TrayMood {
    Starting,
    Ready,
    NeedsSetup,
    Offline,
}

pub enum TrayAction {
    OpenWindow,
    RefreshNow,
    ToggleAutostart,
    OpenDataFolder,
    Quit,
}

pub struct Tray {
    icon: TrayIcon,
    last_mood: Option<TrayMood>,
    last_tip: String,
    last_autostart: bool,
    open_id: MenuId,
    refresh_id: MenuId,
    autostart_item: CheckMenuItem,
    folder_id: MenuId,
    quit_id: MenuId,
}

fn make_icon(mood: TrayMood) -> Icon {
    const N: usize = 32;
    let mut rgba = vec![0u8; N * N * 4];

    for y in 0..N {
        for x in 0..N {
            let fx = x as f32 + 0.5;
            let fy = y as f32 + 0.5;
            let qx = (fx - 16.0).abs() - 9.0;
            let qy = (fy - 16.0).abs() - 9.0;
            let d = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - 6.0;
            let alpha = (0.65 - d).clamp(0.0, 1.0);
            if alpha <= 0.0 {
                continue;
            }

            let t = (fx * 0.4 + fy * 0.6) / N as f32;
            let (mut r, mut g, mut b) = match mood {
                TrayMood::Starting => (46.0 + 20.0 * t, 64.0 + 24.0 * t, 128.0 + 38.0 * t),
                TrayMood::Ready => (12.0 + 20.0 * t, 148.0 + 38.0 * t, 118.0 + 46.0 * t),
                TrayMood::NeedsSetup => (186.0 + 34.0 * t, 118.0 + 28.0 * t, 20.0 + 18.0 * t),
                TrayMood::Offline => (72.0 + 16.0 * t, 76.0 + 18.0 * t, 88.0 + 18.0 * t),
            };

            // Crisp stacked brief-bars glyph (3 horizontal white bars)
            let bar1 = fx >= 9.0 && fx <= 23.0 && (fy - 11.0).abs() <= 1.35;
            let bar2 = fx >= 9.0 && fx <= 20.0 && (fy - 16.0).abs() <= 1.35;
            let bar3 = fx >= 9.0 && fx <= 16.5 && (fy - 21.0).abs() <= 1.35;
            let dot = ((fx - 21.5).hypot(fy - 21.0) - 1.9).max(0.0) < 0.35;
            if bar1 || bar2 || bar3 || dot {
                r = 248.0;
                g = 252.0;
                b = 255.0;
            }

            let idx = (y * N + x) * 4;
            rgba[idx] = r.clamp(0.0, 255.0) as u8;
            rgba[idx + 1] = g.clamp(0.0, 255.0) as u8;
            rgba[idx + 2] = b.clamp(0.0, 255.0) as u8;
            rgba[idx + 3] = (alpha * 255.0).round() as u8;
        }
    }

    Icon::from_rgba(rgba, N as u32, N as u32).expect("valid 32x32 RGBA tray icon")
}

impl Tray {
    pub fn new(autostart: bool) -> Option<Self> {
        let menu = Menu::new();
        let open_item = MenuItem::new("Open BriefDesk", true, None);
        let refresh_item = MenuItem::new("Refresh Status", true, None);
        let autostart_item = CheckMenuItem::new("Start at Windows Login", true, autostart, None);
        let folder_item = MenuItem::new("Open Data Folder", true, None);
        let quit_item = MenuItem::new("Quit BriefDesk", true, None);

        let _ = menu.append(&open_item);
        let _ = menu.append(&refresh_item);
        let _ = menu.append(&PredefinedMenuItem::separator());
        let _ = menu.append(&autostart_item);
        let _ = menu.append(&folder_item);
        let _ = menu.append(&PredefinedMenuItem::separator());
        let _ = menu.append(&quit_item);

        let icon = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("BriefDesk — Starting...")
            .with_icon(make_icon(TrayMood::Starting))
            .build()
            .ok()?;

        Some(Self {
            icon,
            last_mood: Some(TrayMood::Starting),
            last_tip: "BriefDesk — Starting...".into(),
            last_autostart: autostart,
            open_id: open_item.id().clone(),
            refresh_id: refresh_item.id().clone(),
            autostart_item,
            folder_id: folder_item.id().clone(),
            quit_id: quit_item.id().clone(),
        })
    }

    pub fn sync(&mut self, mood: TrayMood, tip: &str, autostart: bool) {
        if self.last_mood != Some(mood) {
            let _ = self.icon.set_icon(Some(make_icon(mood)));
            self.last_mood = Some(mood);
        }
        if self.last_tip != tip {
            let _ = self.icon.set_tooltip(Some(tip));
            self.last_tip = tip.to_string();
        }
        if self.last_autostart != autostart {
            self.autostart_item.set_checked(autostart);
            self.last_autostart = autostart;
        }
    }

    pub fn poll(&self) -> Vec<TrayAction> {
        let mut out = Vec::new();
        while let Ok(ev) = TrayIconEvent::receiver().try_recv() {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = ev
            {
                out.push(TrayAction::OpenWindow);
            }
        }
        while let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == self.open_id {
                out.push(TrayAction::OpenWindow);
            } else if ev.id == self.refresh_id {
                out.push(TrayAction::RefreshNow);
            } else if ev.id == *self.autostart_item.id() {
                out.push(TrayAction::ToggleAutostart);
            } else if ev.id == self.folder_id {
                out.push(TrayAction::OpenDataFolder);
            } else if ev.id == self.quit_id {
                out.push(TrayAction::Quit);
            }
        }
        out
    }
}
