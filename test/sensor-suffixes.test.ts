import { describe, it, expect } from "vitest";
import { ALL_SUFFIXES, baseEntityIdOf } from "../src/sensorSuffixes.js";

describe("baseEntityIdOf", () => {
  const zone = "TX-RZ50 192.168.2.103 main";

  it("strips every known suffix including its leading underscore", () => {
    for (const suffix of ALL_SUFFIXES) {
      expect(baseEntityIdOf(`${zone}${suffix}`)).toBe(zone);
    }
  });

  it("leaves the zone entity id and unknown suffixes unchanged", () => {
    expect(baseEntityIdOf(zone)).toBe(zone);
    expect(baseEntityIdOf(`${zone}_something_else`)).toBe(`${zone}_something_else`);
  });

  it("only strips at the end of the id", () => {
    expect(baseEntityIdOf(`${zone}_remote extra`)).toBe(`${zone}_remote extra`);
  });
});
