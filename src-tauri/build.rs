fn main() {
    // The problem-report webhook is a secret: it lives next to the updater key on the build
    // PC, never in the repository, and is baked into the build from there. Without the file,
    // reports are simply off.
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let path = std::path::Path::new(&home).join(".relay-keys").join("report-webhook.txt");
        println!("cargo:rerun-if-changed={}", path.display());
        if let Ok(url) = std::fs::read_to_string(&path) {
            println!("cargo:rustc-env=RELAY_REPORT_WEBHOOK={}", url.trim().trim_start_matches('\u{feff}'));
        }
    }
    // Relay Online's address; without the file the online features say they're unavailable.
    let url_file = std::path::Path::new("../server/url.txt");
    println!("cargo:rerun-if-changed={}", url_file.display());
    if let Ok(url) = std::fs::read_to_string(url_file) {
        println!("cargo:rustc-env=RELAY_ONLINE_URL={}", url.trim().trim_start_matches('\u{feff}').trim_end_matches('/'));
    }
    tauri_build::build()
}
