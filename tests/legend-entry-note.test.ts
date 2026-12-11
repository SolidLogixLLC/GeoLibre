import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createEmptyProject,
  DEFAULT_LAYER_STYLE,
  DEFAULT_LEGEND_CONFIG,
  extractLayerStyleEntries,
  extractStyleLibraryStyle,
  initialLayerStyle,
  parseLayerStylesFile,
  parseProject,
  sanitizeLayerStylePatch,
  serializeLayerStylesFile,
  serializeProject,
  SYMBOL_STYLE_KEYS,
  type GeoLibreLayer,
  type LayerStyle,
  type LegendConfig,
} from "@geolibre/core";
import {
  buildAutoLegend,
  serializeLegend,
  setLegendCustomEntry,
} from "../apps/geolibre-desktop/src/lib/auto-legend";
import {
  applyLegendConfig,
  buildLegend,
  LEGEND_NOTE_MAX_LENGTH,
  layerLegendNote,
} from "../apps/geolibre-desktop/src/lib/print-legend";
import {
  drawLayout,
  type LayoutOptions,
  type LegendEntry,
} from "../apps/geolibre-desktop/src/lib/print-layout";
import { geojsonLayer } from "./helpers/layer-fixtures";

const NOTE = "Dashed: location approximate";
const EN = { locale: "en" };

function config(over: Partial<LegendConfig> = {}): LegendConfig {
  return { ...DEFAULT_LEGEND_CONFIG, ...over };
}

function lineLayer(id: string, style: Partial<LayerStyle> = {}): GeoLibreLayer {
  return geojsonLayer({
    id,
    name: id,
    metadata: { geometryType: "line" },
    style: { ...DEFAULT_LAYER_STYLE, ...style },
  });
}

function sevenRules(): LayerStyle["vectorRules"] {
  return Array.from({ length: 7 }, (_, i) => ({
    id: `r${i.toString()}`,
    label: `Rule ${i.toString()}`,
    filter: `["==", ["get", "k"], "v${i.toString()}"]`,
    color: `#${(i + 1).toString(16).repeat(6)}`,
    isElse: false,
  }));
}

function ruleLayer(id: string, note: string): GeoLibreLayer {
  return lineLayer(id, {
    vectorStyleMode: "rule-based",
    vectorRules: sevenRules(),
    legendNote: note,
  });
}

function graduatedLayer(id: string, note: string): GeoLibreLayer {
  return geojsonLayer({
    id,
    name: id,
    metadata: { geometryType: "polygon" },
    style: {
      ...DEFAULT_LAYER_STYLE,
      vectorStyleMode: "graduated",
      vectorStyleProperty: "population",
      vectorStyleStops: [
        { value: 0, color: "#111111" },
        { value: 25000, color: "#222222" },
        { value: 8918925, color: "#333333" },
      ],
      legendNote: note,
    },
  });
}

function rasterLayer(id: string, note: string): GeoLibreLayer {
  return {
    id,
    name: id,
    type: "cog",
    source: { type: "raster" },
    visible: true,
    opacity: 1,
    style: { ...DEFAULT_LAYER_STYLE, legendNote: note },
    metadata: {
      rasterState: { mode: "single", colormap: "viridis", rescale: [[0, 3000]] },
    },
  } as GeoLibreLayer;
}

function withNote(note: unknown): GeoLibreLayer {
  return lineLayer("n", { legendNote: note as string });
}

describe("layerLegendNote", () => {
  it("reads nothing as an empty note", () => {
    assert.equal(layerLegendNote(withNote("")), "");
    const bare = lineLayer("bare");
    delete (bare.style as Partial<LayerStyle>).legendNote;
    assert.equal(layerLegendNote(bare), "");
    assert.equal(layerLegendNote(withNote(42)), "");
    assert.equal(layerLegendNote(withNote(null)), "");
  });

  it("turns control characters into spaces and collapses whitespace", () => {
    assert.equal(layerLegendNote(withNote("  a\n\tb  ")), "a b");
    assert.equal(layerLegendNote(withNote("x\u0007y")), "x y");
    assert.equal(layerLegendNote(withNote("x\u0085y\u009Fz\u007Fw")), "x y z w");
    assert.equal(layerLegendNote(withNote("   \n\t ")), "");
  });

  it("cuts past 200 code points with an ellipsis and never splits a surrogate pair", () => {
    const long = layerLegendNote(withNote("abcdefghij".repeat(25)));
    assert.equal(Array.from(long).length, LEGEND_NOTE_MAX_LENGTH);
    assert.equal(long.endsWith("…"), true);
    assert.equal(long.slice(0, 199), "abcdefghij".repeat(25).slice(0, 199));

    const exact = "x".repeat(LEGEND_NOTE_MAX_LENGTH);
    assert.equal(layerLegendNote(withNote(exact)), exact);

    // The emoji sits on the 199th-200th code points: kept whole or cut whole.
    const emojiAt199 = `${"a".repeat(198)}😀${"b".repeat(60)}`;
    const cut = layerLegendNote(withNote(emojiAt199));
    assert.equal(Array.from(cut).length, LEGEND_NOTE_MAX_LENGTH);
    assert.equal(cut, `${"a".repeat(198)}😀…`);
    assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("keeps markup as plain text", () => {
    assert.equal(layerLegendNote(withNote('<b>a & "b"</b>')), '<b>a & "b"</b>');
  });
});

describe("legendNote defaults and saving", () => {
  it("defaults to an empty string and is filled into a new layer's style", () => {
    assert.equal(DEFAULT_LAYER_STYLE.legendNote, "");
    assert.equal(initialLayerStyle().legendNote, "");
  });

  it("keeps a string through the sanitizer and drops a number", () => {
    assert.deepEqual(sanitizeLayerStylePatch({ legendNote: "n" }), { legendNote: "n" });
    assert.deepEqual(sanitizeLayerStylePatch({ legendNote: 5 }), {});
  });

  it("is saved with a full style but not with a symbol", () => {
    assert.equal((SYMBOL_STYLE_KEYS as readonly string[]).includes("legendNote"), false);
    const style = { ...DEFAULT_LAYER_STYLE, legendNote: NOTE };
    assert.equal(extractStyleLibraryStyle(style, "style").legendNote, NOTE);
    assert.equal("legendNote" in extractStyleLibraryStyle(style, "symbol"), false);
  });

  it("survives a project round trip, and an older project draws no note", () => {
    const project = createEmptyProject("Note");
    project.layers = [ruleLayer("faults", NOTE)];
    const reopened = parseProject(serializeProject(project));
    assert.equal(reopened.layers[0]?.style.legendNote, NOTE);
    assert.equal(buildAutoLegend(reopened.layers, config(), EN)[0]?.note, NOTE);
    assert.equal(buildLegend(reopened.layers)[0]?.note, NOTE);

    const older = JSON.parse(serializeProject(project)) as {
      layers: Array<{ style: Record<string, unknown> }>;
    };
    delete older.layers[0]?.style.legendNote;
    const parsed = parseProject(JSON.stringify(older));
    assert.equal(parsed.layers[0]?.style.legendNote, "");
    assert.equal("note" in buildAutoLegend(parsed.layers, config(), EN)[0]!, false);
    assert.equal("note" in buildLegend(parsed.layers)[0]!, false);
  });

  it("survives a style file round trip", () => {
    const entries = extractLayerStyleEntries([lineLayer("faults", { legendNote: NOTE })]);
    const [parsed] = parseLayerStylesFile(serializeLayerStylesFile(entries));
    assert.equal(parsed?.kind === "vector" && parsed.style.legendNote, NOTE);
  });
});

describe("on-map legend note", () => {
  it("adds the note without changing the rows of a rule-based layer", () => {
    const [noted] = buildAutoLegend([ruleLayer("a", NOTE)], config(), EN);
    const [plain] = buildAutoLegend([ruleLayer("a", "")], config(), EN);
    assert.equal(noted?.note, NOTE);
    assert.equal(noted?.rows.length, 7);
    assert.deepEqual(noted?.rows, plain?.rows);
  });

  it("carries the note for graduated, single-symbol and raster layers", () => {
    const entries = buildAutoLegend(
      [
        rasterLayer("ras", "Metres above sea level"),
        graduatedLayer("grad", "Per census tract"),
        lineLayer("single", { legendNote: "One line" }),
      ],
      config(),
      { ...EN, resolveColormapColors: () => ["#000000", "#ffffff"] },
    );
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("ras")?.note, "Metres above sea level");
    assert.equal(byId.get("grad")?.note, "Per census tract");
    assert.equal(byId.get("single")?.note, "One line");
  });

  it("shows the normalised note, not the stored text", () => {
    const [entry] = buildAutoLegend([lineLayer("a", { legendNote: "  a\n b  " })], config(), EN);
    assert.equal(entry?.note, "a b");
  });

  it("keeps the note on a customized layer entry and gives a standalone section none", () => {
    const layer = lineLayer("a", { legendNote: NOTE });
    let cfg = setLegendCustomEntry(config(), "a", { items: [{ label: "Hand", color: "#112233" }] });
    cfg = setLegendCustomEntry(cfg, "custom:free", {
      title: "Free",
      items: [{ label: "Free", color: "#445566" }],
    });
    const entries = buildAutoLegend([layer], cfg, EN);
    const custom = entries.find((entry) => entry.id === "a");
    const standalone = entries.find((entry) => entry.id === "custom:free");
    assert.equal(custom?.custom, true);
    assert.equal(custom?.note, NOTE);
    assert.equal(standalone?.standalone, true);
    assert.equal("note" in standalone!, false);
  });

  it("leaves no note key on a layer with an empty note", () => {
    const [entry] = buildAutoLegend([lineLayer("a")], config(), EN);
    assert.equal("note" in entry!, false);
  });

  it("writes the note to the JSON export, and omits it when empty or hidden", () => {
    const layers = [lineLayer("plain"), lineLayer("noted", { legendNote: NOTE })];
    const entries = buildAutoLegend(layers, config(), EN);
    const exported = JSON.parse(serializeLegend(entries, "Legend")) as {
      entries: Array<{ title: string; note?: string }>;
    };
    const byTitle = new Map(exported.entries.map((entry) => [entry.title, entry]));
    assert.equal(byTitle.get("noted")?.note, NOTE);
    assert.equal("note" in byTitle.get("plain")!, false);

    const hidden = buildAutoLegend(layers, config({ overrides: { noted: { hidden: true } } }), EN);
    const afterHide = JSON.parse(serializeLegend(hidden, "Legend")) as {
      entries: Array<{ title: string }>;
    };
    assert.deepEqual(
      afterHide.entries.map((entry) => entry.title),
      ["plain"],
    );
  });
});

describe("print legend note data", () => {
  it("carries the note on single-swatch and multi-swatch entries", () => {
    const built = buildLegend([
      lineLayer("single", { legendNote: "One line" }),
      graduatedLayer("grad", "Per tract"),
    ]);
    const byId = new Map(built.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("single")?.note, "One line");
    assert.equal(byId.get("grad")?.note, "Per tract");
    const applied = applyLegendConfig(built, config());
    const appliedById = new Map(applied.map((entry) => [entry.id, entry]));
    assert.equal(appliedById.get("single")?.note, "One line");
    assert.equal(appliedById.get("grad")?.note, "Per tract");
  });

  it("samples the same swatches with and without the note", () => {
    const [noted] = buildLegend([ruleLayer("a", NOTE)]);
    const [plain] = buildLegend([ruleLayer("a", "")]);
    assert.equal(noted?.note, NOTE);
    assert.equal(noted?.swatches.length, plain?.swatches.length);
    assert.deepEqual(
      noted?.swatches.map((swatch) => swatch.color),
      plain?.swatches.map((swatch) => swatch.color),
    );
    assert.ok((noted?.swatches.length ?? 0) <= 6);
  });

  it("drops a hidden entry and an entry whose every swatch is hidden, with the note", () => {
    const built = buildLegend([
      graduatedLayer("grad", "Per tract"),
      lineLayer("x", { legendNote: "N" }),
    ]);
    const hiddenEntry = applyLegendConfig(built, config({ overrides: { x: { hidden: true } } }));
    assert.deepEqual(
      hiddenEntry.map((entry) => entry.id),
      ["grad"],
    );
    const allSwatchesHidden = applyLegendConfig(
      built,
      config({
        overrides: {
          "grad::0": { hidden: true },
          "grad::1": { hidden: true },
          "grad::2": { hidden: true },
        },
      }),
    );
    assert.deepEqual(
      allSwatchesHidden.map((entry) => entry.id),
      ["x"],
    );
  });

  it("leaves no note key on a note-less entry", () => {
    const built = buildLegend([lineLayer("a"), graduatedLayer("g", "")]);
    for (const entry of [...built, ...applyLegendConfig(built, config())]) {
      assert.equal("note" in entry, false, entry.id);
    }
  });
});

/** A recording stand-in for a 2D canvas: text with its font, and the box corners. */
function recordingCanvas() {
  const fills: { text: string; x: number; y: number; font: string }[] = [];
  const arcs: number[][] = [];
  const state: Record<string, unknown> = { textAlign: "start", textBaseline: "alphabetic" };
  const ctx = new Proxy(state, {
    get(target, prop) {
      if (prop === "measureText") return (text: string) => ({ width: text.length * 5 });
      if (prop === "fillText") {
        return (text: string, x: number, y: number) =>
          fills.push({ text, x, y, font: String(target.font) });
      }
      if (prop === "arcTo") return (...args: number[]) => arcs.push(args);
      if (typeof prop === "symbol") return undefined;
      if (prop in target) return target[prop as string];
      return () => {};
    },
    set(target, prop, value) {
      target[prop as string] = value;
      return true;
    },
  });
  const canvas = { width: 400, height: 400, getContext: () => ctx } as unknown as HTMLCanvasElement;
  return {
    canvas,
    fills,
    /** Size of the (only) rounded legend box. */
    box: () => ({ w: arcs[0]![0]! - arcs[3]![0]!, h: arcs[0]![3]! - arcs[0]![1]! }),
  };
}

function layoutOptions(legend: LegendEntry[], over: Partial<LayoutOptions> = {}): LayoutOptions {
  return {
    title: "Map",
    subtitle: "",
    paperSize: "a4",
    orientation: "landscape",
    showTitle: true,
    showLegend: true,
    showScaleBar: false,
    showNorthArrow: false,
    showFooter: false,
    footerText: "",
    legend,
    legendTitle: "Legend",
    legendGroupByLayer: true,
    metersPerPixel: 0,
    bearingDeg: 0,
    mapImage: null,
    mapImageWidth: 0,
    mapImageHeight: 0,
    legendFormatNote: (count) => `+${count.toString()} more`,
    ...over,
  };
}

function draw(legend: LegendEntry[], over: Partial<LayoutOptions> = {}) {
  const rec = recordingCanvas();
  drawLayout(rec.canvas, layoutOptions(legend, over));
  return rec;
}

const isNoteFont = (font: string) => font.startsWith("italic");

function classes(id: string, count: number, note?: string): LegendEntry {
  return {
    id,
    name: id,
    swatches: Array.from({ length: count }, (_, i) => ({
      color: "#00aa00",
      label: `${id}-${i.toString()}`,
    })),
    ...(note ? { note } : {}),
  };
}

describe("print legend note drawing", () => {
  it("draws the note muted after the entry's last label and before the next entry", () => {
    const { fills } = draw([classes("a", 3, NOTE), classes("b", 2)]);
    const texts = fills.map((f) => f.text);
    const last = texts.indexOf("a-2");
    const next = texts.indexOf("b");
    assert.ok(last > 0 && next > last);
    const between = fills.slice(last + 1, next);
    assert.ok(between.length > 0, "expected the note between the entries");
    assert.ok(between.every((f) => isNoteFont(f.font)));
    assert.equal(between.map((f) => f.text).join(" "), NOTE);
    // Indented to the class-label column, like the labels above it.
    const label = fills[last]!;
    assert.ok(between.every((f) => f.x === label.x));
  });

  it("wraps a long note to three lines, the third ending in an ellipsis", () => {
    const long = Array.from({ length: 30 }, (_, i) => `word${i.toString()}`)
      .join(" ")
      .slice(0, 150);
    assert.equal(long.length, 150);
    const { fills } = draw([classes("a", 2, long)]);
    const lines = fills.filter((f) => isNoteFont(f.font));
    assert.equal(lines.length, 3);
    assert.equal(lines[2]!.text.endsWith("…"), true);
    assert.equal(lines[0]!.text.endsWith("…"), false);
  });

  it("wraps a note that fits in three lines without an ellipsis", () => {
    const { fills } = draw([classes("a", 2, NOTE)]);
    const lines = fills.filter((f) => isNoteFont(f.font));
    assert.deepEqual(
      lines.map((f) => f.text),
      ["Dashed: location", "approximate"],
    );
  });

  it("cuts a single word wider than the line with an ellipsis", () => {
    const { fills } = draw([classes("a", 2, "x".repeat(60))]);
    const lines = fills.filter((f) => isNoteFont(f.font));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.text.endsWith("…"), true);
    assert.ok(lines[0]!.text.length < 60);
  });

  it("makes the box taller with a note than without", () => {
    const withNoteBox = draw([classes("a", 2, NOTE)]).box();
    const without = draw([classes("a", 2)]).box();
    assert.ok(withNoteBox.h > without.h);
  });

  it("draws the note with groupByLayer off, and for a single-swatch entry", () => {
    const flat = draw([classes("a", 3, NOTE)], { legendGroupByLayer: false });
    assert.equal(flat.fills.filter((f) => isNoteFont(f.font)).length, 2);
    const single = draw([{ id: "s", name: "Roads", swatches: [{ color: "#f00" }], note: NOTE }]);
    assert.equal(single.fills.filter((f) => isNoteFont(f.font)).length, 2);
  });

  it("never splits a note when the legend is cut, and counts swatch rows only", () => {
    let sawCutInsideNote = false;
    for (let n = 1; n <= 80; n += 1) {
      const noted: LegendEntry = {
        id: "q",
        name: "Q",
        swatches: [{ color: "#f00", label: "Q" }],
        note: NOTE,
      };
      const entries = [classes("p", n), noted, classes("z", 1)];
      const { fills } = draw(entries);
      const noteLines = fills.filter((f) => isNoteFont(f.font)).length;
      assert.ok(
        noteLines === 0 || noteLines === 2,
        `n=${n.toString()} drew ${noteLines.toString()} note lines`,
      );
      const texts = fills.map((f) => f.text);
      const drawnClasses = texts.filter((t) => /^[pz]-\d+$/.test(t) || t === "Q").length;
      const more = texts.find((t) => t.startsWith("+") && t.endsWith("more"));
      const total = n + 2;
      if (drawnClasses < total) {
        assert.equal(more, `+${(total - drawnClasses).toString()} more`, `n=${n.toString()}`);
      } else {
        assert.equal(more, undefined);
      }
      if (texts.includes("Q") && noteLines === 0) sawCutInsideNote = true;
    }
    assert.ok(sawCutInsideNote, "expected a cut right after the noted entry's swatch row");
  });

  it("passes markup to fillText verbatim", () => {
    const markup = '<b>a & "b"</b>';
    const { fills } = draw([classes("a", 2, markup)]);
    const text = fills
      .filter((f) => isNoteFont(f.font))
      .map((f) => f.text)
      .join(" ");
    assert.equal(text, markup);
  });

  it("draws a legend with no note exactly as before the note existed", () => {
    // Recorded from the base commit (print-layout.ts at d48008a7), same canvas.
    const { fills, box } = draw([
      { id: "a", name: "Roads", swatches: [{ color: "#ff0000" }] },
      {
        id: "b",
        name: "Soils",
        swatches: [
          { color: "#111111", label: "Clay" },
          { color: "#222222", label: "Sand" },
          { color: "#333333", label: "Silt" },
        ],
      },
    ]);
    assert.deepEqual(
      fills.map((f) => [f.text, f.x, f.y]),
      [
        ["Map", 200, 38],
        ["Created with GeoLibre", 20, 374.72],
        ["Legend", 33.6, 71.6],
        ["Roads", 45.6, 83.17999999999999],
        ["Soils", 33.6, 93.58],
        ["Clay", 45.6, 103.98],
        ["Sand", 45.6, 114.38000000000001],
        ["Silt", 45.6, 124.78000000000002],
      ],
    );
    assert.deepEqual(box(), { w: 76.2 - 28, h: 133.2 - 58 });
  });
});
