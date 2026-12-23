<!-- Settings → Appearance: language and theme, visual quality, the background, how lyrics look
     and translate, desktop extras, the up-next card and the idle screen. -->
<script lang="ts">
  import { api, isAppError } from "../../lib/api";
  import Button from "../../lib/components/Button.svelte";
  import Field from "../../lib/components/Field.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import { menu } from "../../lib/stores/menu.svelte";
  import Segmented from "../../lib/components/Segmented.svelte";
  import Toggle from "../../lib/components/Toggle.svelte";
  import type { Key } from "../../lib/i18n/en";
  import { t } from "../../lib/i18n/index.svelte";
  import { lyrics } from "../../lib/stores/lyrics.svelte";
  import { SEASONALS } from "../../lib/backdrop/season";
  import { i18n, langName, languages } from "../../lib/i18n/index.svelte";
  import { COLOR_PALETTES, COVER_STYLES, IDLE_MINUTES, LYRICS_STYLES, THEMES, settings } from "../../lib/stores/settings.svelte";
  import { ui } from "../../lib/stores/ui.svelte";
  import { desktop } from "../../lib/stores/desktop.svelte";
  import { dialogs } from "../../lib/stores/dialogs.svelte";
  import { visual } from "../../lib/stores/visual.svelte";
  import SettingRow from "./SettingRow.svelte";

  const QUALITIES = ["high", "medium", "low"] as const;

  let { visible }: { visible: (label: Key, desc: Key) => boolean } = $props();
  const v = $derived(settings.values);

  let keySaved = $state(false);
  let key = $state("");
  let keyError = $state("");
  let keyBusy = $state(false);

  $effect(() => {
    api.deeplKeySaved().then((saved) => (keySaved = saved)).catch(() => {});
  });

  async function saveKey(value: string | null) {
    keyBusy = true;
    keyError = "";
    try {
      await api.deeplKeySet(value);
      keySaved = value != null;
      key = "";
      ui.toast(value ? t("lyrics.deeplSaved") : t("lyrics.deeplRemoved"), "check");
    } catch (e) {
      const code = isAppError(e) ? e.code : "";
      keyError = code === "deepl_key_invalid" ? t("lyrics.deeplInvalid") : code === "offline" || code === "network" ? t("error.offline") : t("error.generic");
    } finally {
      keyBusy = false;
    }
  }

  function languageMenu(e: MouseEvent) {
    // Below the button, whichever way it was pressed.
    e.stopPropagation();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu.show(
      new MouseEvent("click", { clientX: box.left, clientY: box.bottom + 4 }),
      languages.map((l, i) => ({ label: langName(l), icon: l === i18n.lang ? "check" : "globe", divider: i === 2, action: () => (i18n.lang = l) })),
    );
  }

  function seasonMenu(e: MouseEvent) {
    e.stopPropagation();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu.show(
      new MouseEvent("click", { clientX: box.left, clientY: box.bottom + 4 }),
      SEASONALS.map((s) => ({ label: t(`settings.seasonal.${s}`), icon: s === v.seasonal ? "check" : "empty", action: () => settings.set("seasonal", s) })),
    );
  }

  function setTranslateTo(lang: "en" | "de") {
    settings.set("translateTo", lang);
    if (v.translateLyrics) lyrics.translate();
  }
</script>

{#if visible("settings.language", "settings.languageDesc") || visible("settings.theme", "settings.themeDesc")}
  <h3>{t("settings.section.look")}</h3>
  <div class="card">
    {#if visible("settings.language", "settings.languageDesc")}
      <SettingRow label={t("settings.language")} desc={t("settings.languageDesc")}>
        <Button variant="secondary" icon="globe" onclick={languageMenu}>{langName(i18n.lang)}<Icon name="chevronDown" size={14} /></Button>
      </SettingRow>
    {/if}
    {#if visible("settings.theme", "settings.themeDesc")}
      <SettingRow label={t("settings.theme")} desc={t("settings.themeDesc")} />
      <div class="themes" role="radiogroup" aria-label={t("settings.theme")}>
        {#each THEMES as theme (theme)}
          <button class="theme" role="radio" aria-checked={v.theme === theme} class:on={v.theme === theme} onclick={() => settings.set("theme", theme)}>
            <span class="preview {theme}" aria-hidden="true">
              <span class="side"></span>
              <span class="lines"><i></i><i></i><i></i></span>
              <span class="bar"></span>
            </span>
            {t(`settings.theme.${theme}`)}
          </button>
        {/each}
      </div>
      <SettingRow label={t("settings.palette")} desc={t("settings.paletteDesc")} />
      <div class="themes palettes" role="radiogroup" aria-label={t("settings.palette")}>
        {#each COLOR_PALETTES as palette (palette)}
          <button class="theme palette" role="radio" aria-checked={v.colorPalette === palette} class:on={v.colorPalette === palette} onclick={() => settings.set("colorPalette", palette)}>
            <span class="swatch {palette}" aria-hidden="true"></span>{t(`settings.palette.${palette}`)}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

{#if visible("quality.title", "quality.desc")}
  <h3>{t("quality.title")}</h3>
  <div class="card">
    <SettingRow label={t("quality.title")} desc={t(`quality.${visual.chosen}Desc`)}>
      <Segmented
        label={t("quality.title")}
        value={visual.chosen}
        options={QUALITIES.map((q) => ({ value: q, label: t(`quality.${q}`) }))}
        onchange={(x) => settings.set("visualQuality", x)} />
    </SettingRow>
    {#if visual.hardware}
      {@const hw = visual.hardware}
      <p class="note">
        <span class="badge">{t("quality.recommended", { level: t(`quality.${hw.recommended.quality}`) })}</span>
        {t(`quality.reason.${hw.recommended.reason}`, { ram: hw.hardware.ramGb, cores: hw.hardware.cores, w: hw.hardware.width, h: hw.hardware.height })}
        <button class="link" onclick={() => dialogs.open({ kind: "hardware", info: hw })}>{t("quality.details")}</button>
      </p>
    {/if}
    {#if visual.game}<p class="note">{t("quality.gameActive")}</p>{/if}
  </div>
{/if}

{#if visible("bg.mode", "bg.modeDesc") || visible("bg.mix", "bg.mixDesc") || visible("settings.seasonal", "settings.seasonalDesc")}
  <h3>{t("settings.section.background")}</h3>
  <div class="card">
    <SettingRow label={t("bg.mode")} desc={t("bg.modeDesc")}>
      <Segmented
        label={t("bg.mode")}
        value={v.background}
        options={[
          { value: "cover", label: t("bg.cover") },
          { value: "image", label: t("bg.image") },
          { value: "off", label: t("bg.off") },
        ]}
        onchange={(x) => settings.set("background", x)} />
    </SettingRow>
    {#if v.background === "image"}
      {#await import("./BackgroundEditor.svelte") then m}<m.default />{/await}
    {/if}
    <SettingRow label={t("settings.seasonal")} desc={visual.quality === "low" ? t("settings.seasonalLow") : t("settings.seasonalDesc")}>
      <Button variant="secondary" onclick={seasonMenu}>{t(`settings.seasonal.${v.seasonal}`)}<Icon name="chevronDown" size={14} /></Button>
    </SettingRow>
  </div>
{/if}

{#if visible("settings.lyricsStyle", "settings.lyricsStyleDesc") || visible("settings.translateTo", "settings.translateToDesc") || visible("settings.deepl", "settings.deeplDesc")}
  <h3>{t("settings.section.lyrics")}</h3>
  <div class="card">
    {#if visible("settings.lyricsStyle", "settings.lyricsStyleDesc")}
      <SettingRow label={t("settings.lyricsStyle")} desc={t("settings.lyricsStyleDesc")}>
        <Segmented
          label={t("settings.lyricsStyle")}
          value={v.lyricsStyle}
          options={LYRICS_STYLES.map((s) => ({ value: s, label: t(`lyrics.style.${s}`) }))}
          onchange={(x) => settings.set("lyricsStyle", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.translateTo", "settings.translateToDesc")}
      <SettingRow label={t("settings.translateTo")} desc={t("settings.translateToDesc")}>
        <Segmented
          label={t("settings.translateTo")}
          value={v.translateTo}
          options={[
            { value: "en", label: "English" },
            { value: "de", label: "Deutsch" },
          ]}
          onchange={setTranslateTo} />
      </SettingRow>
    {/if}
    {#if visible("settings.deepl", "settings.deeplDesc")}
      <SettingRow label={t("settings.deepl")} desc={keySaved ? t("settings.deeplSavedDesc") : t("settings.deeplDesc")}>
        {#if keySaved}<Button variant="secondary" busy={keyBusy} onclick={() => saveKey(null)}>{t("storage.remove")}</Button>{/if}
      </SettingRow>
      {#if !keySaved}
        <form
          class="key-row"
          onsubmit={(e) => {
            e.preventDefault();
            if (key.trim()) saveKey(key.trim());
          }}>
          <div class="key-field"><Field label={t("settings.deeplKey")} type="password" bind:value={key} placeholder="xxxxxxxx-xxxx-…:fx" error={keyError} /></div>
          <Button type="submit" variant="secondary" busy={keyBusy} disabled={!key.trim()}>{t("settings.save")}</Button>
        </form>
      {/if}
    {/if}
  </div>
{/if}

{#if visible("desktopLyrics.title", "desktopLyrics.desc")}
  <h3>{t("settings.section.desktop")}</h3>
  <div class="card">
    {#if visible("desktopLyrics.title", "desktopLyrics.desc")}
      <SettingRow label={t("desktopLyrics.title")} desc={t("desktopLyrics.desc")}>
        <Toggle label={t("desktopLyrics.title")} checked={v.desktopLyrics} onchange={(x) => settings.set("desktopLyrics", x)} />
      </SettingRow>
      {#if v.desktopLyrics}
        <SettingRow label={t("desktopLyrics.position")} desc={t("desktopLyrics.positionDesc")}>
          <Segmented
            label={t("desktopLyrics.position")}
            value={v.lyricsPosition}
            options={[
              { value: "bottom", label: t("desktopLyrics.bottom") },
              { value: "top", label: t("desktopLyrics.top") },
            ]}
            onchange={(x) => settings.set("lyricsPosition", x)} />
        </SettingRow>
        <SettingRow label={t("desktopLyrics.move")} desc={t("desktopLyrics.moveDesc")}>
          <Button variant="secondary" icon={desktop.lyricsUnlocked ? "lock" : "unlock"} onclick={() => desktop.setLyricsUnlocked(!desktop.lyricsUnlocked)}>
            {desktop.lyricsUnlocked ? t("desktopLyrics.lock") : t("desktopLyrics.unlock")}
          </Button>
        </SettingRow>
      {/if}
    {/if}
  </div>
{/if}

{#if visible("settings.emptyHome", "settings.emptyHomeDesc") || visible("settings.coverStyle", "settings.coverStyleDesc") || visible("settings.upNext", "settings.upNextDesc") || visible("settings.idle", "settings.idleDesc") || visible("settings.waveform", "settings.waveformDesc") || visible("settings.visualizer", "settings.visualizerDesc")}
  <h3>{t("settings.section.screen")}</h3>
  <div class="card">
    {#if visible("settings.emptyHome", "settings.emptyHomeDesc")}
      <SettingRow label={t("settings.emptyHome")} desc={t("settings.emptyHomeDesc")}>
        <Toggle label={t("settings.emptyHome")} checked={v.emptyHome} onchange={(x) => settings.set("emptyHome", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.coverStyle", "settings.coverStyleDesc")}
      <SettingRow label={t("settings.coverStyle")} desc={t("settings.coverStyleDesc")}>
        <Segmented
          label={t("settings.coverStyle")}
          value={v.coverStyle}
          options={COVER_STYLES.map((s) => ({ value: s, label: t(`settings.coverStyle.${s}`) }))}
          onchange={(x) => settings.set("coverStyle", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.waveform", "settings.waveformDesc")}
      <SettingRow label={t("settings.waveform")} desc={t("settings.waveformDesc")}>
        <Toggle label={t("settings.waveform")} checked={v.waveform} onchange={(x) => settings.set("waveform", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.visualizer", "settings.visualizerDesc")}
      <SettingRow label={t("settings.visualizer")} desc={t("settings.visualizerDesc")}>
        {#if v.visualizer}
          <Segmented
            label={t("settings.visualizerStyle")}
            value={v.visualizerStyle}
            options={[
              { value: "bars", label: t("viz.bars") },
              { value: "wave", label: t("viz.wave") },
              { value: "dots", label: t("viz.dots") },
              { value: "mirror", label: t("viz.mirror") },
            ]}
            onchange={(x) => settings.set("visualizerStyle", x)} />
        {/if}
        <Toggle label={t("settings.visualizer")} checked={v.visualizer} onchange={(x) => settings.set("visualizer", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.upNext", "settings.upNextDesc")}
      <SettingRow label={t("settings.upNext")} desc={t("settings.upNextDesc")}>
        <Toggle label={t("settings.upNext")} checked={v.upNext} onchange={(x) => settings.set("upNext", x)} />
      </SettingRow>
    {/if}
    {#if visible("settings.idle", "settings.idleDesc")}
      <SettingRow label={t("settings.idle")} desc={t("settings.idleDesc")}>
        <Segmented
          label={t("settings.idle")}
          value={v.idleMinutes}
          options={IDLE_MINUTES.map((n) => ({ value: n, label: t("settings.minutes", { n }) }))}
          onchange={(x) => settings.set("idleMinutes", x)} />
      </SettingRow>
    {/if}
  </div>
{/if}

<style>
  h3 {
    margin: 22px 2px 10px;
    font-size: var(--fs-md);
    font-weight: 700;
  }
  h3:first-child {
    margin-top: 0;
  }
  .card {
    border-radius: var(--r-lg);
    background: rgba(var(--ink), 0.05);
  }
  .themes {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 12px;
    padding: 0 16px 16px;
  }
  .theme {
    display: grid;
    gap: 8px;
    padding: 0;
    border: 0;
    background: none;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-2);
    text-align: left;
  }
  .theme.on,
  .theme:hover {
    color: var(--text);
  }
  /* A tiny Relay window in the theme's own colors (fixed, not tokens: the previews show both
     themes whichever one is active). */
  .preview {
    position: relative;
    display: block;
    height: 76px;
    overflow: hidden;
    border-radius: var(--r-md);
    outline: 2px solid transparent;
    outline-offset: 2px;
    background: #0a0a0b;
    transition: outline-color var(--t-fast) var(--ease);
    --p-ink: 255, 255, 255;
  }
  .preview.black {
    background: #000;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
  }
  .preview.light {
    background: #f4f4f5;
    --p-ink: 14, 14, 16;
  }
  /* System: the left half dark, the right half light. */
  .preview.system {
    background: linear-gradient(105deg, #0a0a0b 50%, #f4f4f5 50%);
  }
  .theme.on .preview {
    outline-color: var(--solid);
  }
  .theme:hover:not(.on) .preview {
    outline-color: var(--hairline);
  }
  .palettes {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .palette {
    display: flex;
    min-height: 36px;
    flex-direction: row;
    align-items: center;
    gap: 9px;
  }
  .swatch {
    width: 18px;
    height: 18px;
    flex: none;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: inset 0 0 0 1px rgba(var(--ink), 0.18);
  }
  .swatch.neutral { background: #ededef; }
  :global(:root[data-theme="light"]) .swatch.neutral { background: #18181b; }
  .swatch.ocean { background: #36aedd; }
  .swatch.sunset { background: #f27e5b; }
  .swatch.mono { background: #aaaab0; }
  .side {
    position: absolute;
    left: 6px;
    top: 6px;
    bottom: 6px;
    width: 10px;
    border-radius: 4px;
    background: rgba(var(--p-ink), 0.12);
  }
  .lines {
    position: absolute;
    left: 24px;
    top: 10px;
    display: grid;
    gap: 5px;
  }
  .lines i {
    display: block;
    width: 52px;
    height: 5px;
    border-radius: 3px;
    background: rgba(var(--p-ink), 0.5);
  }
  .lines i + i {
    width: 38px;
    background: rgba(var(--p-ink), 0.2);
  }
  .bar {
    position: absolute;
    left: 24px;
    right: 8px;
    bottom: 7px;
    height: 12px;
    border-radius: 4px;
    background: rgba(var(--p-ink), 0.1);
  }
  .system .side,
  .system .lines i {
    background: rgba(255, 255, 255, 0.4);
  }
  .system .bar {
    background: linear-gradient(105deg, rgba(255, 255, 255, 0.14) 38%, rgba(14, 14, 16, 0.12) 38%);
  }
  .key-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 0 16px 14px;
  }
  .key-field {
    flex: 1;
  }
  .key-row :global(.btn) {
    margin-top: 22px;
  }
  .badge {
    display: inline-block;
    margin-right: 6px;
    padding: 1px 7px;
    border-radius: var(--r-full);
    background: rgba(var(--ink), 0.12);
    color: var(--text);
    font-weight: 600;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--text-2);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .link:hover {
    color: var(--text);
  }
</style>
