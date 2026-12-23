<!-- Settings → Phone remote: switch it on, connect a phone by QR code, and see or remove the
     phones that are connected. -->
<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { api } from "../../lib/api";
  import type { RemoteCode } from "../../lib/api/types";
  import Button from "../../lib/components/Button.svelte";
  import Segmented from "../../lib/components/Segmented.svelte";
  import Toggle from "../../lib/components/Toggle.svelte";
  import { showError } from "../../lib/errors";
  import { i18n, t } from "../../lib/i18n/index.svelte";
  import { remote } from "../../lib/stores/remote.svelte";
  import SettingRow from "./SettingRow.svelte";

  let busy = false;
  let code = $state<RemoteCode | null>(null);
  let chosen = $state("");
  let timer = 0;

  const status = $derived(remote.status);
  const address = $derived(status.addresses.includes(chosen) ? chosen : (status.addresses[0] ?? ""));
  /** The dark squares as one SVG path. */
  const squares = $derived(code?.qr.map((row, y) => [...row].map((c, x) => (c === "1" ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("") ?? "");

  onMount(() => void remote.refresh().catch(() => {}));
  onDestroy(() => clearTimeout(timer));

  async function setOn(on: boolean) {
    if (busy) return;
    busy = true;
    code = null;
    try {
      await remote.setOn(on);
    } catch (e) {
      showError(t("phone.failed"), e);
    } finally {
      busy = false;
    }
  }

  async function connect(to = address) {
    clearTimeout(timer);
    try {
      code = await api.remoteCode(to);
      timer = window.setTimeout(() => (code = null), code.expiresInMs);
    } catch (e) {
      showError(t("phone.failed"), e);
    }
  }

  // A code works once: when a phone used it, it's no longer shown.
  let known = remote.status.phones.length;
  $effect(() => {
    const n = status.phones.length;
    if (n > known) code = null;
    known = n;
  });
</script>

<div class="card">
  <SettingRow label={t("phone.enable")} desc={t("phone.enableDesc")}>
    <Toggle label={t("phone.enable")} checked={status.on} onchange={setOn} />
  </SettingRow>
</div>

{#if status.on}
  <h3>{t("phone.connect")}</h3>
  <div class="card">
    {#if !address}
      <p class="note top">{t("phone.noNetwork")}</p>
    {:else}
      {#if status.addresses.length > 1}
        <SettingRow label={t("phone.address")} desc={t("phone.addressDesc")}>
          <Segmented
            label={t("phone.address")}
            value={address}
            options={status.addresses.slice(0, 3).map((a) => ({ value: a, label: a.split(":")[0] }))}
            onchange={(a) => {
              chosen = a;
              if (code) connect(a);
            }} />
        </SettingRow>
      {/if}
      {#if code}
        <div class="pair">
          <svg viewBox="-3 -3 {code.qr.length + 6} {code.qr.length + 6}" role="img" aria-label={t("phone.qr")} shape-rendering="crispEdges">
            <rect x="-3" y="-3" width="100%" height="100%" fill="#fff" />
            <path d={squares} fill="#000" />
          </svg>
          <div>
            <p>{t("phone.scan")}</p>
            <p class="dim">{t("phone.orType", { address: `http://${address}` })}</p>
            <p class="code">{code.code.slice(0, 4)} {code.code.slice(4)}</p>
            <p class="dim">{t("phone.codeNote")}</p>
          </div>
        </div>
      {:else}
        <SettingRow label={t("phone.add")} desc={t("phone.addDesc")}>
          <Button variant="secondary" onclick={() => connect()}>{t("phone.showCode")}</Button>
        </SettingRow>
      {/if}
      <p class="note top">{t("phone.firewall")}</p>
    {/if}
  </div>
{/if}

{#if status.phones.length}
  <h3>{t("phone.phones")}</h3>
  <div class="card">
    {#each status.phones as p (p.id)}
      <SettingRow label={p.name} desc={t("phone.since", { date: new Date(p.added * 1000).toLocaleDateString(i18n.lang) })}>
        <Button variant="secondary" onclick={() => remote.removePhone(p.id).catch((e) => showError(t("phone.failed"), e))}>{t("phone.remove")}</Button>
      </SettingRow>
    {/each}
  </div>
{/if}

<style>
  .pair {
    display: flex;
    align-items: center;
    gap: var(--s5);
    padding: 16px;
  }
  svg {
    flex: none;
    width: 200px;
    height: 200px;
    border-radius: var(--r-md);
  }
  .pair p {
    margin: 0 0 10px;
    overflow-wrap: anywhere;
  }
  .dim {
    color: var(--text-2);
    font-size: var(--fs-sm);
  }
  .code {
    font-size: 24px;
    font-weight: 700;
    letter-spacing: 0.12em;
    user-select: text;
  }
  .top {
    padding-top: 12px !important;
  }
</style>
