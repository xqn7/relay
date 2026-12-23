<!-- Snow, petals, leaves or fireflies drifting behind the app. Only transforms and opacity are
     animated, and like the backdrop it holds still while the music is paused. -->
<script lang="ts">
  import { pieces, type SeasonEffect } from "./season";

  let { effect, count, still }: { effect: SeasonEffect; count: number; still: boolean } = $props();
  const list = $derived(pieces(count));
</script>

<div class="season {effect}" class:still>
  {#each list as p, i (i)}
    <span
      class="fall"
      style:left="{p.left}%"
      style:top={effect === "fireflies" ? `${p.top}%` : null}
      style:opacity={p.opacity}
      style:animation-duration="{p.duration}s"
      style:animation-delay="{p.delay}s">
      <i
        style:--sway="{p.sway}px"
        style:--size={p.size}
        style:--hue={p.hue}
        style:animation-duration="{p.duration / 3}s"
        style:animation-delay="{p.delay}s"></i>
    </span>
  {/each}
</div>

<style>
  .season {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .fall {
    position: absolute;
    top: -30px;
    animation: fall linear infinite;
  }
  i {
    display: block;
    width: calc(var(--size) * var(--base));
    height: calc(var(--size) * var(--base));
    animation: sway ease-in-out infinite alternate;
  }
  .still .fall,
  .still i {
    animation-play-state: paused;
  }
  @keyframes fall {
    to {
      transform: translate3d(0, calc(100vh + 60px), 0);
    }
  }
  @keyframes sway {
    from {
      transform: translate3d(calc(var(--sway) * -1), 0, 0) rotate(-40deg);
    }
    to {
      transform: translate3d(var(--sway), 0, 0) rotate(120deg);
    }
  }
  .snow i {
    --base: 6px;
    border-radius: 50%;
    background: #fff;
  }
  /* White flakes would vanish on the light theme's page. */
  :global(:root[data-theme="light"]) .snow i {
    background: #9fb4c9;
  }
  .petals i {
    --base: 11px;
    border-radius: 80% 10% 70% 20%;
    background: color-mix(in srgb, #f9c6d4, #ee8fae calc(var(--hue) * 100%));
  }
  .leaves i {
    --base: 14px;
    border-radius: 0 80% 10% 80%;
    background: color-mix(in srgb, #d9862f, #9c3f22 calc(var(--hue) * 100%));
  }
  .fireflies .fall {
    animation-name: glow;
    animation-timing-function: ease-in-out;
    animation-direction: alternate;
  }
  .fireflies i {
    --base: 5px;
    border-radius: 50%;
    background: #ffe27a;
    box-shadow: 0 0 10px 3px rgba(255, 214, 90, 0.55);
  }
  @keyframes glow {
    0% {
      transform: translate3d(0, 0, 0);
      opacity: 0;
    }
    30% {
      opacity: 0.9;
    }
    55% {
      opacity: 0.1;
    }
    80% {
      opacity: 0.8;
    }
    100% {
      transform: translate3d(40px, -90px, 0);
      opacity: 0;
    }
  }
</style>
