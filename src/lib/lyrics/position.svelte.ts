// The position the lyrics show: the playback position plus a small lead (LEAD_MS), updated
// every frame while music plays. Only runs while the component using it is on screen; when paused it just follows
// seeks. Call during component setup.
import { untrack } from "svelte";
import { player } from "../stores/player.svelte";
import { LEAD_MS } from "./lines";

export function livePosition(): { readonly ms: number } {
  let ms = $state(0);
  $effect(() => {
    if (!player.playing) {
      ms = player.positionMs + LEAD_MS;
      return;
    }
    let raf = 0;
    const tick = () => {
      ms = player.livePositionMs() + LEAD_MS;
      raf = requestAnimationFrame(tick);
    };
    untrack(tick);
    return () => cancelAnimationFrame(raf);
  });
  return {
    get ms() {
      return ms;
    },
  };
}
