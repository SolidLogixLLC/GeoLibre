import { act, fireEvent, render, screen, stubLayout, waitFor } from "./helpers/dom";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createElement, useRef } from "react";
import type { MapEngine } from "@geolibre/map";
import type { GeoLibreSearchProvider, GeoLibreSearchResult } from "@geolibre/plugins";
import type { Command } from "../apps/geolibre-desktop/src/lib/commands";

// Loaded after the harness so its CSS imports and Vite globals are handled.
const { CommandPalette } = await import(
  "../apps/geolibre-desktop/src/components/command/CommandPalette"
);
const { usePaletteSearch } = await import(
  "../apps/geolibre-desktop/src/hooks/toolbar/usePaletteSearch"
);
const { __resetSearchProviderRegistryForTests, registerSearchProvider } = await import(
  "../packages/plugins/src/search-provider-registry"
);

afterEach(() => __resetSearchProviderRegistryForTests());

/** A map engine that records what a pick asks of it. */
function fakeEngine(zoom = 5) {
  const calls: string[] = [];
  const engine = {
    kind: "maplibre",
    readView: () => ({ center: [0, 0], zoom }),
    flyTo: (camera: { center: [number, number]; zoom: number }) => {
      calls.push(`flyTo:${JSON.stringify(camera.center)}@${camera.zoom}`);
    },
    fitBounds: (bounds: number[]) => {
      calls.push(`fitBounds:${JSON.stringify(bounds)}`);
    },
  } as unknown as MapEngine;
  return { engine, calls };
}

function result(id: string, patch: Partial<GeoLibreSearchResult> = {}): GeoLibreSearchResult {
  return { id, label: `Kilby ${id}`, lng: -100.5, lat: 40.25, ...patch };
}

function provider(patch: Partial<GeoLibreSearchProvider> = {}): GeoLibreSearchProvider {
  return { id: "sites", title: "Facilities", search: () => [result("Site")], ...patch };
}

const COMMANDS: Command[] = [{ id: "save", title: "Save project", group: "Project", run: () => {} }];

/** The palette wired the way the toolbar wires it, to a fake map. */
function Palette({ engine, onOpenChange }: { engine: MapEngine; onOpenChange: () => void }) {
  const mapRef = useRef<MapEngine | null>(engine);
  const search = usePaletteSearch(mapRef);
  return createElement(CommandPalette, { open: true, commands: COMMANDS, search, onOpenChange });
}

function renderPalette(engine: MapEngine = fakeEngine().engine) {
  // happy-dom does no layout, and the palette's list is virtualized.
  stubLayout();
  const closed: number[] = [];
  const view = render(
    createElement(Palette, { engine, onOpenChange: () => closed.push(1) }),
  );
  return { ...view, closed };
}

function type(text: string): HTMLInputElement {
  const input = screen.getByRole("combobox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
  return input;
}

function optionTexts(): string[] {
  return screen.queryAllByRole("option").map((option) => option.textContent ?? "");
}

function listText(): string {
  return screen.getByRole("listbox").textContent ?? "";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("CommandPalette plugin search providers", () => {
  it("lists a provider's results under its title after the pause", async () => {
    registerSearchProvider(
      provider({ search: () => [result("Site", { detail: "Landfill · Utah" })] }),
    );
    renderPalette();

    type("kil");

    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))));
    assert.ok(listText().includes("Facilities"));
    assert.ok(optionTexts().includes("Kilby SiteLandfill · Utah"));
  });

  it("lists the results after a matching command and before the place search row", async () => {
    registerSearchProvider(provider({ search: () => [result("Save point")] }));
    renderPalette();

    type("sav");

    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Save"))));
    const texts = optionTexts();
    const save = texts.findIndex((text) => text.startsWith("Save project"));
    const found = texts.findIndex((text) => text.startsWith("Kilby Save"));
    const place = texts.findIndex((text) => text.startsWith("Search places for"));
    assert.ok(save === 0 && save < found && found < place, JSON.stringify(texts));
  });

  it("loses only the group of a provider that throws or is slow", async () => {
    registerSearchProvider(
      provider({
        id: "throws",
        title: "Broken",
        search: () => {
          throw new Error("boom");
        },
      }),
    );
    registerSearchProvider(
      provider({
        id: "hangs",
        title: "Slow",
        search: () => new Promise<GeoLibreSearchResult[]>(() => {}),
      }),
    );
    registerSearchProvider(provider({ id: "fine" }));
    renderPalette();

    type("kilby");

    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))), {
      timeout: 3000,
    });
    const list = listText();
    assert.ok(list.includes("Facilities"));
    assert.ok(!list.includes("Broken"));
    assert.ok(!list.includes("Slow"));
  });

  it("aborts the older query on a newer keystroke and drops its late answer", async () => {
    const signals: AbortSignal[] = [];
    const late: Array<(results: GeoLibreSearchResult[]) => void> = [];
    registerSearchProvider(
      provider({
        search: (query, { signal }) => {
          signals.push(signal);
          if (query === "kil") {
            return new Promise<GeoLibreSearchResult[]>((resolve) => late.push(resolve));
          }
          return [result("New")];
        },
      }),
    );
    renderPalette();

    type("kil");
    await waitFor(() => assert.equal(signals.length, 1));
    type("kilb");
    await waitFor(() => assert.equal(signals.length, 2));
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);

    // The old query answers after the new one was asked: its rows never show.
    await act(async () => late[0]([result("Old")]));
    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby New"))));
    assert.ok(!listText().includes("Kilby Old"));
  });

  it("moves the map and calls onSelect once when a row is picked", async () => {
    const { engine, calls } = fakeEngine(5);
    const selected: string[] = [];
    registerSearchProvider(
      provider({
        search: () => [result("Site")],
        onSelect: (picked) => selected.push(picked.id),
      }),
    );
    const { closed } = renderPalette(engine);
    type("kil");
    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))));

    const row = screen.getAllByRole("option").find((o) => o.textContent?.startsWith("Kilby Site"));
    assert.ok(row);
    fireEvent.click(row);

    assert.deepEqual(calls, ["flyTo:[-100.5,40.25]@12"]);
    assert.deepEqual(selected, ["Site"]);
    assert.equal(closed.length, 1);
  });

  it("picks a provider row from the keyboard", async () => {
    const { engine, calls } = fakeEngine(5);
    const selected: string[] = [];
    registerSearchProvider(
      provider({
        search: () => [result("Site", { bbox: [-101, 40, -100, 41] })],
        onSelect: (picked) => selected.push(picked.id),
      }),
    );
    renderPalette(engine);
    const input = type("kilb");
    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))));

    // Rows: the provider's result, then the place search row.
    fireEvent.keyDown(input, { key: "Home" });
    fireEvent.keyDown(input, { key: "Enter" });

    assert.deepEqual(calls, ["fitBounds:[-101,40,-100,41]"]);
    assert.deepEqual(selected, ["Site"]);
  });

  it("removes a provider's rows when it is unregistered while the palette is open", async () => {
    const dispose = registerSearchProvider(provider());
    renderPalette();
    type("kil");
    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))));

    act(() => dispose());

    assert.ok(!listText().includes("Kilby Site"));
  });

  it("lists a provider registered while the palette is open", async () => {
    renderPalette();
    type("kil");
    await sleep(200);
    assert.ok(!listText().includes("Facilities"));

    act(() => {
      registerSearchProvider(provider());
    });

    await waitFor(() => assert.ok(optionTexts().some((text) => text.startsWith("Kilby Site"))));
  });

  it("never asks a provider about a query shorter than its minQueryLength", async () => {
    let asked = 0;
    registerSearchProvider(
      provider({
        minQueryLength: 3,
        search: () => {
          asked += 1;
          return [result("Site")];
        },
      }),
    );
    renderPalette();

    type("ki");
    await sleep(500);
    assert.equal(asked, 0);
    assert.ok(!listText().includes("Facilities"));

    type("kil");
    await waitFor(() => assert.equal(asked, 1));
  });

  it("does no provider work when none is registered", async () => {
    let queried = 0;
    const { engine } = fakeEngine();
    function Probe() {
      const mapRef = useRef<MapEngine | null>(engine);
      const real = usePaletteSearch(mapRef);
      const search = {
        ...real,
        providers: {
          ...real.providers!,
          query: (...args: Parameters<NonNullable<typeof real.providers>["query"]>) => {
            queried += 1;
            return real.providers!.query(...args);
          },
        },
      };
      return createElement(CommandPalette, {
        open: true,
        commands: COMMANDS,
        search,
        onOpenChange: () => {},
      });
    }
    stubLayout();
    render(createElement(Probe));

    type("kilby");
    await sleep(500);

    assert.equal(queried, 0);
    assert.ok(listText().includes("Search places for"));
  });
});
