<!-- Friends (Relay Online): the account friends add, what they can see, the
     listen-together room and the server Relay talks to. -->
<script lang="ts">
  import { api, isAppError } from "../lib/api";
  import Button from "../lib/components/Button.svelte";
  import Field from "../lib/components/Field.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import Toggle from "../lib/components/Toggle.svelte";
  import { t } from "../lib/i18n/index.svelte";
  import { dialogs } from "../lib/stores/dialogs.svelte";
  import { online } from "../lib/stores/online.svelte";
  import { ui } from "../lib/stores/ui.svelte";
  import SettingRow from "../shell/settings/SettingRow.svelte";

  // ---- account ----
  // There is no form here on purpose: the name and password from the sign-in that opens
  // Relay make the online account. Only the password is asked back, and only for accounts
  // that made the two accounts before they were one thing.
  let password = $state("");
  let accountError = $state("");
  let accountBusy = $state(false);
  let activityError = $state("");

  const username = $derived(online.status?.username ?? null);
  /** The name sign-up saved for automatic connecting, until the online account exists. */
  const pending = $derived(online.status?.pending ?? null);

  function accountErrorText(e: unknown): string {
    const code = isAppError(e) ? e.code : "";
    if (code === "bad_username") return t("online.usernameInvalid");
    if (code === "username_taken") return t("online.usernameTaken");
    if (code === "wrong_login") return t("online.wrongLogin");
    if (code === "too_many_tries" || code === "too_many") return t("online.tooManyTries");
    if (["service_error", "offline", "network", "timeout"].includes(code)) return t("online.serverUnreachable");
    if (code === "no_user") return t("online.noUser");
    if (code === "no_friend") return t("online.notFriends");
    if (code === "online_signed_out") return t("online.signedOut");
    return t("error.generic");
  }

  async function finishAccount() {
    accountError = "";
    accountBusy = true;
    try {
      const name = await api.onlineFinish(password);
      password = "";
      await online.load();
      ui.toast(t("online.created", { name }), "check");
    } catch (e) {
      accountError = accountErrorText(e);
    } finally {
      accountBusy = false;
    }
  }

  async function signOut() {
    await api.onlineSignOut();
    await online.load();
    ui.toast(t("online.signedOut"), "check");
  }

  function deleteAccount() {
    // Deleting needs the Relay password, and this card has no error line of its own.
    dialogs.open({
      kind: "prompt",
      title: t("online.deleteTitle"),
      body: t("online.deleteBody"),
      label: t("auth.password"),
      value: "",
      type: "password",
      confirm: t("online.delete"),
      onConfirm: async (pw) => {
        try {
          await api.onlineDelete(pw);
          await online.load();
          ui.toast(t("online.deleted"), "check");
        } catch (e) {
          ui.toast(accountErrorText(e), "alert");
        }
      },
    });
  }

  // ---- friends ----
  let friendName = $state("");
  let friendError = $state("");
  let friendBusy = $state(false);

  async function friendAction(action: "add" | "accept" | "remove", name: string) {
    friendError = "";
    friendBusy = true;
    try {
      await api.onlineFriend(action, name);
      if (action === "add") friendName = "";
      await online.refreshFriends();
    } catch (e) {
      friendError = accountErrorText(e);
      ui.toast(friendError, "alert");
    } finally {
      friendBusy = false;
    }
  }

  // ---- room ----
  let roomCode = $state("");
  let roomError = $state("");
  let roomBusy = $state(false);

  async function hostRoom() {
    roomError = "";
    roomBusy = true;
    try {
      const code = await online.hostRoom();
      roomCode = code;
    } catch (e) {
      roomError = accountErrorText(e);
      ui.toast(roomError, "alert");
    } finally {
      roomBusy = false;
    }
  }

  async function joinRoom() {
    const code = roomCode.trim().toUpperCase();
    if (online.room.code === code) {
      roomCode = "";
      ui.toast(t("online.alreadyInRoom", { code }), "info");
      return;
    }
    roomError = "";
    roomBusy = true;
    try {
      await online.joinRoom(code);
      roomCode = "";
    } catch (e) {
      roomError = accountErrorText(e);
      ui.toast(roomError, "alert");
    } finally {
      roomBusy = false;
    }
  }

  async function copyRoomCode() {
    if (!online.room.code) return;
    try {
      await navigator.clipboard.writeText(online.room.code);
      ui.toast(t("online.roomCodeCopied"), "check");
    } catch {
      ui.toast(t("error.generic"), "alert");
    }
  }

  /** Joins the room a friend is in, right from their row. */
  async function joinTheirRoom(code: string) {
    if (online.room.code === code) {
      ui.toast(t("online.alreadyInRoom", { code }), "info");
      return;
    }
    try {
      await online.joinRoom(code);
      ui.toast(t("online.inRoom", { code }), "check");
    } catch (e) {
      ui.toast(accountErrorText(e), "alert");
    }
  }

  /** The host sends someone out of the room. */
  function kickMember(member: string) {
    online.room.kick(member);
    ui.toast(t("online.kicked", { name: member }), "info");
  }

  /** The host hands the room to a member. */
  function transferHost(member: string) {
    online.room.transfer(member);
    ui.toast(t("online.hostGiven", { name: member }), "check");
  }

  // ---- shared with you ----

  function playShare(id: number) {
    const share = online.shares?.find((s) => s.id === id);
    if (!share) return;
    online.playShare(share);
    ui.toast(t("online.sharedPlaying", { title: share.title }), "check");
  }

  // While a request is waiting for an answer the list is asked again now and then, so the
  // page notices when the other side says yes.
  $effect(() => {
    const pending = (online.friends?.outgoing.length ?? 0) + (online.friends?.incoming.length ?? 0);
    if (!pending) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) online.refreshFriends();
    }, 8000);
    return () => window.clearInterval(timer);
  });

  // The page is open: what's shared here isn't new any more, and the sidebar badge goes.
  $effect(() => {
    if (online.sharesUnseen > 0) online.markSharesSeen();
  });

  /** Gets back into the last room (after a restart or a crash). */
  async function rejoinRoom() {
    roomError = "";
    roomBusy = true;
    try {
      await online.rejoinRoom();
    } catch (e) {
      ui.toast(accountErrorText(e), "alert");
    } finally {
      roomBusy = false;
    }
  }
</script>

<div class="friends-page">
  <h2>{t("online.friends")}</h2>

  {#if !online.available}
    <div class="card">
      <div class="form">
        <p class="desc">{t("online.unavailableDesc")}</p>
      </div>
    </div>
  {/if}

  {#if online.available}
    <h3>{t("online.account")}</h3>
    <div class="card">
      {#if username}
        <SettingRow label={t("online.yourName")} desc={t("online.yourNameDesc", { name: username })}>
          <div class="buttons">
            <Button variant="ghost" onclick={signOut}>{t("online.signOut")}</Button>
            <Button variant="secondary" onclick={deleteAccount}>{t("online.delete")}</Button>
          </div>
        </SettingRow>
      {:else}
        <div class="form">
          <p class="desc">{t("online.autoNote")}</p>
          {#if pending}
            <p class="desc connecting"><Icon name="cloud" size={14} />{t("online.connectingAs", { name: pending })}</p>
          {:else}
            <Field label={t("auth.password")} type="password" bind:value={password} autocomplete="current-password" error={accountError} />
            <div class="actions">
              <Button variant="primary" busy={accountBusy} disabled={!password} onclick={finishAccount}>{t("online.finish")}</Button>
            </div>
          {/if}
          {#if accountError && pending}<p class="error"><Icon name="alert" size={14} />{accountError}</p>{/if}
        </div>
      {/if}
    </div>

    <h3>{t("online.friends")}</h3>
    <div class="card">
      <div class="form">
        <div class="add">
          <Field label={t("online.addFriend")} bind:value={friendName} placeholder={t("online.usernamePlaceholder")} error={friendError} />
          <Button
            variant="secondary"
            busy={friendBusy}
            disabled={!friendName.trim() || !username}
            onclick={() => friendAction("add", friendName.trim())}>
            {t("online.add")}
          </Button>
        </div>
        {#if online.friends?.incoming.length}
          <ul class="requests">
            {#each online.friends.incoming as name (name)}
              <li>
                <span class="name">{name}</span>
                <span class="buttons">
                  <Button variant="secondary" onclick={() => friendAction("accept", name)}>{t("online.accept")}</Button>
                  <Button variant="ghost" onclick={() => friendAction("remove", name)}>{t("online.decline")}</Button>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
        {#if online.friends?.outgoing.length}
          <p class="desc">{t("online.waiting", { names: online.friends.outgoing.join(", ") })}</p>
        {/if}
        {#if online.friends?.friends.length}
          <ul class="requests">
            {#each online.friends.friends as friend (friend.username)}
              <li>
                <button class="name link" title={t("profile.open")} onclick={() => ui.open({ name: "friend", username: friend.username })}>
                  {friend.username}
                  {#if friend.activity?.title}<span class="listening"><Icon name="music" size={12} />{friend.activity.title}</span>{/if}
                </button>
                <span class="buttons">
                  {#if friend.activity?.room && friend.activity.room !== online.room.code}
                    <Button variant="secondary" onclick={() => joinTheirRoom(friend.activity!.room!)}>{t("online.joinTheirRoom")}</Button>
                  {/if}
                  <Button variant="ghost" onclick={() => friendAction("remove", friend.username)}>{t("online.remove")}</Button>
                </span>
              </li>
            {/each}
          </ul>
        {:else if username}
          <p class="desc">{t("online.noFriends")}</p>
        {/if}
      </div>
    </div>

    <h3>{t("online.shared")}</h3>
    <div class="card">
      {#if online.shares?.length}
        <ul class="requests">
          {#each online.shares as share (share.id)}
            <li>
              <button class="name link" title={t("online.sharedPlay")} onclick={() => playShare(share.id)}>
                {share.title}
                {#if share.artist}<span class="listening"><Icon name="music" size={12} />{share.artist}</span>{/if}
              </button>
              <span class="buttons">
                <span class="from">{t("online.sharedFrom", { name: share.sender })}</span>
              </span>
            </li>
          {/each}
        </ul>
        <p class="note">
          <button class="link clear" onclick={() => online.clearShares().catch(() => {})}>{t("online.sharedClear")}</button>
        </p>
      {:else}
        <p class="desc">{t("online.sharedEmpty")}</p>
      {/if}
    </div>

    <h3>{t("online.room")}</h3>
    <div class="card">
      {#if online.room.code}
        <SettingRow label={t("online.inRoom", { code: online.room.code })} desc={t("online.roomMembers", { n: online.room.members.length })}>
          <div class="buttons">
            <Button variant="secondary" onclick={copyRoomCode}>{t("online.copyCode")}</Button>
            <Button variant="ghost" onclick={() => online.leaveRoom()}>{t("online.leaveRoom")}</Button>
          </div>
        </SettingRow>
        {#if online.room.members.length}
          <ul class="requests">
            {#each online.room.members as member (member)}
              <li>
                <span class="name">
                  {member}
                  {#if member === username}<span class="host-tag">{t("online.you")}</span>{/if}
                  {#if online.room.host === member}<span class="host-tag">{t("online.roomHost")}</span>{/if}
                </span>
                <span class="buttons">
                  {#if online.room.host === username && member !== username}
                    <Button variant="ghost" onclick={() => transferHost(member)}>{t("online.roomMakeHost")}</Button>
                    <Button variant="ghost" onclick={() => kickMember(member)}>{t("online.roomKick")}</Button>
                  {/if}
                </span>
              </li>
            {/each}
          </ul>
        {/if}
        <p class="note">{t("online.roomNote")}</p>
      {:else}
        <div class="form">
          <p class="desc">{t("online.roomDesc")}</p>
          {#if online.lastRoom && !roomBusy}
            <p class="desc">
              <button class="link" onclick={rejoinRoom}>{t("online.rejoin", { code: online.lastRoom })}</button>
            </p>
          {/if}
          <div class="add">
            <Field label={t("online.roomCode")} bind:value={roomCode} placeholder="ABC123" error={roomError} />
            <Button variant="secondary" busy={roomBusy} disabled={roomCode.trim().length < 6 || !username} onclick={joinRoom}>
              {t("online.joinRoom")}
            </Button>
          </div>
          <div class="actions">
            <Button variant="primary" busy={roomBusy} disabled={!username} onclick={hostRoom}>{t("online.hostRoom")}</Button>
          </div>
        </div>
      {/if}
    </div>

    <h3>{t("online.sharing")}</h3>
    <div class="card">
      <SettingRow label={t("online.activity")} desc={t("online.activityDesc")}>
        <Toggle
          label={t("online.activity")}
          checked={online.activityOn}
          onchange={(on) =>
            online
              .setActivity(on)
              .then(() => (activityError = ""))
              .catch((e) => {
                activityError = accountErrorText(e);
                ui.toast(activityError, "alert");
              })} />
      </SettingRow>
      <p class="note">{t("online.activityNote")}</p>
      {#if activityError}<p class="error"><Icon name="alert" size={14} />{activityError}</p>{/if}
    </div>

  {/if}
</div>

<style>
  .friends-page {
    max-width: 720px;
    margin: 0 auto;
    padding: var(--s5) var(--s6) var(--s8);
  }
  h2 {
    margin: 0 0 var(--s4);
    font-size: var(--fs-xl);
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  h3 {
    margin: var(--s5) 0 var(--s2);
    font-size: var(--fs-md);
    font-weight: 650;
  }
  .card {
    border-radius: var(--r-lg);
    background: rgba(var(--ink), 0.05);
  }
  .card :global(.note) {
    margin: 0;
    padding: 0 var(--s4) var(--s4);
    font-size: var(--fs-xs);
    line-height: 1.5;
    color: var(--text-3);
  }
  .form {
    display: grid;
    gap: 12px;
    padding: 16px;
  }
  .connecting {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-1);
  }
  .desc {
    margin: 0;
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--text-2);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .buttons {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .add {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .add :global(.field) {
    flex: 1;
  }
  .requests {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .requests li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: rgba(var(--ink), 0.05);
  }
  .name {
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .name.link {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 2px 6px;
    margin: -2px -6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    text-align: left;
  }
  .name.link:hover {
    background: rgba(var(--ink), 0.08);
    color: var(--accent);
  }
  .from {
    font-size: var(--fs-xs);
    color: var(--text-3);
  }
  .host-tag {
    margin-left: 8px;
    padding: 1px 7px;
    border-radius: var(--r-full);
    background: rgba(var(--accent-rgb, var(--ink)), 0.14);
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--accent);
  }
  .clear {
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--text-2);
    font: inherit;
    font-size: var(--fs-xs);
    text-decoration: underline;
    cursor: pointer;
  }
  .clear:hover {
    color: var(--accent);
  }
  .listening {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 220px;
    overflow: hidden;
    font-size: var(--fs-xs);
    font-weight: 500;
    color: var(--text-2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text);
  }
</style>
