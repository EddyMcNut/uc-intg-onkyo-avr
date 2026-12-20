import { expect, it } from "vitest";
import { supportsToggleItem } from "../src/remoteFirmware.js";

it.each([
  ["2.15.0", true],
  ["2.15.0-beta", true],
  ["v2.16.1", true],
  ["3.0.0", true],
  ["2.14.9", false],
  ["2.9.1-beta", false],
  ["1.20.0", false],
  ["unknown", false],
  [undefined, false]
])("firmware %s: toggle item %s", (firmware, supported) => {
  expect(supportsToggleItem(firmware)).toBe(supported);
});
