import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { filterLibrary, type LibraryGroup } from "./libraryFilter.js";

const groups: LibraryGroup[] = [
  { id: "rooms", label: "Rooms", rows: [{ id: "oak", subtitle: "room", title: "Oak Lane" }, { id: "market", subtitle: "square", title: "Market" }] },
  { id: "agents", label: "Agents", rows: [{ id: "ana", search: "agent:ana", subtitle: "presence-driven", title: "ana" }] },
];

describe("library search", () => {
  it("keeps every group when the query is blank", () => {
    assert.deepEqual(filterLibrary(groups, "  "), groups);
  });

  it("matches every word against title, subtitle, hidden search text and group", () => {
    assert.deepEqual(filterLibrary(groups, "oak").map((group) => group.rows.map((row) => row.id)), [["oak"]]);
    assert.deepEqual(filterLibrary(groups, "agent:ana").map((group) => group.id), ["agents"]);
    assert.deepEqual(filterLibrary(groups, "rooms square").flatMap((group) => group.rows.map((row) => row.id)), ["market"]);
  });

  it("drops groups with no matching rows", () => {
    assert.deepEqual(filterLibrary(groups, "nothing"), []);
  });
});
