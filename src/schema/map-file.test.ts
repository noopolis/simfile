import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { DATA_FILE_MAX_CODE_UNITS } from "./data.js";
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

  it("reads data sidecars beside the Simfile, enforces confinement, size cap, and valid UTF-8", async () => {
    await inTemp(async (dir) => {
      const places = '{"home":{"label":"Home"}}';
      const nav = '{"nodes":[[0,0,0,0],[5,0,0,0]],"links":[[0,1]]}';
      const digest = "0".repeat(64);
      await mkdir(path.join(dir, "world", "data"), { recursive: true });
      await writeFile(path.join(dir, "world", "data", "places.json"), places);
      await writeFile(path.join(dir, "world", "data", "nav.json"), nav);
      const simfile = path.join(dir, "world", "Simfile");
      const source = `simfile_version: "0.2"\nname: sidecar\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./data/places.json, sha256: ${digest} }\n  navigation: { path: ./data/nav.json, sha256: ${digest} }\n`;
      assert.deepEqual(await readSimfileFiles(simfile, source), {
        "./data/places.json": places,
        "./data/nav.json": nav
      });

      await writeFile(path.join(dir, "outside.json"), places);
      await symlink(path.join(dir, "outside.json"), path.join(dir, "world", "escape.json"));
      const escapeSource = `simfile_version: "0.2"\nname: sidecar\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./escape.json, sha256: ${digest} }\n`;
      await assert.rejects(readSimfileFiles(simfile, escapeSource), (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0], {
          code: "custom",
          path: ["data", "places", "path"],
          message: "data file ./escape.json links outside the Simfile's folder"
        });
        return true;
      });

      await writeFile(path.join(dir, "world", "huge.json"), "");
      await truncate(path.join(dir, "world", "huge.json"), 2 ** 31 + 1);
      const hugeSource = `simfile_version: "0.2"\nname: sidecar\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./huge.json, sha256: ${digest} }\n`;
      await assert.rejects(readSimfileFiles(simfile, hugeSource), (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0], {
          code: "custom",
          path: ["data", "places", "path"],
          message: `data file ./huge.json exceeds ${DATA_FILE_MAX_CODE_UNITS} code units`
        });
        return true;
      });

      await writeFile(path.join(dir, "world", "bad-utf8.json"), Buffer.from([0xff, 0xfe, 0x00]));
      const badUtf8Source = `simfile_version: "0.2"\nname: sidecar\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./bad-utf8.json, sha256: ${digest} }\n`;
      await assert.rejects(readSimfileFiles(simfile, badUtf8Source), (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0], {
          code: "custom",
          path: ["data", "places", "path"],
          message: "cannot read data file ./bad-utf8.json"
        });
        return true;
      });
    });
  });

  it("allows files inside the folder whose names start with two dots", async () => {
    await inTemp(async (dir) => {
      const text = collection(point("a", [0, 0]), point("b", [1, 0]), line([[0, 0], [1, 0]]));
      await writeFile(path.join(dir, "..foo.json"), text);
      const simfile = path.join(dir, "Simfile");
      assert.deepEqual(await readSimfileFiles(simfile, mapWorld("map: ./..foo.json")), { "./..foo.json": text });

      const places = '{"home":{"label":"Home"}}';
      await writeFile(path.join(dir, "..places.json"), places);
      await symlink(path.join(dir, "..places.json"), path.join(dir, "places.json"));
      const digest = "0".repeat(64);
      const source = `simfile_version: "0.2"\nname: sidecar\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./places.json, sha256: ${digest} }\n`;
      assert.deepEqual(await readSimfileFiles(simfile, source), { "./places.json": places });
    });
  });

  it("enforces fatal UTF-8 and combined data size caps when map and data share a path", async () => {
    await inTemp(async (dir) => {
      const digest = "0".repeat(64);
      const simfile = path.join(dir, "Simfile");
      await writeFile(path.join(dir, "shared-bad.json"), Buffer.from([0xff, 0xfe, 0x00]));
      const badShared = `simfile_version: "0.2"\nname: shared\nclock: { seed: s, tick: 1s }\nmap: ./shared-bad.json\ndata:\n  places: { path: ./shared-bad.json, sha256: ${digest} }\n`;
      await assert.rejects(readSimfileFiles(simfile, badShared), (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0], {
          code: "custom",
          path: ["data", "places", "path"],
          message: "cannot read data file ./shared-bad.json"
        });
        return true;
      });

      const sharedChunk = "{" + " ".repeat(16_000_000 - 2) + "}";
      const otherChunk = "{" + " ".repeat(13_000_000 - 2) + "}";
      await writeFile(path.join(dir, "shared.json"), sharedChunk);
      await writeFile(path.join(dir, "b.json"), otherChunk);
      await writeFile(path.join(dir, "c.json"), otherChunk);
      await writeFile(path.join(dir, "d.json"), otherChunk);
      await writeFile(path.join(dir, "e.json"), otherChunk);
      const oversizedShared = `simfile_version: "0.2"
name: shared-total
clock: { seed: s, tick: 1s }
map: ./shared.json
data:
  places: { path: ./shared.json, sha256: ${digest} }
  navigation: { path: ./b.json, sha256: ${digest} }
  routes: { path: ./c.json, sha256: ${digest} }
  services: { path: ./d.json, sha256: ${digest} }
  bodies: { path: ./e.json, sha256: ${digest} }
`;
      await assert.rejects(readSimfileFiles(simfile, oversizedShared), (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0]!.path, ["data"]);
        assert.match(error.issues[0]!.message, /exceed combined limit/);
        return true;
      });
    });
  });
});
