<script lang="ts">
  import logo from "../lib/assets/logo.svg";
  import { APP_NAME, DEV_BUILD } from "../lib/brand";
  import Avatar from "../lib/components/Avatar.svelte";
  import Cover from "../lib/components/Cover.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import { t } from "../lib/i18n/index.svelte";
  import { newFolder, newPlaylist, openFolderMenu, openPlaylistMenu } from "../lib/playlistMenu";
  import { dialogs } from "../lib/stores/dialogs.svelte";
  import { dnd, dropTarget, type Payload } from "../lib/stores/dnd.svelte";
  import { library } from "../lib/stores/library.svelte";
  import { menu } from "../lib/stores/menu.svelte";
  import { session } from "../lib/stores/session.svelte";
  import { ui } from "../lib/stores/ui.svelte";
  import { folderDrop, folderPress, playlistDrop, playlistPress } from "../pages/libraryDrag";

  /** Folders shown open in the rail. Hovering a folder while dragging opens it too. */
  let open = $state<Set<string>>(new Set());
  let hoverTimer = 0;

  const topFolders = $derived(library.overview.folders.filter((f) => !f.parentId));
  const loose = $derived(library.overview.playlists.filter((p) => !p.folderId));
  const childrenOf = (id: string) => ({
    folders: library.overview.folders.filter((f) => f.parentId === id),
    playlists: library.overview.playlists.filter((p) => p.folderId === id),
  });

  function toggle(id: string) {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    open = next;
  }

  // While something is dragged over a closed folder, open it after a moment so its
  // playlists can be reached.
  $effect(() => {
    const target = dnd.target ?? "";
    clearTimeout(hoverTimer);
    if (target.startsWith("folder:")) {
      const id = target.slice(7);
      if (!open.has(id)) hoverTimer = window.setTimeout(() => toggle(id), 600);
    }
  });

  const likedDrop = {
    key: "liked",
    accepts: (p: Payload) => p.kind === "tracks",
    drop: (p: Payload) => {
      if (p.kind !== "tracks") return;
      for (const track of p.tracks.filter((x) => !library.isLiked(x))) library.toggleLike(track);
    },
  };

  function createMenu(e: MouseEvent) {
    menu.show(e, [
      { label: t("library.newPlaylist"), icon: "plus", action: () => newPlaylist() },
      { label: t("library.newFolder"), icon: "folderPlus", action: () => newFolder() },
      { label: t("library.import"), icon: "download", divider: true, action: () => dialogs.open({ kind: "import" }) },
      { label: t("liked.import"), icon: "heart", action: () => dialogs.open({ kind: "importLiked" }) },
    ]);
  }

  const isRoute = (name: string, id?: string) => ui.route.name === name && (id == null || ("id" in ui.route && ui.route.id === id));
</script>

<nav class="sidebar">
  <div class="logo" data-tauri-drag-region><img class="logo-mark" src={logo} alt={APP_NAME} width="30" height="30" draggable="false" />{#if DEV_BUILD}<span class="dev">Dev</span>{/if}</div>
  <div class="rail">
    <button class:active={isRoute("home")} aria-label={t("nav.home")} title={t("nav.home")} onclick={() => ui.open({ name: "home" })}>
      <Icon name="home" size={20} />
    </button>
    <button class:active={ui.searchOpen} aria-label={t("nav.search")} title={t("nav.search")} onclick={() => (ui.searchOpen = true)}>
      <Icon name="search" size={20} />
    </button>
    <button class:active={isRoute("library")} class:files={ui.filesOver} aria-label={t("nav.library")} title={t("nav.library")} onclick={() => ui.open({ name: "library" })}>
      <Icon name="library" size={20} />
    </button>
  </div>

  <div class="rail lists">
    <button
      class="item"
      class:active={isRoute("liked")}
      class:over={dnd.target === "liked"}
      title={t("liked.title")}
      aria-label={t("liked.title")}
      use:dropTarget={likedDrop}
      onclick={() => ui.open({ name: "liked" })}>
      <span class="glyph"><Icon name="heart" size={18} fill /></span>
    </button>
    <button class="item" class:active={isRoute("local")} class:over={ui.filesOver} title={t("local.title")} aria-label={t("local.title")} onclick={() => ui.open({ name: "local" })}>
      <span class="glyph"><Icon name="folder" size={18} /></span>
    </button>
    <div class="sep"></div>
    <div class="scroll">
      {#each topFolders as f (f.id)}
        {@const kids = childrenOf(f.id)}
        <button
          class="item"
          class:active={isRoute("folder", f.id)}
          class:over={dnd.target === `folder:${f.id}`}
          class:opened={open.has(f.id)}
          title={f.name}
          aria-label={f.name}
          aria-expanded={open.has(f.id)}
          use:dropTarget={folderDrop(f.id)}
          onclick={() => toggle(f.id)}
          ondblclick={() => ui.open({ name: "folder", id: f.id })}
          oncontextmenu={(e) => openFolderMenu(e, f.id)}
          onpointerdown={(e) => folderPress(e, f)}>
          <span class="glyph"><Icon name="folder" size={18} /></span>
        </button>
        {#if open.has(f.id)}
          <div class="nested">
            {#each kids.folders as sub (sub.id)}
              <button
                class="item small"
                class:active={isRoute("folder", sub.id)}
                class:over={dnd.target === `folder:${sub.id}`}
                title={sub.name}
                aria-label={sub.name}
                use:dropTarget={folderDrop(sub.id)}
                onclick={() => ui.open({ name: "folder", id: sub.id })}
                oncontextmenu={(e) => openFolderMenu(e, sub.id)}
                onpointerdown={(e) => folderPress(e, sub)}>
                <span class="glyph"><Icon name="folder" size={15} /></span>
              </button>
            {/each}
            {#each kids.playlists as p (p.id)}
              <button
                class="item small"
                class:active={isRoute("playlist", p.id)}
                class:over={dnd.target === `playlist:${p.id}`}
                title={p.name}
                aria-label={p.name}
                use:dropTarget={playlistDrop(p.id)}
                onclick={() => ui.open({ name: "playlist", id: p.id })}
                oncontextmenu={(e) => openPlaylistMenu(e, p)}
                onpointerdown={(e) => playlistPress(e, p)}>
                <Cover src={p.cover} size={32} radius={6} fallback="list" />
              </button>
            {/each}
          </div>
        {/if}
      {/each}
      {#each loose as p (p.id)}
        <button
          class="item"
          class:active={isRoute("playlist", p.id)}
          class:over={dnd.target === `playlist:${p.id}`}
          title={p.name}
          aria-label={p.name}
          use:dropTarget={playlistDrop(p.id)}
          onclick={() => ui.open({ name: "playlist", id: p.id })}
          oncontextmenu={(e) => openPlaylistMenu(e, p)}
          onpointerdown={(e) => playlistPress(e, p)}>
          <Cover src={p.cover} size={36} radius={7} fallback="list" />
        </button>
      {/each}
    </div>
    <button class="add" aria-label={t("library.create")} title={t("library.create")} onclick={createMenu}>
      <Icon name="plus" size={18} />
    </button>
  </div>

  {#if session.account}
    <button class="me" class:active={isRoute("profile")} aria-label={t("profile.open")} title={session.account.displayName} onclick={() => ui.open({ name: "profile" })}>
      <Avatar src={session.account.avatar} name={session.account.displayName} size={28} />
    </button>
  {/if}
  <button class="settings" class:active={ui.settingsOpen} aria-label={t("nav.settings")} title={t("nav.settings")} onclick={() => (ui.settingsOpen = true)}>
    <Icon name="settings" size={20} />
  </button>
</nav>

<style>
  .sidebar {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: var(--sidebar-box);
    z-index: 20;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding: var(--s4) var(--s3) var(--s4);
    /* Frosted, but dense enough that nothing reads through it. */
    background: rgba(var(--panel), 0.94);
    backdrop-filter: var(--blur);
    -webkit-backdrop-filter: var(--blur);
    border-right: 1px solid rgba(var(--ink), 0.07);
  }
  .logo {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--s2);
    height: 44px;
    padding: 0 6px;
    margin-bottom: var(--s1);
  }
  .logo img {
    pointer-events: none;
  }
  /* Beside the logo now that the rail is wide enough for words. */
  .dev {
    margin-left: auto;
    padding: 0 6px;
    border-radius: 5px;
    background: var(--glass-raised);
    color: var(--text-2);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    line-height: 17px;
    pointer-events: none;
  }
  .rail {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    padding: 0;
    border-radius: 0;
    background: transparent;
  }
  .lists {
    margin-top: var(--s3);
    min-height: 0;
    flex: 0 1 auto;
  }
  .scroll {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: none;
  }
  .scroll::-webkit-scrollbar {
    display: none;
  }
  .sep {
    width: 100%;
    height: 1px;
    margin: var(--s2) 0;
    background: var(--hairline);
  }
  button {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr);
    column-gap: 10px;
    align-items: center;
    justify-items: center;
    flex: none;
    width: 100%;
    height: 34px;
    padding: 0 var(--s2);
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-weight: var(--w-medium);
    text-align: left;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      transform var(--t) var(--ease),
      box-shadow var(--t) var(--ease);
  }
  /* The words come from the button's own title, so the markup stays exactly as it is
     while the rail reads like Apple Music's: mark, then the name of the place. */
  button::after {
    content: attr(title);
    justify-self: start;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  button:hover {
    color: var(--text);
    background: var(--hover);
  }
  /* The place you are in: one quiet capsule, its mark and name in the accent. */
  button.active {
    color: var(--accent);
    background: rgba(var(--ink), 0.1);
  }
  .item.over,
  .files {
    color: var(--text);
    transform: none;
    box-shadow: 0 0 0 2px rgba(var(--ink), 0.32);
  }
  /* No tile behind a mark: Apple's tray marks are plain icons. */
  .glyph,
  .item.active .glyph,
  .opened .glyph {
    display: grid;
    place-items: center;
    width: auto;
    height: auto;
    background: transparent;
    color: inherit;
  }
  .opened {
    color: var(--text);
  }
  .nested {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    padding: 2px 0 2px var(--s5);
    border-radius: 0;
    background: transparent;
  }
  .small {
    height: 34px;
  }
  .add {
    margin-top: var(--s1);
  }
  /* Shelf-sized art (32/36px) would crowd a 34px row; rows use one compact size. */
  button :global(.cover) {
    width: 30px !important;
    height: 30px !important;
  }
  /* The profile picture sits above Settings at the bottom of the rail. */
  .me {
    margin-top: auto;
    border-radius: 50%;
  }
  .me + .settings {
    margin-top: var(--s1);
  }
  .settings {
    margin-top: auto;
    margin-bottom: 0;
  }
</style>
