// The optional seasonal effect: which one shows, and where its pieces go.
export type SeasonEffect = "snow" | "petals" | "fireflies" | "leaves";
export type Seasonal = "off" | "auto" | SeasonEffect;
export const SEASONALS: Seasonal[] = ["off", "auto", "snow", "petals", "fireflies", "leaves"];

/** The effect to draw now. "auto" follows the northern seasons; a fixed choice always wins. */
export function seasonEffect(choice: Seasonal, month: number): SeasonEffect | null {
  if (choice === "off") return null;
  if (choice !== "auto") return choice;
  if (month === 11 || month <= 1) return "snow";
  if (month <= 4) return "petals";
  if (month <= 7) return "fireflies";
  return "leaves";
}

export interface Piece {
  left: number;
  top: number;
  size: number;
  duration: number;
  delay: number;
  sway: number;
  opacity: number;
  hue: number;
}

/** Scattered but fixed pieces: the same picture each time, no jump when a view opens. */
export function pieces(count: number): Piece[] {
  // A small seeded generator (mulberry32); a plain step pattern shows up as rows and pairs.
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, (_, i) => {
    const duration = 11 + random() * 13;
    return {
      // One per column, so no side stays empty.
      left: ((i + random()) / count) * 100,
      top: random() * 100,
      size: 0.6 + random() * 0.9,
      duration,
      // Negative, so the sky is already full on the first frame.
      delay: -random() * duration,
      sway: 14 + random() * 34,
      opacity: 0.35 + random() * 0.5,
      hue: random(),
    };
  });
}
