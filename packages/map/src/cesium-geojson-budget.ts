import type { FeatureCollection, Geometry } from "geojson";

// A size budget for the GeoJSON the 3D globe will draw. Cesium turns every
// feature of a GeoJSON layer into entities, and a collection of 100k+ features
// exhausts the renderer's memory and freezes the tab. A collection over the
// budget is not converted: the globe treats it like a layer kind it cannot
// draw (it stays in the project and keeps drawing on the 2D map).
//
// The budget is off (`null`) until an app sets it, so a host that never calls
// `setGlobeGeoJsonBudget` keeps the globe's behaviour unchanged.

/** The most a GeoJSON collection may hold and still be drawn on the globe. */
export interface GlobeGeoJsonBudget {
  /** A collection with more features than this stays off the globe. */
  maxFeatures: number;
  /** A collection with more coordinate positions than this stays off the globe. */
  maxVertices: number;
}

/** A budget that keeps the globe responsive on a typical desktop machine. */
export const DEFAULT_GLOBE_GEOJSON_BUDGET: Readonly<GlobeGeoJsonBudget> = Object.freeze({
  maxFeatures: 5000,
  maxVertices: 100_000,
});

/** What was counted for one collection under one budget. */
interface BudgetCount {
  /** `features.length` when the count was taken; a changed length invalidates it. */
  length: number;
  /** The feature count (always exact: it is the array length). */
  features: number;
  /** Coordinate positions counted; a lower bound once `over` is set by the vertex limit. */
  vertices: number;
  over: boolean;
}

let budget: GlobeGeoJsonBudget | null = null;
// Counts are only valid for the budget they were taken under (the walk stops
// early at the limits), so changing the budget starts a fresh cache.
let counts = new WeakMap<object, BudgetCount>();
let walkObserver: ((featuresVisited: number) => void) | null = null;
const listeners = new Set<() => void>();

/** The active budget, or `null` when the globe draws collections of any size. */
export function getGlobeGeoJsonBudget(): Readonly<GlobeGeoJsonBudget> | null {
  return budget;
}

/**
 * Set the size budget for GeoJSON on the globe; `null` removes the limit.
 * Listeners (the globe's layer sync) are told when the budget actually changes,
 * so a layer already drawn is removed, or one held back is converted.
 *
 * @param next - The new budget, or `null` for no limit.
 */
export function setGlobeGeoJsonBudget(next: GlobeGeoJsonBudget | null): void {
  const normalized = next ? { maxFeatures: next.maxFeatures, maxVertices: next.maxVertices } : null;
  if (
    normalized?.maxFeatures === budget?.maxFeatures &&
    normalized?.maxVertices === budget?.maxVertices
  ) {
    return;
  }
  budget = normalized;
  counts = new WeakMap();
  for (const listener of [...listeners]) listener();
}

/**
 * Be told when the budget changes.
 *
 * @param listener - Called after each change.
 * @returns A function that removes the listener.
 */
export function onGlobeGeoJsonBudgetChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Test hook: called once per walk of a collection with the number of features
 * the walk visited, so a test can see memoization and the early exit.
 *
 * @param observer - The observer, or `null` to remove it.
 */
export function setGlobeGeoJsonWalkObserver(
  observer: ((featuresVisited: number) => void) | null,
): void {
  walkObserver = observer;
}

/**
 * Count the coordinate positions in a GeoJSON `coordinates` value without
 * visiting each position: a line, ring or point list contributes its length.
 */
function positionCount(coordinates: unknown): number {
  if (!Array.isArray(coordinates) || coordinates.length === 0) return 0;
  const first: unknown = coordinates[0];
  if (typeof first === "number") return 1;
  if (Array.isArray(first) && typeof first[0] === "number") return coordinates.length;
  let total = 0;
  for (const part of coordinates) total += positionCount(part);
  return total;
}

/** Positions in one geometry of any type, GeometryCollection members included. */
function geometryVertices(geometry: Geometry | null | undefined): number {
  if (!geometry) return 0;
  if (geometry.type === "GeometryCollection") {
    let total = 0;
    for (const member of geometry.geometries ?? []) total += geometryVertices(member);
    return total;
  }
  return positionCount((geometry as { coordinates?: unknown }).coordinates);
}

function countCollection(collection: FeatureCollection, limits: GlobeGeoJsonBudget): BudgetCount {
  const features = collection.features ?? [];
  const length = features.length;
  if (length > limits.maxFeatures) {
    walkObserver?.(0);
    return { length, features: length, vertices: 0, over: true };
  }
  let vertices = 0;
  let visited = 0;
  let over = false;
  for (const feature of features) {
    visited++;
    vertices += geometryVertices(feature?.geometry);
    if (vertices > limits.maxVertices) {
      over = true;
      break;
    }
  }
  walkObserver?.(visited);
  return { length, features: length, vertices, over };
}

/**
 * Whether a GeoJSON collection is over the budget (false when there is none).
 * The result is memoized per collection object, so the repeated calls from the
 * layer sync, the render status and every Layers panel row cost one walk; the
 * walk stops as soon as a limit is passed.
 *
 * @param collection - The collection to measure.
 */
export function isOverGlobeGeoJsonBudget(collection: FeatureCollection | undefined): boolean {
  return globeGeoJsonCount(collection)?.over ?? false;
}

/** The feature count of a collection that is over the budget, else `null`. */
export function overBudgetFeatureCount(collection: FeatureCollection | undefined): number | null {
  const count = globeGeoJsonCount(collection);
  return count?.over ? count.features : null;
}

function globeGeoJsonCount(collection: FeatureCollection | undefined): BudgetCount | null {
  if (!budget || !collection || typeof collection !== "object") return null;
  const length = collection.features?.length ?? 0;
  const cached = counts.get(collection);
  // A collection whose feature array grew or shrank in place is counted again.
  if (cached && cached.length === length) return cached;
  const fresh = countCollection(collection, budget);
  counts.set(collection, fresh);
  return fresh;
}
