// Lyrics: fetching, editing, translation (LRCLIB, YouTube, Genius in the backend; DeepL
// or the free web endpoint for translation) and lyric search.
import { invoke } from "@tauri-apps/api/core";
import type { LyricHit, Lyrics, LyricLine, Track, TranslateLang, Translation } from "./types";
import { plain } from "./helpers";

export const lyrics = {
  lyricsGet: (track: Track) => invoke<Lyrics | null>("lyrics_get", { track: plain(track) }),
  lyricsPreload: (tracks: Track[], lang: TranslateLang | null) => invoke<void>("lyrics_preload", { tracks: tracks.map(plain), lang }),
  lyricsTranslate: (trackId: string, lang: TranslateLang) => invoke<Translation>("lyrics_translate", { trackId, lang }),
  lyricsSave: (track: Track, lines: LyricLine[], plainText: string) =>
    invoke<Lyrics>("lyrics_save", { track: plain(track), lines, plain: plainText }),
  lyricsReset: (track: Track) => invoke<Lyrics | null>("lyrics_reset", { track: plain(track) }),
  deeplKeySaved: () => invoke<boolean>("deepl_key_saved"),
  deeplKeySet: (key: string | null) => invoke<void>("deepl_key_set", { key }),
  lyricsSearch: (query: string) => invoke<LyricHit[]>("lyrics_search", { query }),
  lyricsHitTrack: (hit: LyricHit) => invoke<Track>("lyrics_hit_track", { hit }),
};
