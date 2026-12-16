//! BriefDesk Node 24 engine supervisor and Bearer-authenticated HTTP client.

use crate::config;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static ENGINE_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
#[cfg(windows)]
static ENGINE_JOB: OnceLock<usize> = OnceLock::new();

fn child_slot() -> &'static Mutex<Option<Child>> {
    ENGINE_CHILD.get_or_init(|| Mutex::new(None))
}

/// Assigns the spawned Node engine child to a Windows Job Object configured with
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so crashing/killing briefdesk.exe never orphans node.exe.
#[cfg(windows)]
fn attach_child_to_kill_job(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    let job_raw = *ENGINE_JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if !job.is_null() {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let _ = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
        }
        job as usize
    });

    if job_raw != 0 {
        unsafe {
            let _ = AssignProcessToJobObject(
                job_raw as windows_sys::Win32::Foundation::HANDLE,
                child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE,
            );
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GwsAuthStatus {
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub binary_path: Option<String>,
    #[serde(default)]
    pub authenticated: bool,
    #[serde(default)]
    pub token_valid: bool,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub client_config_path: String,
    #[serde(default)]
    pub client_config_exists: bool,
    #[serde(default)]
    pub error: Option<String>,
}

impl GwsAuthStatus {
    /// True whenever `gws` has valid credentials (including auto-refreshable refresh tokens).
    pub fn is_ready(&self) -> bool {
        self.authenticated
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingPrereqs {
    #[serde(default)]
    pub node_installed: bool,
    #[serde(default)]
    pub node_version: Option<String>,
    #[serde(default)]
    pub npm_installed: bool,
    #[serde(default)]
    pub gcloud_installed: bool,
    #[serde(default)]
    pub gws_status: GwsAuthStatus,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreStats {
    #[serde(default)]
    pub chat_count: u64,
    #[serde(default)]
    pub message_count: u64,
    #[serde(default)]
    pub unread_chat_count: u64,
    #[serde(default)]
    pub unread_message_total: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaStatusSnapshot {
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub qr: Option<String>,
    #[serde(default)]
    pub qr_generated_at: Option<u64>,
    #[serde(default)]
    pub pairing_code: Option<String>,
    #[serde(default)]
    pub phone_number: Option<String>,
    #[serde(default)]
    pub self_name: Option<String>,
    #[serde(default)]
    pub self_jid: Option<String>,
    #[serde(default)]
    pub connected_since: Option<u64>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub stats: StoreStats,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VsCodeAgentsStatus {
    #[serde(default)]
    pub claude_installed: bool,
    #[serde(default)]
    pub claude_cli_found: bool,
    #[serde(default)]
    pub claude_wired: bool,
    #[serde(default)]
    pub codex_installed: bool,
    #[serde(default)]
    pub codex_wired: bool,
    #[serde(default)]
    pub claude_commands_dir: String,
    #[serde(default)]
    pub codex_skills_dir: String,
    #[serde(default)]
    pub codex_config_path: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub mcp_url: String,
    #[serde(default)]
    pub data_dir: String,
    #[serde(default)]
    pub prereqs: OnboardingPrereqs,
    #[serde(default)]
    pub gws: GwsAuthStatus,
    #[serde(default)]
    pub whatsapp: WaStatusSnapshot,
    #[serde(default)]
    pub vscode: Option<VsCodeAgentsStatus>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatItem {
    pub jid: String,
    pub name: String,
    #[serde(default)]
    pub phone: String,
    pub is_group: bool,
    pub unread_count: u64,
    pub muted_in_brief: bool,
    #[serde(default)]
    pub send_blocked: bool,
    #[serde(default)]
    pub group_send_allowed: bool,
    pub last_message_ts: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendBlocklistEntry {
    pub jid: String,
    pub name: String,
    pub is_group: bool,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedFileItem {
    pub id: u64,
    pub chat_jid: String,
    pub chat_name: String,
    pub message_id: String,
    pub file_name: String,
    pub saved_path: String,
    #[serde(default)]
    pub mime_type: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub warning: String,
    #[serde(default)]
    pub downloaded_at: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAuditItem {
    pub id: u64,
    pub recipient_jid: String,
    pub recipient_name: String,
    pub is_group: bool,
    pub body: String,
    pub status: String,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaGuardrailsState {
    #[serde(default = "default_true")]
    pub block_all_groups_default: bool,
    #[serde(default)]
    pub blocklist: Vec<SendBlocklistEntry>,
    #[serde(default)]
    pub downloads: Vec<DownloadedFileItem>,
    #[serde(default)]
    pub audit_log: Vec<SendAuditItem>,
    #[serde(default)]
    pub downloads_dir: String,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarPreviewEvent {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub start: String,
    #[serde(default)]
    pub end: String,
    #[serde(default)]
    pub location: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailPreviewItem {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub date: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaUnreadPreview {
    #[serde(default)]
    pub chat_name: String,
    #[serde(default)]
    pub unread_count: u64,
    #[serde(default)]
    pub waiting_minutes: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefPreview {
    #[serde(default)]
    pub generated_at: String,
    #[serde(default)]
    pub calendar: BriefCalendarSection,
    #[serde(default)]
    pub emails: BriefEmailsSection,
    #[serde(default)]
    pub tasks: BriefTasksSection,
    #[serde(default)]
    pub whatsapp: BriefWaSection,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefCalendarSection {
    #[serde(default)]
    pub count: usize,
    #[serde(default)]
    pub events: Vec<CalendarPreviewEvent>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefEmailsSection {
    #[serde(default)]
    pub unread_estimate: usize,
    #[serde(default)]
    pub messages: Vec<EmailPreviewItem>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefTasksSection {
    #[serde(default)]
    pub count: usize,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefWaSection {
    #[serde(default)]
    pub unread_chat_count: usize,
    #[serde(default)]
    pub unread_message_total: usize,
    #[serde(default)]
    pub direct_messages: Vec<WaUnreadPreview>,
    #[serde(default)]
    pub groups: Vec<WaUnreadPreview>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct ProbeResult {
    pub ok: bool,
    pub count: Option<usize>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct GwsVerifyResult {
    pub calendar: ProbeResult,
    pub gmail: ProbeResult,
    pub tasks: ProbeResult,
}

pub fn locate_engine_entry() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("BRIEFDESK_ENGINE_ENTRY") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return Some(p);
        }
    }

    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        // Packaged release layout: <dir>/engine/dist/index.js
        candidates.push(dir.join("engine").join("dist").join("index.js"));
        // Cargo target/release or target/debug layout: <repo>/target/debug/briefdesk.exe
        if let Some(repo) = dir.parent().and_then(|p| p.parent()) {
            candidates.push(repo.join("packages").join("engine").join("dist").join("index.js"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("packages").join("engine").join("dist").join("index.js"));
        candidates.push(cwd.join("engine").join("dist").join("index.js"));
    }

    candidates.into_iter().find(|p| p.exists())
}

pub fn locate_skills_dir() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let rel = dir.join("skills");
        if rel.exists() {
            return Some(rel);
        }
        if let Some(repo) = dir.parent().and_then(|p| p.parent()) {
            let dev = repo.join("skills");
            if dev.exists() {
                return Some(dev);
            }
        }
    }
    std::env::current_dir()
        .ok()
        .map(|d| d.join("skills"))
        .filter(|p| p.exists())
}

pub fn ensure_engine_spawned(port: u16) -> Result<(), String> {
    // Check if already running and healthy on localhost
    if is_engine_healthy(port) {
        return Ok(());
    }

    let mut guard = child_slot().lock().map_err(|_| "engine lock poisoned".to_string())?;
    if let Some(child) = guard.as_mut()
        && let Ok(None) = child.try_wait()
    {
        return Ok(());
    }

    let entry = locate_engine_entry().ok_or_else(|| {
        "Could not locate BriefDesk engine (engine/dist/index.js). Run `pnpm build` first.".to_string()
    })?;

    let mut cmd = Command::new("node");
    cmd.arg(&entry)
        .env("BRIEFDESK_PORT", port.to_string())
        .env("BRIEFDESK_DATA_DIR", config::data_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Some(skills) = locate_skills_dir() {
        cmd.env("BRIEFDESK_SKILLS_DIR", skills);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed spawning Node.js BriefDesk engine: {e}"))?;
    #[cfg(windows)]
    attach_child_to_kill_job(&child);
    *guard = Some(child);
    Ok(())
}

pub fn shutdown_engine() {
    if let Ok(mut guard) = child_slot().lock()
        && let Some(mut child) = guard.take()
    {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn http_client(timeout_secs: u64) -> Client {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .unwrap_or_else(|_| Client::new())
}

fn auth_header() -> Result<String, String> {
    let token = config::read_auth_token()
        .ok_or_else(|| "Engine auth token not ready yet...".to_string())?;
    Ok(format!("Bearer {token}"))
}

pub fn is_engine_healthy(port: u16) -> bool {
    let Ok(auth) = auth_header() else {
        return false;
    };
    http_client(2)
        .get(format!("http://127.0.0.1:{port}/api/health"))
        .header("Authorization", auth)
        .send()
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

pub fn fetch_status(port: u16) -> Result<EngineStatus, String> {
    let auth = auth_header()?;
    let res = http_client(8)
        .get(format!("http://127.0.0.1:{port}/api/status"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| format!("Engine unreachable: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Status request failed ({})", res.status()));
    }
    res.json::<EngineStatus>()
        .map_err(|e| format!("Failed parsing engine status: {e}"))
}

pub fn fetch_chats(port: u16) -> Result<Vec<ChatItem>, String> {
    #[derive(Deserialize)]
    struct ChatsResp {
        chats: Vec<ChatItem>,
    }
    let auth = auth_header()?;
    let res = http_client(6)
        .get(format!("http://127.0.0.1:{port}/api/whatsapp/chats"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    let parsed: ChatsResp = res.json().map_err(|e| e.to_string())?;
    Ok(parsed.chats)
}

pub fn fetch_logs(port: u16) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct LogsResp {
        logs: Vec<String>,
    }
    let auth = auth_header()?;
    let res = http_client(4)
        .get(format!("http://127.0.0.1:{port}/api/logs"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    let parsed: LogsResp = res.json().map_err(|e| e.to_string())?;
    Ok(parsed.logs)
}

pub fn fetch_brief_preview(port: u16, refresh: bool) -> Result<BriefPreview, String> {
    let auth = auth_header()?;
    let q = if refresh { "?refresh=1" } else { "" };
    let res = http_client(20)
        .get(format!("http://127.0.0.1:{port}/api/brief/preview{q}"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| format!("Brief preview failed: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Brief preview failed ({})", res.status()));
    }
    res.json::<BriefPreview>().map_err(|e| e.to_string())
}

pub fn verify_gws(port: u16) -> Result<GwsVerifyResult, String> {
    let auth = auth_header()?;
    let res = http_client(25)
        .post(format!("http://127.0.0.1:{port}/api/gws/verify"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    res.json::<GwsVerifyResult>().map_err(|e| e.to_string())
}

pub fn install_gws(port: u16) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(120)
        .post(format!("http://127.0.0.1:{port}/api/gws/install"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok("gws CLI installed successfully".into())
    } else {
        Err(val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("gws install failed")
            .to_string())
    }
}

pub fn import_gws_secret(port: u16, source_path: &str) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(10)
        .post(format!("http://127.0.0.1:{port}/api/gws/import-secret"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "sourcePath": source_path }))
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(format!(
            "Imported OAuth credentials ({})",
            val.get("destPath").and_then(|v| v.as_str()).unwrap_or("~/.config/gws/client_secret.json")
        ))
    } else {
        Err(val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Invalid client_secret.json")
            .to_string())
    }
}

pub fn launch_gws_login(port: u16) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(180)
        .post(format!("http://127.0.0.1:{port}/api/gws/login"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok("Google Workspace authorization succeeded".into())
    } else {
        Err(val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("gws auth login did not complete")
            .to_string())
    }
}

pub fn reconnect_whatsapp(port: u16) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(15)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/reconnect"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Reconnect failed ({})", res.status()))
    }
}

pub fn request_pairing_code(port: u16, phone: &str) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(20)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/pair-code"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "phone": phone }))
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    if let Some(code) = val.get("pairingCode").and_then(|v| v.as_str()) {
        Ok(code.to_string())
    } else {
        Err(val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Could not generate pairing code")
            .to_string())
    }
}

pub fn unlink_whatsapp(port: u16) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(15)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/unlink"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Unlink failed ({})", res.status()))
    }
}

pub fn set_chat_muted(port: u16, jid: &str, muted: bool) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(6)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/mute"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "jid": jid, "muted": muted }))
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Mute toggle failed ({})", res.status()))
    }
}

pub fn fetch_guardrails(port: u16) -> Result<WaGuardrailsState, String> {
    let auth = auth_header()?;
    let res = http_client(6)
        .get(format!("http://127.0.0.1:{port}/api/whatsapp/guardrails"))
        .header("Authorization", auth)
        .send()
        .map_err(|e| e.to_string())?;
    res.json::<WaGuardrailsState>().map_err(|e| e.to_string())
}

pub fn set_block_all_groups_default(port: u16, enabled: bool) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(6)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/block-groups-default"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "enabled": enabled }))
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Failed updating group send policy ({})", res.status()))
    }
}

pub fn set_send_blocked(port: u16, jid: &str, name: &str, blocked: bool) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(6)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/send-block"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "jid": jid, "name": name, "blocked": blocked }))
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Failed updating Send Blocklist ({})", res.status()))
    }
}

pub fn set_group_send_allowed(port: u16, jid: &str, allowed: bool) -> Result<(), String> {
    let auth = auth_header()?;
    let res = http_client(6)
        .post(format!("http://127.0.0.1:{port}/api/whatsapp/group-allow-send"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "jid": jid, "allowed": allowed }))
        .send()
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Failed updating group opt-in ({})", res.status()))
    }
}

pub fn wire_vscode(port: u16, target: &str) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(25)
        .post(format!("http://127.0.0.1:{port}/api/vscode/wire"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "target": target }))
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    let claude_ok = val.pointer("/claude/ok").and_then(|v| v.as_bool());
    let codex_ok = val.pointer("/codex/ok").and_then(|v| v.as_bool());
    if claude_ok == Some(false) || codex_ok == Some(false) {
        let err = val
            .pointer("/claude/error")
            .or_else(|| val.pointer("/codex/error"))
            .and_then(|v| v.as_str())
            .unwrap_or("Wiring failed");
        return Err(err.to_string());
    }
    Ok(format!("Wired {target} MCP & /today /pending /brief skills cleanly"))
}

pub fn export_skill_bundle(port: u16, dest_dir: &str) -> Result<String, String> {
    let auth = auth_header()?;
    let res = http_client(15)
        .post(format!("http://127.0.0.1:{port}/api/vscode/export"))
        .header("Authorization", auth)
        .json(&serde_json::json!({ "destDir": dest_dir }))
        .send()
        .map_err(|e| e.to_string())?;
    let val: serde_json::Value = res.json().map_err(|e| e.to_string())?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(format!(
            "Exported {} files to {}",
            val.get("fileCount").and_then(|v| v.as_u64()).unwrap_or(0),
            val.get("exportedPath").and_then(|v| v.as_str()).unwrap_or(dest_dir)
        ))
    } else {
        Err(val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Export failed")
            .to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_engine_status_payload_cleanly() {
        let json = r#"{
            "version": "0.1.0",
            "mcpUrl": "http://127.0.0.1:4829/mcp",
            "dataDir": "C:\\Users\\demo\\AppData\\Local\\BriefDesk",
            "prereqs": {
                "nodeInstalled": true,
                "nodeVersion": "v24.22.3",
                "npmInstalled": true,
                "gcloudInstalled": false,
                "gwsStatus": {
                    "installed": true,
                    "authenticated": true,
                    "tokenValid": true,
                    "user": "demo@example.com",
                    "scopes": ["calendar", "gmail"],
                    "clientConfigPath": "C:\\Users\\demo\\.config\\gws\\client_secret.json",
                    "clientConfigExists": true
                }
            },
            "gws": {
                "installed": true,
                "authenticated": true,
                "tokenValid": true,
                "user": "demo@example.com",
                "scopes": ["calendar", "gmail"],
                "clientConfigPath": "C:\\Users\\demo\\.config\\gws\\client_secret.json",
                "clientConfigExists": true
            },
            "whatsapp": {
                "state": "qr_ready",
                "qr": "2@sample-qr",
                "stats": {
                    "chatCount": 12,
                    "messageCount": 340,
                    "unreadChatCount": 3,
                    "unreadMessageTotal": 7
                }
            },
            "vscode": {
                "claudeInstalled": true,
                "claudeCliFound": true,
                "claudeWired": true,
                "codexInstalled": true,
                "codexWired": false,
                "claudeCommandsDir": "~/.claude/commands",
                "codexSkillsDir": "~/.codex/skills",
                "codexConfigPath": "~/.codex/config.toml"
            }
        }"#;
        let parsed: EngineStatus = serde_json::from_str(json).expect("valid EngineStatus JSON");
        assert_eq!(parsed.version, "0.1.0");
        assert!(parsed.gws.token_valid);
        assert_eq!(parsed.whatsapp.state, "qr_ready");
        assert_eq!(parsed.whatsapp.stats.unread_chat_count, 3);
        assert!(parsed.vscode.as_ref().unwrap().claude_wired);
    }

    #[test]
    fn gws_is_ready_when_refresh_token_authenticated_even_if_short_lived_token_expired() {
        let mut s = GwsAuthStatus::default();
        s.installed = true;
        s.authenticated = true;
        s.token_valid = false;
        assert!(s.is_ready());
        s.authenticated = false;
        assert!(!s.is_ready());
    }
}
