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

  it("clamps arbitrary values into 0..200 integer range", () => {
    expect(clampVolumePercent(-20)).toBe(0);
    expect(clampVolumePercent(34.6)).toBe(35);
    expect(clampVolumePercent(250)).toBe(200);
    expect(clampVolumePercent(Number.NaN)).toBe(100);
  });

  it("saves lastNonZeroVolume when muting and restores it on unmute", () => {
    const muted = applyMuteTransition(
      { volume: 65, isMuted: false, lastNonZeroVolume: 100 },
      true,
    );
    expect(muted).toEqual({
      volume: 0,
      isMuted: true,
      lastNonZeroVolume: 65,
      status: "MUTED",
    });

    const unmuted = applyMuteTransition(muted, false);
    expect(unmuted).toEqual({
      volume: 65,
      isMuted: false,
      lastNonZeroVolume: 65,
      status: "ACTIVE",
    });
  });

  it("unmuting without a prior non-zero volume defaults to 100%", () => {
    const unmuted = applyMuteTransition(
      { volume: 0, isMuted: true, lastNonZeroVolume: 0 },
      false,
    );
    expect(unmuted.volume).toBe(100);
    expect(unmuted.isMuted).toBe(false);
    expect(unmuted.status).toBe("ACTIVE");
  });

  it("setting volume to 0% transitions to MUTED while keeping lastNonZeroVolume", () => {
    const zeroed = applyVolumeTransition(
      { volume: 75, isMuted: false, lastNonZeroVolume: 75 },
      0,
    );
    expect(zeroed).toEqual({
      volume: 0,
      isMuted: true,
      lastNonZeroVolume: 75,
      status: "MUTED",
    });

    const restored = applyMuteTransition(zeroed, false);
    expect(restored.volume).toBe(75);
    expect(restored.isMuted).toBe(false);
  });

  it("reset returns 100% and clears mute state", () => {
    expect(applyResetTransition()).toEqual({
      volume: 100,
      isMuted: false,
      lastNonZeroVolume: 100,
      status: "ACTIVE",
    });
  });

  it("enforces valid status transitions (ERROR cannot skip STARTING to ACTIVE)", () => {
    expect(canTransitionStatus("ERROR", "ACTIVE")).toBe(false);
    expect(canTransitionStatus("ERROR", "MUTED")).toBe(false);
    expect(canTransitionStatus("ERROR", "STARTING")).toBe(true);
    expect(canTransitionStatus("STARTING", "ACTIVE")).toBe(true);
    expect(canTransitionStatus("ACTIVE", "MUTED")).toBe(true);
    expect(canTransitionStatus("MUTED", "ACTIVE")).toBe(true);
  });
});
