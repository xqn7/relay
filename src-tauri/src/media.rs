//! The OS media overlay: on Windows that's SMTC (the volume flyout / lock screen), which also
//! routes hardware media keys to the player. macOS gets no overlay for now.

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaKey {
    action: &'static str,
    position_ms: Option<u64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub cover: Option<String>,
    pub duration_ms: u64,
    /// The first artist's YouTube Music id, for the artist photo on Discord.
    #[serde(default)]
    pub artist_id: Option<String>,
    /// Links to the song on each service it's known on (Discord's profile buttons).
    #[serde(default)]
    pub links: SongLinks,
    /// The service the song plays from and its id there, so friends can play the same song.
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub source_id: Option<String>,
}

#[derive(Clone, Default, Deserialize)]
pub struct SongLinks {
    pub youtube: Option<String>,
    pub soundcloud: Option<String>,
    pub spotify: Option<String>,
}

#[cfg(windows)]
mod imp {
    use std::sync::Mutex;
    use tauri::{AppHandle, Emitter};
    use windows::core::{factory, Ref, HSTRING};
    use windows::Foundation::{TimeSpan, TypedEventHandler, Uri};
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs, SystemMediaTransportControls,
        SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::RandomAccessStreamReference;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

    use super::{MediaKey, NowPlaying};

    pub struct MediaControls(Mutex<Option<SystemMediaTransportControls>>);

    /// TimeSpan counts 100-nanosecond ticks.
    fn span(ms: u64) -> TimeSpan {
        TimeSpan { Duration: ms as i64 * 10_000 }
    }

    impl MediaControls {
    pub fn attach(app: &AppHandle, hwnd: Option<isize>) -> Self {
        match hwnd.and_then(|h| Self::create(app, h)) {
            Some(smtc) => Self(Mutex::new(Some(smtc))),
            None => {
                eprintln!("media overlay unavailable");
                Self(Mutex::new(None))
            }
        }
    }

    fn create(app: &AppHandle, hwnd: isize) -> Option<SystemMediaTransportControls> {
        let r: windows::core::Result<SystemMediaTransportControls> = (|| {
            let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
            let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(HWND(hwnd as *mut _))? };
            smtc.SetIsEnabled(true)?;
            smtc.SetIsPlayEnabled(true)?;
            smtc.SetIsPauseEnabled(true)?;
            smtc.SetIsNextEnabled(true)?;
            smtc.SetIsPreviousEnabled(true)?;
            smtc.SetIsStopEnabled(true)?;

            let handle = app.clone();
            smtc.ButtonPressed(&TypedEventHandler::new(
                move |_: Ref<SystemMediaTransportControls>, args: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
                    let action = match args.ok()?.Button()? {
                        SystemMediaTransportControlsButton::Play => "play",
                        SystemMediaTransportControlsButton::Pause => "pause",
                        SystemMediaTransportControlsButton::Stop => "pause",
                        SystemMediaTransportControlsButton::Next => "next",
                        SystemMediaTransportControlsButton::Previous => "previous",
                        _ => return Ok(()),
                    };
                    let _ = handle.emit("media-key", MediaKey { action, position_ms: None });
                    Ok(())
                },
            ))?;

            let handle = app.clone();
            smtc.PlaybackPositionChangeRequested(&TypedEventHandler::new(
                move |_: Ref<SystemMediaTransportControls>, args: Ref<PlaybackPositionChangeRequestedEventArgs>| {
                    let ticks = args.ok()?.RequestedPlaybackPosition()?.Duration.max(0) as u64;
                    let _ = handle.emit("media-key", MediaKey { action: "seek", position_ms: Some(ticks / 10_000) });
                    Ok(())
                },
            ))?;
            Ok(smtc)
        })();
        r.ok()
    }

    fn with(&self, f: impl FnOnce(&SystemMediaTransportControls) -> windows::core::Result<()>) {
        let guard = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(smtc) = guard.as_ref() {
            // The overlay is cosmetic: a failure here must never affect playback.
            if let Err(e) = f(smtc) {
                eprintln!("media overlay update failed: {e}");
            }
        }
    }

    pub fn set_track(&self, np: &NowPlaying) {
        self.with(|smtc| {
            let du = smtc.DisplayUpdater()?;
            du.SetType(MediaPlaybackType::Music)?;
            let props = du.MusicProperties()?;
            props.SetTitle(&HSTRING::from(np.title.as_str()))?;
            props.SetArtist(&HSTRING::from(np.artist.as_str()))?;
            props.SetAlbumTitle(&HSTRING::from(np.album.as_deref().unwrap_or("")))?;
            match np.cover.as_deref().filter(|c| c.starts_with("https://")) {
                Some(url) => du.SetThumbnail(&RandomAccessStreamReference::CreateFromUri(&Uri::CreateUri(&HSTRING::from(url))?)?)?,
                None => du.SetThumbnail(None)?,
            }
            du.Update()
        });
        self.set_position(0, np.duration_ms);
    }

    pub fn set_playing(&self, playing: bool) {
        self.with(|smtc| {
            smtc.SetPlaybackStatus(if playing { MediaPlaybackStatus::Playing } else { MediaPlaybackStatus::Paused })
        });
    }

    pub fn set_position(&self, position_ms: u64, duration_ms: u64) {
        self.with(|smtc| {
            let tl = SystemMediaTransportControlsTimelineProperties::new()?;
            tl.SetStartTime(span(0))?;
            tl.SetMinSeekTime(span(0))?;
            tl.SetEndTime(span(duration_ms))?;
            tl.SetMaxSeekTime(span(duration_ms))?;
            tl.SetPosition(span(position_ms.min(duration_ms)))?;
            smtc.UpdateTimelineProperties(&tl)
        });
    }

    pub fn clear(&self) {
        self.with(|smtc| {
            smtc.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
            smtc.DisplayUpdater()?.ClearAll()
        });
    }
}
}

#[cfg(windows)]
pub use imp::MediaControls;

/// No OS media overlay on macOS yet: the methods are there, they just do nothing.
#[cfg(not(windows))]
#[derive(Default)]
pub struct MediaControls;

#[cfg(not(windows))]
impl MediaControls {
    pub fn attach(_app: &tauri::AppHandle, _hwnd: Option<isize>) -> Self {
        Self
    }

    pub fn set_track(&self, _np: &NowPlaying) {}

    pub fn set_playing(&self, _playing: bool) {}

    pub fn set_position(&self, _position_ms: u64, _duration_ms: u64) {}

    pub fn clear(&self) {}
}
