<div align="center">
  <img src="src-tauri/icons/128x128.png" width="76" height="76" alt="Relay logo" />
  <h1>Relay</h1>
  <p><strong>A small desktop music player for Windows.</strong><br />
  One library for every stream: YouTube Music and SoundCloud in the same queue, and playlists
  brought over from Spotify, Apple Music, Deezer, YouTube and SoundCloud.</p>
  <p>
    <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0a0a0b?style=flat-square" />
    <img alt="Latest release" src="https://img.shields.io/github/v/release/xqn7/relay?style=flat-square&color=0a0a0b" />
    <img alt="License: GPL-3.0 or later" src="https://img.shields.io/badge/license-GPL--3.0%20or%20later-0a0a0b?style=flat-square" />
  </p>
  <p>
    <a href="#install">Install</a> ·
    <a href="#getting-your-music-in">Get music in</a> ·
    <a href="#running-your-own-server">Run it yourself</a> ·
    <a href="#building-from-source">Build from source</a> ·
    <a href="#data-and-privacy">Privacy</a>
  </p>
</div>

---

Relay plays the audio itself (no embedded web players), so it keeps playing in the background,
has gapless playback, crossfade, an equalizer, synced lyrics, an offline song cache and a
floating mini player. Accounts are local to your PC; nothing is sent to a Relay server, because
there isn't one.

## What it does

- **Search and play from two services at once.** YouTube Music and SoundCloud results sit
  together; either can answer for the other when a source is broken.
- **Mix both in one place.** A single queue and set of playlists can hold songs from either
  source, plus your own files.
- **Import real playlists.** Paste a link from Spotify, Apple Music, Deezer, YouTube or
  SoundCloud and the songs are matched to something playable, with a report and per-song fixes
  for what isn't.
- **Files you already own.** Drag music and video in; they are copied, never moved or changed.
- **Sound shaping.** Gapless playback, crossfade, loudness normalisation, a 10-band equalizer,
  speed and pitch, per-song trims.
- **Lyrics.** Synced lyrics that follow the song, with optional translation.
- **Works offline.** Keep saved playlists, saved songs and the song cache on this PC for
  listening without internet.
- **Stays out of the way.** System media keys, a tray menu, a floating mini player and a
  desktop lyrics window, all quiet until something needs your attention.
- **Looks the way you want.** A dark theme with a backdrop taken from the playing album's
  colors, and a light one.
- **Your data is yours.** Local accounts, automatic backups to a folder you choose, and an
  optional self-hosted server for syncing between two PCs.
- **Optional side by side.** Discord Rich Presence and short share links for playlists.
- **Keeps itself current.** The installer is signed for the in-app updater, which offers new
  versions and installs them on restart.

## Install

Download `Relay_<version>_x64-setup.exe` from the
[latest release](https://github.com/xqn7/relay/releases/latest) and run it. It installs for
your Windows user only (no admin rights), with Start menu and desktop shortcuts and a normal
uninstaller. Relay updates itself: new versions download in the background and install when you
restart it.

Windows SmartScreen may warn on first install because the installer isn't code-signed with a paid
certificate. Click "More info" → "Run anyway".

On first start Relay downloads two helper programs in the background into its own data folder,
each checked against its published SHA-256: yt-dlp (about 24 MB download, 63 MB unpacked, plays
YouTube audio) and ffmpeg (about 115 MB, for video files, MP3 export and waveforms). Until
yt-dlp is ready, songs play from SoundCloud.

## Getting your music in

### Playlists, albums and songs

1. Copy a link: Share → Copy link in Spotify, Apple Music, Deezer, YouTube / YouTube Music or
   SoundCloud. Short links (`spotify.link`, `deezer.page.link`) and `spotify:` URIs work too.
2. In Relay: Library → **Import**, paste it. You see the name, cover and song count first.
3. Click Import. Songs from Spotify, Apple Music and Deezer are matched to YouTube Music
   (SoundCloud as backup) by artist, title and length. A report lists anything that couldn't be
   found or played, and why. Wrong matches are fixed per song with **Fix match**.

Importing the same link again updates the playlist (new songs added, removed ones removed)
instead of making a copy. M3U/M3U8 files are imported from the Import box ("M3U file") and
exported from a playlist's menu.

Spotify playlists with more than 100 songs are read in full through Spotify's web player. If that
ever fails, Relay imports the first 100 and says so.

### Spotify Liked Songs

Liked Songs are private on Spotify, so there are two ways (both explained in the app under
Liked Songs → Import Liked Songs):

- **Paste the links:** in the Spotify desktop app open Liked Songs, click one song, press
  Ctrl+A, then Ctrl+C, and paste into Relay.
- **Data export:** request your data on spotify.com (Account → Privacy → Download your data).
  The zip you get by email contains `YourLibrary.json`; pick that file in Relay.

### Your own files

Drag audio files (mp3, m4a, aac, flac, wav, ogg, opus) or videos (mp4, mkv, webm, mov) onto the
window, or use **Add files** on the Local music page. Relay copies them into
`Music\Relay\Local music` (changeable in Settings → Cache & Storage); originals are never moved
or changed. Files you put into that folder yourself appear on their own.

## Backups

Your accounts, liked songs, playlists, followed artists, history and settings live in Relay's
database on this PC. Turn on **automatic backup** (offered in the welcome setup, or Settings →
Cache & Storage) and Relay keeps `Relay library.relaybackup` up to date in a folder you choose,
a couple of minutes after every change, plus a dated copy each week. A OneDrive folder keeps it
online as well. After a Windows reset or on a new PC, install Relay and click **Restore a
backup** on the sign-in screen. Music files aren't part of the backup.

## Relay Online

Relay can talk to a **Relay Online** server: a small Cloudflare Worker (the source is in
`server/`) that gives every account a username, lets friends see what you play, keeps an
encrypted copy of your library so another PC can pick it up, makes short share links and
holds listen-together rooms.

- **Your password never leaves the PC.** Two keys come from it with Argon2: one proves the
  account to the server (which keeps only its hash), the other encrypts the library, so the
  server can't read it.
- **The library stays on the PC unless you ask.** It is only uploaded, encrypted, after you
  turn on **Library sync** in Settings → Account. The [web player](https://xqn7.github.io/relay/play/)
  plays that library in a browser. A private session sends nothing.
- **The server address is yours to choose.** The build knows one address, and Settings →
  Online → **Server address** points Relay at another one (a Worker of your own, or one
  running on your own machine at `http://127.0.0.1:8787`).

A second PC gets the library back with **Restore from Relay Online** on the sign-in screen:
sign in with your username and password, and the synced library comes down and is restored.

### Running your own server

```
cd server
npm install
npx wrangler login               # once, in a browser
npx wrangler d1 migrations apply relay --remote
npx wrangler secret put TICKET_SECRET
npx wrangler secret put ADMIN_KEY
npx wrangler deploy
```

`TICKET_SECRET` signs the one-minute tickets for the rooms' WebSockets and `ADMIN_KEY` opens
the owner's statistics page (`/admin`); both are secrets, so they never go into the repository.
Write the address of the deployed Worker into `server/url.txt` (also not in the repository) and
build the app: it takes that address as the one to use. The Worker itself is tested with:

```
cd server
npx wrangler dev --port 8787 --ip 127.0.0.1   # in one window
npm test                                       # in another
```

`scripts/publish-online.ps1` does the whole thing in one go (migrations, secrets, publish, the
address in `server/url.txt` and, with `-Build`, the app with the new address). The first publish
needs a workers.dev subdomain: Cloudflare creates that the first time the Workers & Pages page
is opened in the dashboard, not through the API.

## When something stops working

Settings → Cache & Storage → **Check connection** tests your internet and each service. Most
YouTube problems are fixed by Settings → About → **Update** next to the YouTube helper. If YouTube
asks to confirm you're not a bot (common on VPNs), sign in under Settings → YouTube. Details per
service, for developers: [FIXING.md](FIXING.md).

## Building from source

Requirements:

- Windows 10 or 11 (x64) with WebView2 (built into Windows 11; Windows 10 gets it with Edge)
- [Node.js](https://nodejs.org) 24 with npm
- [Rust](https://rustup.rs) 1.90 or newer, `x86_64-pc-windows-msvc`
- Visual Studio 2022+ Build Tools with "Desktop development with C++"

```
npm install
npm start
```

`npm start` runs Relay in development mode with live reload. `npm run app` builds a release
exe at `src-tauri\target\release\Relay Dev.exe`, without an installer.

Both run as **Relay Dev** (`src-tauri/tauri.dev.conf.json`), a separate app from the installed
Relay: its own data folder (`%APPDATA%\app.relay.player.dev`), account, sign-ins and
start-with-Windows entry, and it never updates itself. You can test changes while the installed
Relay keeps your real library, and both can run at the same time. The installer and the
updater only come from `scripts\release.ps1`, which builds the real Relay.

Checks:

```
npm run check        # TypeScript and Svelte
npm test             # frontend unit tests
cd src-tauri
cargo test           # backend unit tests
cargo clippy --all-targets
cd ../server
npm run check        # the Worker's syntax
npm test             # the Worker's protocol (needs `npx wrangler dev` running)
```

### Releasing

`scripts\release.ps1 -Version 1.2.3 -Notes "What changed"` sets the version everywhere, runs the
tests, builds the installer, signs it for the updater with the key in
`%USERPROFILE%\.relay-keys\relay-updater.key` and writes `latest.json`, all in
`%LOCALAPPDATA%\relay-release\` so the project folder only ever holds Relay Dev builds. Add
`-Publish` to push and create the GitHub release. The private key is never part of the
repository; its public half is `PUBLIC_KEY` in `src-tauri/src/updater.rs`.

## How it's put together

- **Tauri 2** shell (Rust backend, the system's WebView2) with a **Svelte 5** frontend.
- All network requests run in Rust: YouTube Music catalog through `rustypipe`, YouTube audio
  through yt-dlp, SoundCloud's web API, and the import-only readers for Spotify, Apple Music and
  Deezer. Each service is one file in `src-tauri/src/sources/`.
- Songs resolve in a fixed order: on disk (Local music, offline saves, song cache), then the
  song's own service, then a stand-in from the other one (YouTube first, SoundCloud second),
  20 seconds at most.
- Audio streams through Rust to the page (`relay://`), which plays it with the Web Audio API:
  two decks for gapless and crossfade, normalization, a 10-band EQ, speed and pitch.
- Everything is stored in one SQLite database in `%APPDATA%\app.relay.player`; songs, covers and
  helper programs in `%LOCALAPPDATA%\app.relay.player`.

```
├── src/          Svelte 5 app: pages, shell, shared components, stores
├── src-tauri/    Rust: streaming, SQLite, matching, every service reader
├── server/       Relay Online: Cloudflare Worker, D1 migrations, tests
├── scripts/      release and publish scripts
├── docs/open/    the page that hands shared playlist links to the app
└── index.html    the window itself (overlay.html is the mini player and lyrics)
```

## Data and privacy

Accounts, passwords (Argon2id hashes), playlists, history and settings stay on your PC. Relay
talks to the music services, LRCLIB (lyrics), Google Translate (only when you turn on lyrics
translation; or DeepL with your own key), SponsorBlock (song hashes only, to skip talking
intros in music videos) and GitHub (updates and helper downloads). The YouTube sign-in is
optional; its cookies are kept in Windows Credential Manager.

With Relay Online turned on, the server knows your username, the friends you added, the song
you are playing (only while "Show what I play" is on) and an encrypted blob of your library it
can't read. The blob's key comes from your password and never leaves the PC.

## License

Copyright (C) 2026 xqn7. Licensed under the GNU General Public License v3.0 or later —
see [LICENSE](LICENSE).

Relay isn't made by or connected to YouTube, SoundCloud, Spotify, Apple or Deezer. It uses their
public web pages and web APIs, which can change at any time; see [FIXING.md](FIXING.md).
