import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Feature, FeatureCollection } from "geojson";
import {
  DEFAULT_BASEMAP,
  createEmptyProject,
  parseProject,
  projectFromStore,
  serializeProject,
  useAppStore,
  type GeoLibreLayer,
} from "@geolibre/core";
import { createAppAPI, type AppApiHost } from "../apps/geolibre-desktop/src/lib/app-api";
import {
  isSearchableLayer,
  searchLayerFeatures,
} from "../apps/geolibre-desktop/src/lib/feature-search";
import {
  paletteFeatureResults,
  type PaletteSearchOptions,
} from "../apps/geolibre-desktop/src/lib/palette-search";

// A plugin that lists the same features through its own search provider can add
// the duplicate layer with `searchable: false` so the host's feature search
// (Layers panel search and command palette) lists them once.

/** Two sounding-like features, so two layers can carry the same `cpt_id` values. */
function soundings(): FeatureCollection {
  const feature = (cptId: string): Feature => ({
    type: "Feature",
    properties: { cpt_id: cptId },
    geometry: { type: "Point", coordinates: [-122.2, 37.8] },
  });
  return { type: "FeatureCollection", features: [feature("OAK082"), feature("OAK083")] };
}

/** The plugin API object over a host stub; only `addGeoJsonLayer` is exercised. */
function api() {
  return createAppAPI(undefined, { plugins: {} } as unknown as AppApiHost);
}

/** The store layer a plugin call created. */
function storedLayer(id: string): GeoLibreLayer {
  const found = useAppStore.getState().layers.find((layer) => layer.id === id);
  assert.ok(found, `layer ${id} should be in the store`);
  return found;
}

const PALETTE_OPTIONS = {
  actions: { openLayer: () => undefined, openFeature: () => undefined },
  labels: { featuresGroup: (layerName: string) => layerName },
} as unknown as PaletteSearchOptions;

describe("addGeoJsonLayer searchable option", () => {
  beforeEach(() => {
    useAppStore.getState().newProject({ name: "Search exclusion" });
  });

  it("writes metadata.searchable = false when the plugin opts out", () => {
    const id = api().addGeoJsonLayer("Clusters", soundings(), undefined, { searchable: false });
    assert.equal(storedLayer(id).metadata.searchable, false);
    assert.equal(storedLayer(id).metadata.transientGeojson, undefined);
  });

  it("writes both flags when transient and searchable: false are passed", () => {
    const id = api().addGeoJsonLayer("Clusters", soundings(), undefined, {
      transient: true,
      searchable: false,
    });
    const metadata = storedLayer(id).metadata;
    assert.equal(metadata.transientGeojson, true);
    assert.equal(metadata.searchable, false);
  });

  it("leaves metadata exactly as before without the option", () => {
    const plain = api().addGeoJsonLayer("Plain", soundings());
    const transient = api().addGeoJsonLayer("Transient", soundings(), undefined, {
      transient: true,
    });
    const searchableTrue = api().addGeoJsonLayer("Explicit", soundings(), undefined, {
      searchable: true,
    });
    assert.ok(!("searchable" in storedLayer(plain).metadata));
    assert.deepEqual(storedLayer(transient).metadata, { transientGeojson: true });
    assert.ok(!("searchable" in storedLayer(searchableTrue).metadata));
  });

  it("keeps the flag through a project serialize and parse round trip", () => {
    const id = api().addGeoJsonLayer("Clusters", soundings(), undefined, { searchable: false });
    const project = projectFromStore({
      projectName: "Round trip",
      mapView: { center: [0, 0], zoom: 2, bearing: 0, pitch: 0 },
      basemapStyleUrl: DEFAULT_BASEMAP,
      basemapVisible: true,
      basemapOpacity: 1,
      layers: [storedLayer(id)],
      preferences: createEmptyProject().preferences,
      metadata: {},
    });
    const reopened = parseProject(serializeProject(project)).layers[0];
    assert.equal(reopened.metadata.searchable, false);
  });
});

describe("host feature search skips a searchable: false layer", () => {
  beforeEach(() => {
    useAppStore.getState().newProject({ name: "Search exclusion" });
  });

  it("returns rows from the other layer only, in the panel and the palette", () => {
    const plugin = api();
    const soundingsId = plugin.addGeoJsonLayer("CPT soundings", soundings());
    const clustersId = plugin.addGeoJsonLayer("CPT clusters", soundings(), undefined, {
      searchable: false,
    });
    const layers = useAppStore.getState().layers;

    const panel = searchLayerFeatures(layers, "OAK082");
    assert.deepEqual(
      panel.map((group) => group.layerId),
      [soundingsId],
    );
    assert.ok(!panel.some((group) => group.layerId === clustersId));

    const palette = paletteFeatureResults(layers, "OAK082", PALETTE_OPTIONS);
    assert.deepEqual(
      palette.map((row) => row.command.id),
      [`palette-feature:${soundingsId}:0`],
    );
  });

  it("lists the layer again once it is not opted out", () => {
    const plugin = api();
    plugin.addGeoJsonLayer("CPT soundings", soundings());
    plugin.addGeoJsonLayer("CPT clusters", soundings());
    const groups = searchLayerFeatures(useAppStore.getState().layers, "OAK082");
    assert.equal(groups.length, 2);
  });

  it("still skips a hidden layer as before, flag or not", () => {
    const plugin = api();
    const plain = plugin.addGeoJsonLayer("Plain", soundings());
    useAppStore.getState().updateLayer(plain, { visible: false });
    assert.equal(isSearchableLayer(storedLayer(plain)), false);
    assert.equal(searchLayerFeatures(useAppStore.getState().layers, "OAK082").length, 0);
  });

  it("treats only an explicit false as the opt-out", () => {
    const plugin = api();
    const id = plugin.addGeoJsonLayer("Plain", soundings());
    const layer = storedLayer(id);
    assert.equal(isSearchableLayer(layer), true);
    assert.equal(isSearchableLayer({ ...layer, metadata: { searchable: true } }), true);
    assert.equal(isSearchableLayer({ ...layer, metadata: { searchable: "no" } }), true);
    assert.equal(isSearchableLayer({ ...layer, metadata: { searchable: false } }), false);
  });
});
