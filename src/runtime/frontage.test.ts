import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { frontageOpen, terraceShare } from "./frontage.js";

describe("place frontage", () => {
  it("keeps window hours open across midnight and shut in the early morning", () => {
    assert.equal(frontageOpen(22 * 60, "11:00", "03:00"), true);
    assert.equal(frontageOpen(2 * 60, "11:00", "03:00"), true);
    assert.equal(frontageOpen(10 * 60, "11:00", "03:00"), false);
  });

  it("fills a terrace on a warm weekend evening and nearly empties it in the rain", () => {
    const open = { minute: 22 * 60, from: "16:00", to: "01:00" };
    const warm = terraceShare({ ...open, rain: 0, temperature: 20, weekend: true });
    const wet = terraceShare({ ...open, rain: 0.8, temperature: 20, weekend: true });
    assert.ok(warm > 0.9, String(warm));
    assert.ok(wet < 0.05, String(wet));
    assert.equal(terraceShare({ ...open, minute: 10 * 60, rain: 0, temperature: 22, weekend: false }), 0);
  });

  it("reads a 0.2 frontage and refuses it on 0.1", () => {
    const body = `
places:
  bar:
    label: Bar
    frontage:
      window: { color: "#9c1c2e", from: "11:00", to: "03:00", slots: 3 }
      terrace: { seats: 6, from: "16:00", to: "01:00" }
`;
    const parsed = parseSimfileSource(`simfile_version: "0.2"\nname: front\nclock:\n  seed: s\n  tick: 1m\n${body}`, { path: "Simfile.yaml" });
    assert.equal(parsed.simfile.places.bar?.frontage?.window?.slots, 3);
    assert.throws(() => parseSimfileSource(`simfile_version: "0.1"\nname: front\nclock:\n  seed: s\n  tick: 1m\n${body}`, { path: "Simfile.yaml" }),
      /frontage is a 0\.2 key/);
  });
});
