<script lang="ts">
  import { listen } from "@tauri-apps/api/event";
  import { onMount, tick, untrack } from "svelte";
  import { fade, fly } from "svelte/transition";
  import Backdrop from "../lib/backdrop/Backdrop.svelte";
  import Menu from "../lib/components/Menu.svelte";
  import { api } from "../lib/api";
  import { t } from "../lib/i18n/index.svelte";
  import { dialogs } from "../lib/stores/dialogs.svelte";
  import { dnd } from "../lib/stores/dnd.svelte";
  import { nowArt } from "../lib/stores/art.svelte";
  import { player } from "../lib/stores/player.svelte";
  import { settings } from "../lib/stores/settings.svelte";
  import { ui } from "../lib/stores/ui.svelte";
  import AlbumPage from "../pages/AlbumPage.svelte";
  import ArtistPage from "../pages/ArtistPage.svelte";
  import FolderPage from "../pages/FolderPage.svelte";
  import Home from "../pages/Home.svelte";
  import MixPage from "../pages/MixPage.svelte";
  import Library from "../pages/Library.svelte";
  import ListPage from "../pages/ListPage.svelte";
  import TrashPage from "../pages/TrashPage.svelte";
  import { lyrics } from "../lib/stores/lyrics.svelte";
  import { offline } from "../lib/stores/offline.svelte";
  import DialogHost from "./dialogs/DialogHost.svelte";
  import FullscreenPlayer from "./fullscreen/FullscreenPlayer.svelte";
  import IdleScreen from "./idle/IdleScreen.svelte";
  import PlayerBar from "./PlayerBar.svelte";
  import QueuePanel from "./QueuePanel.svelte";
  import SearchPopup from "./SearchPopup.svelte";
  import Settings from "./settings/Settings.svelte";
  import Sidebar from "./Sidebar.svelte";
  import TitleBar from "./TitleBar.svelte";
  import UpNext from "./UpNext.svelte";

  let { onSignOut }: { onSignOut: () => void } = $props();

  let main = $state<HTMLElement>();
  const scrollTop = () => main?.scrollTop ?? 0;
  ui.scrollTop = scrollTop;
  // Artist and album pages tint the backdrop with their own art while they're open.
  const backdropCover = $derived(ui.heroCover ?? nowArt.url);
  // The playing song's cover and colors switch together (see art.svelte.ts).
  $effect(() => {
    const url = player.current?.track.cover ?? player.via?.cover ?? null;
    const big = ui.fullscreenOpen;
    untrack(() => nowArt.show(url, big));
  });

  onMount(() => {
    let addToast: number | null = null;
    const offDrag = listen<string>("file-drag", ({ payload }) => {
      ui.filesOver = payload === "enter";
    });
    // A link dragged in from a browser: one song plays at once, a list opens in the
    // import dialog (the same either does pasted into search).
    const offUrl = listen<string>("url-drop", ({ payload }) => {
      const url = payload
        .split("\n")
        .map((u) => u.trim())
        .filter(Boolean)[0];
      if (!url) return;
      api
        .importPreview(url)
        .then((list) => {
          if (list.tracks.length === 1) {
            player.playTracks(list.tracks, 0);
            ui.toast(t("online.sharedPlaying", { title: list.tracks[0].title }), "check");
          } else {
            dialogs.open({ kind: "import", url });
          }
        })
        .catch(() => dialogs.open({ kind: "import", url }));
    });
    const offAdd = listen<{ done: number; total: number; finished: boolean; failed: string[]; converting: boolean }>("local-progress", ({ payload: p }) => {
      if (p.total === 0) {
        if (p.finished) ui.toast(t("local.nothingToAdd"), "info");
        return;
      }
      if (p.finished) {
        const added = p.total - p.failed.length;
        const text = p.failed.length ? t("local.addedSome", { n: added, failed: p.failed.length }) : t("local.added", { n: added });
        addToast = ui.progressToast(addToast, text, null, { label: t("local.show"), run: () => ui.open({ name: "local" }) });
        addToast = null;
      } else {
        const text = p.converting ? t("local.converting") : t("local.adding", { done: p.done, total: p.total });
        addToast = ui.progressToast(addToast, text, p.done / p.total);
      }
    });
    return () => {
      offDrag.then((f) => f());
      offAdd.then((f) => f());
      offUrl.then((f) => f());
    };
  });

  // Theme: the sign-in screen is always dark, so the page root only carries a theme while the
  // app itself is shown. "System" follows Windows' app mode live.
  const systemLight = window.matchMedia("(prefers-color-scheme: light)");
  let prefersLight = $state(systemLight.matches);
  $effect(() => {
    const update = () => (prefersLight = systemLight.matches);
    systemLight.addEventListener("change", update);
    return () => systemLight.removeEventListener("change", update);
  });
  $effect(() => {
    const theme = settings.values.theme;
    const root = document.documentElement;
    root.dataset.theme = theme === "light" || (theme === "system" && prefersLight) ? "light" : "dark";
    root.toggleAttribute("data-black", theme === "black");
    root.dataset.palette = settings.values.colorPalette;
    return () => {
      delete root.dataset.theme;
      root.removeAttribute("data-black");
    };
  });

  // Lyrics follow the current song (and load once the connection is back).
  $effect(() => {
    void offline.online;
    const track = player.current?.track ?? null;
    untrack(() => lyrics.follow(track));
  });

  // Restore the remembered scroll position after each page change.
  $effect(() => {
    const entry = ui.entry;
    tick().then(() => main?.scrollTo({ top: entry.scroll }));
  });

  function onKey(e: KeyboardEvent) {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if ((e.ctrlKey && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
      e.preventDefault();
      ui.searchOpen = true;
    } else if (e.code === "Space" && !typing && !(e.target instanceof HTMLButtonElement) && !ui.searchOpen) {
      e.preventDefault();
      player.toggle();
    } else if (e.altKey && e.key === "ArrowLeft") ui.back(scrollTop());
    else if (e.altKey && e.key === "ArrowRight") ui.forward(scrollTop());
  }

  function onMouse(e: MouseEvent) {
    // Mouse back/forward buttons.
    if (e.button === 3) ui.back(scrollTop());
    if (e.button === 4) ui.forward(scrollTop());
  }
</script>

<svelte:window onkeydown={onKey} onmouseup={onMouse} />

<Backdrop cover={backdropCover} bind:colors={ui.coverColors} />
<TitleBar {scrollTop} />
<Sidebar />

<main bind:this={main} class:with-queue={ui.queueOpen} class:friends={ui.route.name === "friends"}>
  <div class="pages">
  {#key ui.entry.key}
    <div class="page" in:fly={{ x: 14 * ui.direction, duration: 180, delay: 60 }} out:fade={{ duration: 80 }}>
      {#if ui.route.name === "home"}
        {#if !settings.values.emptyHome}<Home />{/if}
      {:else if ui.route.name === "library"}
        <Library tab={ui.route.tab} />
      {:else if ui.route.name === "playlist"}
        <ListPage mode="playlist" id={ui.route.id} />
      {:else if ui.route.name === "liked"}
        <ListPage mode="liked" />
      {:else if ui.route.name === "local"}
        <ListPage mode="local" />
      {:else if ui.route.name === "offline"}
        <ListPage mode="offline" />
      {:else if ui.route.name === "folder"}
        <FolderPage id={ui.route.id} />
      {:else if ui.route.name === "trash"}
        <TrashPage />
      {:else if ui.route.name === "album"}
        <AlbumPage source={ui.route.source} id={ui.route.id} />
      {:else if ui.route.name === "artist"}
        <ArtistPage source={ui.route.source} id={ui.route.id} name={ui.route.artistName} />
      {:else if ui.route.name === "discover"}
        <!-- Pages visited now and then load their code on first visit, keeping startup lean. -->
        {#await import("../pages/DiscoverPage.svelte") then m}<m.default />{/await}
      {:else if ui.route.name === "mix"}
        <MixPage number={ui.route.number} />
      {:else if ui.route.name === "profile"}
        {#await import("../pages/ProfilePage.svelte") then m}<m.default />{/await}
      {:else if ui.route.name === "friends"}
        {#await import("../pages/FriendsPage.svelte") then m}<m.default />{/await}
      {:else if ui.route.name === "friend"}
        {#await import("../pages/FriendProfilePage.svelte") then m}<m.default username={ui.route.username} />{/await}
      {/if}
    </div>
  {/key}
  </div>
</main>

{#if ui.queueOpen}<QueuePanel />{/if}
{#if ui.route.name !== "friends"}<PlayerBar />{/if}
<UpNext />
{#if ui.fullscreenOpen}<FullscreenPlayer />{/if}
{#if ui.searchOpen}<SearchPopup />{/if}
{#if ui.settingsOpen}<Settings {onSignOut} />{/if}
<!-- Wrapped is opened rarely, so its code only loads when it's needed. -->
{#if ui.wrapped}
  {#await import("./wrapped/WrappedView.svelte") then m}<m.default period={ui.wrapped} />{/await}
{/if}
<Menu />
<DialogHost />
<IdleScreen />
{#if ui.welcome}
  {#await import("./welcome/WelcomeSetup.svelte") then m}<m.default onDone={() => ((ui.welcome = false), (ui.preparing = true))} onSignOut={() => ((ui.welcome = false), onSignOut())} />{/await}
{:else if ui.preparing}
  {#await import("./welcome/PrepareScreen.svelte") then m}<m.default onDone={() => (ui.preparing = false)} />{/await}
{/if}
{#if dnd.payload}
  <div class="ghost glass" style:left="{dnd.x + 14}px" style:top="{dnd.y + 10}px">{dnd.payload.label}</div>
{/if}

<style>
  main {
    position: fixed;
    top: 0;
    left: var(--sidebar-box);
    right: 0;
    bottom: 0;
    z-index: 10;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 56px var(--gutter) calc(var(--player-h) + 48px) var(--gutter);
    transition: right var(--t) var(--ease);
  }
  .ghost {
    position: fixed;
    z-index: 95;
    max-width: 260px;
    padding: 6px 12px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    border-radius: var(--r-full);
    background: rgba(var(--panel), 0.8);
    font-size: var(--fs-sm);
    font-weight: 600;
    pointer-events: none;
  }
  main.with-queue {
    right: calc(340px + var(--gutter) * 2);
  }
  /* The friends page has no player bar, so it runs to the bottom. */
  main.friends {
    padding-bottom: 48px;
  }
  /* Below this the queue stops pushing the page and floats over it instead. */
  @media (max-width: 960px) {
    main {
      padding-left: var(--s4);
      padding-right: var(--s4);
    }
    main.with-queue {
      right: 0;
    }
  }
  /* Old and new page share one grid cell, so the outgoing page fades in place. */
  .pages {
    display: grid;
  }
  .page {
    grid-area: 1 / 1;
    min-width: 0;
  }
</style>
