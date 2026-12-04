import { describe, expect, it } from "vitest";
import { absoluteVolumeCommand, isRelativeVolumeDisplay, sliderToIscpVolume, volumeReport } from "../src/volumeConversion.js";

describe("volume conversion", () => {
  it("slider → ISCP value: scaled to the AVR's maximum, doubled for 0.5 steps", () => {
    expect(sliderToIscpVolume(50, { volumeScale: 100 })).toBe(100); // display 50 → MVL64
    expect(sliderToIscpVolume(50, { volumeScale: 80 })).toBe(80); // display 40
    expect(sliderToIscpVolume(50, { volumeScale: 100, adjustVolumeDispl: false })).toBe(50);
    expect(sliderToIscpVolume(150, { volumeScale: 100 })).toBe(200); // clamped to 100
    expect(sliderToIscpVolume(-5, { volumeScale: 100 })).toBe(0);
    expect(sliderToIscpVolume(50, { volumeScale: "auto" })).toBe(100); // auto falls back to 0-100 until resolved
  });

  it("builds the zone's absolute volume command", () => {
    expect(absoluteVolumeCommand("main", 50, { volumeScale: 100 })).toBe("MVL64");
    expect(absoluteVolumeCommand("zone2", 50, { volumeScale: 100 })).toBe("ZVL64");
    expect(absoluteVolumeCommand("zone3", 25, { volumeScale: 100, adjustVolumeDispl: false })).toBe("VL319");
  });

  it("ISCP value → slider and sensor, and back to the same slider position", () => {
    expect(volumeReport(100, { volumeScale: 100 })).toEqual({ slider: 50, sensor: 50 });
    expect(volumeReport(80, { volumeScale: 80 })).toEqual({ slider: 50, sensor: 50 });
    for (const slider of [0, 10, 33, 50, 77, 100]) {
      expect(volumeReport(sliderToIscpVolume(slider, { volumeScale: 100 }), { volumeScale: 100 }).slider).toBe(slider);
    }
  });

  it("relative display: dB on the sensor, -oo dB at zero; the slider value is unchanged", () => {
    expect(volumeReport(50, { volumeScale: 100, volumeDisplay: "relative" })).toEqual({ slider: 25, sensor: "-57 dB" });
    expect(volumeReport(0, { volumeScale: 100, volumeDisplay: "relative" })).toEqual({ slider: 0, sensor: "-oo dB" });
    // The dB come from the AVR's display value, not from the slider: with a 0-80 scale, display 40 is slider 50 and
    // -42 dB on the AVR.
    expect(volumeReport(80, { volumeScale: 80, volumeDisplay: "relative" })).toEqual({ slider: 50, sensor: "-42 dB" });
    expect(isRelativeVolumeDisplay({ volumeDisplay: "RELATIVE" })).toBe(true);
    expect(isRelativeVolumeDisplay({})).toBe(false);
  });
});
