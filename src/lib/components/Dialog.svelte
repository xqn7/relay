<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { fade, scale } from "svelte/transition";
  import { t } from "../i18n/index.svelte";
  import IconButton from "./IconButton.svelte";

  let {
    title,
    sub,
    width = 480,
    onclose,
    children,
    footer,
  }: { title: string; sub?: string; width?: number; onclose: () => void; children: Snippet; footer?: Snippet } = $props();

  let dialogEl: HTMLDivElement;

  onMount(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    queueMicrotask(() => dialogEl?.querySelector<HTMLElement>("input:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])")?.focus() ?? dialogEl?.focus());
    return () => previous?.isConnected && previous.focus();
  });

  function onKey(e: KeyboardEvent) {
    // Marked as used, so the window under the dialog (Settings) stays open.
    if (e.key === "Escape") {
      e.preventDefault();
      onclose();
      return;
    }
    if (e.key !== "Tab" || !dialogEl) return;
    const focusable = [...dialogEl.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")]
      .filter((element) => element.getAttribute("aria-hidden") !== "true");
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) {
      e.preventDefault();
      dialogEl.focus();
    } else if (e.shiftKey && (document.activeElement === first || !dialogEl.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !dialogEl.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="scrim" role="presentation" onpointerdown={onclose} transition:fade={{ duration: 150 }}></div>
<div bind:this={dialogEl} class="dialog glass" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" style:width="{width}px" transition:scale={{ start: 0.97, duration: 170 }}>
  <header>
    <div class="titles">
      <h2>{title}</h2>
      {#if sub}<p>{sub}</p>{/if}
    </div>
    <IconButton icon="close" label={t("win.close")} onclick={onclose} />
  </header>
  <div class="body">{@render children()}</div>
  {#if footer}<footer>{@render footer()}</footer>{/if}
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 70;
    background: rgba(var(--scrim), 0.4);
    backdrop-filter: blur(8px);
  }
  .dialog {
    position: fixed;
    left: 50%;
    top: 50%;
    z-index: 71;
    max-width: calc(100vw - 48px);
    max-height: calc(100vh - 96px);
    display: flex;
    flex-direction: column;
    translate: -50% -50%;
    border-radius: var(--r-lg);
    background: rgba(var(--panel), 0.82);
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.4);
  }
  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s3);
    padding: 18px 12px 4px 22px;
  }
  h2 {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 700;
  }
  p {
    margin: 4px 0 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
    line-height: 1.45;
  }
  .body {
    min-height: 0;
    overflow-y: auto;
    padding: 12px 22px 18px;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--s2);
    padding: 12px 22px 18px;
    border-top: 1px solid var(--hairline);
  }
</style>
