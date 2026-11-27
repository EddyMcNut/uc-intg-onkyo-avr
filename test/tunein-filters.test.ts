import { describe, expect, it } from "vitest";
import { extractTuneInStationKey, normalizeTuneInLabel } from "../src/tuneInFilters.js";

// TuneIn titles as the TX-RZ50 sent them (virtual AVR recordings, sessions 1–3; review item 26).
describe("normalizeTuneInLabel", () => {
  it("drops a frequency before '|'", () => {
    expect(normalizeTuneInLabel("828 | 4EVER49 Radio (Adult Hits)")).toBe("4EVER49 Radio (Adult Hits)");
    expect(normalizeTuneInLabel("92.6 | NPO Radio 2 (Adult Hits)")).toBe("NPO Radio 2 (Adult Hits)");
    expect(normalizeTuneInLabel("102.1 | Radio 538 (Top 40 & Pop Music)")).toBe("Radio 538 (Top 40 & Pop Music)");
  });

  it("keeps a station name before '|' (it was dropped: '103.2 Dublin City FM | (Adult Hits)' showed as '(Adult Hits)')", () => {
    expect(normalizeTuneInLabel("103.2 Dublin City FM | (Adult Hits)")).toBe("103.2 Dublin City FM (Adult Hits)");
    expect(normalizeTuneInLabel("98FM | (R&B Music)")).toBe("98FM (R&B Music)");
    expect(normalizeTuneInLabel("Raidió na Life 106.4FM | (Irish Music)")).toBe("Raidió na Life 106.4FM (Irish Music)");
  });

  it("leaves titles without '|' as they are (trimmed)", () => {
    expect(normalizeTuneInLabel(" RTÉ Radio 1 87.8 (US News) ")).toBe("RTÉ Radio 1 87.8 (US News)");
  });

  it("an empty side of '|' leaves the other", () => {
    expect(normalizeTuneInLabel("| Name")).toBe("Name");
    expect(normalizeTuneInLabel("Name |")).toBe("Name");
  });
});

describe("extractTuneInStationKey (unchanged)", () => {
  it("is the part before '|'", () => {
    expect(extractTuneInStationKey("828 | 4EVER49 Radio (Adult Hits)")).toBe("828");
    expect(extractTuneInStationKey("103.2 Dublin City FM | (Adult Hits)")).toBe("103.2 Dublin City FM");
  });
});
