//! Embed ../../assets/briefdesk.ico as Windows icon resource 1 so File Explorer,
//! Taskbar, Alt-Tab, Start Menu, and shortcuts display BriefDesk's icon.

fn main() {
    println!("cargo:rerun-if-changed=../../assets/briefdesk.ico");
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let mut res = winresource::WindowsResource::new();
    res.set_icon("../../assets/briefdesk.ico")
        .set("ProductName", "BriefDesk")
        .set(
            "FileDescription",
            "BriefDesk — Read-Only Google Workspace & WhatsApp MCP Tray App",
        )
        .set("CompanyName", "Amritpal Singh");
    if let Err(e) = res.compile() {
        println!("cargo:warning=briefdesk icon embedding skipped: {e}");
    }
}
