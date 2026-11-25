import { describe, expect, it } from "vitest";
import {
  applyMuteTransition,
  applyResetTransition,
  applyVolumeTransition,
  canTransitionStatus,
  clampVolumePercent,
  volumePercentToGain,
} from "../../shared/volume.ts";

describe("volume conversion and state transitions", () => {
  it("converts 0%, 100%, and 200% to exact gain scalars", () => {
    expect(volumePercentToGain(0)).toBe(0);
    expect(volumePercentToGain(100)).toBe(1);
    expect(volumePercentToGain(200)).toBe(2);
    expect(volumePercentToGain(35)).toBeCloseTo(0.35, 5);
  });

  it("rejects negative, >200, NaN, and Infinity values", () => {
    expect(() => volumePercentToGain(-1)).toThrow();
    expect(() => volumePercentToGain(201)).toThrow();
    expect(() => volumePercentToGain(Number.NaN)).toThrow();
    expect(() => volumePercentToGain(Number.POSITIVE_INFINITY)).toThrow();
  });
});
