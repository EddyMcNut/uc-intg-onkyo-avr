import { describe, it, expect, vi } from "vitest";

describe("buildMenuSignature", () => {
  it("builds signature from menu items", async () => {
    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems(entityId: string) {
        return [
          { menuIndex: 0, title: "First" },
          { menuIndex: 1, title: "Second" },
          { menuIndex: 2, title: "Third" }
        ];
      }
    }

    const handler = new TestHandler();
    const result = handler.buildMenuSignature("entity1");
    expect(result).toBe("0:First|1:Second|2:Third");
  });

  it("returns empty string for empty items list", async () => {
    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems() {
        return [];
      }
    }

    const handler = new TestHandler();
    const result = handler.buildMenuSignature("entity1");
    expect(result).toBe("");
  });

  it("includes special characters in titles", async () => {
    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems() {
        return [{ menuIndex: 0, title: "Item | with | pipes" }];
      }
    }

    const handler = new TestHandler();
    const result = handler.buildMenuSignature("entity1");
    expect(result).toBe("0:Item | with | pipes");
  });
});

describe("waitForMenuStable", () => {
  it("resolves when signature stabilizes", async () => {
    vi.useFakeTimers();

    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    let callCount = 0;
    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems() {
        callCount++;
        if (callCount <= 2) return [{ menuIndex: 0, title: "Before" }];
        return [{ menuIndex: 0, title: "After" }];
      }
    }

    const handler = new TestHandler();
    const promise = handler.waitForMenuStable("entity1", "0:Before", 120);

    // Fast-forward through the polling cycle
    await vi.advanceTimersByTimeAsync(10000);

    await expect(promise).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it("resolves when signature never changes (deadline reached)", async () => {
    vi.useFakeTimers();

    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems() {
        return [{ menuIndex: 0, title: "Stable" }];
      }
    }

    const handler = new TestHandler();
    const promise = handler.waitForMenuStable("entity1", "0:Different", 120);

    await vi.advanceTimersByTimeAsync(10000);

    await expect(promise).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it("uses correct tick and deadline values", async () => {
    vi.useFakeTimers();

    const baseModule = await import("../src/menuBrowseHandlerBase.js");
    const { MenuBrowseHandlerBase } = baseModule as any;

    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected phase2HarvestEnabled = false;
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return null;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }

      protected listMenuItems() {
        return [{ menuIndex: 0, title: "Item" }];
      }
    }

    const handler = new TestHandler();
    const promise = handler.waitForMenuStable("entity1", "0:Item", 0);

    await vi.advanceTimersByTimeAsync(10000);

    await expect(promise).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});

// Back into a long list: the AVR shows rows whose place is unknown (cursor on row 9 of 1781), which are left to the
// NLAL pages, so the menu does not change. Waiting for it to change delayed the page by the full timeout (1.8 s).
describe("waitForMenuStable", () => {
  it("returns once a new long list's header shows rows that cannot be placed", async () => {
    const { MenuBrowseHandlerBase } = (await import("../src/menuBrowseHandlerBase.js")) as any;
    const state = { harvestMode: false, totalListItemCount: 3, nlsCursorOffset: 0, nlsLayerNumber: 5 };
    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return state;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }
      protected listMenuItems() {
        return [];
      }
    }
    const handler = new TestHandler();
    setTimeout(() => Object.assign(state, { totalListItemCount: 1781, nlsCursorOffset: 9, nlsLayerNumber: 4 }), 150);

    const started = Date.now();
    await handler.waitForMenuStable("entity1", "", 120);

    expect(Date.now() - started).toBeLessThan(800);
  });
});

describe("waitForMenuStable, header already there", () => {
  it("returns at once when the long list's header came before the wait and no rows are held", async () => {
    const { MenuBrowseHandlerBase } = (await import("../src/menuBrowseHandlerBase.js")) as any;
    const state = { harvestMode: false, totalListItemCount: 1783, nlsCursorOffset: 4, nlsLayerNumber: 4 };
    class TestHandler extends MenuBrowseHandlerBase {
      protected readonly logSource = "test:handler";
      protected getServiceLabel() {
        return "Test";
      }
      protected nextListSequence() {
        return "0001";
      }
      protected getMenuState() {
        return state;
      }
      protected getContiguousItemCount() {
        return 0;
      }
      protected getMenuDelay() {
        return 120;
      }
      protected listMenuItems() {
        return [];
      }
    }
    const started = Date.now();
    await new TestHandler().waitForMenuStable("entity1", "", 120);
    expect(Date.now() - started).toBeLessThan(800);
  });
});
