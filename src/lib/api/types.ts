// Shared types, constants and error handling for every backend call. Domain files live next door.


/** Sources the search can query. */
export type SearchSource = "youtube" | "soundcloud";
export const SOURCES: SearchSource[] = ["youtube", "soundcloud"];
/** Every source a song can come from. Spotify, Deezer and Apple Music songs play through a match. */
export type SourceId = SearchSource | "spotify" | "deezer" | "apple" | "local";
export const IMPORT_ONLY: ReadonlySet<string> = new Set(["spotify", "deezer", "apple"]);

export interface ArtistRef {
  id: string | null;
  name: string;
}

export interface Track {
  id: string;
  source: SourceId;
  sourceId: string;
  title: string;
  artists: ArtistRef[];
  album: { id: string; name: string } | null;
  durationMs: number | null;
  cover: string | null;
  isVideo: boolean;
  link: string | null;
  /** Imported songs: the source their audio plays from, or "none" when nothing matched. */
  via?: SourceId | "none";
  /** Plays or views on the song's service, when it says. */
  listens?: number;
}

export interface Collection {
  source: SearchSource;
  /** "track" only for SoundCloud singles on artist pages. */
  kind: "album" | "playlist" | "track";
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
  year: number | null;
}

export interface ArtistCard {
  source: SearchSource;
  id: string;
  name: string;
  avatar: string | null;
}

export interface SearchResults {
  source: SearchSource;
  tracks: Track[];
  albums: Collection[];
  artists: ArtistCard[];
  playlists: Collection[];
}

export type SearchKind = "all" | "songs" | "albums" | "artists" | "playlists";
export type Quality = "best" | "dataSaver";

export interface Account {
  id: string;
  email: string;
  displayName: string;
  avatar: string | null;
  banner: string | null;
}

export interface Prepared {
  url: string;
  loudnessDb: number | null;
  standIn: Track | null;
  via: Track | null;
}

export interface PlaylistSummary {
  id: string;
  name: string;
  cover: string | null;
  folderId: string | null;
  count: number;
  durationMs: number;
  origin: string | null;
  originUrl: string | null;
  plays: number;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface Overview {
  playlists: PlaylistSummary[];
  folders: Folder[];
  likedCount: number;
  followsCount: number;
}

export interface Item {
  itemId: string;
  addedAt: number;
  track: Track;
}

export interface Skipped {
  title: string;
  artist: string;
  reason: "deleted" | "private" | "unavailable" | "no_match";
}

export interface PlaylistDetail {
  playlist: PlaylistSummary;
  items: Item[];
  skipped: Skipped[];
}

export interface Removed {
  itemId: string;
  trackId: string;
  position: number;
  addedAt: number;
}

export interface RemoteList {
  origin: string;
  service: string;
  kind: string;
  title: string;
  owner: string;
  cover: string | null;
  tracks: Track[];
  skipped: Skipped[];
  truncated: boolean;
}

export interface ImportDone {
  jobId: string;
  ok: boolean;
  cancelled: boolean;
  error: AppError | null;
  playlistId: string | null;
  title: string;
  total: number;
  added: number;
  removed: number;
  updated: boolean;
  unmatched: Track[];
  skipped: Skipped[];
  truncated: boolean;
}

export interface ImportProgress {
  jobId: string;
  phase: "reading" | "matching";
  done: number;
  total: number;
}

export interface Hidden {
  kind: "track" | "artist";
  value: string;
  label: string;
}

export interface Followed {
  source: SearchSource;
  artistId: string;
  name: string;
  avatar: string | null;
}

export interface Releases {
  artist: Followed;
  releases: Collection[];
  failed: boolean;
}

export interface AlbumPage {
  source: SearchSource;
  id: string;
  title: string;
  artists: ArtistRef[];
  cover: string | null;
  year: number | null;
  kind: "album" | "ep" | "single";
  tracks: Track[];
  link: string | null;
}

export interface ArtistPage {
  source: SearchSource;
  id: string;
  name: string;
  avatar: string | null;
  banner: string | null;
  about: string | null;
  topTracks: Track[];
  albums: Collection[];
  singles: Collection[];
  similar: ArtistCard[];
  link: string | null;
}

export interface TrashEntry {
  kind: "playlist" | "folder" | "local";
  id: string;
  name: string;
  detail: string;
  deletedAt: number;
}

export interface Usage {
  downloadsBytes: number;
  downloadsCount: number;
  likedBytes: number;
  importedBytes: number;
  cacheSongsBytes: number;
  cacheSongsCount: number;
  artworkBytes: number;
  lyricsBytes: number;
  freeBytes: number | null;
  averageSongBytes: number;
}

export interface DownloadStatus {
  active: boolean;
  done: number;
  total: number;
  full: boolean;
  failed: number;
}

export interface ConnectionCheck {
  id: "internet" | "youtube" | "soundcloud" | "spotify" | "covers" | "lyrics";
  ok: boolean;
  code: string;
  detail: string;
}

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface Lyrics {
  synced: LyricLine[] | null;
  plain: string | null;
  instrumental: boolean;
  source: "lrclib" | "youtube" | "genius" | "user";
  credit: string | null;
}

export interface Translation {
  lines: string[];
  sourceLang: string | null;
}

export type TranslateLang = "en" | "de";

export interface Trim {
  startMs: number;
  endMs: number | null;
}

export type VersionKind = "slowed" | "slowedReverb" | "spedUp" | "nightcore" | "remix" | "live" | "acoustic" | "instrumental";

export interface Version {
  kind: VersionKind;
  track: Track;
}

export interface ExportDone {
  saved: number;
  failed: string[];
  folder: string;
  file: string | null;
}

export interface Counted {
  track: Track;
  plays: number;
}

export interface ArtistStat {
  name: string;
  plays: number;
  minutes: number;
  cover: string | null;
}

export interface HomeLists {
  recent: Track[];
  most: Counted[];
  topArtists: ArtistStat[];
}

export interface Mix {
  number: number;
  artists: string[];
  tracks: Track[];
}

export interface Suggestion {
  artist: ArtistCard;
  because: string;
}

export interface Stats {
  minutes: number;
  plays: number;
  songs: number;
  artists: number;
  topSongs: Counted[];
  topArtists: ArtistStat[];
  topDay: { day: number; minutes: number } | null;
  longestStreak: number;
  streakStart: number | null;
  firstPlay: number | null;
  peakHour: number | null;
}

export type PinKind = "playlist" | "album" | "artist";

export interface Pin {
  kind: PinKind;
  /** Catalog source for albums and artists; "" for playlists. */
  source: "" | SearchSource;
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
}

export interface Background {
  id: string;
  url: string;
  animated: boolean;
  /** Unchecked JSON from the database; read through `readLook`. */
  look: unknown;
}

/** Error shape returned by every failing command. */
/** A helper program's download (yt-dlp, ffmpeg). */
export interface ToolProgress {
  tool: "yt-dlp" | "ffmpeg";
  phase: "waiting" | "downloading" | "unpacking" | "ready" | "failed";
  done: number;
  total: number;
}

/** The app lock of the signed-in account. */
export interface LockStatus {
  pin: boolean;
  hello: boolean;
  helloAvailable: boolean;
  locked: boolean;
  waitSecs: number;
}

/** Relay Online: the account and what the server knows about it. */
export interface OnlineStatus {
  /** Whether a Relay Online server is there at all. */
  available: boolean;
  /** The username friends add, when this account has one. */
  username: string | null;
  /** The name chosen at sign-up when the online account could not be made yet. */
  pending: string | null;
  /** Whether the library is synced. */
  syncOn: boolean;
  /** The server in use (the user's own, or the one this build knows). */
  server: string | null;
  /** When the library was last uploaded, in seconds since the epoch. */
  syncedAt: number | null;
}

/** The server addresses: the one in use and the one this build was made with. */
export interface OnlineServer {
  current: string | null;
  build: string | null;
}

/** What a friend is playing right now. */
export interface OnlineActivity {
  title: string;
  artist: string;
  cover: string | null;
  link: string | null;
  /** True while the song is still playing. */
  now: boolean;
  /** When the song started, by the friend's clock (their machine's time). */
  startedAt: number;
  /** The song's full length. */
  durationMs: number;
  updatedAt: number;
  /** The room the friend is in, when there is one. */
  room: string | null;
  /** The service the song plays from and its id there (so Relay can play the same song). */
  source: string | null;
  sourceId: string | null;
}

export interface OnlineFriend {
  username: string;
  activity: OnlineActivity | null;
}

/** A playlist this account builds with a friend. */
export interface OnlineCollab {
  id: number;
  mine: boolean;
  title: string;
  other: string;
  localId: string;
}

export interface OnlineFriends {
  friends: OnlineFriend[];
  /** Usernames that asked to be friends. */
  incoming: string[];
  /** Usernames this account asked. */
  outgoing: string[];
}

/** A song a friend sent. `source` + `sourceId` say what to play. */
export interface OnlineShare {
  id: number;
  sender: string;
  source: string | null;
  sourceId: string | null;
  title: string;
  artist: string;
  cover: string | null;
  createdAt: number;
}

export interface OnlineTaste {
  artists: { artist: string; plays: number }[];
}

/** A song found by a line of its lyrics. */
export interface LyricHit {
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
  line: string;
}

export interface AppError {
  code: string;
  detail: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "code" in e;
}
/** What the backend shows outside the window: media overlay, tray, Discord. */
export interface NowPlayingInfo {
  title: string;
  artist: string;
  album: string | null;
  cover: string | null;
  durationMs: number;
  artistId: string | null;
  links: { youtube: string | null; soundcloud: string | null; spotify: string | null };
  /** The service the song plays from and its id there (so a friend can play the same song). */
  source?: string | null;
  sourceId?: string | null;
}

export interface DesktopInfo {
  startedInTray: boolean;
  game: boolean;
  shortcutOk: boolean;
  miniCustom: boolean;
  lyricsCustom: boolean;
  lyricsUnlocked: boolean;
  discord: "off" | "waiting" | "connected";
  version: string;
  helperBlocked: boolean;
}

export interface UiLabels {
  play: string;
  pause: string;
  next: string;
  previous: string;
  privateSession: string;
  miniPlayer: string;
  unlockLyrics: string;
  lockLyrics: string;
  show: string;
  quit: string;
  paused: string;
  listenYoutube: string;
  listenSoundcloud: string;
  listenSpotify: string;
}

export type VisualQuality = "high" | "medium" | "low";

export interface HardwareInfo {
  hardware: {
    cpu: string;
    cores: number;
    ramGb: number;
    gpu: string;
    gpuIntegrated: boolean;
    width: number;
    height: number;
    refreshHz: number;
  };
  recommended: { quality: VisualQuality; reason: "weak" | "integratedSmall" | "integratedScreen" | "strong" };
}

/** Discord's activity as the backend would send it (shape from Discord's RPC). */
export interface DiscordActivity {
  details: string;
  state: string;
  timestamps?: { start: number; end: number };
  assets?: { large_image?: string; large_text?: string; small_image?: string; small_text?: string };
  buttons?: { label: string; url: string }[];
}

export interface UpdateInfo {
  version: string;
  notes: string;
}

/** The phone remote as Settings shows it. */
export interface RemoteStatus {
  on: boolean;
  /** "192.168.1.5:47800", the likeliest first. */
  addresses: string[];
  phones: { id: string; name: string; added: number }[];
}

/** A one-time code that connects one phone. */
export interface RemoteCode {
  code: string;
  expiresInMs: number;
  /** Rows of "1" (dark) and "0". */
  qr: string[];
}
