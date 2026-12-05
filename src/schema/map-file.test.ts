import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { readSimfileFiles } from "./map-file.js";
import { MAP_FILE_MAX_CODE_UNITS } from "./map-model.js";
import { collection, line, mapWorld, point } from "./map.test-helper.js";

const REF = "./street.geojson";
const world = mapWorld(`map: ${REF}`);
const refusedWith = (message: string) => (error: { issues: { path: unknown[]; message: string }[] }) => {
  assert.deepEqual(error.issues[0], { code: "custom", path: ["map"], message });
  return true;
};
const inTemp = async (run: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(tmpdir(), "simfile-map-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe("reading map files beside a Simfile", () => {
  it("reads the referenced file relative to the Simfile's folder", async () => {
    await inTemp(async (dir) => {
      const text = collection(point("a", [0, 0]), point("b", [1, 0]), line([[0, 0], [1, 0]]));
      await writeFile(path.join(dir, "street.geojson"), text);
      assert.deepEqual(await readSimfileFiles(path.join(dir, "Simfile"), world), { [REF]: text });
    });
  });

  it("reports a missing map file", async () => {
    await assert.rejects(readSimfileFiles("/nowhere/Simfile", world), refusedWith("cannot read map file ./street.geojson"));
  });

  it("reads nothing for an inline map, no map, or a malformed Simfile", async () => {
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", mapWorld("map: { points: {}, ways: [] }")), {});
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", mapWorld("")), {});
    assert.deepEqual(await readSimfileFiles("/nowhere/Simfile", "map: [unclosed"), {});
  });

  it("refuses a file too large for the cap from its size, without reading it", async () => {
    await inTemp(async (dir) => {
      // Sparse and past what Node will read into one string: only a size check can name the limit.
      await writeFile(path.join(dir, "street.geojson"), "");
      await truncate(path.join(dir, "street.geojson"), 2 ** 31 + 1);
      await assert.rejects(readSimfileFiles(path.join(dir, "Simfile"), world),
        refusedWith(`map file ./street.geojson exceeds ${MAP_FILE_MAX_CODE_UNITS} code units`));
    });
  });

  it("refuses a link that leads out of the Simfile's folder, and follows one that stays inside", async () => {
    await inTemp(async (dir) => {
      const text = collection(point("a", [0, 0]), point("b", [1, 0]), line([[0, 0], [1, 0]]));
      await mkdir(path.join(dir, "world"));
      await mkdir(path.join(dir, "world", "maps"));
      await writeFile(path.join(dir, "secret.geojson"), text);
      await writeFile(path.join(dir, "world", "maps", "real.geojson"), text);
      await symlink(path.join(dir, "secret.geojson"), path.join(dir, "world", "street.geojson"));
      await symlink(path.join(dir, "world", "maps", "real.geojson"), path.join(dir, "world", "inside.geojson"));
      const simfile = path.join(dir, "world", "Simfile");
      await assert.rejects(readSimfileFiles(simfile, world), refusedWith("map file ./street.geojson links outside the Simfile's folder"));
      assert.deepEqual(await readSimfileFiles(simfile, mapWorld("map: ./inside.geojson")), { "./inside.geojson": text });
    });
  });
});
