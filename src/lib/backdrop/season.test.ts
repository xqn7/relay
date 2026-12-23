import { describe, expect, it } from "vitest";
import { pieces, seasonEffect } from "./season";

describe("seasonal effects", () => {
  it("follow the month, unless one is chosen", () => {
    expect([0, 1, 11].map((m) => seasonEffect("auto", m))).toEqual(["snow", "snow", "snow"]);
    expect([2, 5, 8].map((m) => seasonEffect("auto", m))).toEqual(["petals", "fireflies", "leaves"]);
    expect(seasonEffect("snow", 6)).toBe("snow");
    expect(seasonEffect("off", 0)).toBeNull();
  });
  it("spread their pieces over the window", () => {
    const list = pieces(40);
    expect(list.every((p) => p.left >= 0 && p.left < 100 && p.delay <= 0)).toBe(true);
    expect(new Set(list.map((p) => Math.floor(p.left / 25))).size).toBe(4);
  });
});
