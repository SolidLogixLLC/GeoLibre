import {
  act,
  render,
  screen,
  useAppStore,
  useDesktopSettingsStore,
  within,
} from "./helpers/dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import { geojsonLayer } from "./helpers/layer-fixtures";

// Loaded after the harness so its CSS imports and Vite globals are handled.
// The setup module applies the setting to the globe's budget at import time.
await import("../apps/geolibre-desktop/src/lib/globe-geojson-budget-setup");
const { getGlobeGeoJsonBudget, setGlobeGeoJsonBudget, DEFAULT_GLOBE_GEOJSON_BUDGET } =
  await import("../packages/map/src/cesium-geojson-budget");
const { LayerPanel } = await import("../apps/geolibre-desktop/src/components/panels/LayerPanel");
const { useLayerRefresh } =
  await import("../apps/geolibre-desktop/src/components/panels/layer-panel/useLayerRefresh");

function setKeepLarge(value: boolean) {
  useDesktopSettingsStore.setState((state) => ({
    desktopSettings: {
      ...state.desktopSettings,
      layout: { ...state.desktopSettings.layout, keepLargeGeoJsonOn2d: value },
    },
  }));
}

function LayerPanelHarness() {
  const refresh = useLayerRefresh({ isCollapsed: false });
  return createElement(LayerPanel, {
    themeMode: "light",
    mapControllerRef: { current: null },
    refresh,
    onOpenAttributeTable: () => {},
  } as never);
}

function bigCollection(count: number) {
  return {
    type: "FeatureCollection" as const,
    features: Array.from({ length: count }, () => ({
      type: "Feature" as const,
      properties: {},
      geometry: { type: "Point" as const, coordinates: [0, 0] as [number, number] },
    })),
  };
}

describe("Keep very large GeoJSON layers on the 2D map", () => {
  // The harness resets the stores after each test; toggling makes the change
  // the setup module listens for whatever state the previous test left.
  beforeEach(() => {
    setKeepLarge(false);
    setKeepLarge(true);
  });
  afterEach(() => setGlobeGeoJsonBudget(null));

  it("sets the globe budget from the setting, and clears it when off", () => {
    setKeepLarge(true);
    assert.deepEqual(getGlobeGeoJsonBudget(), DEFAULT_GLOBE_GEOJSON_BUDGET);
    setKeepLarge(false);
    assert.equal(getGlobeGeoJsonBudget(), null);
    setKeepLarge(true);
    assert.deepEqual(getGlobeGeoJsonBudget(), DEFAULT_GLOBE_GEOJSON_BUDGET);
  });

  it("badges a too-large layer 2D only with the size reason, and follows the setting", () => {
    useAppStore.setState({
      primaryRenderer: "cesium",
      layers: [
        geojsonLayer({ id: "big", name: "Big faults", geojson: bigCollection(5001) }),
        geojsonLayer({ id: "small", name: "Small sites", geojson: bigCollection(3) }),
      ],
    });
    render(createElement(LayerPanelHarness));
    const rows = screen.getAllByTestId("layer-row");
    const badge = (name: string) => {
      const row = rows.find((r) => r.getAttribute("data-layer-name") === name);
      assert.ok(row, name);
      return within(row).queryByText("2D only");
    };
    const bigBadge = badge("Big faults");
    assert.ok(bigBadge, "the too-large layer is flagged");
    assert.equal(
      bigBadge.getAttribute("title"),
      "Too large to draw on the 3D globe (5,001 features). Shown on the 2D map.",
    );
    assert.equal(badge("Small sites"), null, "a layer under the budget is not flagged");

    act(() => setKeepLarge(false));
    assert.equal(badge("Big faults"), null, "with the setting off the layer is drawn on the globe");
  });
});
