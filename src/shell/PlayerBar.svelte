<script lang="ts">
  import { fade, scale } from "svelte/transition";
  import { visual } from "../lib/stores/visual.svelte";
  import { formatTime } from "../lib/api";
  import Cover from "../lib/components/Cover.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import IconButton from "../lib/components/IconButton.svelte";
  import LikeButton from "../lib/components/LikeButton.svelte";
  import { openArtist, playsFrom } from "../lib/navigate";
  import SeekBar from "../lib/components/SeekBar.svelte";
  import Slider from "../lib/components/Slider.svelte";
  import SourceBadge from "../lib/components/SourceBadge.svelte";
  import Spinner from "../lib/components/Spinner.svelte";
  import { t } from "../lib/i18n/index.svelte";
  import { history } from "../lib/stores/history.svelte";
  import { menu } from "../lib/stores/menu.svelte";
  import { nowArt } from "../lib/stores/art.svelte";
  import { dnd } from "../lib/stores/dnd.svelte";
  import { player } from "../lib/stores/player.svelte";
  import { settings } from "../lib/stores/settings.svelte";
  import { sound } from "../lib/stores/sound.svelte";
  import { waveform } from "../lib/stores/waveform.svelte";
  import RangePanel from "./RangePanel.svelte";
  import SoundPanel from "./SoundPanel.svelte";
  import { ui } from "../lib/stores/ui.svelte";
  import { openTrackMenu } from "../lib/trackMenu";

  const track = $derived(player.current?.track ?? null);
  let soundOpen = $state(false);
  const soundChanged = $derived(sound.eq.on || settings.values.speed !== 1 || settings.values.pitch !== 0);

  // The waveform is looked up once the song has started (and finished downloading).
  $effect(() => {
    const tr = track;
    const playingIt = player.durationMs > 0 && !player.loading;
    if (settings.values.waveform && tr && playingIt) waveform.load(tr);
    else if (!settings.values.waveform) waveform.clear();
  });
  const repeatLabel = $derived(
    player.queue.repeat === "one" ? t("player.repeatOne") : player.queue.repeat === "all" ? t("player.repeatAll") : t("player.repeatOff"),
  );
  const volumeIcon = $derived(player.muted || player.volume === 0 ? "volumeOff" : player.volume < 0.5 ? "volumeLow" : "volume");
  let volumeOpen = $state(false);

  function playerMenu(e: MouseEvent) {
    menu.show(e, [
      { label: t("menu.startRadio"), icon: "radio", disabled: !track, action: () => track && player.startRadio(track) },
      {
        label: history.private ? t("private.end") : t("private.start"),
        icon: "lock",
        divider: true,
        action: () => history.setPrivate(!history.private),
      },
    ]);
  }

  function wheelVolume(e: WheelEvent) {
    e.preventDefault();
    player.setVolume(player.volume + (e.deltaY < 0 ? 0.05 : -0.05));
  }

  /** A soft ring that spreads from the play button when it's pressed (once, not looping). */
  function ripple(el: HTMLElement) {
    el.classList.remove("rippling");
    void el.offsetWidth;
    el.classList.add("rippling");
  }
  /** Same length as the backdrop's color change, so both land together. */
  const ART_FADE_MS = 600;
  /** The playing song can be dragged from the bar onto Liked Songs, a playlist or a folder. */
  function dragPlaying(e: PointerEvent) {
    const track = player.current?.track;
    if (!track || (e.target as HTMLElement).closest(".artist-link")) return;
    dnd.arm(e, () => ({ kind: "tracks", tracks: [track], label: track.title }));
  }
</script>

<footer class="bar glass">
  {#if track}
    <div class="seek"><SeekBar /></div>
  {/if}

  <div class="now">
    {#if track}
      <!-- The cover fades with the backdrop's colors (both follow nowArt), the title with the song. -->
      <div class="swap art-swap">
        {#each [nowArt.url] as url (url)}
          <button class="cover-btn swap-cell" title={t("full.open")} onpointerdown={dragPlaying} onclick={() => dnd.justDropped() || (ui.fullscreenOpen = true)} in:fade={{ duration: ART_FADE_MS }} out:fade={{ duration: ART_FADE_MS }}>
            <Cover src={url} size={44} />
          </button>
        {/each}
      </div>
      <!-- Old and new song share one cell, so the change is a soft crossfade, not a jump. A keyed
           each keeps the outgoing song's own details while it fades. -->
      <div class="swap">
        {#each [track] as tr (tr.id)}
          <div class="swap-cell" in:scale={visual.quality === "low" ? { start: 1, duration: 120, opacity: 0 } : { start: 0.96, duration: 280, opacity: 0 }} out:fade={{ duration: visual.quality === "low" ? 80 : 160 }}>
            <div class="meta" role="button" tabindex="-1" onpointerdown={dragPlaying} oncontextmenu={(e) => openTrackMenu(e, { tracks: [tr], index: 0 })}>
              <div class="title truncate">{tr.title}</div>
              <div class="artist">
                <SourceBadge source={player.via?.source ?? playsFrom(tr)} />
                <span class="truncate">
                  {#each tr.artists as a, i (i)}{#if i > 0}{", "}{/if}<button class="artist-link" onclick={() => openArtist(a, tr.source)}>{a.name}</button>{/each}
                </span>
              </div>
            </div>
          </div>
        {/each}
      </div>
      <LikeButton {track} />
      {#if history.private}
        <span class="private" title={t("private.hint")}><Icon name="lock" size={11} />{t("private.badge")}</span>
      {/if}
    {:else}
      <div class="cover-empty"><Icon name="music" size={18} /></div>
      <div class="meta"><div class="title muted">{t("player.nothing")}</div></div>
    {/if}
  </div>

  <div class="transport">
    <span class="time">{track ? formatTime(player.positionMs) : ""}</span>
    <IconButton icon="prev" label={t("player.previous")} size={18} disabled={!track} onclick={() => player.previous()} />
    {#if player.loading || player.buffering}
      <button class="play" aria-label={t("player.loading")} onclick={() => player.toggle()}><Spinner size={18} /></button>
    {:else}
      <button class="play" aria-label={player.playing ? t("player.pause") : t("player.play")} disabled={!track} onclick={(e) => (ripple(e.currentTarget), player.toggle())}>
        <Icon name={player.playing ? "pause" : "play"} size={18} />
      </button>
    {/if}
    <IconButton icon="next" label={t("player.next")} size={18} disabled={!track} onclick={() => player.next()} />
    <span class="time">{track ? formatTime(player.durationMs || null) : ""}</span>
  </div>

  <div class="tools">
    <IconButton
      icon="range"
      label={player.markers ? t("range.close") : t("range.open")}
      active={!!player.markers}
      disabled={!track || player.durationMs <= 0}
      onclick={() => (player.markers ? player.hideMarkers() : player.showMarkers())} />
    <IconButton icon="shuffle" label={t("player.shuffle")} active={player.queue.shuffle} onclick={() => player.toggleShuffle()} />
    <IconButton
      icon={player.queue.repeat === "one" ? "repeatOne" : "repeat"}
      label={repeatLabel}
      active={player.queue.repeat !== "off"}
      onclick={() => player.cycleRepeat()} />
    <div class="volume" role="group" onmouseenter={() => (volumeOpen = true)} onmouseleave={() => (volumeOpen = false)} onwheel={wheelVolume}>
      {#if volumeOpen}
        <div class="volume-pop">
          <Slider label={t("player.volume")} value={player.muted ? 0 : player.volume} oninput={(v) => player.setVolume(v)} onchange={(v) => player.setVolume(v)} />
        </div>
      {/if}
      <IconButton icon={volumeIcon} label={player.muted ? t("player.unmute") : t("player.mute")} onclick={() => player.toggleMute()} />
    </div>
    <span data-sound-toggle style="display: contents"><IconButton icon="sliders" label={t("sound.title")} active={soundOpen || soundChanged} onclick={() => (soundOpen = !soundOpen)} /></span>
    <IconButton icon="micVocal" label={t("full.lyrics")} active={ui.fullscreenOpen} disabled={!track} onclick={() => (ui.fullscreenOpen = !ui.fullscreenOpen)} />
    <IconButton icon="queue" label={t("player.queue")} active={ui.queueOpen} onclick={() => (ui.queueOpen = !ui.queueOpen)} />
    <IconButton icon="more" label={t("player.more")} onclick={playerMenu} />
  </div>
</footer>

{#if player.markers && !ui.fullscreenOpen}<RangePanel />{/if}
{#if soundOpen}<SoundPanel onClose={() => (soundOpen = false)} />{/if}

<style>
  /* Shown while a private session is on: a quiet reminder that nothing is being recorded. */
  .private {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 20px;
    padding: 0 8px;
    border-radius: var(--r-full);
    background: rgba(var(--ink), 0.1);
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text-2);
  }
  /* An edge-to-edge, opaque strip like Apple Music's bar: rows from the library can no
     longer bleed through it, and no glass card floats above the page either. */
  footer.bar {
    position: fixed;
    left: var(--sidebar-box);
    right: 0;
    bottom: 0;
    height: var(--player-h);
    z-index: 40;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: var(--s4);
    padding: 0 var(--s5);
    border: 0;
    border-top: 1px solid rgba(var(--ink), 0.09);
    border-radius: 0;
    background: rgb(var(--panel));
    box-shadow: none;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
  .seek {
    position: absolute;
    left: var(--s5);
    right: var(--s5);
    top: 0;
    transform: translateY(-50%);
  }
  .now {
    display: flex;
    align-items: center;
    gap: var(--s3);
    min-width: 0;
  }
  .swap {
    display: grid;
    min-width: 0;
  }
  .art-swap {
    flex: none;
  }
  .swap-cell {
    grid-area: 1 / 1;
    display: flex;
    align-items: center;
    gap: var(--s3);
    min-width: 0;
  }
  .cover-btn {
    flex: none;
    padding: 0;
    border: 0;
    border-radius: var(--r-md);
    background: none;
    transition: transform var(--t-fast) var(--ease);
  }
  .cover-btn:hover {
    transform: scale(1.04);
  }
  .meta {
    min-width: 0;
    outline: none;
  }
  .title {
    font-size: var(--fs-md);
    font-weight: 600;
  }
  .artist {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    font-size: var(--fs-sm);
    color: var(--text-2);
    min-width: 0;
  }
  .cover-empty {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--r-sm);
    background: rgba(var(--ink), 0.06);
    color: var(--text-3);
  }
  .transport {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  /* Transport buttons read as circles, like the play key beside them. */
  .transport :global(.icon-btn) {
    border-radius: 50%;
  }
  .time {
    width: 44px;
    font-size: var(--fs-xs);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .play {
    position: relative;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    margin: 0 var(--s1);
    border: 0;
    border-radius: 50%;
    /* A neutral disk, not a red one: off-white on dark, near-black on light. */
    background: var(--primary);
    color: var(--on-primary);
    box-shadow: var(--shadow-sm);
    transition: transform var(--t-fast) var(--ease), filter var(--t-fast) var(--ease), opacity var(--t-fast) var(--ease);
  }
  .play::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    box-shadow: 0 0 0 0 rgba(var(--ink), 0.3);
    opacity: 0;
    pointer-events: none;
  }
  .play:global(.rippling)::after {
    animation: ripple 520ms var(--ease);
  }
  @keyframes ripple {
    from {
      opacity: 1;
      box-shadow: 0 0 0 0 rgba(var(--ink), 0.3);
    }
    to {
      opacity: 0;
      box-shadow: 0 0 0 12px rgba(var(--ink), 0);
    }
  }
  .play:hover:not(:disabled) {
    filter: brightness(1.08);
    transform: scale(1.04);
  }
  .play:active:not(:disabled) {
    transform: scale(0.96);
  }
  .play:disabled {
    opacity: 0.4;
  }
  .play :global(.spinner) {
    color: var(--on-primary);
  }
  .tools {
    display: flex;
    justify-content: flex-end;
    gap: var(--s1);
  }
  /* Toggles read as plain, pressed-in controls: no color while they are on. */
  .tools :global(.icon-btn.active) {
    color: var(--text);
    background: rgba(var(--ink), 0.1);
  }
  .volume-pop :global(.slider .fill) {
    background: var(--primary);
  }
  .volume {
    position: relative;
  }
  .volume-pop {
    position: absolute;
    right: calc(var(--s2) * -1);
    bottom: 44px;
    width: 140px;
    padding: var(--s3) var(--s4);
    border-radius: var(--r-md);
    border: 1px solid rgba(var(--ink), 0.08);
    /* Solid, not blurred: a blur nested inside the bar's own blur renders with artifacts. */
    background: rgb(var(--panel));
  }
  .volume-pop::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(var(--s4) * -1);
    height: var(--s4);
  }
  .artist-link {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: inherit;
  }
  .artist-link:hover {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
</style>
