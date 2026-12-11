import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createPropertyExpression,
  latest as maplibreStyleSpec,
  validateStyleMin,
} from "@maplibre/maplibre-gl-style-spec";
import {
  createEmptyProject,
  DEFAULT_LAYER_STYLE,
  parseProject,
  sanitizeLayerStylePatch,
  SYMBOL_STYLE_KEYS,
  serializeProject,
  type GeoLibreLayer,
  type LayerStyle,
} from "@geolibre/core";
import { fillOutlineDrawn, linePaint, withPaintResets } from "../packages/map/src/style-mapper";

const CERTAINTY_DASH = [
  "match",
  ["get", "certainty"],
  "approximate",
  ["literal", [2, 2]],
  ["literal", [1, 0]],
];

function style(patch: Partial<LayerStyle> = {}): LayerStyle {
  return { ...DEFAULT_LAYER_STYLE, ...patch };
}

function dashOf(patch: Partial<LayerStyle>): unknown {
  return (linePaint(style(patch), 1) as Record<string, unknown>)["line-dasharray"];
}

describe("strokeDashExpression", () => {
  it("emits the expression as a data-driven line-dasharray that the style spec accepts", () => {
    const expression = JSON.stringify(CERTAINTY_DASH);
    const paint = linePaint(style({ strokeDashExpression: expression }), 1);
    assert.deepEqual((paint as Record<string, unknown>)["line-dasharray"], CERTAINTY_DASH);

    const result = createPropertyExpression(
      CERTAINTY_DASH as never,
      "paint_line.line-dasharray",
      maplibreStyleSpec.paint_line["line-dasharray"] as never
    );
    assert.equal(
      result.result,
      "success",
      result.result === "error" ? JSON.stringify(result.value) : "valid line-dasharray"
    );

    const errors = validateStyleMin({
      version: 8,
      sources: {
        faults: {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        },
      },
      layers: [{ id: "faults-line", type: "line", source: "faults", paint }],
    } as never);
    assert.deepEqual(
      errors.map((error) => error.message),
      []
    );
  });

  it("wins over strokeDash, falls back on bad text, and is absent when unset", () => {
    assert.deepEqual(
      dashOf({
        strokeDash: [4, 4],
        strokeDashExpression: JSON.stringify(CERTAINTY_DASH),
      }),
      CERTAINTY_DASH
    );
    assert.deepEqual(dashOf({ strokeDash: [4, 4], strokeDashExpression: "not json" }), [4, 4]);
    assert.deepEqual(dashOf({ strokeDash: [4, 4], strokeDashExpression: '"literal"' }), [4, 4]);
    assert.equal(dashOf({ strokeDashExpression: "" }), undefined);
    assert.equal(dashOf({}), undefined);
  });

  it("leaves linePaint byte-identical when the expression is empty or absent", () => {
    const absent = { ...DEFAULT_LAYER_STYLE } as Partial<LayerStyle>;
    delete absent.strokeDashExpression;
    assert.deepEqual(
      linePaint(absent as LayerStyle, 0.5),
      linePaint(style({ strokeDashExpression: "" }), 0.5)
    );
  });

  it("counts as dashed for the polygon hairline", () => {
    assert.equal(fillOutlineDrawn(style()), true);
    assert.equal(
      fillOutlineDrawn(style({ strokeDashExpression: JSON.stringify(CERTAINTY_DASH) })),
      false
    );
    assert.equal(fillOutlineDrawn(style({ strokeDashExpression: "not json" })), true);
  });

  it("resets line-dasharray on update once the expression is cleared", () => {
    const withExpression = withPaintResets(
      "line",
      linePaint(style({ strokeDashExpression: JSON.stringify(CERTAINTY_DASH) }), 1)
    );
    assert.deepEqual(withExpression["line-dasharray"], CERTAINTY_DASH);
    const cleared = withPaintResets("line", linePaint(style(), 1));
    assert.equal(cleared["line-dasharray"], null);
  });

  it("defaults to empty text and is carried by symbol presets and style patches", () => {
    assert.equal(DEFAULT_LAYER_STYLE.strokeDashExpression, "");
    assert.ok((SYMBOL_STYLE_KEYS as readonly string[]).includes("strokeDashExpression"));
    const text = JSON.stringify(CERTAINTY_DASH);
    assert.equal(
      sanitizeLayerStylePatch({ strokeDashExpression: text }).strokeDashExpression,
      text
    );
    assert.equal(
      "strokeDashExpression" in sanitizeLayerStylePatch({ strokeDashExpression: 3 }),
      false
    );
  });

  it("survives a project round trip, and an older project parses with an empty default", () => {
    const text = JSON.stringify(CERTAINTY_DASH);
    const project = createEmptyProject("Dash");
    const layer = {
      id: "faults",
      name: "Faults",
      type: "geojson",
      source: {},
      visible: true,
      opacity: 1,
      metadata: {},
      style: style({ strokeDashExpression: text }),
    } as unknown as GeoLibreLayer;
    project.layers = [layer];
    const reopened = parseProject(serializeProject(project));
    assert.equal(reopened.layers[0]?.style.strokeDashExpression, text);

    const older = JSON.parse(serializeProject(project)) as {
      layers: Array<{ style: Record<string, unknown> }>;
    };
    delete older.layers[0]?.style.strokeDashExpression;
    const parsedOlder = parseProject(JSON.stringify(older));
    assert.equal(parsedOlder.layers[0]?.style.strokeDashExpression, "");
  });
});
