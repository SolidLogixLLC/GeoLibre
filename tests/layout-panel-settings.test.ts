import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_DESKTOP_LAYOUT_SETTINGS,
  normalizeDesktopSettings,
} from "../apps/geolibre-desktop/src/hooks/useDesktopSettings";

// The Browser and Comments right panels used to be session-only: their Settings
// → Layout toggles moved the panel registry but nothing was persisted, so every
// launch reopened them (GeoLibre#1935). They are now layout settings like the
// Layers/Style panels, which means they have to round-trip through
// normalizeDesktopSettings and keep defaulting to on for existing users whose
// stored settings predate the keys.
describe("dockable panel layout settings", () => {
  it("defaults both dockable panels to visible", () => {
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.browserPanelVisible, true);
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.commentsPanelVisible, true);
  });

  it("keeps a disabled panel disabled across a load", () => {
    const layout = normalizeDesktopSettings({
      layout: { browserPanelVisible: false, commentsPanelVisible: false },
    }).layout;
    assert.equal(layout.browserPanelVisible, false);
    assert.equal(layout.commentsPanelVisible, false);
  });

  it("falls back to the defaults for settings saved before the keys existed", () => {
    const layout = normalizeDesktopSettings({
      layout: { layerPanelVisible: false, stylePanelVisible: true, toolbarLabels: true },
    }).layout;
    assert.equal(layout.layerPanelVisible, false);
    assert.equal(layout.browserPanelVisible, true);
    assert.equal(layout.commentsPanelVisible, true);
  });

  it("rejects non-boolean values from tampered storage", () => {
    const layout = normalizeDesktopSettings({
      layout: { browserPanelVisible: "no", commentsPanelVisible: 0 },
    }).layout;
    assert.equal(layout.browserPanelVisible, true);
    assert.equal(layout.commentsPanelVisible, true);
  });
});

// The compact Layers panel (#3045) is a per-user display choice, so it lives in
// the layout settings and must survive a reload without flipping existing users.
describe("compact layer list setting", () => {
  it("defaults to the compact list in this distribution (upstream defaults to full cards)", () => {
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.compactLayerList, true);
    assert.equal(normalizeDesktopSettings({ layout: {} }).layout.compactLayerList, true);
  });

  it("keeps compact mode on across a load", () => {
    const layout = normalizeDesktopSettings({ layout: { compactLayerList: true } }).layout;
    assert.equal(layout.compactLayerList, true);
  });

  it("rejects a non-boolean value from tampered storage", () => {
    const layout = normalizeDesktopSettings({ layout: { compactLayerList: "yes" } }).layout;
    assert.equal(layout.compactLayerList, DEFAULT_DESKTOP_LAYOUT_SETTINGS.compactLayerList);
  });
});

// The bottom panels sit under the map by default (#3157) so the side docks keep
// their full height; users can still switch back to full-width bottom panels.
describe("bottom panels under the map setting", () => {
  it("defaults to the under-map placement", () => {
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.bottomPanelsUnderMap, true);
    assert.equal(normalizeDesktopSettings({ layout: {} }).layout.bottomPanelsUnderMap, true);
  });

  it("keeps full-width bottom panels across a load", () => {
    const layout = normalizeDesktopSettings({ layout: { bottomPanelsUnderMap: false } }).layout;
    assert.equal(layout.bottomPanelsUnderMap, false);
  });

  it("rejects a non-boolean value from tampered storage", () => {
    const layout = normalizeDesktopSettings({ layout: { bottomPanelsUnderMap: "no" } }).layout;
    assert.equal(layout.bottomPanelsUnderMap, true);
  });
});

// "Layer groups as section headers": the normalizer must fall back to whatever
// the current default is when a stored settings object predates the key.
describe("layer group section headers setting", () => {
  it("is on by default in this distribution", () => {
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.layerGroupSections, true);
  });

  it("normalizes a stored settings object without the key to the current default", () => {
    const layout = normalizeDesktopSettings({
      layout: { layerPanelVisible: false },
    }).layout;
    assert.equal(layout.layerGroupSections, DEFAULT_DESKTOP_LAYOUT_SETTINGS.layerGroupSections);
  });

  it("keeps an explicit value across a load", () => {
    const onLayout = normalizeDesktopSettings({ layout: { layerGroupSections: true } }).layout;
    assert.equal(onLayout.layerGroupSections, true);
    const offLayout = normalizeDesktopSettings({ layout: { layerGroupSections: false } }).layout;
    assert.equal(offLayout.layerGroupSections, false);
  });

  it("rejects a non-boolean value from tampered storage", () => {
    const layout = normalizeDesktopSettings({
      layout: { layerGroupSections: "yes" },
    }).layout;
    assert.equal(layout.layerGroupSections, DEFAULT_DESKTOP_LAYOUT_SETTINGS.layerGroupSections);
  });
});

// "Keep very large GeoJSON layers on the 2D map": the globe's size budget.
describe("keep large GeoJSON on the 2D map setting", () => {
  it("is on by default in this distribution", () => {
    assert.equal(DEFAULT_DESKTOP_LAYOUT_SETTINGS.keepLargeGeoJsonOn2d, true);
    assert.equal(normalizeDesktopSettings({ layout: {} }).layout.keepLargeGeoJsonOn2d, true);
  });

  it("keeps an explicit value across a load", () => {
    const on = normalizeDesktopSettings({ layout: { keepLargeGeoJsonOn2d: true } }).layout;
    assert.equal(on.keepLargeGeoJsonOn2d, true);
    const off = normalizeDesktopSettings({ layout: { keepLargeGeoJsonOn2d: false } }).layout;
    assert.equal(off.keepLargeGeoJsonOn2d, false);
  });

  it("rejects a non-boolean value from tampered storage", () => {
    const layout = normalizeDesktopSettings({ layout: { keepLargeGeoJsonOn2d: "no" } }).layout;
    assert.equal(layout.keepLargeGeoJsonOn2d, DEFAULT_DESKTOP_LAYOUT_SETTINGS.keepLargeGeoJsonOn2d);
  });
});
