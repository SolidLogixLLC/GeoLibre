import { render, screen, useAppStore } from "./helpers/dom";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";

// Loaded after the harness so its CSS imports and Vite globals are handled.
const { MapLegendPanel } =
  await import("../apps/geolibre-desktop/src/components/legend/MapLegendPanel");

/**
 * The panel mounts itself as a map control, so it renders nothing until an
 * engine accepts the control. This stand-in does only that: it attaches the
 * control's element to the document.
 */
const engine = {
  addControl: (control: { onAdd: () => HTMLElement }) => {
    document.body.append(control.onAdd());
    return true;
  },
  removeControl: () => {},
};

function mountLegend(legendNote: string) {
  const store = useAppStore.getState();
  store.newProject({ name: "Legend note" });
  const id = store.addGeoJsonLayer("Faults", { type: "FeatureCollection", features: [] });
  useAppStore.getState().setLayerStyle(id, { legendNote });
  const legend = useAppStore.getState().legend;
  useAppStore.getState().setLegend({ ...legend, panelVisible: true });
  return render(
    createElement(MapLegendPanel, {
      mapControllerRef: { current: engine as never },
      mapReadyGeneration: 0,
    }),
  );
}

describe("MapLegendPanel legend note", () => {
  it("draws the note as a muted line under the entry", () => {
    mountLegend("Dashed: location approximate");
    const note = screen.getByText("Dashed: location approximate");
    assert.equal(note.tagName, "P");
    assert.equal(note.getAttribute("title"), "Dashed: location approximate");
    assert.equal(note.classList.contains("text-muted-foreground"), true);
    assert.equal(note.classList.contains("italic"), true);
    assert.equal(screen.getByText("Faults").compareDocumentPosition(note) & 4, 4);
  });

  it("shows markup as text and creates no element from it", () => {
    const markup = '<img src=x onerror="alert(1)">';
    mountLegend(markup);
    assert.equal(screen.getByText(markup).tagName, "P");
    assert.equal(document.querySelectorAll("img").length, 0);
  });

  it("draws no note element for an empty note", () => {
    mountLegend("");
    assert.ok(screen.getByText("Faults"), "expected the entry itself to be drawn");
    assert.equal(document.querySelectorAll("p.italic").length, 0);
  });
});
