// A plugin's request to open Project > Print Layout with a few title-block and
// footer fields prefilled (`GeoLibreAppAPI.openPrintLayout`).
//
// The composer's open flag is toolbar React state and the dialog reads the
// project's `printLayout` once per mount, so the request goes through this small
// module instead of the store: the toolbar registers an opener (it owns the open
// flag and the palette's gates) and the dialog takes the pending patch and
// applies it through its own reducer. Pure and free of React, so it loads under
// node for tests.

import type { PrintLayoutConfig } from "@geolibre/core";
import { filterCommandsForPalette } from "./command-profile-gates";
import type { Command } from "./commands";
import type { UiProfileSettings } from "../hooks/useDesktopSettings";

/** The palette command id of Project > Print Layout. */
export const PRINT_LAYOUT_COMMAND_ID = "project.print-layout";

/** Longest title, subtitle or footer text a plugin may prefill. */
export const PRINT_LAYOUT_PREFILL_MAX_LENGTH = 1000;

/** The only fields a plugin may prefill. */
export const PRINT_LAYOUT_PREFILL_KEYS = [
  "title",
  "subtitle",
  "footerText",
  "showTitle",
  "showSubtitle",
  "showFooter",
] as const;

type PrefillKey = (typeof PRINT_LAYOUT_PREFILL_KEYS)[number];

const STRING_KEYS: ReadonlySet<PrefillKey> = new Set(["title", "subtitle", "footerText"]);

/** A patch to the composer's layout, as `printLayoutReducer`'s `setLayout` takes. */
export type PrintLayoutPatch = Partial<PrintLayoutConfig>;

/** Opens the composer when the deployment offers it; returns whether it did. */
export type PrintLayoutOpener = (patch: PrintLayoutPatch) => boolean;

/**
 * Validate a plugin's prefill against the whitelist.
 *
 * @param input - What the plugin passed: `undefined` or a plain object.
 * @returns A fresh object holding only the given keys, values unchanged. A key
 *   whose value is `undefined` counts as omitted.
 * @throws TypeError - For anything that is not a plain object, an unknown key, a
 *   string field that is not a string of at most 1000 characters, or a flag that
 *   is not a boolean.
 */
export function sanitizePrintLayoutPrefill(input: unknown): PrintLayoutPatch {
  if (input === undefined) return {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("openPrintLayout: the prefill must be an object");
  }
  const source = input as Record<string, unknown>;
  const patch: Record<string, string | boolean> = {};
  for (const key of Object.keys(source)) {
    if (!(PRINT_LAYOUT_PREFILL_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`openPrintLayout: unknown prefill field "${key}"`);
    }
    const value = source[key];
    if (value === undefined) continue;
    if (STRING_KEYS.has(key as PrefillKey)) {
      if (typeof value !== "string") {
        throw new TypeError(`openPrintLayout: "${key}" must be a string`);
      }
      if (value.length > PRINT_LAYOUT_PREFILL_MAX_LENGTH) {
        throw new TypeError(
          `openPrintLayout: "${key}" is longer than ${PRINT_LAYOUT_PREFILL_MAX_LENGTH} characters`,
        );
      }
    } else if (typeof value !== "boolean") {
      throw new TypeError(`openPrintLayout: "${key}" must be a boolean`);
    }
    patch[key] = value as string | boolean;
  }
  return patch as PrintLayoutPatch;
}

let opener: PrintLayoutOpener | null = null;
let pending: PrintLayoutPatch | null = null;
const listeners = new Set<() => void>();

/**
 * Register the one function that opens the composer (the toolbar's).
 *
 * @param next - The opener to register. Replaces any current one.
 * @returns A disposer that clears the opener, but only if it is still the
 *   registered one, so an older unmount cannot clear a newer registration.
 */
export function setPrintLayoutOpener(next: PrintLayoutOpener): () => void {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

/**
 * Ask the host to open the composer with a prefill.
 *
 * @param patch - A sanitised patch.
 * @returns False, recording nothing, when no opener is registered or the opener
 *   declines (the print layout is not offered here); true after the composer
 *   was opened and the patch handed to the dialog.
 */
export function requestPrintLayout(patch: PrintLayoutPatch): boolean {
  const open = opener;
  if (!open) return false;
  // Ask first: a mounted dialog applies the patch the moment it is notified, so
  // notifying before the opener has said yes would change the layout of a
  // deployment that does not offer the composer.
  if (!open(patch)) {
    pending = null;
    return false;
  }
  pending = patch;
  for (const listener of [...listeners]) listener();
  return true;
}

/**
 * Listen for a pending prefill (the dialog's subscription).
 *
 * @param listener - Called when a request is recorded.
 * @returns The unsubscribe function.
 */
export function subscribePrintLayoutPrefill(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Take the pending prefill, if any.
 *
 * @returns The patch, once; `null` when none is pending.
 */
export function takePendingPrintLayoutPrefill(): PrintLayoutPatch | null {
  const taken = pending;
  pending = null;
  return taken;
}

/**
 * Whether the command palette would offer Project > Print Layout.
 *
 * @param allowedCommands - The registry after the deployment capability and
 *   privilege filters (`allowedCommands` in the toolbar).
 * @param uiProfile - The active UI profile.
 * @param mobile - Whether the platform is mobile.
 * @param viewer - Whether the read-only viewer preset (`layout=viewer`) is active;
 *   it never offers the composer.
 * @returns True iff not in the viewer preset and `filterCommandsForPalette` keeps
 *   `project.print-layout`.
 */
export function isPrintLayoutOffered(
  allowedCommands: readonly { id: string }[],
  uiProfile: UiProfileSettings,
  mobile: boolean,
  viewer = false,
): boolean {
  if (viewer) return false;
  const command = allowedCommands.find((entry) => entry.id === PRINT_LAYOUT_COMMAND_ID);
  if (!command) return false;
  // The palette gate reads only `id`; the rest of the command is not needed here.
  return filterCommandsForPalette([command as Command], uiProfile, mobile).length > 0;
}
