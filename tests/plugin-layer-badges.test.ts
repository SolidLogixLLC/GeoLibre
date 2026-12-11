import {
  act,
  render,
  screen,
  useAppStore,
  useDesktopSettingsStore,
  within,
} from "./helpers/dom";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import { projectFromStore, serializeProject } from "@geolibre/core";

// Loaded after the harness so its CSS imports and Vite globals are handled.
const { LayerPanel } = await import("../apps/geolibre-desktop/src/components/panels/LayerPanel");
const { useLayerRefresh } =
  await import("../apps/geolibre-desktop/src/components/panels/layer-panel/useLayerRefresh");
const { setPluginLayerBadge, usePluginLayerBadgeStore } =
  await import("../apps/geolibre-desktop/src/lib/plugin-layer-badges");
const { createAppAPI } = await import("../apps/geolibre-desktop/src/lib/app-api");

const noop = () => {};
const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

beforeEach(() => {
  usePluginLayerBadgeStore.setState({ badges: {} });
  useDesktopSettingsStore.setState((state) => ({
    desktopSettings: {
      ...state.desktopSettings,
      layout: {
        ...state.desktopSettings.layout,
        compactLayerList: false,
        layerGroupSections: false,
      },
    },
  }));
});

function LayerPanelHarness() {
  const refresh = useLayerRefresh({ isCollapsed: false });
  return createElement(LayerPanel, {
    themeMode: "light",
    mapControllerRef: { current: null },
    refresh,
    onResizeStart: noop,
    geometryEditLayerId: null,
    onToggleGeometryEdit: noop,
    onCancelGeometryEdit: noop,
    onMaterializeDuckDBLayer: noop,
    onOpenRasterStylePanel: noop,
    onOpenRasterSubset: noop,
  });
}

function row(name: string): HTMLElement {
  const match = screen.getAllByTestId("layer-row").find((el) => el.dataset.layerName === name);
  assert.ok(match, `no layer row named ${name}`);
  return match;
}

/** The `role="img"` badge icons on a row that a plugin drew (not the host's own marks). */
function badgeLabels(name: string): string[] {
  return [...row(name).querySelectorAll("[data-plugin-layer-badge]")].map(
    (mark) => mark.querySelector("[role='img']")?.getAttribute("aria-label") ?? "",
  );
}

function newProjectWith(...names: string[]): string[] {
  useAppStore.getState().newProject({ name: "Badges" });
  return names.map((name) => useAppStore.getState().addGeoJsonLayer(name, empty()));
}

describe("plugin layer badges", () => {
  it("draws a lock badge on the row with its label as name and tooltip, and null clears it", () => {
    const [id] = newProjectWith("Faults");
    render(createElement(LayerPanelHarness));
    assert.deepEqual(badgeLabels("Faults"), []);

    act(() => {
      assert.equal(setPluginLayerBadge(id, { kind: "lock", label: "Restricted (analyst)" }), true);
    });
    const icon = within(row("Faults")).getByRole("img", { name: "Restricted (analyst)" });
    assert.equal(icon.parentElement?.getAttribute("title"), "Restricted (analyst)");
    assert.equal(icon.parentElement?.getAttribute("data-plugin-layer-badge"), "lock");
    assert.match(icon.getAttribute("class") ?? "", /text-amber-500/);

    act(() => {
      assert.equal(setPluginLayerBadge(id, null), true);
    });
    assert.deepEqual(badgeLabels("Faults"), []);
  });

  it("keeps the badge on a compact row", () => {
    const [id] = newProjectWith("Faults");
    useDesktopSettingsStore.setState((state) => ({
      desktopSettings: {
        ...state.desktopSettings,
        layout: { ...state.desktopSettings.layout, compactLayerList: true },
      },
    }));
    render(createElement(LayerPanelHarness));
    act(() => {
      setPluginLayerBadge(id, { kind: "error", label: "Core is not answering" });
    });
    assert.deepEqual(badgeLabels("Faults"), ["Core is not answering"]);
    const icon = within(row("Faults")).getByRole("img", { name: "Core is not answering" });
    assert.match(icon.getAttribute("class") ?? "", /text-destructive/);
  });

  it("uses the last call and draws the muted kinds in the muted colour", () => {
    const [id] = newProjectWith("Faults");
    render(createElement(LayerPanelHarness));
    act(() => {
      setPluginLayerBadge(id, { kind: "warning", label: "Not synced since 09:30" });
      setPluginLayerBadge(id, { kind: "ok", label: "  Synced  " });
    });
    assert.deepEqual(badgeLabels("Faults"), ["Synced"]);
    const icon = within(row("Faults")).getByRole("img", { name: "Synced" });
    assert.match(icon.getAttribute("class") ?? "", /text-muted-foreground/);
    act(() => {
      setPluginLayerBadge(id, { kind: "info", label: "Public" });
    });
    assert.deepEqual(badgeLabels("Faults"), ["Public"]);
  });

  it("returns false for an unknown layer and stores nothing for it", () => {
    newProjectWith("Faults");
    assert.equal(setPluginLayerBadge("no-such-layer", { kind: "lock", label: "x" }), false);
    assert.equal(setPluginLayerBadge("no-such-layer", null), false);
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
  });

  it("throws a TypeError for a bad kind, an empty label and a 121-character label", () => {
    const [id] = newProjectWith("Faults");
    const bad = (badge: unknown) =>
      assert.throws(
        () => setPluginLayerBadge(id, badge as never),
        (error: unknown) => error instanceof TypeError,
      );
    bad({ kind: "danger", label: "x" });
    bad({ kind: "", label: "x" });
    bad({ label: "x" });
    bad({ kind: "lock", label: "" });
    bad({ kind: "lock", label: "   " });
    bad({ kind: "lock" });
    bad({ kind: "lock", label: 5 });
    bad({ kind: "lock", label: "x".repeat(121) });
    bad("lock");
    bad([]);
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
    // The edges are accepted: 120 characters, and 120 once trimmed.
    assert.equal(setPluginLayerBadge(id, { kind: "lock", label: "x".repeat(120) }), true);
    assert.equal(setPluginLayerBadge(id, { kind: "lock", label: ` ${"y".repeat(120)} ` }), true);
    assert.equal(usePluginLayerBadgeStore.getState().badges[id]?.label, "y".repeat(120));
  });

  it("a bad badge leaves the one already shown in place", () => {
    const [id] = newProjectWith("Faults");
    setPluginLayerBadge(id, { kind: "lock", label: "Restricted" });
    assert.throws(() => setPluginLayerBadge(id, { kind: "lock", label: "" }), TypeError);
    assert.equal(usePluginLayerBadgeStore.getState().badges[id]?.label, "Restricted");
  });

  it("drops the badge when its layer is removed, however it went", () => {
    const [kept, removed] = newProjectWith("Kept", "Removed");
    setPluginLayerBadge(kept, { kind: "lock", label: "Kept badge" });
    setPluginLayerBadge(removed, { kind: "lock", label: "Removed badge" });
    useAppStore.getState().removeLayer(removed);
    assert.deepEqual(Object.keys(usePluginLayerBadgeStore.getState().badges), [kept]);
  });

  it("drops every badge when another project opens", () => {
    const [id] = newProjectWith("Faults");
    setPluginLayerBadge(id, { kind: "lock", label: "Restricted" });
    useAppStore.getState().newProject({ name: "Other" });
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
    // A layer added later under the same id does not inherit it.
    useAppStore.getState().addGeoJsonLayer("Faults", empty());
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
  });

  it("drops badges when the project generation changes in place", () => {
    const [id] = newProjectWith("Faults");
    setPluginLayerBadge(id, { kind: "lock", label: "Restricted" });
    act(() => {
      useAppStore.setState((state) => ({ projectGeneration: state.projectGeneration + 1 }));
    });
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
  });

  it("keeps two layers' badges apart", () => {
    const [a, b] = newProjectWith("Alpha", "Beta");
    render(createElement(LayerPanelHarness));
    act(() => {
      setPluginLayerBadge(a, { kind: "lock", label: "Alpha is restricted" });
      setPluginLayerBadge(b, { kind: "warning", label: "Beta is stale" });
    });
    assert.deepEqual(badgeLabels("Alpha"), ["Alpha is restricted"]);
    assert.deepEqual(badgeLabels("Beta"), ["Beta is stale"]);
    act(() => {
      setPluginLayerBadge(a, null);
    });
    assert.deepEqual(badgeLabels("Alpha"), []);
    assert.deepEqual(badgeLabels("Beta"), ["Beta is stale"]);
    act(() => {
      useAppStore.getState().removeLayer(b);
    });
    assert.deepEqual(usePluginLayerBadgeStore.getState().badges, {});
  });

  it("is not in the saved project or the serialized project", () => {
    const [id] = newProjectWith("Faults");
    const before = serializeProject(projectFromStore(useAppStore.getState()));
    setPluginLayerBadge(id, { kind: "lock", label: "Restricted-BADGE-MARKER" });
    const state = useAppStore.getState();
    const after = serializeProject(projectFromStore(state));
    assert.equal(after, before);
    assert.equal(after.includes("Restricted-BADGE-MARKER"), false);
    assert.equal(JSON.stringify(state.layers).includes("Restricted-BADGE-MARKER"), false);
  });

  it("is reachable through the plugin app API", () => {
    const [id] = newProjectWith("Faults");
    const api = createAppAPI(undefined, {} as never);
    assert.equal(typeof api.setLayerBadge, "function");
    assert.equal(api.setLayerBadge?.(id, { kind: "lock", label: "Restricted" }), true);
    assert.equal(usePluginLayerBadgeStore.getState().badges[id]?.kind, "lock");
    assert.equal(api.setLayerBadge?.("missing", null), false);
  });
});
