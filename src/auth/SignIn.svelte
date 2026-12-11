<script lang="ts">
  import { APP_NAME } from "../lib/brand";
  import { fade } from "svelte/transition";
  import { onMount } from "svelte";
  import { api, isAppError, type Account } from "../lib/api";
  import { recoveryFileText } from "../lib/recoveryFile";
  import logo from "../lib/assets/logo.svg";
  import Button from "../lib/components/Button.svelte";
  import Field from "../lib/components/Field.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import Segmented from "../lib/components/Segmented.svelte";
  import Toggle from "../lib/components/Toggle.svelte";
  import type { Key } from "../lib/i18n/en";
  import { hasKey, i18n, langName, languages, t, type Lang } from "../lib/i18n/index.svelte";
  import WindowControls from "../shell/WindowControls.svelte";

  /** `created`: a new account, which gets the welcome setup. */
  let { onSignedIn }: { onSignedIn: (account: Account, created?: boolean) => void } = $props();

  type Mode = "signIn" | "create" | "recovery" | "reset" | "restore";
  let mode = $state<Mode>("signIn");
  let name = $state("");
  let password = $state("");
  let confirm = $state("");
  let recoveryInput = $state("");
  let keep = $state(true);
  let busy = $state(false);
  let errors = $state<Partial<Record<"name" | "password" | "confirm" | "recovery" | "form" | "username", string>>>({});
  let created = $state<{ account: Account; recoveryKey: string } | null>(null);
  let copied = $state(false);
  let langOpen = $state(false);

  // ---- Relay Online ----
  /** Whether a Relay Online server is there: then an account wants a username too. */
  let onlineReady = $state(false);
  /** The username friends add. */
  let username = $state("");
  /** "" when nothing was checked yet, "checking", "free" or "taken". */
  let nameState = $state("");
  let nameError = $state("");

  onMount(() => {
    api
      .onlineAvailable()
      .then((ok) => (onlineReady = ok))
      .catch(() => (onlineReady = false));
  });

  /** Checks the username as it's typed, but not on every key: the server is asked later. */
  let nameTimer = 0;
  let nameRequest = 0;
  const validName = (name: string) => /^[a-z0-9][a-z0-9_.]{2,19}$/.test(name);
  /** Until the user edits the friends' name, it simply follows the sign-in name. */
  let usernameEdited = $state(false);

  /** Keeps the friends' name in step with the sign-in name, cleaned to what the server takes. */
  function followName() {
    if (usernameEdited) return;
    const cleaned = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.]/g, "")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, 20);
    username = cleaned.length >= 3 ? cleaned : "";
    nameState = "";
    nameError = "";
    if (validName(username)) checkName();
  }

  function checkName() {
    clearTimeout(nameTimer);
    const request = ++nameRequest;
    const name = username.trim();
    if (!name) {
      nameState = "";
      nameError = "";
      return;
    }
    if (!validName(name)) {
      nameState = "invalid";
      nameError = t("online.usernameInvalid");
      return;
    }
    nameState = "checking";
    nameTimer = window.setTimeout(async () => {
      try {
        const free = await api.onlineUsernameFree(name);
        if (request !== nameRequest || username.trim() !== name) return;
        nameState = free ? "free" : "taken";
        nameError = free ? "" : t("online.usernameTaken");
      } catch {
        // The server can't be reached: the name is checked again when it's used.
        if (request !== nameRequest || username.trim() !== name) return;
        nameState = "";
        nameError = "";
      }
    }, 350);
  }

  function switchMode(m: Mode) {
    mode = m;
    errors = {};
    password = confirm = "";
    username = "";
    usernameEdited = false;
    nameState = "";
    nameError = "";
  }

  /** Maps a backend error code to the field it belongs to. */
  function showError(e: unknown) {
    const code = isAppError(e) ? e.code : "";
    const key = `error.${code}`;
    const text = hasKey(key) ? t(key as Key, { domain: isAppError(e) ? e.detail : "" }) : t("error.generic");
    if (["invalid_name", "name_taken", "no_account"].includes(code)) errors = { name: text };
    else if (code === "wrong_recovery_key") errors = { recovery: text };
    else if (code === "wrong_password" || code === "password_too_short") errors = { password: text };
    else if (code === "bad_username" || code === "username_taken")
      errors = { username: code === "bad_username" ? t("online.usernameInvalid") : t("online.usernameTaken") };
    // The online account has its own words for what went wrong.
    else if (["offline", "network", "timeout", "service_error"].includes(code)) errors = { form: t("online.serverUnreachable") };
    else if (code === "wrong_login") errors = { form: t("online.wrongLogin") };
    else if (code === "too_many_tries") errors = { form: t("online.tooManyTries") };
    else if (code === "no_user") errors = { form: t("online.noUser") };
    else errors = { form: text };
  }

  function validate(): boolean {
    const next: typeof errors = {};
    if (mode === "restore") {
      if (!username.trim()) next.username = t("online.usernameInvalid");
      if (!password) next.password = t("error.wrong_password");
      errors = next;
      return Object.keys(next).length === 0;
    }
    if (mode !== "signIn" && !name.trim()) next.name = t("error.invalid_name");
    if (mode === "signIn" && !name.trim()) next.name = t("error.no_account");
    if (mode !== "signIn" && password.length < 8) next.password = t("error.password_too_short");
    if (mode === "signIn" && !password) next.password = t("error.wrong_password");
    if (mode === "create" && password !== confirm) next.confirm = t("error.mismatch");
    if (mode === "reset" && !recoveryInput.trim()) next.recovery = t("error.wrong_recovery_key");
    // With a server, the account wants a username friends can add.
    if (mode === "create" && onlineReady) {
      if (!username.trim() || nameState === "invalid") next.username = t("online.usernameInvalid");
      else if (nameState === "taken") next.username = t("online.usernameTaken");
    }
    errors = next;
    return Object.keys(next).length === 0;
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !validate()) return;
    busy = true;
    try {
      if (mode === "signIn") onSignedIn(await api.signIn(name, password, keep));
      else if (mode === "restore") {
        const account = await api.onlineRestore(username.trim(), password);
        password = "";
        onSignedIn(account);
      } else if (mode === "create") {
        const made = await api.signUp(name, password, keep, onlineReady ? username.trim() : null);
        created = { account: made.account, recoveryKey: made.recoveryKey };
        mode = "recovery";
        // The local account is there; only the online name was refused. Say so, once.
        if (made.onlineError) {
          const reason =
            made.onlineError === "username_taken"
              ? t("online.usernameTaken")
              : made.onlineError === "bad_username"
                ? t("online.usernameInvalid")
                : t("online.serverUnreachable");
          errors = { form: t("online.localOnly", { reason }) };
        }
      } else if (mode === "reset") onSignedIn(await api.resetPassword(name, recoveryInput, password));
    } catch (err) {
      showError(err);
    } finally {
      busy = false;
    }
  }

  async function copyKey() {
    if (!created) return;
    await navigator.clipboard.writeText(created.recoveryKey);
    copied = true;
  }

  let downloaded = $state(false);
  async function downloadKey() {
    if (!created) return;
    const text = recoveryFileText(created.account.email, created.recoveryKey);
    try {
      if (await api.recoveryKeySave(text)) downloaded = true;
    } catch (e) {
      console.error("saving the recovery key failed", e);
      errors = { form: t("auth.recoverySaveFailed") };
    }
  }

  let restored = $state(false);

  /** Set when the library file was damaged at start: the newest backup's name ("" if none). */
  let damaged = $state<string | null>(null);
  api
    .libraryDamaged()
    .then((d) => (damaged = d))
    .catch(() => {});

  async function restoreNewest() {
    errors = {};
    try {
      await api.libraryRestoreNewest();
      damaged = null;
      const account = await api.authState();
      if (account) onSignedIn(account);
      else restored = true;
    } catch (e) {
      errors = { form: isAppError(e) && e.code === "bad_file" ? t("backup.badFile") : t("error.generic") };
    }
  }

  /** A reinstalled PC has no accounts yet; a backup brings them back with their libraries. */
  async function restoreBackup() {
    errors = {};
    try {
      const n = await api.backupRestore();
      if (!n) return;
      const account = await api.authState();
      if (account) onSignedIn(account);
      else restored = true;
    } catch (e) {
      errors = { form: isAppError(e) && e.code === "bad_file" ? t("backup.badFile") : t("error.generic") };
    }
  }

  function pickLang(l: Lang) {
    i18n.lang = l;
    langOpen = false;
  }

  const headline = $derived(mode === "create" || mode === "recovery" ? t("auth.headlineCreate") : t("auth.headlineSignIn"));
  const sub = $derived(mode === "create" || mode === "recovery" ? t("auth.subCreate") : t("auth.subSignIn"));
</script>

<div class="screen">
  <svg class="shapes" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <path d="M-120 640a520 520 0 0 1 1040 0z" />
    <rect x="-200" y="700" width="1180" height="120" rx="60" />
    <rect x="980" y="160" width="760" height="120" rx="60" />
    <path d="M1060 120a330 330 0 0 1 660 0z" />
    <rect x="1120" y="860" width="560" height="110" rx="55" />
  </svg>
  <div class="titlebar" data-tauri-drag-region><WindowControls /></div>

  <div class="card" in:fade={{ duration: 220 }}>
    <section class="brand">
      <svg class="giant" viewBox="0 0 100 100" aria-hidden="true"><path d="M24 58a26 26 0 0 1 52 0z" /><rect x="14" y="64" width="72" height="7" rx="3.5" /></svg>
      <div class="logo"><img src={logo} alt="" width="26" height="26" /><span>{APP_NAME}</span></div>
      <div class="lang">
        <button class="lang-btn" aria-haspopup="listbox" aria-expanded={langOpen} onclick={() => (langOpen = !langOpen)}>
          <Icon name="globe" size={14} />{langName(i18n.lang)}<Icon name="chevronDown" size={14} />
        </button>
        {#if langOpen}
          <div class="lang-menu glass" role="listbox" transition:fade={{ duration: 100 }}>
            {#each languages as l, i (l)}
              <button role="option" class:split={i === 2} aria-selected={l === i18n.lang} onclick={() => pickLang(l)}>
                {langName(l)}{#if l === i18n.lang}<Icon name="check" size={14} />{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <div class="copy">
        <h1>{headline}</h1>
        <p>{sub}</p>
      </div>
    </section>

    <section class="form">
      {#if mode === "recovery" && created}
        <div class="recovery">
          <h2>{t("auth.recoveryTitle")}</h2>
          <p>{t("auth.recoveryBody")}</p>
          <div class="key">
            <code>{created.recoveryKey}</code>
            <span class="key-actions">
              <Button variant="secondary" icon={copied ? "check" : "copy"} onclick={copyKey}>{copied ? t("auth.copied") : t("auth.copy")}</Button>
              <Button variant="secondary" icon={downloaded ? "check" : "download"} onclick={downloadKey}>{downloaded ? t("auth.downloaded") : t("auth.download")}</Button>
            </span>
          </div>
          {#if errors.form}<p class="form-error"><Icon name="alert" size={14} />{errors.form}</p>{/if}
          <Button variant="primary" full onclick={() => created && onSignedIn(created.account, true)}>{t("auth.savedIt")}</Button>
        </div>
      {:else}
        {#if mode === "reset"}
          <div class="reset-head">
            <h2>{t("auth.resetTitle")}</h2>
            <p>{t("auth.resetSub")}</p>
          </div>
        {:else if mode === "restore"}
          <div class="reset-head">
            <h2>{t("auth.restoreOnline")}</h2>
            <p>{t("auth.restoreOnlineSub")}</p>
          </div>
        {:else}
          <Segmented
            size="lg"
            label={t("auth.signIn")}
            value={mode}
            options={[
              { value: "signIn", label: t("auth.signIn") },
              { value: "create", label: t("auth.createAccount") },
            ]}
            onchange={(m) => switchMode(m)} />
        {/if}
        {#if mode === "restore"}
          <form onsubmit={submit} novalidate>
            <Field label={t("online.username")} bind:value={username} placeholder={t("online.usernamePlaceholder")} error={errors.username} autocomplete="off" autofocus />
            <Field label={t("auth.password")} type="password" bind:value={password} error={errors.password} autocomplete="current-password" />
            {#if errors.form}<p class="form-error"><Icon name="alert" size={14} />{errors.form}</p>{/if}
            <Button variant="primary" type="submit" full {busy}>{t("online.signIn")}</Button>
            <button type="button" class="link center" onclick={() => switchMode("signIn")}>{t("auth.backToSignIn")}</button>
          </form>
        {:else}
          <form onsubmit={submit} novalidate>
            <Field
              label={t("auth.name")}
              bind:value={name}
              placeholder={t("auth.namePlaceholder")}
              error={errors.name}
              autocomplete="username"
              oninput={followName}
              autofocus />
            {#if mode === "create" && onlineReady}
              <Field
                label={t("online.username")}
                bind:value={username}
                placeholder={t("online.usernamePlaceholder")}
                error={errors.username ?? nameError}
                autocomplete="off"
                oninput={() => {
                  usernameEdited = true;
                  checkName();
                }} />
            {/if}
            {#if mode === "reset"}
              <Field label={t("auth.recoveryKey")} bind:value={recoveryInput} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" error={errors.recovery} autocomplete="off" />
            {/if}
            <Field
              label={mode === "reset" ? t("auth.newPassword") : t("auth.password")}
              type="password"
              bind:value={password}
              placeholder={mode === "signIn" ? t("auth.passwordPlaceholder") : t("auth.passwordNewPlaceholder")}
              error={errors.password}
              autocomplete={mode === "signIn" ? "current-password" : "new-password"} />
            {#if mode === "create"}
              <Field label={t("auth.confirmPassword")} type="password" bind:value={confirm} placeholder={t("auth.confirmPlaceholder")} error={errors.confirm} autocomplete="new-password" />
            {/if}
            {#if mode !== "reset"}
              <div class="options">
                <label class="keep"><Toggle label={t("auth.keepSignedIn")} checked={keep} onchange={(v) => (keep = v)} />{t("auth.keepSignedIn")}</label>
                {#if mode === "signIn"}<button type="button" class="link" onclick={() => switchMode("reset")}>{t("auth.forgot")}</button>{/if}
              </div>
            {/if}
            {#if errors.form}<p class="form-error"><Icon name="alert" size={14} />{errors.form}</p>{/if}
            <Button variant="primary" type="submit" full {busy}>
              {mode === "signIn" ? t("auth.signIn") : mode === "create" ? t("auth.continue") : t("auth.setPassword")}
            </Button>
            {#if mode === "reset"}
              <button type="button" class="link center" onclick={() => switchMode("signIn")}>{t("auth.backToSignIn")}</button>
            {/if}
          </form>
        {/if}
        {#if damaged !== null && !restored}
          <div class="damaged">
            <p>{t("library.damaged")}</p>
            {#if damaged}
              <Button variant="primary" full icon="refresh" onclick={restoreNewest}>{t("library.damagedRestore", { file: damaged })}</Button>
            {:else}
              <p>{t("library.damagedNoBackup")}</p>
            {/if}
          </div>
        {/if}
        {#if mode === "signIn"}
          {#if restored}
            <p class="restored"><Icon name="check" size={14} />{t("auth.restored")}</p>
          {:else}
            <div class="restores">
              <button type="button" class="link" onclick={restoreBackup}>{t("auth.restoreBackup")}</button>
              {#if onlineReady}
                <button type="button" class="link" onclick={() => switchMode("restore")}>{t("auth.restoreOnline")}</button>
              {/if}
            </div>
          {/if}
        {/if}
        <p class="note">{onlineReady ? t("auth.onlineNote") : t("auth.localNote")}</p>
      {/if}
    </section>
  </div>
</div>

<style>
  .screen {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: #111113;
    overflow: hidden;
  }
  .shapes {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: rgba(var(--ink), 0.025);
  }
  .titlebar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 48px;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    padding: 0 12px;
  }
  .card {
    position: relative;
    display: grid;
    grid-template-columns: 310px 400px;
    gap: 36px;
    padding: 10px 36px 10px 10px;
    border-radius: 20px;
    background: rgba(var(--panel), 0.9);
    border: 1px solid var(--hairline);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.45);
  }
  .brand {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 420px;
    padding: 24px;
    overflow: hidden;
    border-radius: 14px;
    background: #202023;
  }
  .giant {
    position: absolute;
    right: -80px;
    bottom: -40px;
    width: 360px;
    height: 360px;
    fill: rgba(var(--ink), 0.04);
  }
  .logo {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: var(--fs-lg);
    font-weight: 700;
  }
  .lang {
    position: relative;
    margin-top: auto;
    margin-bottom: 22px;
  }
  .lang-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-md);
    background: rgba(var(--ink), 0.08);
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .lang-btn:hover {
    background: rgba(var(--ink), 0.12);
  }
  /* Opens upward: the picker sits low in the card, and seven languages don't fit below it. */
  .lang-menu {
    position: absolute;
    left: 0;
    bottom: 38px;
    z-index: 5;
    min-width: 150px;
    padding: 4px;
    border-radius: var(--r-md);
    background: rgba(var(--panel), 0.92);
  }
  .lang-menu button {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    font-size: var(--fs-sm);
  }
  /* English and German first, the rest below a thin line. */
  .lang-menu button.split {
    margin-top: 5px;
    box-shadow: 0 -3px 0 -2px var(--hairline);
  }
  .lang-menu button:hover {
    background: var(--hover);
  }
  .copy {
    position: relative;
  }
  h1 {
    /* Narrow on purpose so the headline breaks into two balanced lines. */
    max-width: 210px;
    margin: 0 0 10px;
    font-size: 30px;
    line-height: 1.1;
    font-weight: 800;
    letter-spacing: -0.02em;
  }
  .copy p {
    margin: 0;
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--text-2);
  }
  .form {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 22px;
    padding: 28px 0;
  }
  form {
    display: grid;
    gap: 16px;
  }
  .options {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .keep {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: var(--fs-sm);
    color: var(--text-2);
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: rgba(var(--ink), 0.25);
  }
  .link:hover {
    color: var(--text);
  }
  .center {
    justify-self: center;
  }
  .form-error {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-xs);
  }
  .damaged {
    display: grid;
    gap: 10px;
    margin-top: 14px;
    padding: 14px;
    border-radius: var(--r-md);
    background: rgba(var(--ink), 0.07);
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--text-2);
  }
  .damaged p {
    margin: 0;
  }
  .restored {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
    text-align: center;
  }
  .restores {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px 18px;
  }
  .note {
    margin: 0;
    font-size: var(--fs-xs);
    color: var(--text-3);
    text-align: center;
  }
  h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 700;
  }
  .reset-head p,
  .recovery p {
    margin: 6px 0 0;
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--text-2);
  }
  .recovery {
    display: grid;
    gap: 18px;
  }
  .key-actions {
    display: flex;
    gap: 6px;
  }
  .key {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 12px 12px 16px;
    border-radius: var(--r-md);
    background: var(--field);
  }
  code {
    font-family: "Cascadia Mono", Consolas, monospace;
    font-size: 15px;
    letter-spacing: 0.04em;
    user-select: all;
  }
</style>
