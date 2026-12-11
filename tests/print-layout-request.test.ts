import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createDefaultPrintLayout,
  DEFAULT_PRINT_LAYOUT,
  printLayoutConfigsEqual,
} from "../packages/core/src/print-layout-config";
import { ALL_DEPLOYMENT_CAPABILITIES } from "../packages/core/src/deployment-capabilities";
import {
  createPrintLayoutState,
  printLayoutReducer,
} from "../apps/geolibre-desktop/src/components/layout/print-layout/state";
import type { Command } from "../apps/geolibre-desktop/src/lib/commands";
import { ROLE_PRIVILEGES } from "../packages/core/src/capabilities";
import {
  filterCommandsByCapabilities,
  filterCommandsByPrivileges,
} from "../apps/geolibre-desktop/src/lib/deployment-gates";
import {
  isPrintLayoutOffered,
  PRINT_LAYOUT_PREFILL_KEYS,
  requestPrintLayout,
  sanitizePrintLayoutPrefill,
  setPrintLayoutOpener,
  subscribePrintLayoutPrefill,
  takePendingPrintLayoutPrefill,
} from "../apps/geolibre-desktop/src/lib/print-layout-request";
import {
  DEFAULT_UI_PROFILE_SETTINGS,
  type UiProfileSettings,
} from "../apps/geolibre-desktop/src/hooks/useDesktopSettings";

// A plugin's `openPrintLayout` request: the whitelist, the opener/pending hand-off
// between the toolbar and the dialog, and the palette gate it reuses.

const FULL_PREFILL = {
  title: "  Site vicinity ",
  subtitle: "Pin 37.66900, -122.08000 ",
  footerText: " Screening figure, not for design",
  showTitle: true,
  showSubtitle: false,
  showFooter: true,
};

describe("sanitizePrintLayoutPrefill", () => {
  it("gives an empty patch for no prefill", () => {
    assert.deepEqual(sanitizePrintLayoutPrefill(undefined), {});
    assert.deepEqual(sanitizePrintLayoutPrefill({}), {});
  });

  it("passes all six whitelisted keys through unchanged, strings untrimmed", () => {
    assert.deepEqual(
      [...PRINT_LAYOUT_PREFILL_KEYS].sort(),
      Object.keys(FULL_PREFILL).sort(),
      "the whitelist is the six documented fields",
    );
    assert.deepEqual(sanitizePrintLayoutPrefill(FULL_PREFILL), FULL_PREFILL);
  });

  it("treats an undefined value as omitted and still rejects other wrong types", () => {
    assert.deepEqual(sanitizePrintLayoutPrefill({ title: undefined, footerText: "x" }), {
      footerText: "x",
    });
    assert.deepEqual(sanitizePrintLayoutPrefill({ showFooter: undefined }), {});
    assert.throws(() => sanitizePrintLayoutPrefill({ title: undefined, crs: undefined }), TypeError);
    assert.throws(() => sanitizePrintLayoutPrefill({ title: undefined, showTitle: null }), TypeError);
  });

  it("accepts text of exactly 1000 characters and an empty string", () => {
    const edge = "x".repeat(1000);
    assert.deepEqual(sanitizePrintLayoutPrefill({ subtitle: edge, title: "" }), {
      subtitle: edge,
      title: "",
    });
  });

  it("rejects anything outside the whitelist with a TypeError", () => {
    const bad: unknown[] = [
      { crs: "x" },
      { title: "ok", author: "x" },
      { title: 1 },
      { footerText: null },
      { showFooter: "yes" },
      { showTitle: 1 },
      { subtitle: "x".repeat(1001) },
      null,
      [],
      ["title"],
      "title",
      42,
    ];
    for (const input of bad) {
      assert.throws(() => sanitizePrintLayoutPrefill(input), TypeError, JSON.stringify(input));
    }
  });

  it("names the offending field", () => {
    assert.throws(() => sanitizePrintLayoutPrefill({ crs: "x" }), /"crs"/);
    assert.throws(() => sanitizePrintLayoutPrefill({ showFooter: "yes" }), /"showFooter"/);
  });

  it("returns a new object, detached from the input", () => {
    const input = { title: "A", showTitle: true };
    const patch = sanitizePrintLayoutPrefill(input);
    assert.notEqual(patch, input);
    input.title = "B";
    delete (input as { showTitle?: boolean }).showTitle;
    assert.deepEqual(patch, { title: "A", showTitle: true });
  });

  it("changes only the given fields when applied to the composer", () => {
    const patch = sanitizePrintLayoutPrefill(FULL_PREFILL);
    const before = createPrintLayoutState(DEFAULT_PRINT_LAYOUT);
    const after = printLayoutReducer(before, { type: "setLayout", patch });
    assert.deepEqual(after.layout, { ...before.layout, ...FULL_PREFILL });
    const partial = printLayoutReducer(before, {
      type: "setLayout",
      patch: sanitizePrintLayoutPrefill({ footerText: "F" }),
    });
    assert.deepEqual(partial.layout, { ...before.layout, footerText: "F" });
    assert.equal(
      printLayoutConfigsEqual(
        printLayoutReducer(before, { type: "setLayout", patch: sanitizePrintLayoutPrefill({}) })
          .layout,
        createDefaultPrintLayout(),
      ),
      true,
      "an empty patch leaves the layout equal to the default",
    );
  });
});

describe("requestPrintLayout", () => {
  let clearOpener: (() => void) | null = null;
  afterEach(() => {
    clearOpener?.();
    clearOpener = null;
    takePendingPrintLayoutPrefill();
  });

  it("does nothing without an opener", () => {
    let notified = 0;
    const unsubscribe = subscribePrintLayoutPrefill(() => notified++);
    assert.equal(requestPrintLayout({ title: "T" }), false);
    assert.equal(takePendingPrintLayoutPrefill(), null);
    assert.equal(notified, 0);
    unsubscribe();
  });

  it("opens, notifies once, and hands the patch over once", () => {
    const seen: unknown[] = [];
    clearOpener = setPrintLayoutOpener((patch) => {
      seen.push(patch);
      return true;
    });
    let notified = 0;
    const unsubscribe = subscribePrintLayoutPrefill(() => notified++);
    const patch = { title: "T", showTitle: true };
    assert.equal(requestPrintLayout(patch), true);
    assert.equal(notified, 1);
    assert.deepEqual(seen, [patch]);
    assert.deepEqual(takePendingPrintLayoutPrefill(), patch);
    assert.equal(takePendingPrintLayoutPrefill(), null);
    unsubscribe();
    assert.equal(requestPrintLayout({ title: "U" }), true);
    assert.equal(notified, 1, "an unsubscribed listener is not called");
  });

  it("lets a listener take the patch while it is notified", () => {
    clearOpener = setPrintLayoutOpener(() => true);
    const taken: unknown[] = [];
    const unsubscribe = subscribePrintLayoutPrefill(() => taken.push(takePendingPrintLayoutPrefill()));
    requestPrintLayout({ subtitle: "S" });
    assert.deepEqual(taken, [{ subtitle: "S" }]);
    assert.equal(takePendingPrintLayoutPrefill(), null);
    unsubscribe();
  });

  it("changes nothing when the opener declines", () => {
    clearOpener = setPrintLayoutOpener(() => false);
    let notified = 0;
    const unsubscribe = subscribePrintLayoutPrefill(() => notified++);
    assert.equal(requestPrintLayout({ title: "T" }), false);
    assert.equal(notified, 0, "a mounted dialog is not told to apply a declined patch");
    assert.equal(takePendingPrintLayoutPrefill(), null);
    unsubscribe();
  });

  it("restores the no-opener behaviour once the opener is cleared", () => {
    const clear = setPrintLayoutOpener(() => true);
    assert.equal(requestPrintLayout({ title: "T" }), true);
    takePendingPrintLayoutPrefill();
    clear();
    assert.equal(requestPrintLayout({ title: "T" }), false);
    assert.equal(takePendingPrintLayoutPrefill(), null);
  });

  it("keeps a newer opener when an older registration is cleared late", () => {
    const clearOld = setPrintLayoutOpener(() => false);
    clearOpener = setPrintLayoutOpener(() => true);
    clearOld();
    assert.equal(requestPrintLayout({ title: "T" }), true);
  });
});

describe("isPrintLayoutOffered", () => {
  const command = (id: string): Command => ({ id, title: id, group: "Group", run: () => {} });
  const registry = [command("project.save"), command("project.print-layout")];
  const withProfile = (overrides: Partial<UiProfileSettings>): UiProfileSettings => ({
    ...DEFAULT_UI_PROFILE_SETTINGS,
    ...overrides,
  });

  it("is true with the default profile when the command is in the list", () => {
    assert.equal(isPrintLayoutOffered(registry, DEFAULT_UI_PROFILE_SETTINGS, false), true);
  });

  it("is false in the read-only viewer preset even when the palette would offer it", () => {
    assert.equal(isPrintLayoutOffered(registry, DEFAULT_UI_PROFILE_SETTINGS, false, true), false);
    assert.equal(isPrintLayoutOffered(registry, DEFAULT_UI_PROFILE_SETTINGS, false, false), true);
    // A viewer opener built on the gate declines without touching the pending patch.
    const clear = setPrintLayoutOpener(() =>
      isPrintLayoutOffered(registry, DEFAULT_UI_PROFILE_SETTINGS, false, true),
    );
    try {
      assert.equal(requestPrintLayout({ title: "T" }), false);
      assert.equal(takePendingPrintLayoutPrefill(), null);
    } finally {
      clear();
    }
  });

  it("is false when the list lacks the command", () => {
    assert.equal(isPrintLayoutOffered([], DEFAULT_UI_PROFILE_SETTINGS, false), false);
    assert.equal(
      isPrintLayoutOffered([command("project.save")], DEFAULT_UI_PROFILE_SETTINGS, false),
      false,
    );
  });

  it("is false for a deployment without the export capability the palette gate needs", () => {
    // The palette's capability table files project.print-layout under export:data.
    const capabilities = new Set(ALL_DEPLOYMENT_CAPABILITIES);
    capabilities.delete("export:data");
    const allowed = filterCommandsByCapabilities(registry, capabilities);
    assert.deepEqual(
      allowed.map((entry) => entry.id),
      ["project.save"],
    );
    assert.equal(isPrintLayoutOffered(allowed, DEFAULT_UI_PROFILE_SETTINGS, false), false);
    const everything = filterCommandsByCapabilities(registry, ALL_DEPLOYMENT_CAPABILITIES);
    assert.equal(isPrintLayoutOffered(everything, DEFAULT_UI_PROFILE_SETTINGS, false), true);
  });

  it("is false for a role without the export:image privilege", () => {
    const noExport = ROLE_PRIVILEGES.viewer.filter((privilege) => privilege !== "export:image");
    const allowed = filterCommandsByPrivileges(registry, noExport);
    assert.equal(allowed.some((entry) => entry.id === "project.print-layout"), false);
    assert.equal(isPrintLayoutOffered(allowed, DEFAULT_UI_PROFILE_SETTINGS, false), false);
    const administrator = filterCommandsByPrivileges(registry, ROLE_PRIVILEGES.administrator);
    assert.equal(isPrintLayoutOffered(administrator, DEFAULT_UI_PROFILE_SETTINGS, false), true);
  });

  it("is false when the UI profile hides the print layout item or the Project menu", () => {
    assert.equal(
      isPrintLayoutOffered(
        registry,
        withProfile({ enabled: true, hiddenMenuItems: ["project.printLayout"] }),
        false,
      ),
      false,
    );
    assert.equal(
      isPrintLayoutOffered(registry, withProfile({ enabled: true, hiddenMenus: ["project"] }), false),
      false,
    );
    assert.equal(
      isPrintLayoutOffered(
        registry,
        withProfile({ enabled: false, hiddenMenuItems: ["project.printLayout"] }),
        false,
      ),
      true,
      "a disabled profile hides nothing",
    );
  });
});
