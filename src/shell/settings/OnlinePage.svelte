<!-- Settings → Online (Relay Online): the account friends add, what they can see, the
     library sync, the listen-together room and the server Relay talks to. -->
<script lang="ts">
  import { api, isAppError } from "../../lib/api";
  import Button from "../../lib/components/Button.svelte";
  import Field from "../../lib/components/Field.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import Toggle from "../../lib/components/Toggle.svelte";
  import type { Key } from "../../lib/i18n/en";
  import { t } from "../../lib/i18n/index.svelte";
  import { dialogs } from "../../lib/stores/dialogs.svelte";
  import { online } from "../../lib/stores/online.svelte";
  import { ui } from "../../lib/stores/ui.svelte";
  import SettingRow from "./SettingRow.svelte";

  let { visible }: { visible: (label: Key, desc: Key) => boolean } = $props();

  // ---- account ----
  let user = $state("");
  let password = $state("");
  let accountError = $state("");
  let accountBusy = $state(false);

  const username = $derived(online.status?.username ?? null);

  function accountErrorText(e: unknown): string {
    const code = isAppError(e) ? e.code : "";
    if (code === "bad_username") return t("online.usernameInvalid");
    if (code === "username_taken") return t("online.usernameTaken");
    if (code === "wrong_login") return t("online.wrongLogin");
    if (code === "too_many_tries") return t("online.tooManyTries");
    if (code === "service_error") return t("online.serverUnreachable");
    if (code === "no_user") return t("online.noUser");
    return t("error.generic");
  }

  async function createAccount() {
    accountError = "";
    accountBusy = true;
    try {
      const name = await api.onlineRegister(user.trim(), password);
      password = "";
      user = "";
      await online.load();
      ui.toast(t("online.created", { name }), "check");
    } catch (e) {
      accountError = accountErrorText(e);
    } finally {
      accountBusy = false;
    }
  }

  async function signIn() {
    accountError = "";
    accountBusy = true;
    try {
      const name = await api.onlineSignIn(user.trim(), password);
      password = "";
      user = "";
      await online.load();
      ui.toast(t("online.signedInAs", { name }), "check");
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
    dialogs.open({
      kind: "confirm",
      title: t("online.deleteTitle"),
      body: t("online.deleteBody"),
      confirm: t("online.delete"),
      onConfirm: async () => {
        try {
          await api.onlineDelete(password);
          password = "";
          await online.load();
          ui.toast(t("online.deleted"), "check");
        } catch (e) {
          accountError = accountErrorText(e);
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
    } finally {
      friendBusy = false;
    }
  }

  // ---- sync ----
  let syncBusy = $state(false);

  async function toggleSync(on: boolean) {
    try {
      await api.onlineSetSync(on);
      await online.load();
      if (on) ui.toast(t("online.syncOn"), "check");
    } catch (e) {
      accountError = accountErrorText(e);
    }
  }

  async function syncNow() {
    syncBusy = true;
    try {
      await api.onlineSyncNow();
      await online.load();
      ui.toast(t("online.syncDone"), "check");
    } catch (e) {
      accountError = accountErrorText(e);
    } finally {
      syncBusy = false;
    }
  }

  const lastSync = $derived.by(() => {
    const at = online.status?.syncedAt;
    if (!at) return t("online.neverSynced");
    return new Date(at * 1000).toLocaleString();
  });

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
    } finally {
      roomBusy = false;
    }
  }

  async function joinRoom() {
    roomError = "";
    roomBusy = true;
    try {
      await online.joinRoom(roomCode.trim().toUpperCase());
      roomCode = "";
    } catch (e) {
      roomError = accountErrorText(e);
    } finally {
      roomBusy = false;
    }
  }

  async function copyRoomCode() {
    if (!online.room.code) return;
    await navigator.clipboard.writeText(online.room.code);
    ui.toast(t("online.roomCodeCopied"), "check");
  }

  // ---- server ----
  let serverUrl = $state("");
  let serverError = $state("");
  let serverSaved = $state(false);

  async function saveServer() {
    serverError = "";
    serverSaved = false;
    try {
      await api.onlineServerSet(serverUrl.trim() || null);
      await online.load();
      serverSaved = true;
      ui.toast(t("online.serverSaved"), "check");
    } catch (e) {
      serverError = isAppError(e) && e.code === "bad_url" ? t("online.badUrl") : t("error.generic");
    }
  }
</script>

{#if !online.available}
  <h3>{t("online.title")}</h3>
  <div class="card">
    <SettingRow label={t("online.unavailable")} desc={t("online.unavailableDesc")}>
      <Button variant="secondary" onclick={() => (ui.settingsOpen = false)}>{t("settings.close")}</Button>
    </SettingRow>
  </div>
{:else}
  {#if visible("online.account", "online.accountDesc")}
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
          <p class="desc">{t("online.accountDesc")}</p>
          <Field label={t("online.username")} bind:value={user} placeholder={t("online.usernamePlaceholder")} error={accountError} />
          <Field label={t("auth.password")} type="password" bind:value={password} error={accountError ? "" : ""} autocomplete="current-password" />
          <div class="actions">
            <Button variant="secondary" busy={accountBusy} disabled={!user.trim() || !password} onclick={signIn}>{t("online.signIn")}</Button>
            <Button variant="primary" busy={accountBusy} disabled={!user.trim() || !password} onclick={createAccount}>{t("online.create")}</Button>
          </div>
          {#if accountError}<p class="error"><Icon name="alert" size={14} />{accountError}</p>{/if}
        </div>
      {/if}
    </div>
  {/if}

  {#if visible("online.activity", "online.activityDesc")}
    <h3>{t("online.sharing")}</h3>
    <div class="card">
      <SettingRow label={t("online.activity")} desc={t("online.activityDesc")}>
        <Toggle
          label={t("online.activity")}
          checked={online.activityOn}
          onchange={(on) => online.setActivity(on).catch((e) => (accountError = accountErrorText(e)))} />
      </SettingRow>
      <p class="note">{t("online.activityNote")}</p>
    </div>
  {/if}

  {#if visible("online.sync", "online.syncDesc")}
    <h3>{t("online.sync")}</h3>
    <div class="card">
      <SettingRow label={t("online.sync")} desc={t("online.syncDesc")}>
        <div class="buttons">
          <Toggle label={t("online.sync")} checked={online.status?.syncOn ?? false} onchange={toggleSync} />
          <Button variant="secondary" busy={syncBusy} disabled={!username} onclick={syncNow}>{t("online.syncNow")}</Button>
        </div>
      </SettingRow>
      <p class="note">{t("online.lastSync", { when: lastSync })}</p>
    </div>
  {/if}

  {#if visible("online.friends", "online.friendsDesc")}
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
                <span class="name">{friend.username}</span>
                <span class="buttons">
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
  {/if}

  {#if visible("online.room", "online.roomDesc")}
    <h3>{t("online.room")}</h3>
    <div class="card">
      {#if online.room.code}
        <SettingRow label={t("online.inRoom", { code: online.room.code })} desc={t("online.roomMembers", { n: online.room.members.length })}>
          <div class="buttons">
            <Button variant="secondary" onclick={copyRoomCode}>{t("online.copyCode")}</Button>
            <Button variant="ghost" onclick={() => online.leaveRoom()}>{t("online.leaveRoom")}</Button>
          </div>
        </SettingRow>
        <p class="note">{t("online.roomNote")}</p>
      {:else}
        <div class="form">
          <p class="desc">{t("online.roomDesc")}</p>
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
  {/if}

  {#if visible("online.server", "online.serverDesc")}
    <h3>{t("online.server")}</h3>
    <div class="card">
      <div class="form">
        <p class="desc">{t("online.serverDesc")}</p>
        <Field label={t("online.serverAddress")} bind:value={serverUrl} placeholder={online.status?.server ?? "https://…"} error={serverError} />
        <div class="actions">
          <Button variant="secondary" onclick={saveServer}>{t("online.saveServer")}</Button>
        </div>
        {#if serverSaved}<p class="desc">{t("online.serverSaved")}</p>{/if}
      </div>
    </div>
  {/if}
{/if}

<style>
  .form {
    display: grid;
    gap: 12px;
    padding: 16px;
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
  .error {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text);
  }
</style>
