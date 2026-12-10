/**
 * Applies the "Keep very large GeoJSON layers on the 2D map" setting to the 3D
 * globe's size budget at import time and on every change, so the first globe
 * sync already sees it. Imported for its side effect by `App.tsx`.
 */
import { DEFAULT_GLOBE_GEOJSON_BUDGET, setGlobeGeoJsonBudget } from "@geolibre/map";
import { useDesktopSettingsStore } from "../hooks/useDesktopSettings";

function applyBudget(keepLargeGeoJsonOn2d: boolean): void {
  setGlobeGeoJsonBudget(keepLargeGeoJsonOn2d ? { ...DEFAULT_GLOBE_GEOJSON_BUDGET } : null);
}

applyBudget(useDesktopSettingsStore.getState().desktopSettings.layout.keepLargeGeoJsonOn2d);
useDesktopSettingsStore.subscribe((state, previous) => {
  const next = state.desktopSettings.layout.keepLargeGeoJsonOn2d;
  if (next !== previous.desktopSettings.layout.keepLargeGeoJsonOn2d) applyBudget(next);
});
