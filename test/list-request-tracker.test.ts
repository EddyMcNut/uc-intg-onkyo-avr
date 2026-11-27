import { describe, expect, it } from "vitest";
import { ListRequestTracker } from "../src/listRequestTracker.js";

// Review item 15 B1 / virtual AVR session-3 finding 2: a page requested before a navigation and answered after it.
describe("ListRequestTracker", () => {
  const page = (seq: string) => `X${seq}S000<?xml version="1.0" encoding="utf-8"?><response status="ok"><items offset="360" totalitems="20" ></items></response>`;

  it("a page answered before any navigation is not stale", () => {
    const t = new ListRequestTracker();
    t.noteQueued("NLAL00420401680014");
    expect(t.isStale(page("0042"))).toBe(false);
  });

  it("a page requested before a select and answered after it is stale", () => {
    const t = new ListRequestTracker();
    t.noteQueued("NLAL00430401680014"); // artist page in flight
    t.noteQueued("NLAI010004----"); // the user selects ABBA
    expect(t.isStale(page("0043"))).toBe(true);
  });

  it("the new list's own page, requested after the select, is not stale", () => {
    const t = new ListRequestTracker();
    t.noteQueued("NLAL00430401680014");
    t.noteQueued("NLSI00055");
    t.noteQueued("NLAL00440500000014");
    expect(t.isStale(page("0044"))).toBe(false);
  });

  it("every navigation command opens a new epoch; queries do not", () => {
    for (const nav of ["NTCRETURN", "NTCTOP", "NTCLIST", "NSV000", "SLI2B", "NLSI00001", "NLAI010000----"]) {
      const t = new ListRequestTracker();
      t.noteQueued("NLAL00010100000014");
      t.noteQueued(nav);
      expect(t.isStale(page("0001")), nav).toBe(true);
    }
    const t = new ListRequestTracker();
    t.noteQueued("NLAL00010100000014");
    for (const query of ["SLIQSTN", "NTCQSTN", "NSTQSTN", "MVLQSTN"]) t.noteQueued(query);
    expect(t.isStale(page("0001"))).toBe(false);
  });

  it("a reply to a sequence it did not see sent passes, and each reply is judged once", () => {
    const t = new ListRequestTracker();
    expect(t.isStale(page("0099"))).toBe(false);
    t.noteQueued("NLAL00050100000014");
    t.noteQueued("NTCRETURN");
    expect(t.isStale(page("0005"))).toBe(true);
    expect(t.isStale(page("0005"))).toBe(false);
  });

  it("reset forgets the requests in flight (a new connection)", () => {
    const t = new ListRequestTracker();
    t.noteQueued("NLAL00060100000014");
    t.noteQueued("NTCRETURN");
    t.reset();
    expect(t.isStale(page("0006"))).toBe(false);
  });

  it("not an NLAX page: never stale", () => {
    const t = new ListRequestTracker();
    t.noteQueued("NTCRETURN");
    expect(t.isStale("I010000----")).toBe(false);
  });
});
