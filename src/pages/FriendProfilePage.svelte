<!-- A friend's page: who they are and what they're listening to right now. The data comes
     with the friends list, which refreshes every few seconds while the page is open. -->
<script lang="ts">
  import Avatar from "../lib/components/Avatar.svelte";
  import Button from "../lib/components/Button.svelte";
  import Cover from "../lib/components/Cover.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import { api, isAppError } from "../lib/api";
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

  // What both accounts play: the artists they have in common, from what Relay counts
  // while sharing is on. Only friends see it, and only while the other side shares.
  let taste = $state<{ shared: string[]; count: number } | null>(null);
  $effect(() => {
    let live = true;
    taste = null;
    const mine = api.onlineTaste().catch(() => null);
    const theirs = api.onlineTaste(username).catch(() => null);
    void Promise.all([mine, theirs]).then(([a, b]) => {
      if (!live) return;
      const theirArtists = new Set((b?.artists ?? []).map((x) => x.artist.toLowerCase()));
      const shared = (a?.artists ?? []).filter((x) => theirArtists.has(x.artist.toLowerCase())).map((x) => x.artist);
      taste = { shared: shared.slice(0, 6), count: shared.length };
    });
    return () => {
      live = false;
    };
  });

  async function removeFriend() {
    try {
      await api.onlineFriend("remove", username);
    } catch (e) {
      const code = isAppError(e) ? e.code : "";
      ui.toast(code === "no_friend" ? t("online.notFriends") : t("error.generic"), "alert");
      return;
    }
    ui.open({ name: "friends" });
    await online.refreshFriends();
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
        {#if activity.source && activity.sourceId && activity.title}
          <Button variant="secondary" onclick={() => online.playFriendSong(friend!)}>
            <Icon name="play" size={14} />{t("online.playTheirSong")}
          </Button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="now empty">
      <Icon name="music" size={28} />
      <p>{t("friend.nothingPlaying")}</p>
    </div>
  {/if}

  {#if taste && taste.count > 0}
    <div class="taste">
      <p class="taste-title">{t("friend.inCommonCount", { n: taste.count })}</p>
      <p class="taste-artists">{taste.shared.join(" · ")}</p>
    </div>
  {:else if taste}
    <p class="taste-none">{t("friend.inCommonNone")}</p>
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
  .taste {
    margin-top: var(--s4);
    padding: 14px 18px;
    border-radius: var(--r-lg);
    background: rgba(var(--ink), 0.05);
  }
  .taste-title {
    margin: 0 0 4px;
    font-size: var(--fs-xs);
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .taste-artists {
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text-1);
  }
  .taste-none {
    margin-top: var(--s4);
    font-size: var(--fs-sm);
    color: var(--text-3);
  }
</style>
