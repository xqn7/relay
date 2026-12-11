// Small helpers that work on the shared types: covers, formatting, the artist line.
import type { Track } from "./types";

/** Strips the derived "via" field (and Svelte proxies) before a track goes to the backend. */
export function plain(t: Track): Track {
  return {
    id: t.id,
    source: t.source,
    sourceId: t.sourceId,
    title: t.title,
    artists: t.artists.map((a) => ({ id: a.id, name: a.name })),
    album: t.album ? { id: t.album.id, name: t.album.name } : null,
    durationMs: t.durationMs,
    cover: t.cover,
    isVideo: t.isVideo,
    link: t.link,
  };
}

/** "1.2 GB", "340 MB". */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = Math.max(0, bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i >= 3 && v < 10 ? 1 : 0;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function artistLine(t: Pick<Track, "artists">): string {
  return t.artists.map((a) => a.name).join(", ");
}

/** Through the app's cover proxy, which adds the CORS headers needed to read pixels. */
export function proxiedCover(url: string): string {
  // Local music covers are served by the app itself, already with CORS headers.
  if (url.startsWith("http://relay.localhost/") || !url.startsWith("https://")) return url;
  return `http://relay.localhost/img/${encodeURIComponent(url)}`;
}

/** Asks Google/SoundCloud image servers for a smaller variant where the URL format allows it. */
export function coverAt(url: string | null, size: number): string | null {
  if (!url) return null;
  if (/googleusercontent\.com|ggpht\.com/.test(url)) return url.replace(/=w\d+-h\d+[^&?#]*$/, `=w${size}-h${size}-l90-rj`);
  if (url.includes("sndcdn.com") && size <= 120) return url.replace("-t500x500.", "-t120x120.");
  return url;
}

/** "1.2M", "34K": big counts as people read them, in the UI language. */
export function compactCount(n: number, lang: string): string {
  return new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function formatTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "--:--";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Total length of a list: "3 hr 12 min" / "42 min". */
export function formatLength(ms: number, hourUnit: string): string {
  const min = Math.round(ms / 60000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h > 0) return m > 0 ? `${h} ${hourUnit} ${m} min` : `${h} ${hourUnit}`;
  return `${m} min`;
}
