// Downloads and cache: offline marks, the storage page's numbers, and the network checks
// that back them up.
import { invoke } from "@tauri-apps/api/core";
import type { ConnectionCheck, DownloadStatus, Track, Usage } from "./types";
import { plain } from "./helpers";

export const storage = {
  offlineMarks: () => invoke<{ songs: string[]; playlists: string[] }>("offline_marks"),
  offlineSet: (tracks: Track[], on: boolean) => invoke<void>("offline_set", { tracks: tracks.map(plain), on }),
  playlistOfflineSet: (id: string, on: boolean) => invoke<void>("playlist_offline_set", { id, on }),
  offlineSync: () => invoke<void>("offline_sync"),
  storageAvailable: () => invoke<{ downloaded: string[]; cached: string[] }>("storage_available"),
  offlineLists: () => invoke<{ downloaded: Track[]; cached: Track[] }>("offline_lists"),
  downloadStatus: () => invoke<DownloadStatus>("download_status"),
  storageUsage: () => invoke<Usage>("storage_usage"),
  storageClear: (what: "songs" | "artwork" | "lyrics" | "downloads") => invoke<void>("storage_clear", { what }),
  storageOpen: (what: "downloads" | "cache") => invoke<void>("storage_open", { what }),
  netStatus: () => invoke<boolean>("net_status"),
  netCheck: () => invoke<boolean>("net_check"),
  connectionCheck: () => invoke<ConnectionCheck[]>("connection_check"),
};
