import {
  geocodeForward,
  resolveGeocoderConfig,
  useAppStore,
  type GeoLibreLayer,
} from "@geolibre/core";
import type { MapEngine } from "@geolibre/map";
import {
  type GeoLibreSearchProvider,
  getSearchProvidersSnapshot,
  subscribeSearchProviders,
} from "@geolibre/plugins";
import { Layers, MapPin, MapPinned, Table2 } from "lucide-react";
import { type RefObject, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { RankedCommand } from "../../lib/commands";
import { notify } from "../../lib/notify";
import {
  type PaletteSearchOptions,
  paletteFeatureResults,
  paletteLayerResults,
  palettePlaceResult,
  paletteProviderResults,
} from "../../lib/palette-search";
import {
  flyToGeocodeMatch,
  pickProviderResult,
  selectAndFitLayer,
  selectFeatureMatch,
} from "../../lib/search-actions";
import { querySearchProviders } from "../../lib/search-providers";

/**
 * The plugin search providers the palette asks, the way the Layers panel's
 * search box does: the live list, a way to follow it, and the query itself.
 */
export interface PaletteProviderSearch {
  /** The providers registered now. The array identity changes only when one is (un)registered. */
  snapshot: () => readonly GeoLibreSearchProvider[];
  /**
   * Call `listener` whenever a provider is registered or unregistered.
   *
   * @param listener - Called after each such change.
   * @returns A function that stops listening.
   */
  subscribe: (listener: () => void) => () => void;
  /**
   * Ask `providers` about `query` and return their results as palette rows.
   * A provider that throws, rejects or is slow loses only its own group.
   *
   * @param providers - The providers to ask (from `snapshot`).
   * @param query - The trimmed query.
   * @param signal - Aborted when a newer query replaces this one.
   * @returns The rows, none when no provider answered.
   */
  query: (
    providers: readonly GeoLibreSearchProvider[],
    query: string,
    signal: AbortSignal,
  ) => Promise<RankedCommand[]>;
}

/**
 * The palette's search beyond commands, in two halves. `instant` (the matching
 * layers and the place search row) is cheap and runs on every keystroke, so the
 * place row always names the query as typed. `deferred` (the attribute scan)
 * is capped but not free, so the palette runs it after a short pause in typing,
 * like the Layers panel search box. Plugin search providers are asked after the
 * same pause, through `providers`, and answer asynchronously.
 */
export interface PaletteSearch {
  instant: (query: string) => RankedCommand[];
  deferred: (query: string) => RankedCommand[];
  /** The plugin search providers; omit when the palette has none to ask. */
  providers?: PaletteProviderSearch;
  /**
   * Call `listener` whenever what the search reads changes: a layer's data,
   * name, visibility or field visibility, or a group's visibility. The palette
   * subscribes only while it is open, so it can drop stale rows and rescan.
   *
   * @param listener - Called after each such change.
   * @returns A function that stops listening.
   */
  subscribe: (listener: () => void) => () => void;
}

/** The project's layers and groups as of now: the palette reads them per query. */
function currentLayers(): { layers: GeoLibreLayer[]; groups: PaletteSearchOptions["groups"] } {
  const state = useAppStore.getState();
  return { layers: state.layers, groups: state.layerGroups };
}

/**
 * Build the command palette's layer, feature, plugin provider and place results, wired to the
 * same actions as the Layers panel: a layer is selected and framed like its
 * Zoom to layer button, a feature is selected and framed like a search row or
 * an attribute-table pick, a plugin provider's result is framed and handed to
 * its provider like a pick in the Layers panel, and a place is geocoded through
 * the configured provider and framed. The store is read per query rather than subscribed to,
 * so layer edits never re-render the palette.
 *
 * @param mapControllerRef - The map engine the results move.
 * @returns The two search halves the palette merges with its commands.
 */
export function usePaletteSearch(mapControllerRef: RefObject<MapEngine | null>): PaletteSearch {
  const { t } = useTranslation();
  // Only the latest place pick may move the map: an earlier lookup that
  // resolves after a newer one is dropped.
  const latestPlaceRequest = useRef(0);

  return useMemo(() => {
    const searchPlace = (query: string) => {
      const engine = mapControllerRef.current;
      if (!engine) return;
      const request = ++latestPlaceRequest.current;
      const loadCount = useAppStore.getState().projectLoadCount;
      // A lookup acts only while it is still the latest pick, on the same map
      // engine and the same open project as when it was sent.
      const current = () =>
        request === latestPlaceRequest.current &&
        mapControllerRef.current === engine &&
        useAppStore.getState().projectLoadCount === loadCount;
      const config = resolveGeocoderConfig(useAppStore.getState().preferences.geocoding);
      geocodeForward(query, { config, limit: 1 }).then(
        (matches) => {
          if (!current()) return;
          const match = matches[0];
          if (!match) {
            notify.info(t("commandPalette.placeNotFound", { query }));
            return;
          }
          flyToGeocodeMatch(engine, match);
          notify.info(t("commandPalette.placeClosestMatch", { name: match.displayName }));
        },
        () => {
          if (current()) notify.error(t("layers.searchPlacesError"));
        },
      );
    };

    const options: PaletteSearchOptions = {
      actions: {
        openLayer: (layerId) => {
          const failure = selectAndFitLayer(mapControllerRef.current, layerId);
          if (failure === "missing" || failure === null) return;
          const name = useAppStore.getState().layers.find((layer) => layer.id === layerId)?.name;
          notify.info(
            failure === "outsideMapCrs"
              ? t("layers.zoomToLayerOutsideMapCrs", { name })
              : t("layers.zoomToLayerUnknownExtent", { name }),
          );
        },
        openFeature: (match) => {
          selectFeatureMatch(mapControllerRef.current, match);
        },
        searchPlace,
        openProviderResult: (providerId, result) => {
          pickProviderResult(mapControllerRef.current, providerId, result);
        },
      },
      labels: {
        layersGroup: t("commandPalette.layersGroup"),
        featuresGroup: (layer, partial) =>
          partial
            ? t("commandPalette.featuresGroupPartial", { layer })
            : t("commandPalette.featuresGroup", { layer }),
        placesGroup: t("commandPalette.placesGroup"),
        searchPlace: (query) => t("commandPalette.searchPlace", { query }),
      },
      icons: { layer: Layers, feature: Table2, place: MapPin, provider: MapPinned },
    };

    return {
      instant: (query) => {
        const { layers } = currentLayers();
        return [
          ...paletteLayerResults(layers, query, options),
          ...palettePlaceResult(query, options),
        ];
      },
      deferred: (query) => {
        const { layers, groups } = currentLayers();
        return paletteFeatureResults(layers, query, { ...options, groups });
      },
      providers: {
        snapshot: () => getSearchProvidersSnapshot().providers,
        subscribe: subscribeSearchProviders,
        query: async (providers, query, signal) =>
          paletteProviderResults(await querySearchProviders(providers, query, signal), options),
      },
      subscribe: (listener) =>
        useAppStore.subscribe((state, previous) => {
          if (state.layers !== previous.layers || state.layerGroups !== previous.layerGroups) {
            listener();
          }
        }),
    };
  }, [mapControllerRef, t]);
}
