import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sha256Hex } from "../kernel/sha256.js";
import { DATA_FILE_MAX_CODE_UNITS } from "./data.js";
import { parseSimfileSource } from "./parse.js";

const PLACES = {
  home: { label: "Home", at: 0 },
  work: { label: "Work", at: 1 }
};

const NAVIGATION = {
  nodes: [[0, 0, 0, 0], [10, 0, 0, 0]],
  links: [[0, 1], [1, 0]],
  foot_spacing: 0.65
};

const ROUTES = {
  commute: {
    from: "home",
    to: "work",
    mode: "walk",
    travel_ticks: 5,
    walk: { via: [[0, 0], [1, 1]] }
  }
};

const inlineWorld = `simfile_version: "0.2"
name: sidecar-unit
clock:
  seed: sidecar-1
  tick: 1s
places:
  home:
    label: Home
    at: 0
  work:
    label: Work
    at: 1
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [10, 0, 0, 0]
  links:
    - [0, 1]
    - [1, 0]
  foot_spacing: 0.65
routes:
  commute:
    from: home
    to: work
    mode: walk
    travel_ticks: 5
    walk:
      via:
        - [0, 0]
        - [1, 1]
presence:
  alice: home
`;

const refusedWith = (expectedPath: (string | number)[], messagePattern: RegExp) =>
  (error: { issues?: { path: unknown[]; message: string }[] }): boolean => {
    assert.ok(Array.isArray(error.issues) && error.issues.length > 0, `expected ZodError, got ${String(error)}`);
    assert.deepEqual(error.issues[0]!.path, expectedPath);
    assert.match(error.issues[0]!.message, messagePattern);
    return true;
  };

describe("external data sidecars (data)", () => {
  it("resolves JSON sidecars into the exact same Simfile model as inline declarations", () => {
    const placesJson = JSON.stringify(PLACES);
    const navJson = JSON.stringify(NAVIGATION);
    const routesJson = JSON.stringify(ROUTES);
    const source = `simfile_version: "0.2"
name: sidecar-unit
clock:
  seed: sidecar-1
  tick: 1s
data:
  places:
    path: ./world-data/places.json
    sha256: ${sha256Hex(placesJson)}
  navigation:
    path: ./world-data/navigation.json
    sha256: ${sha256Hex(navJson)}
  routes:
    path: ./world-data/routes.json
    sha256: ${sha256Hex(routesJson)}
presence:
  alice: home
`;
    const inline = parseSimfileSource(inlineWorld);
    const split = parseSimfileSource(source, {
      files: {
        "./world-data/places.json": placesJson,
        "./world-data/navigation.json": navJson,
        "./world-data/routes.json": routesJson
      }
    });
    assert.deepEqual(split, inline);
  });

  it("supports YAML sidecars as well as JSON sidecars", () => {
    const placesYaml = "home:\n  label: Home\n  at: 0\nwork:\n  label: Work\n  at: 1\n";
    const navJson = JSON.stringify(NAVIGATION);
    const routesJson = JSON.stringify(ROUTES);
    const source = `simfile_version: "0.2"
name: sidecar-unit
clock:
  seed: sidecar-1
  tick: 1s
data:
  places:
    path: ./places.yaml
    sha256: ${sha256Hex(placesYaml)}
  navigation:
    path: ./navigation.json
    sha256: ${sha256Hex(navJson)}
  routes:
    path: ./routes.json
    sha256: ${sha256Hex(routesJson)}
presence:
  alice: home
`;
    const inline = parseSimfileSource(inlineWorld);
    const split = parseSimfileSource(source, {
      files: {
        "./places.yaml": placesYaml,
        "./navigation.json": navJson,
        "./routes.json": routesJson
      }
    });
    assert.deepEqual(split, inline);
  });

  it("rejects a tampered sidecar whose sha256 does not match", () => {
    const placesJson = JSON.stringify(PLACES);
    const tampered = placesJson.replace("Home", "Hacked");
    const source = `simfile_version: "0.2"
name: tamper-check
clock:
  seed: s1
  tick: 1s
data:
  places:
    path: ./places.json
    sha256: ${sha256Hex(placesJson)}
`;
    assert.throws(
      () => parseSimfileSource(source, { files: { "./places.json": tampered } }),
      refusedWith(["data", "places", "sha256"], /sha256 mismatch/)
    );
  });

  it("rejects missing sidecars and names the missing key", () => {
    const placesJson = JSON.stringify(PLACES);
    const source = `simfile_version: "0.2"
name: missing-check
clock:
  seed: s1
  tick: 1s
data:
  places:
    path: ./places.json
    sha256: ${sha256Hex(placesJson)}
`;
    assert.throws(
      () => parseSimfileSource(source),
      refusedWith(["data", "places", "path"], /was not provided; pass its text in files\["\.\/places\.json"\]/)
    );
  });

  it("refuses combining data.<section> with an inline section of the same name", () => {
    const placesJson = JSON.stringify(PLACES);
    const source = `simfile_version: "0.2"
name: conflict-check
clock:
  seed: s1
  tick: 1s
places:
  home: { label: Home }
data:
  places:
    path: ./places.json
    sha256: ${sha256Hex(placesJson)}
`;
    assert.throws(
      () => parseSimfileSource(source, { files: { "./places.json": placesJson } }),
      refusedWith(["data", "places"], /cannot be combined with inline places/)
    );
  });

  it("refuses data in a 0.1 Simfile", () => {
    const placesJson = JSON.stringify(PLACES);
    const source = `simfile_version: "0.1"
name: old-version
clock:
  seed: s1
  tick: 1s
data:
  places:
    path: ./places.json
    sha256: ${sha256Hex(placesJson)}
`;
    assert.throws(
      () => parseSimfileSource(source, { files: { "./places.json": placesJson } }),
      /data is a 0\.2 key; this file declares simfile_version "0\.1"/
    );
  });

  it("refuses unknown sections, empty data, duplicate paths, unsafe paths, and duplicate JSON keys", () => {
    const digest = sha256Hex("{}");
    assert.throws(
      () => parseSimfileSource(`simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata: {}\n`),
      refusedWith(["data"], /at least one section/)
    );
    assert.throws(
      () => parseSimfileSource(`simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata:\n  rules: { path: ./r.json, sha256: ${digest} }\n`),
      refusedWith(["data"], /Unrecognized key/)
    );
    assert.throws(
      () => parseSimfileSource(`simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./same.json, sha256: ${digest} }\n  routes: { path: ./same.json, sha256: ${digest} }\n`),
      refusedWith(["data", "routes", "path"], /already referenced by data\.places/)
    );
    for (const badPath of [
      "../escape.json",
      "/abs.json",
      "./bad.txt",
      "./a/../b.json",
      "./a?q=1.json",
      "./.hidden.json",
      "./.hidden/places.json",
      "./world-data/.secret.json",
      "./.json",
      "./..foo.json",
      "./\u017f.json",
      "./\u212a.json",
      "./dir/\u017fplaces.json"
    ]) {
      assert.throws(
        () => parseSimfileSource(`simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ${JSON.stringify(badPath)}, sha256: ${digest} }\n`),
        refusedWith(["data", "places", "path"], /data sidecar path/)
      );
    }
    const upperParsed = parseSimfileSource(
      `simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./World-Data/Places_01.json, sha256: ${digest} }\n`,
      { files: { "./World-Data/Places_01.json": "{}" } }
    );
    assert.deepEqual(upperParsed.simfile.places, {});
    const dupJson = '{"a":{"label":"One"},"a":{"label":"Two"}}';
    assert.throws(
      () => parseSimfileSource(`simfile_version: "0.2"\nname: x\nclock: { seed: s, tick: 1s }\ndata:\n  places: { path: ./places.json, sha256: ${sha256Hex(dupJson)} }\n`, {
        files: { "./places.json": dupJson }
      }),
      refusedWith(["data", "places", "a"], /duplicate key "a"/)
    );
  });

  it("composes map with data.places by resolving data before map lowering", () => {
    const placesJson = JSON.stringify({
      home: { label: "Home", at: "oak" },
      work: { label: "Work", at: "mill" }
    });
    const source = `simfile_version: "0.2"
name: map-plus-data
clock:
  seed: s1
  tick: 1s
map:
  points:
    oak: [0, 0]
    mill: [10, 0]
  ways:
    - oak - mill
data:
  places:
    path: ./places.json
    sha256: ${sha256Hex(placesJson)}
`;
    const parsed = parseSimfileSource(source, { files: { "./places.json": placesJson } }).simfile;
    assert.equal(typeof parsed.places.home?.at, "number");
    assert.equal(typeof parsed.places.work?.at, "number");
    assert.notEqual(parsed.places.home?.at, parsed.places.work?.at);
  });

  it("enforces the per-file and combined sidecar code-unit caps", () => {
    const oversized = " ".repeat(DATA_FILE_MAX_CODE_UNITS + 1);
    const dummyHash = "a".repeat(64);
    const source = `simfile_version: "0.2"
name: huge
clock:
  seed: s1
  tick: 1s
data:
  places:
    path: ./places.json
    sha256: "${dummyHash}"
`;
    assert.throws(
      () => parseSimfileSource(source, { files: { "./places.json": oversized } }),
      refusedWith(["data", "places", "path"], new RegExp(`exceeds ${DATA_FILE_MAX_CODE_UNITS} code units`))
    );

    const chunk = "{" + " ".repeat(DATA_FILE_MAX_CODE_UNITS - 2) + "}";
    const fiveSections = `simfile_version: "0.2"
name: huge-total
clock:
  seed: s1
  tick: 1s
data:
  places: { path: ./a.json, sha256: "${dummyHash}" }
  navigation: { path: ./b.json, sha256: "${dummyHash}" }
  routes: { path: ./c.json, sha256: "${dummyHash}" }
  services: { path: ./d.json, sha256: "${dummyHash}" }
  bodies: { path: ./e.json, sha256: "${dummyHash}" }
`;
    assert.throws(
      () => parseSimfileSource(fiveSections, {
        files: {
          "./a.json": chunk,
          "./b.json": chunk,
          "./c.json": chunk,
          "./d.json": chunk,
          "./e.json": chunk
        }
      }),
      refusedWith(["data"], /exceed combined limit/)
    );
  });
});
