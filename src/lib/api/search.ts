// Search, playback preparation and matching: everything that turns a query or a track
// into playable audio or page data.
import { invoke } from "@tauri-apps/api/core";
import type { ArtistCard, ArtistPage, AlbumPage, Collection, Prepared, Quality, SearchKind, SearchResults, SearchSource, Track, Trim, Version } from "./types";
import { plain } from "./helpers";

export const search = {
  search: (source: SearchSource, query: string, kind: SearchKind) => invoke<SearchResults>("search", { source, query, kind }),
  searchHistory: () => invoke<string[]>("search_history"),
  searchHistoryAdd: (query: string) => invoke<void>("search_history_add", { query }),
  searchHistoryClear: () => invoke<void>("search_history_clear"),
  collectionTracks: (source: SearchSource, kind: string, id: string) => invoke<Track[]>("collection_tracks", { source, kind, id }),
  autoplayTracks: (track: Track) => invoke<Track[]>("autoplay_tracks", { track: plain(track) }),

  prepareTrack: (track: Track, quality: Quality, retry = false) => invoke<Prepared>("prepare_track", { track: plain(track), quality, retry }),
  prefetchTrack: (track: Track, quality: Quality) => invoke<void>("prefetch_track", { track: plain(track), quality }),
  warmTrack: (track: Track, quality: Quality) => invoke<boolean>("warm_track", { track: plain(track), quality }),

  artistPage: (source: SearchSource, id: string) => invoke<ArtistPage>("artist_page", { source, id }),
  artistFind: (name: string) => invoke<ArtistCard | null>("artist_find", { name }),
  albumPage: (source: SearchSource, id: string) => invoke<AlbumPage>("album_page", { source, id }),
  soundcloudTrack: (id: string) => invoke<Track>("soundcloud_track", { id }),

  matchCandidates: (track: Track, query: string | null) => invoke<Track[]>("match_candidates", { track: plain(track), query }),
  matchGet: (track: Track) => invoke<Track | null>("match_get", { track: plain(track) }),
  matchSet: (track: Track, matched: Track) => invoke<void>("match_set", { track: plain(track), matched: plain(matched) }),
  prematch: (tracks: Track[]) => invoke<void>("prematch", { tracks: tracks.map(plain) }),

  youtubeStatus: () => invoke<{ signedIn: boolean; expired: boolean }>("youtube_status"),
  youtubeSignIn: () => invoke<void>("youtube_sign_in"),
  youtubeSignOut: () => invoke<void>("youtube_sign_out"),
  youtubePlaylists: () => invoke<Collection[]>("youtube_playlists"),
  youtubePlaylistTracks: (id: string) => invoke<Track[]>("youtube_playlist_tracks", { id }),

  trimsList: () => invoke<Record<string, Trim>>("trims_list"),
  trimSet: (track: Track, trim: Trim | null) => invoke<void>("trim_set", { track: plain(track), trim }),
  waveform: (track: Track) => invoke<number[]>("waveform", { track: plain(track) }),
  sponsorSegments: (videoId: string) => invoke<[number, number][]>("sponsor_segments", { videoId }),
  otherVersions: (track: Track) => invoke<Version[]>("other_versions", { track: plain(track) }),
  coverHd: (track: Track) => invoke<string | null>("cover_hd", { track: plain(track) }),
};
