<script lang="ts">
  import { compactCount, formatTime, type Track } from "../api";
  import { i18n, t } from "../i18n/index.svelte";
  import { openArtist, playsFrom } from "../navigate";
  import { library } from "../stores/library.svelte";
  import { offline } from "../stores/offline.svelte";
  import { player } from "../stores/player.svelte";
  import { warmCancel, warmNow, warmSoon } from "../player/warm";
  import Cover from "./Cover.svelte";
  import Icon from "./Icon.svelte";
  import LikeButton from "./LikeButton.svelte";
  import PlayingBars from "./PlayingBars.svelte";
  import SourceBadge from "./SourceBadge.svelte";

  let {
    track,
    next,
    selected = false,
    compact = false,
    showAlbum = false,
    hidden = false,
    onactivate,
    onplay,
    onselect,
    onmenu,
    onpress,
  }: {
    track: Track;
    /** The song below this one: looked up too when the pointer rests here. */
    next?: Track;
    selected?: boolean;
    compact?: boolean;
    showAlbum?: boolean;
    /** Marked as "Don't play": shown dimmed. */
    hidden?: boolean;
    onactivate: () => void;
    /** The play button: always plays, whatever double-click is set to do. */
    onplay?: () => void;
    onselect?: (e: MouseEvent) => void;
    onmenu: (e: MouseEvent) => void;
    onpress?: (e: PointerEvent) => void;
  } = $props();

  const isCurrent = $derived(player.current?.track.id === track.id);
  const unmatched = $derived(track.via === "none");
  const unavailable = $derived(!offline.online && !offline.isAvailable(track));
  const downloaded = $derived(track.source !== "local" && offline.downloaded.has(track.id));
  const cached = $derived(!downloaded && offline.cached.has(track.id));
  // Plays on YouTube or SoundCloud: how popular the song is, not how often you played it.
  const listens = $derived(track.listens ?? 0);

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onactivate();
    }
  }

  function artistClick(e: MouseEvent, i: number) {
    e.stopPropagation();
    openArtist(track.artists[i], track.source);
  }
</script>

<div
  class="row"
  class:current={isCurrent}
  class:selected
  class:compact
  class:dim={unmatched || hidden || unavailable}
  class:with-album={showAlbum}
  role="button"
  tabindex="0"
  aria-label={`${track.title} — ${track.artists.map((artist) => artist.name).join(", ")}`}
  aria-pressed={selected}
  aria-current={isCurrent ? "true" : undefined}
  onclick={(e) => onselect?.(e)}
  ondblclick={onactivate}
  onkeydown={onKey}
  onpointerenter={() => warmSoon(track, next)}
  onpointerleave={warmCancel}
  onpointerdown={(e) => (warmNow(track), onpress?.(e))}
  oncontextmenu={onmenu}>
  <div class="art">
    <Cover src={track.cover} size={compact ? 40 : 44} />
    {#if isCurrent && player.playing}
      <PlayingBars />
    {/if}
  </div>
  <div class="text">
    <div class="title truncate">{track.title}</div>
    <div class="artist">
      <SourceBadge source={playsFrom(track)} />
      {#if downloaded}<span class="saved" title={t("offline.downloaded")}><Icon name="download" size={12} /></span>
      {:else if cached}<span class="saved cached" title={t("storage.cachedSongs", { n: 1 })}><Icon name="database" size={12} /></span>{/if}
      {#if library.trims[track.id]}<span class="saved" title={t("trim.badge")}><Icon name="scissors" size={11} /></span>{/if}
      <span class="truncate">
        {#each track.artists as a, i (i)}{#if i > 0}{", "}{/if}<button class="link" tabindex="-1" onclick={(e) => artistClick(e, i)}>{a.name}</button>{/each}
        {#if unmatched}<span class="note"> · {t("track.noMatch")}</span>{/if}
      </span>
    </div>
  </div>
  {#if showAlbum}<span class="album truncate">{track.album?.name ?? ""}</span>{/if}
  <!-- Plays this song right away; on the song that's playing it pauses and resumes instead. -->
  <button
    class="play"
    aria-label={isCurrent && player.playing ? t("player.pause") : t("player.play")}
    title={isCurrent && player.playing ? t("player.pause") : t("player.play")}
    onclick={(e) => (e.stopPropagation(), isCurrent ? player.toggle() : (onplay ?? onactivate)())}>
    <Icon name={isCurrent && player.playing ? "pause" : "play"} size={15} />
  </button>
  <LikeButton {track} quiet />
  <span class="plays" title={listens ? t("listens.count", { n: listens, count: listens.toLocaleString(i18n.lang) }) : undefined}>{listens ? compactCount(listens, i18n.lang) : ""}</span>
  <span class="time">{track.durationMs ? formatTime(track.durationMs) : ""}</span>
  <button class="more" aria-label={t("menu.more")} onclick={(e) => (e.stopPropagation(), onmenu(e))}>
    <Icon name="more" size={18} />
  </button>
</div>

<style>
  .row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto auto auto auto;
    align-items: center;
    gap: var(--s3);
    height: 58px;
    padding: 0 var(--s2) 0 8px;
    border-radius: var(--r-md);
    outline: none;
    transition: background var(--t-fast) var(--ease);
    /* Rows off screen skip layout and paint, which keeps long lists smooth. */
    content-visibility: auto;
    contain-intrinsic-size: auto 58px;
  }
  .row.with-album {
    grid-template-columns: auto minmax(0, 1.4fr) minmax(0, 1fr) auto auto auto auto auto;
  }
  .row:hover,
  .row:focus-visible {
    background: var(--hover);
  }
  .row.selected {
    background: var(--selected);
  }
  .compact {
    height: 50px;
    padding: 0 6px;
    gap: 10px;
    contain-intrinsic-size: auto 50px;
  }
  .dim .text,
  .dim .art {
    opacity: 0.5;
  }
  .art {
    position: relative;
  }
  .text {
    min-width: 0;
  }
  .title {
    font-size: var(--fs-md);
    font-weight: var(--w-medium);
  }
  .current .title {
    font-weight: var(--w-semi);
    color: var(--accent);
  }
  .artist {
    display: flex;
    align-items: center;
    gap: var(--s1);
    min-width: 0;
    margin-top: var(--s1);
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .link:hover {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .note {
    color: var(--text-3);
  }
  .saved {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: rgba(var(--ink), 0.14);
    color: var(--text);
  }
  .album {
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  /* Play count: only the number, faint, so it reads as a column without adding noise. */
  .plays {
    min-width: 28px;
    text-align: right;
    font-size: var(--fs-sm);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .time {
    min-width: 38px;
    text-align: right;
    font-size: var(--fs-sm);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .play {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-3);
    transition: color var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
  }
  .row:hover .play,
  .row.current .play {
    color: var(--text);
  }
  .play:hover {
    background: var(--hover);
  }
  .more {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    opacity: 0;
    transition: opacity var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
  }
  .row:hover .more,
  .row:focus-within .more,
  .row.selected .more {
    opacity: 1;
  }
  .more:hover {
    background: var(--hover);
    color: var(--text);
  }
  @media (max-width: 1100px) {
    .row.with-album {
      grid-template-columns: auto minmax(0, 1fr) auto auto auto auto auto;
    }
    .album {
      display: none;
    }
  }
</style>
