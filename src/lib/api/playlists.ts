// Playlists and their folders, importing (links, files, M3U) and exporting (M3U, MP3).
import { invoke } from "@tauri-apps/api/core";
import type { ExportDone, PlaylistDetail, RemoteList, Removed, Track } from "./types";
import { plain } from "./helpers";

export const playlists = {
  playlistGet: (id: string) => invoke<PlaylistDetail>("playlist_get", { id }),
  playlistCreate: (name: string, folderId: string | null = null, tracks: Track[] = []) =>
    invoke<string>("playlist_create", { name, folderId, tracks: tracks.map(plain) }),
  playlistCoverSet: (id: string, bytes: Uint8Array) => invoke<void>("playlist_cover_set", bytes, { headers: { playlist: id } }),
  playlistCoverClear: (id: string) => invoke<void>("playlist_cover_clear", { id }),
  playlistRename: (id: string, name: string) => invoke<void>("playlist_rename", { id, name }),
  playlistSetFolder: (id: string, folderId: string | null) => invoke<void>("playlist_set_folder", { id, folderId }),
  playlistDelete: (id: string) => invoke<void>("playlist_delete", { id }),
  playlistAdd: (id: string, tracks: Track[]) => invoke<number>("playlist_add", { id, tracks: tracks.map(plain) }),
  playlistRemove: (id: string, itemIds: string[]) => invoke<Removed[]>("playlist_remove", { id, itemIds }),
  playlistRestoreItems: (id: string, rows: Removed[]) => invoke<void>("playlist_restore_items", { id, rows }),
  playlistMove: (id: string, itemId: string, to: number) => invoke<void>("playlist_move", { id, itemId, to }),
  playlistPlayed: (id: string) => invoke<void>("playlist_played", { id }),
  playlistMerge: (a: string, b: string, into: string | null, newName: string | null) =>
    invoke<string>("playlist_merge", { a, b, into, newName }),
  playlistReplace: (id: string, itemId: string, track: Track) => invoke<void>("playlist_replace", { id, itemId, track: plain(track) }),
  playlistShareLink: (id: string) => invoke<[string, number]>("playlist_share_link", { id }),
  folderCreate: (name: string, parentId: string | null = null) => invoke<string>("folder_create", { name, parentId }),
  folderRename: (id: string, name: string) => invoke<void>("folder_rename", { id, name }),
  folderSetParent: (id: string, parentId: string | null) => invoke<void>("folder_set_parent", { id, parentId }),
  folderDelete: (id: string) => invoke<void>("folder_delete", { id }),

  importPreview: (url: string) => invoke<RemoteList>("import_preview", { url }),
  importStart: (url: string) => invoke<string>("import_start", { url }),
  importCancel: (jobId: string) => invoke<void>("import_cancel", { jobId }),
  importLikedLinks: (text: string) => invoke<string>("import_liked_links", { text }),
  importLikedFile: () => invoke<string | null>("import_liked_file"),
  importM3uPick: () => invoke<string | null>("import_m3u_pick"),
  exportM3u: (id: string) => invoke<boolean>("export_m3u", { id }),
  exportMp3: (tracks: Track[], startMs: number | null = null, endMs: number | null = null) =>
    invoke<ExportDone | null>("export_mp3", { tracks: tracks.map(plain), startMs, endMs }),
  exportReveal: () => invoke<void>("export_reveal"),
};
