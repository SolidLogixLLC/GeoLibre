import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createEmptyProject,
  createProjectTemplate,
  detachProjectCopy,
  registerPrivatePluginSettings,
  withoutPrivatePluginSettings,
  type GeoLibreProject,
} from "@geolibre/core";

const PLUGIN_ID = "template-private-plugin";
const OWNER_CPT = { soundings: [{ id: "cpt-1", depths: [0.5, 1], qc: [2.1, 3.4] }] };

function projectWith(blob: unknown): GeoLibreProject {
  const project = createEmptyProject("Template source");
  project.plugins = {
    manifestUrls: [],
    activePluginIds: [PLUGIN_ID],
    mapControlPositions: {},
    settings: { [PLUGIN_ID]: blob, other: { keep: true } },
  };
  return project;
}

function blobOf(project: GeoLibreProject): Record<string, unknown> | undefined {
  return project.plugins?.settings[PLUGIN_ID] as Record<string, unknown> | undefined;
}

const disposers: Array<() => void> = [];
function declare(keys: readonly string[]): void {
  disposers.push(registerPrivatePluginSettings(PLUGIN_ID, keys));
}

describe("project templates drop plugin private state", () => {
  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
  });

  it("keeps non-private keys and drops private ones, with or without data layers", () => {
    declare(["ownerCpt"]);
    const project = projectWith({ sites: [{ id: "s1" }], ownerCpt: OWNER_CPT, view: 1 });
    for (const stripDataLayers of [true, false]) {
      const template = createProjectTemplate(project, { stripDataLayers });
      assert.deepEqual(blobOf(template), { sites: [{ id: "s1" }], view: 1 });
      assert.equal("ownerCpt" in (blobOf(template) ?? {}), false);
      assert.deepEqual(template.plugins?.settings.other, { keep: true });
      assert.equal(template.metadata?.isTemplate, true);
    }
  });

  it("drops the settings entry when every key is private", () => {
    declare(["ownerCpt"]);
    const template = createProjectTemplate(projectWith({ ownerCpt: OWNER_CPT }));
    assert.equal(PLUGIN_ID in (template.plugins?.settings ?? {}), false);
    assert.deepEqual(template.plugins?.settings.other, { keep: true });
  });

  it("leaves the template unchanged when nothing is declared or the plugin is not loaded", () => {
    const project = projectWith({ sites: [], ownerCpt: OWNER_CPT });
    const template = createProjectTemplate(project);
    const expected = {
      ...detachProjectCopy(project, { nameSuffix: "" }),
      id: template.id,
      layers: [],
      metadata: { ...project.metadata, isTemplate: true },
    };
    assert.deepEqual(template, expected);
    assert.deepEqual(blobOf(template), { sites: [], ownerCpt: OWNER_CPT });
    // A declared plugin that was then unregistered behaves the same.
    declare(["ownerCpt"]);
    disposers.pop()?.();
    assert.deepEqual(blobOf(createProjectTemplate(project)), { sites: [], ownerCpt: OWNER_CPT });
  });

  it("does not mutate the source project", () => {
    declare(["ownerCpt"]);
    const project = projectWith({ sites: [], ownerCpt: OWNER_CPT });
    createProjectTemplate(project);
    assert.deepEqual(blobOf(project), { sites: [], ownerCpt: OWNER_CPT });
    assert.equal(blobOf(project)?.ownerCpt, OWNER_CPT);
  });

  it("strips a stored template made before the fix, as the new-from-template pick does", () => {
    // NewProjectDialog.handleSelectTemplate runs exactly this composition; the
    // dialog itself needs a DOM, so the logic is driven through its two calls.
    const stored = projectWith({ sites: [], ownerCpt: OWNER_CPT });
    stored.metadata = { ...stored.metadata, isTemplate: true };
    declare(["ownerCpt"]);
    const fresh = withoutPrivatePluginSettings(detachProjectCopy(stored, { nameSuffix: "" }));
    assert.deepEqual(blobOf(fresh), { sites: [] });
    assert.deepEqual(blobOf(stored), { sites: [], ownerCpt: OWNER_CPT });
  });

  it("returns the same project when nothing is private", () => {
    declare(["ownerCpt"]);
    const project = projectWith({ sites: [] });
    assert.equal(withoutPrivatePluginSettings(project), project);
    const noPlugins = createEmptyProject("No plugins");
    assert.equal(withoutPrivatePluginSettings(noPlugins), noPlugins);
  });

  it("detachProjectCopy (Duplicate) still keeps private keys", () => {
    declare(["ownerCpt"]);
    const project = projectWith({ sites: [], ownerCpt: OWNER_CPT });
    const copy = detachProjectCopy(project, { nameSuffix: "(copy)" });
    assert.equal(blobOf(copy)?.ownerCpt, OWNER_CPT);
  });
});
