import { useAppStore } from "@geolibre/core";
import type { GeoLibreLayerBadge } from "@geolibre/plugins";
import { create } from "zustand";

const BADGE_KINDS: readonly GeoLibreLayerBadge["kind"][] = [
  "lock",
  "info",
  "ok",
  "warning",
  "error",
];
const MAX_LABEL_LENGTH = 120;

interface PluginLayerBadgeState {
  /** The badge each layer shows on its Layers panel row, by layer id. */
  badges: Readonly<Record<string, GeoLibreLayerBadge>>;
}

/**
 * Plugin badges for the Layers panel rows. Session state only: nothing here is
 * read by the project serializer, so no badge is saved, shared or exported.
 */
export const usePluginLayerBadgeStore = create<PluginLayerBadgeState>(() => ({ badges: {} }));

let unsubscribeLayerWatch: (() => void) | null = null;

/**
 * Check a plugin's badge before it reaches the panel.
 *
 * @param badge - The plugin's badge.
 * @returns A copy with the label trimmed.
 */
export function validateLayerBadge(badge: unknown): GeoLibreLayerBadge {
  if (typeof badge !== "object" || badge === null || Array.isArray(badge)) {
    throw new TypeError("setLayerBadge: the badge must be an object with a kind and a label.");
  }
  const { kind, label } = badge as { kind?: unknown; label?: unknown };
  if (!BADGE_KINDS.includes(kind as GeoLibreLayerBadge["kind"])) {
    throw new TypeError(`setLayerBadge: kind must be one of ${BADGE_KINDS.join(", ")}.`);
  }
  const trimmed = typeof label === "string" ? label.trim() : "";
  if (trimmed.length === 0 || trimmed.length > MAX_LABEL_LENGTH) {
    throw new TypeError(
      `setLayerBadge: label must be a string of 1 to ${MAX_LABEL_LENGTH} characters.`,
    );
  }
  return { kind: kind as GeoLibreLayerBadge["kind"], label: trimmed };
}

// A badge belongs to its layer in the open project. It is dropped when the
// layer leaves the store, however it went (the Layers panel, undo, a plugin),
// and when another project opens, so a stale mark never lands on a new layer
// that reuses the id.
function dropBadgesWithTheirLayers(): void {
  if (unsubscribeLayerWatch) return;
  let generation = useAppStore.getState().projectGeneration;
  unsubscribeLayerWatch = useAppStore.subscribe((state, previous) => {
    const projectChanged = state.projectGeneration !== generation;
    generation = state.projectGeneration;
    if (!projectChanged && state.layers === previous.layers) return;
    const current = usePluginLayerBadgeStore.getState().badges;
    if (Object.keys(current).length === 0) return;
    const layerIds = new Set(state.layers.map((layer) => layer.id));
    const kept = projectChanged
      ? {}
      : Object.fromEntries(Object.entries(current).filter(([layerId]) => layerIds.has(layerId)));
    if (Object.keys(kept).length !== Object.keys(current).length) {
      usePluginLayerBadgeStore.setState({ badges: kept });
    }
  });
}

/**
 * The plugin API's `setLayerBadge`.
 *
 * @param layerId - A layer in the store.
 * @param badge - The badge to show, or null to clear it.
 * @returns False when there is no such layer.
 */
export function setPluginLayerBadge(layerId: string, badge: GeoLibreLayerBadge | null): boolean {
  const validated = badge === null ? null : validateLayerBadge(badge);
  if (!useAppStore.getState().layers.some((candidate) => candidate.id === layerId)) return false;
  dropBadgesWithTheirLayers();
  const { badges } = usePluginLayerBadgeStore.getState();
  if (validated === null) {
    if (layerId in badges) {
      const { [layerId]: _cleared, ...rest } = badges;
      usePluginLayerBadgeStore.setState({ badges: rest });
    }
    return true;
  }
  usePluginLayerBadgeStore.setState({ badges: { ...badges, [layerId]: validated } });
  return true;
}
