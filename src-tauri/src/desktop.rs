//! Everything outside the main window that follows the player: the media overlay, taskbar
//! buttons, keep-awake, tray, Discord, overlays and Game mode. The UI reports the song and
//! play state; this fans it out. Also start with Windows.

use crate::discord::{self, Discord};
use crate::media::NowPlaying;
use crate::overlays::{self, Overlays};
use crate::power::KeepAwake;
use crate::tray::{self, Tray};
use crate::AppState;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Passed by the Windows startup entry: start hidden in the tray.
pub const TRAY_ARG: &str = "--tray";

pub struct Desktop {
    pub now: Mutex<Option<NowPlaying>>,
    pub playing: AtomicBool,
    /// Position and length at the last report, for Discord's timeline.
    pub position: Mutex<(u64, u64)>,
    /// A fullscreen game is in front and Game mode is on.
    pub game: AtomicBool,
    pub awake: KeepAwake,
    pub overlays: Overlays,
    pub tray: Tray,
    pub discord: Discord,
    /// Started by Windows at sign-in, hidden in the tray.
    pub started_in_tray: bool,
    /// Artist photos for Discord's corner badge, by YouTube Music artist id.
    artist_photos: Mutex<HashMap<String, Option<String>>>,
}

impl Desktop {
    pub fn new(started_in_tray: bool) -> Self {
        Self {
            now: Mutex::new(None),
            playing: AtomicBool::new(false),
            position: Mutex::new((0, 0)),
            game: AtomicBool::new(false),
            awake: KeepAwake::default(),
            overlays: Overlays::default(),
            tray: Tray::default(),
            discord: Discord::default(),
            started_in_tray,
            artist_photos: Mutex::new(HashMap::new()),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn on_track(state: &Arc<AppState>, np: NowPlaying) {
    let mut np = np;
    // Imported and local songs have no link of their own, so Discord would show no Listen
    // buttons at all. The version they play through (their match) does have one.
    let no_link = np.links.youtube.is_none() && np.links.soundcloud.is_none();
    if no_link {
        if let (Some(source), Some(source_id)) = (&np.source, &np.source_id) {
            if let Ok(Some(Some(via))) = crate::library::get_match(&state.db, source, source_id) {
                if via.source == "youtube" && np.links.youtube.is_none() {
                    np.links.youtube = via.link;
                } else if via.source == "soundcloud" && np.links.soundcloud.is_none() {
                    np.links.soundcloud = via.link;
                }
            }
        }
    }
    state.media.set_track(&np);
    *state.desktop.position.lock().unwrap_or_else(|p| p.into_inner()) = (0, np.duration_ms);
    *state.desktop.now.lock().unwrap_or_else(|p| p.into_inner()) = Some(np);
    tray::refresh(&state.app);
    refresh_discord(state);
    crate::online::on_playback(state);
}

pub fn on_state(state: &Arc<AppState>, playing: bool, position_ms: u64, duration_ms: u64) {
    state.media.set_playing(playing);
    state.media.set_position(position_ms, duration_ms);
    let d = &state.desktop;
    let was = d.playing.swap(playing, Ordering::SeqCst);
    *d.position.lock().unwrap_or_else(|p| p.into_inner()) = (position_ms, duration_ms);
    if was != playing {
        d.awake.set(playing);
        crate::taskbar::set_playing(&state.app, playing);
        tray::refresh(&state.app);
        crate::online::on_playback(state);
    }
    refresh_discord(state);
}

fn discord_options(state: &AppState) -> Option<discord::Options> {
    let b = |key: &str, default: bool| state.db.pref::<bool>(key).unwrap_or(default);
    if !b("discord", true) {
        return None;
    }
    Some(discord::Options {
        format: state.db.pref::<String>("discordFormat").unwrap_or_else(|| "title".into()),
        timeline: b("discordTimeline", true),
        artwork: b("discordArtwork", true),
        artist_badge: b("discordArtistBadge", false),
        show_paused: b("discordShowPaused", false),
        buttons: [b("discordButtonYoutube", true), b("discordButtonSoundcloud", true), b("discordButtonSpotify", true)],
    })
}

/// The activity Discord would show right now (also the settings page's preview).
pub fn discord_activity(state: &Arc<AppState>, force_on: bool) -> Option<serde_json::Value> {
    let options = match discord_options(state) {
        Some(o) => o,
        None if force_on => discord::Options {
            format: "title".into(),
            timeline: true,
            artwork: true,
            artist_badge: false,
            show_paused: false,
            buttons: [true; 3],
        },
        None => return None,
    };
    let np = state.desktop.now.lock().unwrap_or_else(|p| p.into_inner()).clone()?;
    let playing = state.desktop.playing.load(Ordering::SeqCst);
    let (pos, _) = *state.desktop.position.lock().unwrap_or_else(|p| p.into_inner());
    let photo = if options.artist_badge { artist_photo(state, np.artist_id.as_deref()) } else { None };
    let labels = state.desktop.tray.labels.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let texts = discord::Texts {
        paused: &labels.paused,
        listen: [&labels.listen_youtube, &labels.listen_soundcloud, &labels.listen_spotify],
    };
    discord::activity(&np, playing, pos, now_ms(), &options, photo.as_deref(), &texts)
}

pub fn refresh_discord(state: &Arc<AppState>) {
    // Private Session suppresses presence too: sending an empty activity clears the last
    // song from Discord immediately, and later playback changes remain hidden until it ends.
    let activity = if state.private.load(Ordering::Relaxed) {
        None
    } else if discord_options(state).is_some() {
        discord_activity(state, false)
    } else {
        None
    };
    state.desktop.discord.set(activity);
}

/// The artist's photo if it's known; otherwise looked up once in the background, and Discord
/// updated when it arrives.
fn artist_photo(state: &Arc<AppState>, artist_id: Option<&str>) -> Option<String> {
    let id = artist_id?.to_string();
    if let Some(known) = state.desktop.artist_photos.lock().unwrap_or_else(|p| p.into_inner()).get(&id) {
        return known.clone();
    }
    state.desktop.artist_photos.lock().unwrap_or_else(|p| p.into_inner()).insert(id.clone(), None);
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        match crate::library_commands::cached_artist(&state, crate::sources::YOUTUBE, &id).await {
            Ok(page) => {
                state.desktop.artist_photos.lock().unwrap_or_else(|p| p.into_inner()).insert(id, page.avatar);
                refresh_discord(&state);
            }
            Err(_) => {
                state.desktop.artist_photos.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
            }
        }
    });
    None
}

pub fn set_game(state: &Arc<AppState>, active: bool) {
    if state.desktop.game.swap(active, Ordering::SeqCst) == active {
        return;
    }
    let _ = state.app.emit("game-mode", active);
    if !active {
        // Downloads paused for the game pick up again.
        crate::storage::sync(state);
    }
}

pub fn is_game(state: &AppState) -> bool {
    state.desktop.game.load(Ordering::SeqCst)
}

// ---- start with Windows ----------------------------------------------------------------------

/// Adds or removes the Windows startup entry. Re-written on every start while on, so it keeps
/// pointing at the installed exe after an update.
pub fn sync_autostart(state: &AppState) {
    #[cfg(windows)]
    {
        let on = state.db.pref::<bool>("startWithWindows").unwrap_or(false);
        let result: Result<(), String> = if on {
            match std::env::current_exe() {
                Ok(exe) => crate::winreg::set_user_string(RUN_KEY, crate::app_name(), &format!("\"{}\" {TRAY_ARG}", exe.display())).map_err(|e| e.to_string()),
                Err(e) => Err(e.to_string()),
            }
        } else {
            crate::winreg::delete_user_value(RUN_KEY, crate::app_name()).map_err(|e| e.to_string())
        };
        if let Err(e) = result {
            eprintln!("start with Windows entry failed: {e}");
        }
    }
    // macOS: started from Login Items, which Relay can't write to without more plumbing.
    #[cfg(not(windows))]
    let _ = state;
}

// ---- settings ---------------------------------------------------------------------------------

/// Applies a changed PC setting that something outside the page depends on.
pub fn on_setting(state: &Arc<AppState>, key: &str) {
    let app = &state.app;
    match key {
        "miniPlayer" => {
            crate::os_events::set_shortcut(mini_shortcut(state));
            overlays::apply_mini_settings(app);
            tray::refresh(app);
        }
        "miniShortcut" => crate::os_events::set_shortcut(mini_shortcut(state)),
        "miniPosition" => overlays::reset_position(app, overlays::MINI),
        "miniOnTop" => overlays::apply_mini_settings(app),
        "desktopLyrics" => overlays::sync_lyrics(app),
        "lyricsPosition" => overlays::reset_position(app, overlays::LYRICS),
        "gameMode" => crate::os_events::set_game_mode(state.db.pref::<bool>("gameMode").unwrap_or(false)),
        "startWithWindows" => sync_autostart(state),
        "youtubeUseAccount" => crate::youtube_account::sync_tools(state),
        k if k.starts_with("discord") => refresh_discord(state),
        _ => {}
    }
}

/// The shortcut to register: none while the mini player is off.
pub fn mini_shortcut(state: &AppState) -> Option<crate::os_events::Shortcut> {
    if !state.db.pref::<bool>("miniPlayer").unwrap_or(true) {
        return None;
    }
    let text = state.db.pref::<String>("miniShortcut").unwrap_or_else(|| "Alt+Shift+O".into());
    crate::os_events::parse_shortcut(&text)
}

/// Last things before the process ends: the Windows media overlay lets go of the song.
pub fn before_exit(state: &AppState) {
    // The run ends as it should, so the next start has nothing to report.
    let _ = state.db.device_delete(crate::STARTED_KEY);
    state.media.clear();
    // A room held at quit would keep its name on friends' screens: let go of it, and
    // tell the friends list so.
    if state.online.room.lock().unwrap_or_else(|p| p.into_inner()).take().is_some() {
        crate::online::report_room_goodbye(state);
    }
}
