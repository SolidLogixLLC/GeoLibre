import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createEmptyProject,
  privateSettingsFor,
  redactCredentials,
  redactProjectCredentials,
  registerPrivatePluginSettings,
  registerPublishablePluginSettings,
  serializeProject,
  withPrivatePluginSettings,
  type GeoLibreProject,
} from "@geolibre/core";
import { buildProjectHtml } from "../apps/geolibre-desktop/src/lib/html-export";
import { projectForLocalSave } from "../apps/geolibre-desktop/src/lib/project-save-choices";
import { sanitizeSharedProjectContent } from "../apps/geolibre-desktop/src/lib/share-geolibre";
import { PluginManager } from "../packages/plugins/src/plugin-manager";
import type { GeoLibreAppAPI, GeoLibrePlugin } from "../packages/plugins/src/types";

const PLUGIN_ID = "private-state-plugin";
const SOUNDINGS = [{ id: "cpt-1", depths: [0.5, 1, 1.5], qc: [2.1, 3.4, 5.2] }];

function projectWith(blob: unknown, withToken = false): GeoLibreProject {
  const project = createEmptyProject("Private state");
  project.plugins = {
    manifestUrls: [],
    activePluginIds: [PLUGIN_ID],
    mapControlPositions: {},
    settings: { [PLUGIN_ID]: blob },
  };
  if (withToken) {
    project.layers = [
      {
        id: "tiles",
        name: "Tiles",
        type: "3d-tiles",
        source: { url: "https://example.com/tiles?token=layer-url-secret&style=day" },
        visible: true,
        opacity: 1,
        style: {},
      } as unknown as GeoLibreProject["layers"][number],
    ];
  }
  return project;
}

function settingsOf(project: GeoLibreProject): Record<string, unknown> | undefined {
  return project.plugins?.settings[PLUGIN_ID] as Record<string, unknown> | undefined;
}

const disposers: Array<() => void> = [];
function declare(privateKeys: readonly string[], publishable?: readonly string[] | null): void {
  disposers.push(registerPrivatePluginSettings(PLUGIN_ID, privateKeys));
  if (publishable !== undefined) {
    disposers.push(registerPublishablePluginSettings(PLUGIN_ID, publishable));
  }
}

describe("private plugin project state", () => {
  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
  });

  it("drops a private key from the project and reports it apart from credentials", () => {
    declare(["data"], ["view"]);
    const result = redactProjectCredentials(
      projectWith({ data: SOUNDINGS, view: { zoom: 4 }, other: "x" }),
    );
    assert.deepEqual(settingsOf(result.project), { view: { zoom: 4 } });
    assert.deepEqual(result.privatePaths, [`plugins.settings.${PLUGIN_ID}.data`]);
    // `other` is neither publishable nor private: still an ordinary dropped credential-class value.
    assert.deepEqual(result.redactedPaths, ["plugins.settings"]);
    assert.equal(result.redactedCount, 1);
    assert.equal(result.redactedFingerprints.length, 1);
  });

  it("does not count, prompt or fingerprint a blob that holds only private keys", () => {
    declare(["data"], ["view"]);
    const result = redactProjectCredentials(projectWith({ data: SOUNDINGS, view: { zoom: 4 } }));
    assert.equal(settingsOf(result.project)?.data, undefined);
    assert.deepEqual(settingsOf(result.project), { view: { zoom: 4 } });
    assert.deepEqual(result.redactedPaths, []);
    assert.deepEqual(result.redactedFingerprints, []);
    assert.equal(result.redactedCount, 0);
    assert.equal(result.hasUnfingerprintableCredential, false);
    assert.deepEqual(result.privatePaths, [`plugins.settings.${PLUGIN_ID}.data`]);
  });

  it("leaves no empty settings entry when every key is private", () => {
    declare(["data"]);
    const result = redactProjectCredentials(projectWith({ data: SOUNDINGS }));
    assert.equal(PLUGIN_ID in (result.project.plugins?.settings ?? {}), false);
    assert.equal(result.redactedCount, 0);
  });

  it("treats a key that is both publishable and private as private", () => {
    declare(["data"], ["data", "view"]);
    const result = redactProjectCredentials(projectWith({ data: SOUNDINGS, view: 1 }));
    assert.deepEqual(settingsOf(result.project), { view: 1 });
    assert.deepEqual(result.privatePaths, [`plugins.settings.${PLUGIN_ID}.data`]);
    declare(["data"], null);
    const whole = redactProjectCredentials(projectWith({ data: SOUNDINGS, view: 1 }));
    assert.deepEqual(settingsOf(whole.project), { view: 1 });
  });

  it("counts a real credential elsewhere once, and puts private keys back around it", () => {
    declare(["data"], ["view"]);
    const source = projectWith({ data: SOUNDINGS, view: { zoom: 4 } }, true);
    const result = redactProjectCredentials(source);
    assert.equal(result.redactedPaths.length, 1);
    assert.match(result.redactedPaths[0], /^layers\[0\]/);
    assert.equal(result.redactedCount, 1);
    assert.deepEqual(result.privatePaths, [`plugins.settings.${PLUGIN_ID}.data`]);

    const restored = withPrivatePluginSettings(result.project, source);
    assert.deepEqual(settingsOf(restored), { data: SOUNDINGS, view: { zoom: 4 } });
    const text = serializeProject(restored);
    assert.equal(text.includes("layer-url-secret"), false);
    assert.equal(text.includes("cpt-1"), true);
    // The redacted result itself is untouched.
    assert.equal(settingsOf(result.project)?.data, undefined);
  });

  it("restores a fully private blob that redaction removed", () => {
    declare(["data"]);
    const source = projectWith({ data: SOUNDINGS });
    const restored = withPrivatePluginSettings(redactProjectCredentials(source).project, source);
    assert.deepEqual(settingsOf(restored), { data: SOUNDINGS });
  });

  it("restores only declared private keys, never another dropped value", () => {
    declare(["data"]);
    const source = projectWith({ data: SOUNDINGS, token: "plugin-token-secret" });
    const restored = withPrivatePluginSettings(redactProjectCredentials(source).project, source);
    assert.deepEqual(settingsOf(restored), { data: SOUNDINGS });
    assert.equal(serializeProject(restored).includes("plugin-token-secret"), false);
  });

  it("returns the redacted project itself when nothing is private", () => {
    const source = projectWith({ data: SOUNDINGS });
    const redacted = redactProjectCredentials(source).project;
    assert.equal(withPrivatePluginSettings(redacted, source), redacted);
  });

  it("changes nothing for a project without a private declaration", () => {
    // Unmodified behaviour captured for an undeclared plugin blob next to a layer token.
    const source = projectWith({ data: SOUNDINGS, view: { zoom: 4 } }, true);
    const before = redactProjectCredentials(source);
    // A declaration for another plugin must not change this one's result.
    disposers.push(registerPrivatePluginSettings("another-plugin", ["data"]));
    const after = redactProjectCredentials(source);
    assert.deepEqual(after, before);
    assert.deepEqual(after.privatePaths, []);
    assert.deepEqual(after.redactedPaths, [
      "layers[0].source.url",
      "plugins.settings",
    ]);
    // One URL token plus the eight leaf values of the dropped plugin blob.
    assert.equal(after.redactedCount, 1 + countLeaves({ data: SOUNDINGS, view: { zoom: 4 } }));
    assert.equal(after.redactedCount, 9);
    assert.equal(after.project.plugins?.settings[PLUGIN_ID], undefined);
    assert.equal(redactCredentials(source).plugins?.settings[PLUGIN_ID], undefined);
  });

  it("ignores a private declaration for a key the blob lacks, or a blob that is not an object", () => {
    declare(["data"]);
    const noKey = redactProjectCredentials(projectWith({ view: 1 }));
    assert.deepEqual(noKey.privatePaths, []);
    assert.equal(noKey.redactedCount, 1);
    const scalar = redactProjectCredentials(projectWith("text"));
    assert.deepEqual(scalar.privatePaths, []);
    assert.equal(scalar.redactedCount, 1);
  });

  it("disposes only its own declaration", () => {
    const stale = registerPrivatePluginSettings(PLUGIN_ID, ["a"]);
    const current = registerPrivatePluginSettings(PLUGIN_ID, ["b"]);
    stale();
    assert.deepEqual(privateSettingsFor(PLUGIN_ID), ["b"]);
    current();
    assert.equal(privateSettingsFor(PLUGIN_ID), undefined);
  });
});

function countLeaves(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((n: number, item) => n + countLeaves(item), 0);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).reduce((n: number, item) => n + countLeaves(item), 0);
  }
  return 1;
}

describe("local Save keeps private state, egress drops it", () => {
  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
  });

  /** The decision the Save hook makes: prompt when anything counts, then what it writes. */
  function localSave(source: GeoLibreProject, choice: "keep" | "strip") {
    const redacted = redactProjectCredentials(source);
    const prompted = redacted.redactedPaths.length > 0;
    return {
      prompted,
      count: redacted.redactedCount,
      written: serializeProject(projectForLocalSave(prompted ? choice : "keep", source, redacted)),
    };
  }

  it("asks nothing and writes the data when only private state is present", () => {
    declare(["data"], ["view"]);
    const saved = localSave(projectWith({ data: SOUNDINGS, view: { zoom: 4 } }), "strip");
    assert.equal(saved.prompted, false);
    assert.equal(saved.written.includes("cpt-1"), true);
  });

  it("asks about the token only, and Strip writes the data without the token", () => {
    declare(["data"], ["view"]);
    const source = projectWith({ data: SOUNDINGS, view: { zoom: 4 } }, true);
    const strip = localSave(source, "strip");
    assert.equal(strip.prompted, true);
    assert.equal(strip.count, 1);
    assert.equal(strip.written.includes("cpt-1"), true);
    assert.equal(strip.written.includes("layer-url-secret"), false);
    const keep = localSave(source, "keep");
    assert.equal(keep.written.includes("cpt-1"), true);
    assert.equal(keep.written.includes("layer-url-secret"), true);
  });

  it("leaves the data out of a share and an HTML export of the same project", () => {
    declare(["data"], ["view"]);
    const source = projectWith({ data: SOUNDINGS, view: { zoom: 4 } }, true);
    const shared = sanitizeSharedProjectContent(serializeProject(source));
    assert.equal(shared.includes("cpt-1"), false);
    assert.equal(shared.includes("layer-url-secret"), false);
    assert.equal(shared.includes('"zoom":4') || shared.includes('"zoom": 4'), true);
    const html = buildProjectHtml({
      project: source,
      title: "Private state",
      appUrl: "https://web.geolibre.app/",
    });
    assert.equal(html.includes("cpt-1"), false);
    assert.equal(html.includes("layer-url-secret"), false);
  });
});

describe("PluginManager private project state", () => {
  const app = {} as GeoLibreAppAPI;
  const plugin = (patch: Partial<GeoLibrePlugin> = {}): GeoLibrePlugin => ({
    id: PLUGIN_ID,
    name: "Private state",
    version: "0.1.0",
    activate: () => undefined,
    deactivate: () => undefined,
    ...patch,
  });

  it("registers the declaration without any policy and disposes it on unregister", () => {
    const manager = new PluginManager();
    manager.register(plugin({ projectStatePrivate: ["data"] }));
    assert.deepEqual(privateSettingsFor(PLUGIN_ID), ["data"]);
    manager.unregister(PLUGIN_ID, app);
    assert.equal(privateSettingsFor(PLUGIN_ID), undefined);
  });

  it("replaces the declaration on re-register and registers nothing when absent", () => {
    const manager = new PluginManager();
    manager.register(plugin({ projectStatePrivate: ["data"] }));
    manager.register(plugin({ projectStatePrivate: ["notes", "data"] }));
    assert.deepEqual(privateSettingsFor(PLUGIN_ID), ["notes", "data"]);
    manager.register(plugin());
    assert.equal(privateSettingsFor(PLUGIN_ID), undefined);
    manager.unregister(PLUGIN_ID, app);
  });

  it("registers the declaration of a lazily prepared plugin once it loads", async () => {
    const manager = new PluginManager();
    manager.registerLazy({
      metadata: { id: PLUGIN_ID, name: PLUGIN_ID, version: "1", category: "tools", hooks: [] },
      load: async () => plugin({ projectStatePrivate: ["data"] }),
      peek: () => undefined,
    } as unknown as Parameters<PluginManager["registerLazy"]>[0]);
    assert.equal(privateSettingsFor(PLUGIN_ID), undefined);
    await manager.preparePlugin(PLUGIN_ID, app);
    assert.deepEqual(privateSettingsFor(PLUGIN_ID), ["data"]);
    manager.unregister(PLUGIN_ID, app);
    assert.equal(privateSettingsFor(PLUGIN_ID), undefined);
  });
});
