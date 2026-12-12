import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalModuleId,
  sharedH5wasmChunkPlugin,
} from "../apps/geolibre-desktop/vite-plugins/shared-h5wasm";

// A Windows install whose workspace junctions were recorded in another case:
// the same file reached as C:/scripts/... and C:/Scripts/... must get one id,
// or h5wasm is bundled twice and the build's one-chunk check fails.
const ON_DISK = "C:\\Scripts\\repo\\node_modules\\h5wasm\\dist\\esm\\hdf5_hl.js";
const realpath = (file: string): string => {
  if (file.toLowerCase().replace(/\\/g, "/") !== ON_DISK.toLowerCase().replace(/\\/g, "/")) {
    throw new Error(`ENOENT: ${file}`);
  }
  return ON_DISK;
};

describe("canonicalModuleId", () => {
  it("maps both spellings of one Windows path to the on-disk case with forward slashes", () => {
    const upper = canonicalModuleId("C:/Scripts/repo/node_modules/h5wasm/dist/esm/hdf5_hl.js", "win32", realpath);
    const lower = canonicalModuleId("C:/scripts/repo/node_modules/h5wasm/dist/esm/hdf5_hl.js", "win32", realpath);
    assert.equal(upper, "C:/Scripts/repo/node_modules/h5wasm/dist/esm/hdf5_hl.js");
    assert.equal(lower, upper);
  });

  it("leaves other platforms, virtual ids, ids with a query and unreadable paths unchanged", () => {
    const id = "C:/scripts/repo/node_modules/h5wasm/dist/esm/hdf5_hl.js";
    assert.equal(canonicalModuleId(id, "linux", realpath), id);
    assert.equal(canonicalModuleId("\0virtual:h5wasm", "win32", realpath), "\0virtual:h5wasm");
    assert.equal(canonicalModuleId(`${id}?worker`, "win32", realpath), `${id}?worker`);
    assert.equal(canonicalModuleId("C:/elsewhere/missing.js", "win32", realpath), "C:/elsewhere/missing.js");
  });
});

describe("sharedH5wasmChunkPlugin resolveId", () => {
  const plugin = sharedH5wasmChunkPlugin();
  const resolveId = plugin.resolveId as unknown as (
    this: unknown,
    source: string,
    importer: string | undefined,
    options: Record<string, unknown>,
  ) => Promise<unknown>;

  it("runs before Vite's resolver and answers only h5wasm", async () => {
    assert.equal(plugin.enforce, "pre");
    const context = { resolve: async () => ({ id: "unused" }) };
    assert.equal(await resolveId.call(context, "react", "/src/main.tsx", {}), null);
  });

  it("returns the resolver's answer with a canonical id, and passes skipSelf", async () => {
    let seen: Record<string, unknown> | undefined;
    const context = {
      resolve: async (_source: string, _importer: string | undefined, options: Record<string, unknown>) => {
        seen = options;
        return { id: "/repo/node_modules/h5wasm/dist/esm/hdf5_hl.js", external: false };
      },
    };
    const result = (await resolveId.call(context, "h5wasm", "/repo/packages/plugins/src/local-netcdf.ts", {
      isEntry: false,
    })) as { id: string; external: boolean };
    assert.equal(seen?.skipSelf, true);
    assert.equal(seen?.isEntry, false);
    // On a non-Windows runner the id is unchanged; on Windows it is the real path of a file that exists.
    assert.equal(result.external, false);
    assert.ok(result.id.endsWith("hdf5_hl.js"));
  });

  it("passes through an unresolved or external h5wasm", async () => {
    assert.equal(await resolveId.call({ resolve: async () => null }, "h5wasm", undefined, {}), null);
    const external = { id: "h5wasm", external: true };
    assert.deepEqual(await resolveId.call({ resolve: async () => external }, "h5wasm", undefined, {}), external);
  });
});
