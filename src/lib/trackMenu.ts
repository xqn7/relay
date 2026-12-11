// The song menu (⋮ button and right-click on any song). With several songs selected, the
// actions that make sense for many songs apply to all of them.
import { api, IMPORT_ONLY, type Track } from "./api";
import { saveTrackCover } from "./coverActions";
import { exportSongs } from "./exportActions";
import { t } from "./i18n/index.svelte";
import { hasAlbumPage, openAlbum, openArtist } from "./navigate";
import { dialogs } from "./stores/dialogs.svelte";
import { fail, library } from "./stores/library.svelte";
import { menu, type MenuItem } from "./stores/menu.svelte";
import { offline } from "./stores/offline.svelte";
import { online } from "./stores/online.svelte";
import { player } from "./stores/player.svelte";
import { ui } from "./stores/ui.svelte";
import { renderShareCard } from "./shareCard";

export interface MenuContext {
  /** The list the song is in (played from here with "Play"). */
  tracks: Track[];
  index: number;
  /** Selected songs, when the right-clicked song is part of a multi-selection. */
  selection?: Track[];
  /** Set inside a playlist: enables "Remove from this playlist" and "Replace in playlist". */
  playlist?: { id: string; itemIds: string[]; onRemoved: () => void };
}

function playlistItems(tracks: Track[]): MenuItem[] {
  const items: MenuItem[] = [
    {
      label: t("menu.newPlaylist"),
      icon: "plus",
      action: () =>
        dialogs.open({
          kind: "prompt",
          title: t("playlist.newTitle"),
          label: t("playlist.name"),
          value: tracks.length === 1 ? tracks[0].title : "",
          confirm: t("playlist.create"),
          onConfirm: async (name) => {
            const id = await library.createPlaylist(name, tracks);
            if (id) ui.toast(t("toast.addedToPlaylist", { name, n: tracks.length }), "check");
          },
        }),
    },
  ];
  library.overview.playlists.forEach((p, i) =>
    items.push({ label: p.name, icon: "list", divider: i === 0, action: () => library.addToPlaylist(p.id, tracks) }),
  );
  return items;
}

/** The song's page on YouTube or SoundCloud; imported songs share the version they play from. */
async function shareLink(track: Track): Promise<string | null> {
  if (track.link) return track.link;
  if (!IMPORT_ONLY.has(track.source)) return null;
  const match = await api.matchGet(track).catch(() => null);
  return match?.link ?? null;
}

/** "Share": copy the song's link, or save a card image of it. */
function shareItems(track: Track): MenuItem[] {
  return [
    {
      label: t("share.copyLink"),
      icon: "link",
      action: async () => {
        const link = await shareLink(track);
        if (!link) return void ui.toast(t("share.noLink"), "info");
        await navigator.clipboard.writeText(link);
        ui.toast(t("toast.linkCopied"), "check");
      },
    },
    {
      label: t("share.image"),
      icon: "image",
      action: async () => {
        try {
          const via = IMPORT_ONLY.has(track.source) ? track.via : track.source;
          const source = via === "soundcloud" ? "SoundCloud" : via === "local" ? t("source.local") : "YouTube";
          const png = await renderShareCard(track, t("share.kicker"), t("share.on", { source }));
          if (await api.imageSave(png, `${track.title} - ${track.artists.map((a) => a.name).join(", ")}`)) ui.toast(t("share.saved"), "check");
        } catch (e) {
          console.error("share card failed", e);
          ui.toast(t("share.failed"), "alert");
        }
      },
    },
    {
      label: t("share.sendFriend"),
      icon: "users",
      submenu: true,
      action: () => {
        // The list is asked for once, so a friend added a second ago is on it too.
        void online.refreshFriends().then(() => menu.replace(sendItems(track)));
      },
    },
  ];
}

/** "Send to friend": one item per friend, inside the share submenu. */
function sendItems(track: Track): MenuItem[] {
  const friends = online.friends?.friends ?? [];
  if (!friends.length) {
    return [{ label: t("share.noFriends"), icon: "user", action: () => ui.open({ name: "friends" }) }];
  }
  return friends.slice(0, 12).map((f) => ({
    label: f.username,
    icon: "user" as const,
    action: () => {
      online
        .sendTo(f.username, track)
        .then(() => ui.toast(t("share.sent", { name: f.username }), "check"))
        .catch(() => ui.toast(t("share.failed"), "alert"));
    },
  }));
}

function artistItems(track: Track): MenuItem[] {
  return track.artists.map((a) => ({ label: a.name, icon: "user", action: () => openArtist(a, track.source) }));
}

export function trackMenuItems(ctx: MenuContext): MenuItem[] {
  const track = ctx.tracks[ctx.index];
  const many = ctx.selection && ctx.selection.length > 1 ? ctx.selection : null;
  const targets = many ?? [track];
  const items: MenuItem[] = [];

  if (!many) items.push({ label: t("menu.play"), icon: "play", action: () => player.playTracks(ctx.tracks, ctx.index) });
  items.push(
    {
      label: t("menu.playNext"),
      icon: "playNext",
      action: () => {
        player.playNextTracks(targets);
        ui.toast(t("toast.playingNext"), "playNext");
      },
    },
    {
      label: t("menu.addToQueue"),
      icon: "queue",
      action: () => {
        player.addTracks(targets);
        ui.toast(t("toast.addedToQueue"), "queue");
      },
    },
    { label: t("menu.addToPlaylist"), icon: "listPlus", submenu: true, action: () => menu.replace(playlistItems(targets)) },
  );

  if (ctx.playlist) {
    const pl = ctx.playlist;
    items.push({ label: t("menu.removeFromPlaylist"), icon: "close", action: () => removeFromPlaylist(pl.id, pl.itemIds, pl.onRemoved) });
  }

  const remote = targets.filter((x) => x.source !== "local");
  if (remote.length > 0) {
    const allSaved = remote.every((x) => offline.isSaved(x));
    items.push({
      label: allSaved ? t("offline.unsaveSong") : t("offline.saveSong"),
      icon: "download",
      action: () => offline.setSaved(remote, !allSaved),
    });
  }

  items.push({ label: t("menu.downloadMp3"), icon: "folder", action: () => exportSongs(targets) });

  if (many) {
    items.push({
      label: t("menu.likeAll"),
      icon: "heart",
      divider: true,
      action: async () => {
        for (const s of many.filter((s) => !library.isLiked(s))) await library.toggleLike(s);
      },
    });
    return items;
  }

  const liked = library.isLiked(track);
  items.push({ label: liked ? t("like.remove") : t("like.add"), icon: "heart", divider: true, action: () => library.toggleLike(track) });
  if (track.artists.length === 1) {
    const a = track.artists[0];
    items.push({ label: t("menu.goToArtist"), icon: "user", action: () => openArtist(a, track.source) });
  } else if (track.artists.length > 1) {
    items.push({ label: t("menu.goToArtist"), icon: "user", submenu: true, action: () => menu.replace(artistItems(track)) });
  }
  if (hasAlbumPage(track)) items.push({ label: t("menu.goToAlbum"), icon: "disc", action: () => openAlbum(track) });
  items.push({ label: t("menu.startRadio"), icon: "radio", action: () => player.startRadio(track) });
  items.push({
    label: t("versions.title"),
    icon: "layers",
    action: () => {
      const pl = ctx.playlist;
      const itemId = pl?.itemIds[0];
      dialogs.open({ kind: "versions", track, playlist: pl && itemId ? { id: pl.id, itemId, onReplaced: pl.onRemoved } : undefined });
    },
  });
  if (library.trims[track.id]) items.push({ label: t("trim.reset"), icon: "scissors", action: () => player.resetTrim(track) });
  items.push({ label: t("share.title"), icon: "upload", submenu: true, action: () => menu.replace(shareItems(track)) });
  items.push({ label: t("cover.save"), icon: "image", disabled: !track.cover, action: () => saveTrackCover(track) });

  if (IMPORT_ONLY.has(track.source)) {
    items.push({ label: t("menu.fixMatch"), icon: "replace", divider: true, action: () => dialogs.open({ kind: "fixMatch", track }) });
  }
  if (track.source === "local") {
    items.push(
      { label: t("menu.editInfo"), icon: "pencil", divider: true, action: () => dialogs.open({ kind: "editLocal", track }) },
      { label: t("cover.useHd"), icon: "image", action: () => useHdCover(track) },
      { label: t("menu.removeLocal"), icon: "trash", action: () => removeLocal(track) },
    );
  }

  const songHidden = library.hidden.some((h) => h.kind === "track" && h.value === track.id);
  items.push({
    label: songHidden ? t("menu.allowSong") : t("menu.hideSong"),
    icon: "eyeOff",
    divider: !IMPORT_ONLY.has(track.source) && track.source !== "local",
    action: () => (songHidden ? library.setHidden("track", track.id, "", false) : library.hideTrack(track)),
  });
  const artist = track.artists[0]?.name;
  if (artist) {
    items.push({ label: t("menu.hideArtist", { name: artist }), icon: "eyeOff", action: () => library.hideArtist(artist) });
  }
  return items;
}

export function openTrackMenu(e: MouseEvent, ctx: MenuContext): void {
  menu.show(e, trackMenuItems(ctx));
}

async function removeFromPlaylist(id: string, itemIds: string[], onRemoved: () => void): Promise<void> {
  try {
    const removed = await api.playlistRemove(id, itemIds);
    onRemoved();
    library.refresh().catch(() => {});
    ui.toast(t("toast.removedFromPlaylist", { n: removed.length }), "check", {
      label: t("toast.undo"),
      run: () =>
        api
          .playlistRestoreItems(id, removed)
          .then(() => {
            onRemoved();
            return library.refresh();
          })
          .catch(fail),
    });
  } catch (e) {
    fail(e);
  }
}

async function useHdCover(track: Track): Promise<void> {
  const id = ui.toast(t("cover.lookingUp"), "image");
  try {
    await api.localUseHdCover(track);
    ui.dismiss(id);
    ui.toast(t("cover.hdSaved"), "check");
  } catch (e) {
    ui.dismiss(id);
    if (typeof e === "object" && e && "code" in e && e.code === "not_found") ui.toast(t("cover.noHd"), "info");
    else fail(e);
  }
}

async function removeLocal(track: Track): Promise<void> {
  try {
    await api.localRemove(track.sourceId);
    ui.toast(t("toast.localRemoved", { title: track.title }), "trash", {
      label: t("toast.undo"),
      run: () => api.trashRestore("local", track.sourceId).catch(fail),
    });
  } catch (e) {
    fail(e);
  }
}

