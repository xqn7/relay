#[cfg(not(windows))]
compile_error!("Relay is Windows-only.");

mod accounts;
mod applock;
mod audio_devices;
mod backup;
mod commands;
mod covers;
mod db;
mod desktop;
mod desktop_commands;
mod discord;
mod genius;
mod error;
mod export;
mod hardware;
mod history;
mod http;
mod importer;
mod library;
mod library_commands;
mod local;
mod log;
mod lyrics;
mod lyrics_commands;
mod m3u;
mod matcher;
mod matching;
mod media;
mod mixes;
mod network;
mod online;
mod online_commands;
mod os_events;
mod overlays;
mod personal_commands;
mod playlist_covers;
mod power;
mod profile;
mod remote;
mod report;
mod resolver;
mod secrets;
mod sharelink;
mod sound;
mod sound_commands;
mod sources;
mod storage;
mod storage_commands;
mod streams;
mod taskbar;
mod tools;
mod translate;
mod tray;
mod updater;
mod util;
mod versions;
mod winreg;
mod youtube_account;

use accounts::Account;
use db::Db;
use http::Http;
use media::MediaControls;
use sources::{soundcloud::SoundCloud, youtube::YouTube};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use streams::Streams;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tools::Tools;

pub struct AppState {
    pub app: AppHandle,
    pub db: Arc<Db>,
    pub http: Arc<Http>,
    pub yt: YouTube,
    pub sc: SoundCloud,
    pub streams: Streams,
    pub media: MediaControls,
    pub covers: covers::Covers,
    pub account: Mutex<Option<Account>>,
    pub tools: Arc<Tools>,
    pub local: local::LocalMusic,
    pub imports: importer::Imports,
    pub storage: storage::Storage,
    pub net: network::Network,
    pub lyrics_locks: lyrics::Locks,
    pub artist_cache: Mutex<HashMap<String, (Instant, sources::ArtistPage)>>,
    pub waveform_lock: tokio::sync::Mutex<()>,
    pub sponsor: sound::Sponsor,
    /// The last MP3 export, for "Show in folder".
    pub last_export: Mutex<Option<std::path::PathBuf>>,
    /// Private session: nothing is recorded while on. Never saved, so a restart ends it.
    pub private: AtomicBool,
    /// Profile pictures and background images.
    pub user_dir: std::path::PathBuf,
    pub discover: mixes::DiscoverCache,
    pub desktop: desktop::Desktop,
    pub updater: updater::Updater,
    pub reports: report::Reports,
    pub lock: applock::Lock,
    pub online: online::Online,
    /// A relay:// playlist link to open once the page is ready (see take_open_link).
    pub open_link: Mutex<Option<String>>,
    /// The library file was damaged at start and set aside (see Db::open_checked).
    pub library_damaged: AtomicBool,
    pub youtube_account: youtube_account::YouTubeAccount,
    pub remote: remote::Remote,
}

/// WebView2 would otherwise register its own media session and grab the media keys, pausing
/// the <audio> elements behind the app's back; Relay's own SMTC session handles them instead.
/// The first three flags are wry's defaults, which this setting replaces. Every window must
/// pass exactly these: WebView2 refuses to create a webview whose browser arguments differ from
/// the ones the shared browser process started with.
pub(crate) const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,MediaSessionService";

const FFMPEG_PREFETCH_DELAY: Duration = Duration::from_secs(60);

/// Device setting: when this run started. A run that shuts down cleanly removes it, so the
/// next start knows whether the last one ended badly (a crash, or a closed window).
pub(crate) const STARTED_KEY: &str = "app.started";

/// Only the app's own pages may load in the window; everything else opens in the browser.
pub(crate) fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost")) || (cfg!(dev) && url.host_str() == Some("localhost")),
        _ => false,
    }
}

/// Brings the main window forward from anywhere (tray, mini player, second launch).
pub(crate) fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        updater::check_when_shown(state.inner());
    }
}

/// Quitting asks the UI to save the queue and position first; if the UI doesn't answer within
/// a moment (e.g. it crashed), Relay quits anyway.
static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn request_quit(app: &AppHandle) {
    if QUITTING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let _ = app.emit("app-closing", ());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let state = app.state::<Arc<AppState>>().inner().clone();
        let _ = tokio::task::spawn_blocking(move || desktop::before_exit(&state)).await;
        app.exit(0);
    });
}

/// Device setting: the main window was maximized when last used.
const MAXIMIZED_KEY: &str = "window.maximized";

/// The build from the project folder runs as "Relay Dev" (tauri.dev.conf.json): its own data,
/// sign-ins and start-with-Windows entry, and no self-updating, so it never touches the
/// installed Relay.
static DEV: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

pub fn is_dev() -> bool {
    DEV.get().copied().unwrap_or(false)
}

/// The app's name as Windows shows it (window title, credentials, autostart, backup folder).
pub fn app_name() -> &'static str {
    if is_dev() {
        "Relay Dev"
    } else {
        "Relay"
    }
}

/// The main window's Win32 handle.
fn hwnd_of(window: &tauri::WebviewWindow) -> Option<isize> {
    window.hwnd().ok().map(|h| h.0 as isize)
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let _ = DEV.set(app.config().identifier.ends_with(".dev"));
    let handle = app.handle().clone();
    let data_dir = app.path().app_data_dir()?;
    let local_dir = app.path().app_local_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    std::fs::create_dir_all(&local_dir)?;
    log::start(&local_dir);

    let in_tray = std::env::args().any(|a| a == desktop::TRAY_ARG);
    let (db, library_damaged) = Db::open_checked(&data_dir.join("relay.db"))?;
    let db = Arc::new(db);
    let maximized = db.device_get(MAXIMIZED_KEY).ok().flatten().is_some_and(|v| v == "1");
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(app_name())
        .inner_size(1280.0, 800.0)
        .min_inner_size(940.0, 600.0)
        .decorations(false)
        .center()
        .background_color(tauri::window::Color(10, 10, 11, 255))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .additional_browser_args(BROWSER_ARGS)
        .on_navigation(is_app_url)
        // Hidden until the page is there: a new WebView2 paints one white frame before its
        // background color applies, which flashes on screen at startup.
        .visible(false)
        .on_page_load(move |window, payload| {
            // Started with Windows: stays in the tray (no window, no startup animation).
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if !in_tray {
                if maximized {
                    let _ = window.maximize();
                }
                let _ = window.show();
            }
            // The desktop lyrics window is a second web view; starting it only now keeps it
            // from slowing down the main window's first appearance.
            overlays::sync_lyrics(window.app_handle());
        })
        .build()?;
    let hwnd = hwnd_of(&window);
    taskbar::attach(&handle, hwnd);

    let http = Arc::new(Http::new());
    let tools = Arc::new(Tools::new(local_dir.join("tools"), http.clone()));
    let state = AppState {
        local: local::LocalMusic::new(&handle, &db)?,
        imports: importer::Imports::default(),
        storage: storage::Storage::new(&local_dir)?,
        net: network::Network::new(),
        lyrics_locks: lyrics::Locks::default(),
        artist_cache: Mutex::new(HashMap::new()),
        waveform_lock: tokio::sync::Mutex::new(()),
        sponsor: sound::Sponsor::default(),
        last_export: Mutex::new(None),
        private: AtomicBool::new(false),
        user_dir: profile::dir(&data_dir),
        discover: mixes::DiscoverCache::default(),
        desktop: desktop::Desktop::new(in_tray),
        updater: updater::Updater::new(&local_dir),
        reports: report::Reports::default(),
        lock: applock::Lock::default(),
        online: online::Online::default(),
        open_link: Mutex::new(std::env::args().find(|a| sharelink::is_share_link_with(a, online::configured(&db).as_deref()))),
        library_damaged: AtomicBool::new(library_damaged),
        youtube_account: youtube_account::YouTubeAccount::load(),
        remote: remote::Remote::new(&local_dir),
        yt: YouTube::new(&local_dir.join("youtube"), tools.clone(), http.clone())?,
        tools,
        sc: SoundCloud::new(http.clone(), db.clone()),
        streams: Streams::new(local_dir.join("buffer"))?,
        media: MediaControls::attach(&handle, hwnd),
        account: Mutex::new(None),
        covers: covers::Covers::default(),
        app: handle.clone(),
        db,
        http,
    };
    let state = Arc::new(state);
    app.manage(state.clone());
    report::catch_panics(&state);
    if library_damaged {
        report::error(&state, "library_damaged", "the library file was damaged at start and set aside");
    }
    // The last run leaves its mark here; a clean exit takes it away again.
    let unclean = state.db.device_get(STARTED_KEY).ok().flatten().is_some();
    let _ = state.db.device_set(STARTED_KEY, &crate::util::now_secs().to_string());
    if unclean {
        eprintln!("the previous run did not shut down cleanly (a crash, or the app was closed the hard way)");
    }
    {
        let app = handle.clone();
        state.tools.set_reporter(move |p| {
            let _ = app.emit("tool-progress", p);
        });
    }
    audio_devices::watch(handle.clone());
    audio_devices::allow_output_names(&window);
    network::watch(&handle);
    if let Err(e) = tray::create(&handle) {
        eprintln!("tray icon failed: {e}");
    }
    os_events::start(handle.clone(), desktop::mini_shortcut(&state));
    {
        // Not needed for the first frame: done right after, off the startup path.
        let state = state.clone();
        tauri::async_runtime::spawn_blocking(move || {
            desktop::sync_autostart(&state);
            register_link_scheme();
            youtube_account::sync_tools(&state);
        });
    }
    if !is_dev() {
        updater::check_on_start(&state);
    }
    tauri::async_runtime::spawn(local::start(state.clone()));
    tauri::async_runtime::spawn(remote::start(state.clone()));
    {
        // Startup housekeeping for stored songs, then continue any unfinished downloads.
        let state = state.clone();
        tauri::async_runtime::spawn(async move {
            let s = state.clone();
            let _ = tokio::task::spawn_blocking(move || {
                storage::tidy(&s);
                storage::enforce_cache_limit(&s);
            })
            .await;
            network::probe(&state, true).await;
            storage::sync(&state);
            backup::schedule(&state);
            backup::watch(&state);
            check_ytdlp(&state).await;
            online::ping(&state);
            // Whatever sign-up saved while no server answered is made now.
            online::link_on_start(state.clone()).await;
            // ffmpeg a minute in, so the first video import or MP3 export doesn't wait for it.
            tokio::time::sleep(FFMPEG_PREFETCH_DELAY).await;
            if state.net.online() && !desktop::is_game(&state) {
                state.tools.prefetch_ffmpeg();
            }
        });
    }

    let was_maximized = AtomicBool::new(maximized);
    window.on_window_event(move |event| {
        // Files dragged in from anywhere go to Local music. The page only shows the reaction;
        // the paths never pass through the webview.
        if let tauri::WindowEvent::DragDrop(drop) = event {
            // A link dragged in from a browser opens like one from search; only files go to
            // Local music. Both can arrive in the same drop.
            let kind = match drop {
                tauri::DragDropEvent::Enter { .. } => "enter",
                tauri::DragDropEvent::Over { .. } => return,
                tauri::DragDropEvent::Drop { paths, .. } => {
                    let (urls, files): (Vec<std::path::PathBuf>, Vec<std::path::PathBuf>) = paths
                        .iter()
                        .cloned()
                        .collect::<Vec<_>>()
                        .into_iter()
                        .partition(|p| {
                        p.to_str()
                            .map_or(false, |s| s.starts_with("http://") || s.starts_with("https://") || s.starts_with("spotify:"))
                    });
                    if !files.is_empty() {
                        local::add(state.clone(), files);
                    }
                    if !urls.is_empty() {
                        let text = urls.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>().join("\n");
                        let _ = handle.emit("url-drop", text);
                    }
                    "drop"
                }
                _ => "leave",
            };
            let _ = handle.emit("file-drag", kind);
        }
        if let tauri::WindowEvent::Resized(_) = event {
            if let Some(main) = handle.get_webview_window("main") {
                overlays::main_minimized(&handle, main.is_minimized().unwrap_or(false));
                // Remembered for the next start; written only when it flips, not per resize step.
                let now = main.is_maximized().unwrap_or(false);
                if !main.is_minimized().unwrap_or(false) && was_maximized.swap(now, Ordering::Relaxed) != now {
                    let _ = state.db.device_set(MAXIMIZED_KEY, if now { "1" } else { "0" });
                }
            }
        }
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            request_quit(&handle);
        }
    });
    Ok(())
}

/// Lets Windows open relay:// links (relay-dev:// for Relay Dev) with this Relay. Written each
/// start, so it follows the app when it's moved or updated.
fn register_link_scheme() {
    let Ok(exe) = std::env::current_exe() else { return };
    let scheme = sharelink::scheme();
    let base = format!(r"Software\Classes\{scheme}");
    let command = format!(r#""{}" "%1""#, exe.display());
    let written = winreg::set_user_string(&base, "", &format!("URL:{} playlist link", app_name()))
        .and_then(|_| winreg::set_user_string(&base, "URL Protocol", ""))
        .and_then(|_| winreg::set_user_string(&format!(r"{base}\shell\open\command"), "", &command));
    if let Err(e) = written {
        eprintln!("couldn't register {scheme}:// links: {e}");
    }
}

/// On start: does yt-dlp run at all (an antivirus can block it), and is it the newest?
async fn check_ytdlp(state: &Arc<AppState>) {
    match state.tools.ytdlp_health().await {
        tools::Health::Blocked => {
            eprintln!("yt-dlp is blocked on this PC");
            report::error(state, "helper_blocked", "yt-dlp doesn't run, even after downloading it again (antivirus?)");
            let _ = state.app.emit("helper-blocked", ());
        }
        tools::Health::Repaired => report::error(state, "helper_repaired", "yt-dlp didn't run and was downloaded again"),
        tools::Health::Ok | tools::Health::Missing => {}
    }
    if state.net.online() {
        state.tools.update_soon();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // A second launch (desktop shortcut, Start menu) brings the running player forward
        // instead of starting another one that would fight over the database and audio.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A shared playlist link clicked while Relay runs: Windows starts a second Relay
            // with it, which hands it over here.
            if let Some(state) = app.try_state::<Arc<AppState>>() {
                let server = online::configured(&state.db);
                if let Some(link) = args.iter().find(|a| sharelink::is_share_link_with(a, server.as_deref())) {
                    *state.open_link.lock().unwrap_or_else(|p| p.into_inner()) = Some(link.clone());
                    let _ = app.emit("open-link", ());
                }
            }
            show_main(app)
        }))
        .register_asynchronous_uri_scheme_protocol("relay", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<Arc<AppState>>().inner().clone();
                let path = request.uri().path();
                let response = if path.starts_with("/img/") {
                    covers::serve(state, request).await
                } else if path.starts_with("/art/") {
                    covers::serve_local(&state, path)
                } else if path.starts_with("/plcover/") {
                    playlist_covers::serve(&state.db, path)
                } else if path.starts_with("/user/") {
                    profile::serve(&state.user_dir, path)
                } else {
                    streams::serve(state, request).await
                };
                responder.respond(response);
            });
        })
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            commands::auth_state,
            commands::sign_up,
            commands::sign_in,
            commands::reset_password,
            commands::sign_out,
            commands::settings_load,
            commands::setting_set,
            commands::search,
            commands::search_history,
            commands::search_history_add,
            commands::search_history_clear,
            commands::collection_tracks,
            commands::autoplay_tracks,
            commands::prepare_track,
            commands::prefetch_track,
            commands::warm_track,
            commands::recovery_key_save,
            commands::account_change_password,
            commands::account_new_recovery_key,
            commands::history_clear,
            online_commands::online_available,
            online_commands::online_server,
            online_commands::online_server_set,
            online_commands::online_status,
            online_commands::online_username_free,
            online_commands::online_register,
            online_commands::online_finish,
            online_commands::online_sign_in,
            online_commands::online_sign_out,
            online_commands::online_delete,
            online_commands::online_activity_on,
            online_commands::online_set_activity,
            online_commands::online_friends,
            online_commands::online_friend,
            online_commands::online_share_send,
            online_commands::online_shares,
            online_commands::online_shares_clear,
            online_commands::online_taste,
            online_commands::online_collab_share,
            online_commands::online_collab_sync,
            online_commands::online_collab_leave,
            online_commands::online_events_socket,
            online_commands::online_set_sync,
            online_commands::online_sync_now,
            online_commands::online_room_create,
            online_commands::online_room_socket,
            online_commands::online_room_set,
            commands::lock_status,
            commands::lock_set_pin,
            commands::lock_off,
            commands::lock_set_hello,
            commands::lock_unlock_pin,
            commands::lock_unlock_hello,
            commands::lyrics_search,
            commands::lyrics_hit_track,
            commands::queue_save,
            commands::queue_load,
            commands::media_track,
            commands::media_state,
            commands::open_external,
            commands::exit_app,
            library_commands::library_overview,
            library_commands::playlist_get,
            library_commands::playlist_create,
            library_commands::playlist_rename,
            library_commands::playlist_set_folder,
            library_commands::playlist_delete,
            library_commands::playlist_add,
            library_commands::playlist_remove,
            library_commands::playlist_restore_items,
            library_commands::playlist_move,
            library_commands::playlist_played,
            library_commands::playlist_merge,
            library_commands::folder_create,
            library_commands::folder_rename,
            library_commands::folder_set_parent,
            library_commands::folder_delete,
            library_commands::like_set,
            library_commands::liked_list,
            library_commands::liked_ids,
            library_commands::hidden_set,
            library_commands::hidden_list,
            library_commands::follow_set,
            library_commands::follows_list,
            library_commands::followed_releases,
            library_commands::artist_page,
            library_commands::artist_find,
            library_commands::album_page,
            library_commands::soundcloud_track,
            library_commands::trash_list,
            library_commands::trash_restore,
            library_commands::trash_delete,
            library_commands::trash_empty,
            library_commands::trash_purge_expired,
            library_commands::import_preview,
            library_commands::import_start,
            library_commands::import_cancel,
            library_commands::import_liked_links,
            library_commands::import_liked_file,
            library_commands::import_m3u_pick,
            library_commands::export_m3u,
            library_commands::match_candidates,
            library_commands::match_get,
            library_commands::match_set,
            library_commands::prematch,
            library_commands::local_list,
            library_commands::local_add_dialog,
            library_commands::local_edit,
            library_commands::local_remove,
            library_commands::local_folder,
            library_commands::local_folder_pick,
            library_commands::local_open_folder,
            storage_commands::offline_marks,
            storage_commands::offline_set,
            storage_commands::playlist_offline_set,
            storage_commands::offline_sync,
            storage_commands::storage_available,
            storage_commands::offline_lists,
            storage_commands::download_status,
            storage_commands::storage_usage,
            storage_commands::storage_clear,
            storage_commands::storage_open,
            storage_commands::net_status,
            storage_commands::net_check,
            storage_commands::connection_check,
            storage_commands::log_tail,
            storage_commands::report_problem,
            storage_commands::report_error,
            storage_commands::backup_create,
            storage_commands::backup_restore,
            storage_commands::backup_folder_pick,
            storage_commands::backup_suggested_folder,
            storage_commands::library_damaged,
            library_commands::playlist_share_link,
            library_commands::take_open_link,
            storage_commands::library_restore_newest,
            storage_commands::cover_hd,
            storage_commands::cover_save,
            storage_commands::cover_drag_prepare,
            storage_commands::cover_drag_start,
            storage_commands::local_use_hd_cover,
            lyrics_commands::lyrics_get,
            lyrics_commands::lyrics_preload,
            lyrics_commands::lyrics_translate,
            lyrics_commands::lyrics_save,
            lyrics_commands::lyrics_reset,
            lyrics_commands::deepl_key_saved,
            lyrics_commands::deepl_key_set,
            library_commands::playlist_replace,
            sound_commands::trims_list,
            sound_commands::trim_set,
            sound_commands::waveform,
            sound_commands::sponsor_segments,
            sound_commands::other_versions,
            sound_commands::export_mp3,
            sound_commands::export_reveal,
            personal_commands::play_record,
            personal_commands::play_listened,
            personal_commands::play_counts,
            personal_commands::home_lists,
            personal_commands::recent_plays,
            personal_commands::home_mixes,
            personal_commands::discover,
            personal_commands::listening_stats,
            personal_commands::private_get,
            personal_commands::private_set,
            personal_commands::profile_image_set,
            personal_commands::profile_image_clear,
            personal_commands::remote_status,
            personal_commands::remote_set_on,
            personal_commands::remote_code,
            personal_commands::remote_phone_remove,
            personal_commands::remote_publish,
            personal_commands::remote_texts,
            personal_commands::playlist_cover_set,
            personal_commands::playlist_cover_clear,
            personal_commands::profile_name_set,
            personal_commands::image_save,
            personal_commands::backgrounds_list,
            personal_commands::background_add,
            personal_commands::background_look_set,
            personal_commands::background_delete,
            personal_commands::speed_dial_list,
            personal_commands::speed_dial_set,
            personal_commands::speed_dial_order,
            desktop_commands::desktop_info,
            desktop_commands::main_window_show,
            desktop_commands::mini_toggle,
            desktop_commands::lyrics_unlock,
            desktop_commands::lyrics_active,
            desktop_commands::tools_prepare,
            desktop_commands::ui_labels,
            desktop_commands::hardware_info,
            desktop_commands::discord_preview,
            desktop_commands::update_check,
            desktop_commands::release_notes,
            desktop_commands::update_ready,
            desktop_commands::update_install,
            desktop_commands::youtube_status,
            desktop_commands::youtube_sign_in,
            desktop_commands::youtube_sign_out,
            desktop_commands::youtube_playlists,
            desktop_commands::youtube_playlist_tracks,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Relay");
}
