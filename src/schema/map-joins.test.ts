import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkJoins } from "./map-joins.js";
import { collection, line, mapWorld, point, refusesWith } from "./map.test-helper.js";
import { parseSimfileSource } from "./parse.js";

const REF = "./street.geojson";
const world = mapWorld(`map: ${REF}`);
const parseMap = (text: string) => parseSimfileSource(world, { files: { [REF]: text } }).simfile;
const refuses = (text: string, issuePath: (string | number)[], message: string) =>
  refusesWith(world, issuePath, message, { [REF]: text });

describe("map file joins", () => {
  it("refuses a vertex that misses a point by floating-point noise", () => {
    refuses(collection(point("a", [0.1 + 0.2, 0]), point("b", [10, 0]), line([[0.3, 0], [10, 0]], { name: "Main Street" })),
      ["map", "features", 0], "point a (features.0) is within 3 cm of the vertex [0.3, 0] of way \"Main Street\" (features.2) "
        + "but not on it; give them the same position to join them");
  });

  it("refuses two way vertices a centimetre apart", () => {
    refuses(collection(point("a", [0, 0]), point("b", [20, 0]), line([[0, 0], [10, 0]]), line([[10.01, 0], [20, 0]])),
      ["map", "features", 3], "the vertex [10.01, 0] of way (features.3) is within 3 cm of the vertex [10, 0] of way (features.2) "
        + "but not on it; give them the same position to join them");
  });

  it("refuses a point stacked over a flat vertex at the same [x, z]", () => {
    refuses(collection(point("a", [5, 0, 3]), point("b", [10, 0]), line([[0, 0], [5, 0], [10, 0]])),
      ["map", "features", 0], "point a (features.0) lies directly above the vertex [5, 0] of way (features.2); give them one "
        + "elevation to join them, or mark the way that passes over or under bridge: yes or tunnel: yes");
  });

  it("lets a way marked as a bridge or tunnel cross above or below another without joining it", () => {
    for (const tags of [{ bridge: "yes" }, { bridge: true }, { tunnel: "culvert" }]) {
      const simfile = parseMap(collection(point("a", [0, 0, 3]), point("b", [5, -5]),
        line([[0, 0, 3], [5, 0, 3], [10, 0, 3]], tags), line([[5, -5], [5, 0], [5, 5]])));
      assert.equal(simfile.navigation!.nodes.length, 6);
      assert.equal(simfile.navigation!.links.length, 8);
    }
    refuses(collection(point("a", [0, 0, 3]), point("b", [5, -5]),
      line([[0, 0, 3], [5, 0, 3], [10, 0, 3]], { bridge: "no" }), line([[5, -5], [5, 0], [5, 5]])),
    ["map", "features", 2], "the vertex [5, 0, 3] of way (features.2) lies directly above the vertex [5, 0] of way (features.3); "
      + "give them one elevation to join them, or mark the way that passes over or under bridge: yes or tunnel: yes");
  });

  it("joins vertices only at exact positions and leaves points 4 cm apart alone", () => {
    const simfile = parseMap(collection(point("a", [0, 0]), point("b", [10, 0]), line([[0, 0], [5, 0]]), line([[5.04, 0], [10, 0]])));
    assert.equal(simfile.navigation!.nodes.length, 4);
    assert.doesNotThrow(() => checkJoins([
      { at: [0, 0, 0], label: "a", origin: [], crossing: false },
      { at: [0.0301, 0, 0], label: "b", origin: [], crossing: false }
    ]));
  });
});
