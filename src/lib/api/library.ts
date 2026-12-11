// The library itself: overview, likes and hidden artists, follows, local music, the trash,
// and everything built from listening history (home lists, discover, stats).
import { invoke } from "@tauri-apps/api/core";
import type { AlbumPage, ArtistPage, Followed, Hidden, HomeLists, Item, Mix, Overview, Releases, SearchSource, Stats, Suggestion, Track, TrashEntry } from "./types";
import { plain } from "./helpers";

export const library = {
  libraryOverview: () => invoke<Overview>("library_overview"),

  likeSet: (track: Track, liked: boolean) => invoke<void>("like_set", { track: plain(track), liked }),
  likedList: () => invoke<Item[]>("liked_list"),
  likedIds: () => invoke<string[]>("liked_ids"),
  hiddenSet: (kind: "track" | "artist", value: string, label: string, on: boolean) => invoke<void>("hidden_set", { kind, value, label, on }),
  hiddenList: () => invoke<Hidden[]>("hidden_list"),
  followSet: (artist: Followed, on: boolean) => invoke<void>("follow_set", { artist, on }),
  followsList: () => invoke<Followed[]>("follows_list"),
  followedReleases: () => invoke<Releases[]>("followed_releases"),

  localList: () => invoke<Track[]>("local_list"),
  localAddDialog: () => invoke<boolean>("local_add_dialog"),
  localEdit: (sourceId: string, title: string, artist: string, pickCover: boolean) =>
    invoke<boolean>("local_edit", { sourceId, title, artist, pickCover }),
  localRemove: (sourceId: string) => invoke<void>("local_remove", { sourceId }),
  localFolder: () => invoke<string>("local_folder"),
  localFolderPick: () => invoke<string | null>("local_folder_pick"),
  localOpenFolder: () => invoke<void>("local_open_folder"),
  localUseHdCover: (track: Track) => invoke<void>("local_use_hd_cover", { track: plain(track) }),

  trashList: () => invoke<TrashEntry[]>("trash_list"),
  trashRestore: (kind: string, id: string) => invoke<void>("trash_restore", { kind, id }),
  trashDelete: (kind: string, id: string) => invoke<void>("trash_delete", { kind, id }),
  trashEmpty: () => invoke<void>("trash_empty"),
  trashPurgeExpired: () => invoke<void>("trash_purge_expired"),

  artistPage: (source: SearchSource, id: string) => invoke<ArtistPage>("artist_page", { source, id }),
  albumPage: (source: SearchSource, id: string) => invoke<AlbumPage>("album_page", { source, id }),

  playRecord: (track: Track, ms: number) => invoke<string | null>("play_record", { track: plain(track), ms: Math.round(ms) }),
  playListened: (id: string, ms: number) => invoke<void>("play_listened", { id, ms: Math.round(ms) }),
  playCounts: () => invoke<Record<string, number>>("play_counts"),
  homeLists: () => invoke<HomeLists>("home_lists"),
  recentPlays: () => invoke<Track[]>("recent_plays"),
  homeMixes: (today: string) => invoke<Mix[]>("home_mixes", { today }),
  discover: () => invoke<Suggestion[]>("discover"),
  listeningStats: (from: number, to: number) =>
    invoke<Stats>("listening_stats", { from: Math.floor(from), to: Math.floor(to), tzMinutes: -new Date().getTimezoneOffset() }),
  historyClear: (range: "hour" | "day" | "week" | "all") => invoke<number>("history_clear", { range }),
  privateGet: () => invoke<boolean>("private_get"),
  privateSet: (on: boolean) => invoke<void>("private_set", { on }),
};
