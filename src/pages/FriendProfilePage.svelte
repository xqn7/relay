<!-- A friend's page: who they are and what they're listening to right now. The data comes
     with the friends list, which refreshes every few seconds while the page is open. -->
<script lang="ts">
  import Avatar from "../lib/components/Avatar.svelte";
  import Button from "../lib/components/Button.svelte";
  import Cover from "../lib/components/Cover.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import { t } from "../lib/i18n/index.svelte";
  import { online } from "../lib/stores/online.svelte";
  import { ui } from "../lib/stores/ui.svelte";

  let { username }: { username: string } = $props();

  const friend = $derived(online.friends?.friends.find((f) => f.username === username) ?? null);
  const activity = $derived(friend?.activity ?? null);

  // Keep "listening right now" honest while the page shows.
  $effect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) online.refreshFriends();
    }, 5000);
    return () => window.clearInterval(timer);
  });

  function removeFriend() {
    ui.open({ name: "friends" });
    online.refreshFriends();
  }
</script>

<div class="friend-page">
  <header>
    <Avatar src={null} name={username} size={72} />
    <div class="who">
      <h2>{username}</h2>
      {#if activity?.room}<p class="room"><Icon name="users" size={14} />{t("friend.inRoom")}</p>{/if}
    </div>
    <div class="actions">
      <Button variant="ghost" onclick={() => ui.open({ name: "friends" })}>{t("online.friends")}</Button>
      <Button variant="ghost" onclick={removeFriend}>{t("online.remove")}</Button>
    </div>
  </header>

  {#if activity && (activity.title || activity.artist)}
    <div class="now" class:paused={activity && !activity.now}>
      {#if activity.cover}
        <Cover src={activity.cover} size={140} radius={12} fallback="music" />
      {:else}
        <div class="cover-fallback"><Icon name="music" size={40} /></div>
      {/if}
      <div class="what">
        <p class="state">
          <span class="dot"></span>
          {activity.now ? t("friend.listeningNow") : t("friend.paused")}
        </p>
        <p class="title">{activity.title || t("friend.nothingPlaying")}</p>
        {#if activity.artist}<p class="artist">{activity.artist}</p>{/if}
      </div>
    </div>
  {:else}
    <div class="now empty">
      <Icon name="music" size={28} />
      <p>{t("friend.nothingPlaying")}</p>
    </div>
  {/if}
</div>

<style>
  .friend-page {
    max-width: 720px;
    margin: 0 auto;
    padding: var(--s5) var(--s6) var(--s8);
  }
  header {
    display: flex;
    align-items: center;
    gap: 18px;
    margin-bottom: var(--s5);
  }
  .who {
    flex: 1;
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .room {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 4px 0 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .now {
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 18px;
    border-radius: var(--r-lg);
    background: rgba(var(--ink), 0.05);
  }
  .now.empty {
    gap: 12px;
    color: var(--text-3);
  }
  .now.empty p {
    margin: 0;
    font-size: var(--fs-sm);
  }
  .cover-fallback {
    display: grid;
    place-items: center;
    width: 140px;
    height: 140px;
    border-radius: 12px;
    background: rgba(var(--ink), 0.08);
    color: var(--text-3);
  }
  .what {
    min-width: 0;
  }
  .state {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 6px;
    font-size: var(--fs-xs);
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .now.paused .state {
    color: var(--text-3);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }
  .now.paused .dot {
    background: var(--text-3);
  }
  .title {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artist {
    margin: 4px 0 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
</style>
