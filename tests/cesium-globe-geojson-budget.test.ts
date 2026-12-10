import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createCesiumKmlLayer, createCzmlLayer } from "@geolibre/core";
import { DEFAULT_LAYER_STYLE, type GeoLibreLayer } from "../packages/core/src/types";
import {
  CesiumLayerSync,
  globeGeoJsonOverBudgetCount,
  isCesiumSupportedLayerType,
} from "../packages/map/src/cesium-layer-sync";
import {
  DEFAULT_GLOBE_GEOJSON_BUDGET,
  getGlobeGeoJsonBudget,
  isOverGlobeGeoJsonBudget,
  setGlobeGeoJsonBudget,
  setGlobeGeoJsonWalkObserver,
} from "../packages/map/src/cesium-geojson-budget";

// The globe converts every GeoJSON feature to an entity, which exhausts the
// renderer on a 100k-feature layer. A collection over the size budget is held
// back like a kind the globe cannot draw: unsupported, no entry, not a failure.

type Position = [number, number];
type Geometry = NonNullable<GeoLibreLayer["geojson"]>["features"][number]["geometry"];

function collection(geometries: Array<Geometry | null>): NonNullable<GeoLibreLayer["geojson"]> {
  return {
    type: "FeatureCollection",
    features: geometries.map((geometry) => ({
      type: "Feature" as const,
      properties: {},
      geometry: geometry as Geometry,
    })),
  };
}

function points(count: number): NonNullable<GeoLibreLayer["geojson"]> {
  return collection(
    Array.from({ length: count }, (_, i) => ({
      type: "Point" as const,
      coordinates: [i % 180, 0] as Position,
    })),
  );
}

function line(vertices: number): Geometry {
  return {
    type: "LineString",
    coordinates: Array.from({ length: vertices }, (_, i): Position => [i % 180, i % 80]),
  };
}

/** `lines` LineStrings holding `total` positions between them. */
function lines(lines: number, total: number): NonNullable<GeoLibreLayer["geojson"]> {
  const base = Math.floor(total / lines);
  const extra = total - base * lines;
  return collection(Array.from({ length: lines }, (_, i) => line(base + (i === 0 ? extra : 0))));
}

function mkLayer(over: Partial<GeoLibreLayer> & { id: string }): GeoLibreLayer {
  return {
    name: over.id,
    type: "geojson",
    source: {},
    visible: true,
    opacity: 1,
    metadata: {},
    style: { ...DEFAULT_LAYER_STYLE },
    ...over,
  };
}

function geojsonLayer(id: string, geojson: GeoLibreLayer["geojson"]): GeoLibreLayer {
  return mkLayer({ id, geojson });
}

function makeFakes() {
  const calls = { geojsonLoads: [] as unknown[], dataSourcesAdded: [] as unknown[] };
  const viewer = {
    clock: { currentTime: { dayNumber: 0, secondsOfDay: 0 } },
    camera: {
      moveEnd: { addEventListener: () => {}, removeEventListener: () => {} },
      changed: { addEventListener: () => {}, removeEventListener: () => {} },
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
      primitives: { add: () => {}, remove: () => {} },
      requestRender: () => {},
    },
    dataSourceDisplay: { ready: true, getBoundingSphere: () => 0 },
    imageryLayers: {
      addImageryProvider: (provider: unknown) => ({ provider, show: true, alpha: 1 }),
      remove: () => {},
      raiseToTop: () => {},
    },
    dataSources: {
      add: (ds: unknown) => {
        calls.dataSourcesAdded.push(ds);
        return Promise.resolve(ds);
      },
      remove: () => {},
    },
  };
  const Cesium = {
    BoundingSphere: class {},
    BoundingSphereState: { DONE: 0, PENDING: 1, FAILED: 2 },
    GeoJsonDataSource: {
      load: (data: unknown) => {
        calls.geojsonLoads.push(data);
        return Promise.resolve({
          kind: "geojson",
          show: true,
          isLoading: false,
          entities: { suspendEvents: () => {}, resumeEvents: () => {}, values: [] },
        });
      },
    },
    HeightReference: { NONE: 0, CLAMP_TO_GROUND: 1, RELATIVE_TO_GROUND: 2 },
    JulianDate: { fromDate: (date: Date) => ({ date }) },
    ColorMaterialProperty: class {
      constructor(public color: unknown) {}
    },
    ConstantProperty: class {
      constructor(public value: unknown) {}
    },
    Color: {
      fromCssColorString: (css: string) => ({ css, alpha: 1, withAlpha: () => ({ css }) }),
      WHITE: { withAlpha: () => ({ css: "WHITE" }) },
    },
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { calls, viewer, Cesium, flush };
}

function newSync(f: ReturnType<typeof makeFakes>) {
  return new CesiumLayerSync(
    f.Cesium as unknown as ConstructorParameters<typeof CesiumLayerSync>[0],
    f.viewer as unknown as ConstructorParameters<typeof CesiumLayerSync>[1],
  );
}

describe("globe GeoJSON size budget", () => {
  beforeEach(() => {
    setGlobeGeoJsonBudget({ ...DEFAULT_GLOBE_GEOJSON_BUDGET });
  });
  afterEach(() => {
    setGlobeGeoJsonWalkObserver(null);
    setGlobeGeoJsonBudget(null);
  });

  it("has no budget until an app sets one, and the fork budget is 5,000 features / 100,000 vertices", () => {
    setGlobeGeoJsonBudget(null);
    assert.equal(getGlobeGeoJsonBudget(), null);
    assert.deepEqual(DEFAULT_GLOBE_GEOJSON_BUDGET, { maxFeatures: 5000, maxVertices: 100000 });
  });

  it("holds back a collection of more than 5,000 features and keeps one of exactly 5,000", () => {
    assert.equal(isCesiumSupportedLayerType(geojsonLayer("over", points(5001))), false);
    assert.equal(isCesiumSupportedLayerType(geojsonLayer("at", points(5000))), true);
  });

  it("holds back more than 100,000 vertices and keeps exactly 100,000", () => {
    assert.equal(isCesiumSupportedLayerType(geojsonLayer("over", lines(10, 100001))), false);
    assert.equal(isCesiumSupportedLayerType(geojsonLayer("at", lines(10, 100000))), true);
  });

  it("counts every geometry type, MultiPolygon and GeometryCollection included", () => {
    setGlobeGeoJsonBudget({ maxFeatures: 100, maxVertices: 10 });
    const ring: Position[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ];
    const multiPolygon: Geometry = { type: "MultiPolygon", coordinates: [[ring], [ring]] };
    // 8 positions: within the budget of 10.
    assert.equal(isOverGlobeGeoJsonBudget(collection([multiPolygon])), false);
    // A GeometryCollection of a point and a 2-position line adds 3: 11 > 10.
    const members: Geometry = {
      type: "GeometryCollection",
      geometries: [
        { type: "Point", coordinates: [0, 0] },
        { type: "LineString", coordinates: [[0, 0], [1, 1]] },
      ],
    };
    assert.equal(isOverGlobeGeoJsonBudget(collection([multiPolygon, members])), true);
    // A null geometry counts for nothing.
    assert.equal(isOverGlobeGeoJsonBudget(collection([null, multiPolygon])), false);
    // MultiPoint and MultiLineString count their positions.
    assert.equal(
      isOverGlobeGeoJsonBudget(
        collection([
          { type: "MultiPoint", coordinates: Array.from({ length: 11 }, (): Position => [0, 0]) },
        ]),
      ),
      true,
    );
    assert.equal(
      isOverGlobeGeoJsonBudget(
        collection([
          {
            type: "MultiLineString",
            coordinates: [
              Array.from({ length: 5 }, (): Position => [0, 0]),
              Array.from({ length: 5 }, (): Position => [0, 0]),
            ],
          },
        ]),
      ),
      false,
    );
  });

  it("restores today's behaviour when the budget is null", () => {
    const big = geojsonLayer("big", points(5001));
    const long = geojsonLayer("long", lines(10, 100001));
    assert.equal(isCesiumSupportedLayerType(big), false);
    assert.equal(isCesiumSupportedLayerType(long), false);
    setGlobeGeoJsonBudget(null);
    assert.equal(isCesiumSupportedLayerType(big), true);
    assert.equal(isCesiumSupportedLayerType(long), true);
  });

  it("reports the feature count of a held-back layer, and nothing for the rest", () => {
    assert.equal(globeGeoJsonOverBudgetCount(geojsonLayer("over", points(5001))), 5001);
    assert.equal(globeGeoJsonOverBudgetCount(geojsonLayer("at", points(5000))), null);
    setGlobeGeoJsonBudget(null);
    assert.equal(globeGeoJsonOverBudgetCount(geojsonLayer("over", points(5001))), null);
  });

  it("does not convert a held-back layer, and converts it once the budget is lifted", async () => {
    const f = makeFakes();
    const sync = newSync(f);
    const big = geojsonLayer("big", points(5001));
    const small = geojsonLayer("small", points(3));

    sync.sync([big, small]);
    await f.flush();
    assert.equal(f.calls.geojsonLoads.length, 1, "only the small layer is converted");
    assert.equal(f.calls.dataSourcesAdded.length, 1);

    // Lifting the budget re-syncs on its own: no store change is needed.
    setGlobeGeoJsonBudget(null);
    await f.flush();
    assert.equal(f.calls.geojsonLoads.length, 2, "the held-back layer is now converted");

    // Turning it back on removes the layer from the globe again.
    const removed: unknown[] = [];
    f.viewer.dataSources.remove = ((ds: unknown) => removed.push(ds)) as never;
    setGlobeGeoJsonBudget({ ...DEFAULT_GLOBE_GEOJSON_BUDGET });
    await f.flush();
    assert.equal(removed.length, 1, "the over-budget layer's data source is torn down");
    assert.equal(f.calls.geojsonLoads.length, 2);
    sync.destroy();
  });

  it("stops watching the budget once the sync is destroyed", async () => {
    const f = makeFakes();
    const sync = newSync(f);
    sync.sync([geojsonLayer("big", points(5001))]);
    sync.destroy();
    setGlobeGeoJsonBudget(null);
    await f.flush();
    assert.equal(f.calls.geojsonLoads.length, 0);
  });

  it("lists a held-back visible layer in neither pending nor errors", async () => {
    const f = makeFakes();
    const sync = newSync(f);
    sync.sync([geojsonLayer("big", points(5001))]);
    await f.flush();
    assert.deepEqual(sync.getRenderStatus(), { pending: [], errors: [] });
    sync.destroy();
  });

  it("counts a collection once however often it is asked about", () => {
    const walks: number[] = [];
    setGlobeGeoJsonWalkObserver((visited) => walks.push(visited));
    const layer = geojsonLayer("small", points(50));
    for (let i = 0; i < 20; i++) {
      isCesiumSupportedLayerType(layer);
      globeGeoJsonOverBudgetCount(layer);
    }
    assert.deepEqual(walks, [50]);
    // A different collection is counted on its own.
    isCesiumSupportedLayerType(geojsonLayer("other", points(10)));
    assert.equal(walks.length, 2);
  });

  it("counts again after a new budget, and after the feature list changes", () => {
    const walks: number[] = [];
    setGlobeGeoJsonWalkObserver((visited) => walks.push(visited));
    const fc = points(10);
    isOverGlobeGeoJsonBudget(fc);
    setGlobeGeoJsonBudget({ maxFeatures: 5, maxVertices: 100 });
    assert.equal(isOverGlobeGeoJsonBudget(fc), true);
    assert.equal(walks.length, 2);
    fc.features.length = 4;
    assert.equal(isOverGlobeGeoJsonBudget(fc), false);
    assert.equal(walks.length, 3);
  });

  it("stops walking once a limit is passed", () => {
    const walks: number[] = [];
    setGlobeGeoJsonWalkObserver((visited) => walks.push(visited));
    // Ten 60,000-position lines: the second one passes 100,000.
    const heavy = collection(Array.from({ length: 10 }, () => line(60000)));
    assert.equal(isOverGlobeGeoJsonBudget(heavy), true);
    assert.deepEqual(walks, [2]);
    // Far over the feature limit: no feature is visited at all.
    walks.length = 0;
    assert.equal(isOverGlobeGeoJsonBudget(points(50000)), true);
    assert.deepEqual(walks, [0]);
  });

  it("leaves CZML, KML, imagery and 3D Tiles layers alone", () => {
    const huge = points(5001);
    const czml = createCzmlLayer({ name: "Track", url: "https://example.com/orbit.czml" });
    const kml = createCesiumKmlLayer({ name: "Document", url: "https://example.com/doc.kml" });
    const imagery = mkLayer({
      id: "xyz",
      type: "raster",
      source: { tiles: ["https://tiles.example.com/{z}/{x}/{y}.png"] },
    });
    const tileset = mkLayer({
      id: "tiles",
      type: "3d-tiles",
      source: { url: "https://tiles.example.com/root.json" },
    });
    const before = [czml, kml, imagery, tileset].map(isCesiumSupportedLayerType);
    setGlobeGeoJsonBudget(null);
    const after = [czml, kml, imagery, tileset].map(isCesiumSupportedLayerType);
    assert.deepEqual(before, after);
    assert.deepEqual(before, [true, true, true, true]);
    // Even when such a layer carries a collection over the budget.
    assert.equal(isCesiumSupportedLayerType({ ...czml, geojson: huge }), true);
    assert.equal(isCesiumSupportedLayerType({ ...kml, geojson: huge }), true);
    setGlobeGeoJsonBudget({ ...DEFAULT_GLOBE_GEOJSON_BUDGET });
    assert.equal(isCesiumSupportedLayerType({ ...czml, geojson: huge }), true);
    assert.equal(isCesiumSupportedLayerType({ ...kml, geojson: huge }), true);
    assert.equal(isCesiumSupportedLayerType({ ...imagery, geojson: huge }), true);
    assert.equal(globeGeoJsonOverBudgetCount({ ...czml, geojson: huge }), null);
  });
});
