//! App configuration, data directory resolution, single-instance guard, and Windows autostart.

use serde::{Deserialize, Serialize};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};

pub const DEFAULT_ENGINE_PORT: u16 = 4829;
pub const DEFAULT_IPC_PORT: u16 = 4830;
pub const SINGLE_INSTANCE_MUTEX_NAME: &str = "Local\\BriefDeskSingleInstance";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DesktopConfig {
    pub dark_mode: bool,
    pub engine_port: u16,
    pub start_at_login: bool,
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            dark_mode: true,
            engine_port: DEFAULT_ENGINE_PORT,
            start_at_login: true,
        }
    }
}

pub fn data_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("BRIEFDESK_DATA_DIR")
        && !override_dir.trim().is_empty()
    {
        return PathBuf::from(override_dir);
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("BriefDesk");
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        return PathBuf::from(home).join(".briefdesk");
    }
    PathBuf::from(".briefdesk")
}

pub fn load_desktop_config() -> DesktopConfig {
    let path = data_dir().join("desktop.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_desktop_config(cfg: &DesktopConfig) {
    let dir = data_dir();
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(dir.join("desktop.json"), json);
    }
}

pub fn read_auth_token() -> Option<String> {
    let path = data_dir().join("auth-token");
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 32)
}

/// RAII guard for the Windows Named Mutex so single-instance ownership stays held until exit.
pub struct NamedMutexGuard {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for NamedMutexGuard {}

#[cfg(windows)]
impl Drop for NamedMutexGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }
}

/// Ensures only one BriefDesk tray process runs per user session using a Windows Named Mutex
/// (so an unrelated app occupying a loopback port can never falsely block launch), plus an
/// optional loopback focus listener for waking the existing window.
pub struct SingleInstanceLock {
    mutex: NamedMutexGuard,
    listener: Option<TcpListener>,
}

impl SingleInstanceLock {
    pub fn acquire(ipc_port: u16) -> Result<Self, ()> {
        Self::acquire_named(SINGLE_INSTANCE_MUTEX_NAME, ipc_port)
    }

    pub fn acquire_named(mutex_name: &str, ipc_port: u16) -> Result<Self, ()> {
        #[cfg(windows)]
        let mutex = {
            use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError};
            use windows_sys::Win32::System::Threading::CreateMutexW;

            let wide: Vec<u16> = mutex_name.encode_utf16().chain(std::iter::once(0)).collect();
            let handle = unsafe { CreateMutexW(std::ptr::null(), 0, wide.as_ptr()) };
            if handle.is_null() {
                return Err(());
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_ALREADY_EXISTS {
                unsafe {
                    CloseHandle(handle);
                }
                return Err(());
            }
            NamedMutexGuard { handle }
        };

        #[cfg(not(windows))]
        let mutex = {
            let _ = mutex_name;
            NamedMutexGuard {}
        };

        let listener = TcpListener::bind(("127.0.0.1", ipc_port)).ok();
        Ok(Self { mutex, listener })
    }

    pub fn notify_existing(port: u16, msg: &str) {
        use std::io::Write;
        if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
            let _ = stream.write_all(msg.as_bytes());
        }
    }

    pub fn split(self) -> (NamedMutexGuard, Option<TcpListener>) {
        (self.mutex, self.listener)
    }
}

pub fn open_url(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(0x0800_0000)
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

pub fn open_folder(path: &Path) {
    let _ = std::fs::create_dir_all(path);
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(path).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

#[cfg(windows)]
pub fn is_autostart_enabled() -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "BriefDesk",
        ])
        .creation_flags(0x0800_0000)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(not(windows))]
pub fn is_autostart_enabled() -> bool {
    false
}

#[cfg(windows)]
pub fn set_autostart(enabled: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let val = format!("\"{}\" --background", exe.display());
        let out = std::process::Command::new("reg")
            .args([
                "add",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "BriefDesk",
                "/t",
                "REG_SZ",
                "/d",
                &val,
                "/f",
            ])
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
    } else {
        let _ = std::process::Command::new("reg")
            .args([
                "delete",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "BriefDesk",
                "/f",
            ])
            .creation_flags(0x0800_0000)
            .output();
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn set_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

/// Automatically ensures Start-at-Windows-Login is registered when `cfg.start_at_login` is true
/// (matching WinGlide and Phrasebar), while respecting if the user explicitly turned it off.
pub fn sync_autostart_on_boot(cfg: &DesktopConfig) -> bool {
    if cfg.start_at_login {
        let _ = set_autostart(true);
    }
    is_autostart_enabled()
}

#[cfg(windows)]
pub fn enable_dpi_awareness() {
    unsafe {
        let _ = windows_sys::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(
            windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        );
    }
}

#[cfg(not(windows))]
pub fn enable_dpi_awareness() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_single_instance_lock_blocks_duplicate_without_depending_on_fixed_port() {
        let name = format!("Local\\BriefDeskUnitTestMutex_{}", std::process::id());
        let first = SingleInstanceLock::acquire_named(&name, 0).expect("first lock should succeed");
        assert!(
            SingleInstanceLock::acquire_named(&name, 0).is_err(),
            "second acquire on same named mutex must fail even on ephemeral port 0"
        );
        drop(first);
        let third = SingleInstanceLock::acquire_named(&name, 0);
        assert!(third.is_ok());
    }
}
