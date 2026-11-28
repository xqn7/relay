<!-- Library → Friends: what every friend plays right now. -->
<script lang="ts">
  import { api, type OnlineFriend, type SourceId, type Track } from "../lib/api";
  import Button from "../lib/components/Button.svelte";
  import Cover from "../lib/components/Cover.svelte";
  import { t } from "../lib/i18n/index.svelte";
  import { online } from "../lib/stores/online.svelte";
  import { player } from "../lib/stores/player.svelte";
  import { ui } from "../lib/stores/ui.svelte";
  import EmptyState from "./EmptyState.svelte";

  /** How often the list is asked again, so the songs stay current. */
  const REFRESH_MS = 20000;

  /** The song a friend is playing, as a track Relay can play. */
  function trackOf(friend: OnlineFriend): Track | null {
    const a = friend.activity;
    if (!a?.source || !a.sourceId) return null;
    return {
      id: `${a.source}:${a.sourceId}`,
      source: a.source as SourceId,
      sourceId: a.sourceId,
      title: a.title,
      artists: [{ id: null, name: a.artist }],
      album: null,
      durationMs: null,
      cover: a.cover,
      isVideo: false,
      link: a.link,
    };
  }

  /** Plays the same song the friend plays. */
  function play(friend: OnlineFriend) {
    const track = trackOf(friend);
    if (!track) return;
    player.playTracks([track]);
  }

  async function joinRoom(code: string) {
    try {
      await online.joinRoom(code);
      ui.toast(t("online.inRoom", { code }), "check");
    } catch {
      ui.toast(t("online.serverUnreachable"), "alert");
    }
  }

  async function answer(action: "accept" | "remove", name: string) {
    try {
      await api.onlineFriend(action, name);
      await online.refreshFriends();
    } catch (e) {
      console.error("friend request failed", e);
      ui.toast(t("error.generic"), "alert");
    }
  }

  // While this page is open the list is asked again now and then.
  $effect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) online.refreshFriends();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  });
</script>

{#if online.friends?.incoming.length}
  <section class="requests">
    <h3>{t("online.requests")}</h3>
    <ul>
      {#each online.friends.incoming as name (name)}
        <li>
          <Cover src={null} size={36} round fallback="user" />
          <span class="name">{name}</span>
          <span class="buttons">
            <Button variant="secondary" onclick={() => answer("accept", name)}>{t("online.accept")}</Button>
            <Button variant="ghost" onclick={() => answer("remove", name)}>{t("online.decline")}</Button>
          </span>
        </li>
      {/each}
    </ul>
  </section>
{/if}

{#if !online.friends?.friends.length}
  <EmptyState icon="users" title={t("online.noFriendsTitle")} body={t("online.noFriendsBody")}>
    <Button variant="secondary" onclick={() => (ui.settingsOpen = true)}>{t("online.openSettings")}</Button>
  </EmptyState>
{:else}
  <ul class="list">
    {#each online.friends.friends as friend (friend.username)}
      <li>
        <Cover src={friend.activity?.cover ?? null} size={44} round fallback="user" />
        <span class="who">
          <span class="name">{friend.username}</span>
          {#if friend.activity}
            <span class="song truncate">{friend.activity.title} · {friend.activity.artist}</span>
          {:else}
            <span class="song idle">{t("online.notPlaying")}</span>
          {/if}
        </span>
        {#if friend.activity?.now}
          <span class="now" title={t("online.listeningNow")}><span class="bars"><i></i><i></i><i></i></span></span>
        {/if}
        {#if friend.activity?.room}
          <Button variant="secondary" onclick={() => joinRoom(friend.activity!.room!)}>{t("online.joinTheirRoom")}</Button>
        {/if}
        {#if friend.activity}
          <Button variant="ghost" icon="play" title={t("player.play")} onclick={() => play(friend)}>{t("player.play")}</Button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

{#if online.friends?.outgoing.length}
  <p class="waiting">{t("online.waiting", { names: online.friends.outgoing.join(", ") })}</p>
{/if}

<style>
  .list {
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border-radius: var(--r-md);
  }
  li:hover {
    background: rgba(var(--ink), 0.05);
  }
  .who {
    display: grid;
    min-width: 0;
    flex: 1;
  }
  .name {
    font-size: var(--fs-md);
    font-weight: 600;
  }
  .song {
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  .song.idle {
    color: var(--text-3);
  }
  .now {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 14px;
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 14px;
  }
  .bars i {
    width: 2px;
    height: 40%;
    background: var(--text-2);
    border-radius: 1px;
    animation: bounce 900ms ease-in-out infinite alternate;
  }
  .bars i:nth-child(2) {
    height: 90%;
    animation-delay: 150ms;
  }
  .bars i:nth-child(3) {
    height: 60%;
    animation-delay: 300ms;
  }
  @keyframes bounce {
    to {
      height: 100%;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bars i {
      animation: none;
    }
  }
  .requests {
    margin-bottom: 16px;
  }
  .requests h3 {
    margin: 0 0 8px;
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  .requests ul {
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .requests li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: rgba(var(--ink), 0.05);
  }
  .requests .name {
    flex: 1;
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .buttons {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .waiting {
    margin: 16px 0 0;
    font-size: var(--fs-sm);
    color: var(--text-3);
  }
</style>
