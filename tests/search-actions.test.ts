import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FeatureCollection } from "geojson";
import { type GeoLibreLayer, useAppStore } from "@geolibre/core";
import type { MapEngine } from "@geolibre/map";
import type { GeoLibreSearchProvider, GeoLibreSearchResult } from "@geolibre/plugins";
import {
  __resetSearchProviderRegistryForTests,
  registerSearchProvider,
} from "../packages/plugins/src/search-provider-registry";
import {
  flyToGeocodeMatch,
  pickProviderResult,
  selectAndFitLayer,
  selectFeatureMatch,
} from "../apps/geolibre-desktop/src/lib/search-actions";
import { POINT_RESULT_ZOOM } from "../apps/geolibre-desktop/src/lib/geocode-camera";

/** A map engine stub that records the camera and highlight calls it gets. */
function stubEngine(
  options: { kind?: string; fits?: boolean; outsideMapCrs?: boolean; zoom?: number } = {},
) {
  const calls: unknown[][] = [];
  const engine = {
    kind: options.kind ?? "maplibre",
    readView: () => ({ center: [0, 0], zoom: options.zoom ?? 3 }),
    fitBounds: (bounds: unknown) => calls.push(["fitBounds", bounds]),
    flyTo: (camera: unknown) => calls.push(["flyTo", camera]),
    fitLayer: (layer: GeoLibreLayer) => {
      calls.push(["fitLayer", layer.id]);
      return options.fits ?? true;
    },
    isLayerOutsideMapCrs: () => options.outsideMapCrs ?? false,
    highlightFeature: (layer: GeoLibreLayer, featureId: string, opts: unknown) =>
      calls.push(["highlightFeature", layer.id, featureId, opts]),
  } as unknown as MapEngine;
  return { engine, calls };
}

const PARCELS: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "a",
      properties: { pin: "14-200-001" },
      geometry: { type: "Point", coordinates: [-9.14, 38.72] },
    },
  ],
};

/** Add a GeoJSON layer to a fresh project and return its id. */
function addParcels(): string {
  return useAppStore.getState().addGeoJsonLayer("Parcels", PARCELS);
}

describe("search actions", () => {
  beforeEach(() => {
    useAppStore.getState().newProject({ name: "Search actions" });
  });

  it("selects a matched feature on its layer and frames it", () => {
    const layerId = addParcels();
    const { engine, calls } = stubEngine();
    assert.equal(selectFeatureMatch(engine, { layerId, featureId: "a" }), true);
    const state = useAppStore.getState();
    assert.equal(state.selectedLayerId, layerId);
    assert.deepEqual(state.selectedFeatureIds, ["a"]);
    assert.deepEqual(calls, [["highlightFeature", layerId, "a", { fit: true }]]);
  });

  it("selects nothing for a feature whose layer has been removed", () => {
    const { engine, calls } = stubEngine();
    assert.equal(selectFeatureMatch(engine, { layerId: "gone", featureId: "a" }), false);
    assert.equal(useAppStore.getState().selectedLayerId, null);
    assert.deepEqual(calls, []);
  });

  it("selects a layer and frames it", () => {
    const layerId = addParcels();
    const { engine, calls } = stubEngine();
    assert.equal(selectAndFitLayer(engine, layerId), null);
    assert.equal(useAppStore.getState().selectedLayerId, layerId);
    assert.deepEqual(calls, [["fitLayer", layerId]]);
  });

  it("says why a layer could not be framed, and still selects it", () => {
    const layerId = addParcels();
    assert.equal(selectAndFitLayer(stubEngine({ fits: false }).engine, layerId), "unknownExtent");
    assert.equal(
      selectAndFitLayer(stubEngine({ fits: false, outsideMapCrs: true }).engine, layerId),
      "outsideMapCrs",
    );
    assert.equal(useAppStore.getState().selectedLayerId, layerId);
    assert.equal(selectAndFitLayer(stubEngine().engine, "gone"), "missing");
  });

  it("frames a place's extent when the geocoder reports one", () => {
    const { engine, calls } = stubEngine();
    flyToGeocodeMatch(engine, {
      lat: 38.72,
      lon: -9.14,
      displayName: "Lisbon",
      score: null,
      bbox: [-9.23, 38.69, -9.09, 38.8],
    });
    assert.deepEqual(calls, [["fitBounds", [-9.23, 38.69, -9.09, 38.8]]]);
  });

  it("flies to a point-only place, never zooming the map out", () => {
    const { engine, calls } = stubEngine({ zoom: 15 });
    flyToGeocodeMatch(engine, { lat: 38.72, lon: -9.14, displayName: "Lisbon", score: null });
    assert.deepEqual(calls, [["flyTo", { center: [-9.14, 38.72], zoom: 15 }]]);
  });

  it("places a point-only result on the globe through the store's view", () => {
    const { engine, calls } = stubEngine({ kind: "cesium" });
    useAppStore.getState().setMapView({ center: [0, 0], zoom: 2 });
    flyToGeocodeMatch(engine, { lat: 38.72, lon: -9.14, displayName: "Lisbon", score: null });
    assert.deepEqual(calls, []);
    const view = useAppStore.getState().mapView;
    assert.deepEqual(view.center, [-9.14, 38.72]);
    assert.equal(view.zoom, POINT_RESULT_ZOOM);
  });
});

describe("pickProviderResult", () => {
  afterEach(() => __resetSearchProviderRegistryForTests());

  const found = (patch: Partial<GeoLibreSearchResult> = {}): GeoLibreSearchResult => ({
    id: "A",
    label: "Kilby A",
    lng: -100.5,
    lat: 40.25,
    ...patch,
  });
  /** Register a provider that records what `onSelect` receives. */
  function register(patch: Partial<GeoLibreSearchProvider> = {}) {
    const selected: GeoLibreSearchResult[] = [];
    registerSearchProvider({
      id: "sites",
      title: "Facilities",
      search: () => [],
      onSelect: (picked) => selected.push(picked),
      ...patch,
    });
    return selected;
  }

  it("fits the map to a result's bbox, then calls onSelect once", () => {
    const selected = register();
    const { engine, calls } = stubEngine();
    const result = found({ bbox: [-101, 40, -100, 41] });
    pickProviderResult(engine, "sites", result);
    assert.deepEqual(calls, [["fitBounds", [-101, 40, -100, 41]]]);
    assert.deepEqual(selected, [result]);
  });

  it("flies to a point at the result's own zoom", () => {
    register();
    const { engine, calls } = stubEngine({ zoom: 15 });
    pickProviderResult(engine, "sites", found({ zoom: 9 }));
    assert.deepEqual(calls, [["flyTo", { center: [-100.5, 40.25], zoom: 9 }]]);
  });

  it("flies to a point without a zoom at least to the point-result zoom, never out", () => {
    register();
    const far = stubEngine({ zoom: 3 });
    pickProviderResult(far.engine, "sites", found());
    assert.deepEqual(far.calls, [["flyTo", { center: [-100.5, 40.25], zoom: POINT_RESULT_ZOOM }]]);
    const near = stubEngine({ zoom: 15 });
    pickProviderResult(near.engine, "sites", found());
    assert.deepEqual(near.calls, [["flyTo", { center: [-100.5, 40.25], zoom: 15 }]]);
  });

  it("places a point on the globe through the store's view instead of a flight", () => {
    register();
    useAppStore.getState().setMapView({ center: [0, 0], zoom: 2 });
    const { engine, calls } = stubEngine({ kind: "cesium" });
    pickProviderResult(engine, "sites", found());
    assert.deepEqual(calls, []);
    const view = useAppStore.getState().mapView;
    assert.deepEqual(view.center, [-100.5, 40.25]);
    assert.equal(view.zoom, POINT_RESULT_ZOOM);
  });

  it("moves the map but calls no one when the provider was unregistered before the pick", () => {
    const selected = register();
    __resetSearchProviderRegistryForTests();
    const { engine, calls } = stubEngine();
    assert.doesNotThrow(() => pickProviderResult(engine, "sites", found()));
    assert.equal(calls.length, 1);
    assert.deepEqual(selected, []);
  });

  it("warns about an onSelect that throws, with the map already moved", () => {
    register({
      onSelect: () => {
        throw new Error("boom");
      },
    });
    const { engine, calls } = stubEngine();
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      assert.doesNotThrow(() => pickProviderResult(engine, "sites", found()));
    } finally {
      console.warn = warn;
    }
    assert.equal(calls.length, 1);
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0][0]), /Search provider 'sites' threw in onSelect/);
  });

  it("still tells the provider when there is no map", () => {
    const selected = register();
    pickProviderResult(null, "sites", found());
    assert.equal(selected.length, 1);
  });
});
