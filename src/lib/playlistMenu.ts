// Menus for playlists and folders (right-click on tiles and sidebar entries, ⋮ on pages).
import { api, type PlaylistSummary } from "./api";
import { t } from "./i18n/index.svelte";
import { dialogs } from "./stores/dialogs.svelte";
import { fail, library } from "./stores/library.svelte";
import { menu, type MenuItem } from "./stores/menu.svelte";
import { offline } from "./stores/offline.svelte";
import { online } from "./stores/online.svelte";
import { player } from "./stores/player.svelte";
import { playlistPin } from "./pins";
import { pickImage } from "./profileActions";
import { speedDial } from "./stores/speedDial.svelte";
import { ui } from "./stores/ui.svelte";

const COVER_PX = 400;
/** Covers the user picked are served by the app under this address (playlist_covers.rs). */
const PICKED_COVER = "http://relay.localhost/plcover/";

function chooseCover(id: string): void {
  pickImage("image/jpeg,image/png,image/webp", (file) =>
    dialogs.open({
      kind: "crop",
      title: t("playlist.cropCover"),
      file,
      aspect: 1,
      outWidth: COVER_PX,
      round: false,
      onDone: async (jpeg) => {
        await api.playlistCoverSet(id, jpeg);
        await library.refresh();
      },
    }),
  );
}

async function playPlaylist(id: string, shuffle: boolean): Promise<void> {
  try {
    const detail = await api.playlistGet(id);
    const tracks = detail.items.map((i) => i.track);
    if (tracks.length === 0) return;
    if (player.queue.shuffle !== shuffle) player.toggleShuffle();
    player.playTracks(tracks, shuffle ? Math.floor(Math.random() * tracks.length) : 0, id);
  } catch (e) {
    fail(e);
  }
}

function folderTargets(p: PlaylistSummary): MenuItem[] {
  const items: MenuItem[] = [];
  if (p.folderId) items.push({ label: t("folder.moveOut"), icon: "library", action: () => library.moveToFolder(p.id, null) });
  for (const f of library.overview.folders.filter((f) => f.id !== p.folderId)) {
    items.push({ label: f.name, icon: "folder", action: () => library.moveToFolder(p.id, f.id) });
  }
  items.push({ label: t("folder.new"), icon: "folderPlus", divider: items.length > 0, action: () => newFolder(null, p.id) });
  return items;
}

export function playlistMenuItems(p: PlaylistSummary): MenuItem[] {
  const items: MenuItem[] = [
    { label: t("menu.play"), icon: "play", disabled: p.count === 0, action: () => playPlaylist(p.id, false) },
    { label: t("playlist.shuffle"), icon: "shuffle", disabled: p.count === 0, action: () => playPlaylist(p.id, true) },
    speedDial.menuItem(playlistPin(p)),
    {
      label: t("playlist.rename"),
      icon: "pencil",
      divider: true,
      action: () =>
        dialogs.open({
          kind: "prompt",
          title: t("playlist.rename"),
          label: t("playlist.name"),
          value: p.name,
          confirm: t("dialog.save"),
          onConfirm: (name) => api.playlistRename(p.id, name).then(() => library.refresh()).catch(fail),
        }),
    },
    { label: t("playlist.chooseCover"), icon: "image", action: () => chooseCover(p.id) },
    ...(p.cover?.startsWith(PICKED_COVER)
      ? [{ label: t("playlist.removeCover"), icon: "undo" as const, action: () => void api.playlistCoverClear(p.id).then(() => library.refresh()).catch(fail) }]
      : []),
    {
      label: offline.savedPlaylists.has(p.id) ? t("offline.unsavePlaylist") : t("offline.save"),
      icon: "download",
      disabled: p.count === 0 && !offline.savedPlaylists.has(p.id),
      action: () => offline.setPlaylistSaved(p.id, !offline.savedPlaylists.has(p.id)),
    },
    { label: t("playlist.mergeWith"), icon: "merge", action: () => dialogs.open({ kind: "merge", playlistId: p.id }) },
    {
      label: t("playlist.moveToFolder"),
      icon: "folder",
      submenu: true,
      action: () => menu.replace(folderTargets(p)),
    },
    {
      label: t("share.sendFriend"),
      icon: "users",
      submenu: true,
      disabled: p.count === 0,
      action: () => {
        // The list is asked for once, so a friend added a second ago is on it too.
        void online.refreshFriends().then(() => menu.replace(collabTargets(p.id)));
      },
    },
  ];
  if (p.originUrl) {
    items.push({ label: t("playlist.reimport"), icon: "refresh", action: () => dialogs.open({ kind: "import", url: p.originUrl! }) });
  }
  items.push(
    {
      label: t("share.playlistLink"),
      icon: "link",
      disabled: p.count === 0,
      action: () =>
        api
          .playlistShareLink(p.id)
          .then(([link, n]) => navigator.clipboard.writeText(link).then(() => ui.toast(t("share.playlistCopied", { n }), "check")))
          .catch(fail),
    },
    {
      label: t("playlist.exportM3u"),
      icon: "upload",
      action: () =>
        api
          .exportM3u(p.id)
          .then((ok) => ok && ui.toast(t("toast.exported"), "check"))
          .catch(fail),
    },
    { label: t("playlist.delete"), icon: "trash", divider: true, action: () => library.deletePlaylist(p.id) },
  );
  return items;
}

export function openPlaylistMenu(e: MouseEvent, p: PlaylistSummary): void {
  menu.show(e, playlistMenuItems(p));
}

/** "Send to friend" for a playlist: they get a copy we build together from then on. */
function collabTargets(playlistId: string): MenuItem[] {
  const friends = online.friends?.friends ?? [];
  if (!friends.length) {
    return [{ label: t("share.noFriends"), icon: "user", action: () => ui.open({ name: "friends" }) }];
  }
  return friends.slice(0, 12).map((f) => ({
    label: f.username,
    icon: "user" as const,
    action: () => {
      api
        .onlineCollabShare(playlistId, f.username)
        .then(() => ui.toast(t("playlists.sent", { name: f.username }), "check"))
        .catch(() => ui.toast(t("error.generic"), "alert"));
    },
  }));
}

export function folderMenuItems(id: string): MenuItem[] {
  const f = library.overview.folders.find((x) => x.id === id);
  if (!f) return [];
  const items: MenuItem[] = [
    { label: t("folder.open"), icon: "folder", action: () => ui.open({ name: "folder", id }) },
    {
      label: t("folder.rename"),
      icon: "pencil",
      action: () =>
        dialogs.open({
          kind: "prompt",
          title: t("folder.rename"),
          label: t("folder.name"),
          value: f.name,
          confirm: t("dialog.save"),
          onConfirm: (name) => api.folderRename(id, name).then(() => library.refresh()).catch(fail),
        }),
    },
  ];
  if (!f.parentId) {
    items.push({ label: t("folder.newInside"), icon: "folderPlus", action: () => newFolder(id) });
  } else {
    items.push({ label: t("folder.moveOut"), icon: "library", action: () => library.nestFolder(id, null) });
  }
  items.push({ label: t("folder.delete"), icon: "trash", divider: true, action: () => library.deleteFolder(id) });
  return items;
}

export function openFolderMenu(e: MouseEvent, id: string): void {
  menu.show(e, folderMenuItems(id));
}

/** Asks for a name and creates a folder; `moveIn` puts that playlist into it right away. */
export function newFolder(parentId: string | null = null, moveIn?: string): void {
  dialogs.open({
    kind: "prompt",
    title: t("folder.newTitle"),
    label: t("folder.name"),
    value: "",
    confirm: t("playlist.create"),
    onConfirm: async (name) => {
      try {
        const id = await api.folderCreate(name, parentId);
        if (moveIn) await api.playlistSetFolder(moveIn, id);
        await library.refresh();
      } catch (e) {
        fail(e);
      }
    },
  });
}

export function newPlaylist(folderId: string | null = null): void {
  dialogs.open({
    kind: "prompt",
    title: t("playlist.newTitle"),
    label: t("playlist.name"),
    value: "",
    confirm: t("playlist.create"),
    onConfirm: async (name) => {
      const id = await library.createPlaylist(name, [], folderId);
      if (id) ui.open({ name: "playlist", id });
    },
  });
}
