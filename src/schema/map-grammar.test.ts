import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseWayChain } from "./map-grammar.js";

const hops = (text: string) => parseWayChain(text).map(({ from, to, oneWay }) => `${from}${oneWay ? ">" : "-"}${to}`);
const refuses = (text: string, message: string) => assert.throws(() => parseWayChain(text), { message });

describe("way chain grammar", () => {
  it("reads a two-way pair", () => {
    assert.deepEqual(parseWayChain("oak - market"), [{ from: "oak", to: "market", oneWay: false }]);
  });

  it("reads a one-way pair", () => {
    assert.deepEqual(parseWayChain("market > depot"), [{ from: "market", to: "depot", oneWay: true }]);
  });

  it("reads a chain as each neighbouring pair in turn", () => {
    assert.deepEqual(hops("oak - market - works - depot"), ["oak-market", "market-works", "works-depot"]);
  });

  it("mixes two-way and one-way pairs in one chain", () => {
    assert.deepEqual(hops("a - b > c - d > e"), ["a-b", "b>c", "c-d", "d>e"]);
  });

  it("accepts names with dashes, underscores and digits", () => {
    assert.deepEqual(hops("oak-lane_2 - market-east-1"), ["oak-lane_2-market-east-1"]);
  });

  it("ignores extra spaces, tabs, newlines and surrounding whitespace", () => {
    assert.deepEqual(hops("  oak \t-\n  market   >  depot  "), ["oak-market", "market>depot"]);
  });

  it("refuses an operator glued to a name", () => {
    refuses("oak>market", "\"oak>market\" is not a point name; put spaces around - and >");
    refuses("oak -market", "\"-market\" is not a point name; put spaces around - and >");
    refuses("oak- market", "\"oak-\" is not a point name; put spaces around - and >");
  });

  it("refuses tokens that are not names", () => {
    refuses("Oak - market", "\"Oak\" is not a point name");
    refuses("oak - 2nd", "\"2nd\" is not a point name");
    refuses("oak < market", "\"<\" is not a point name");
    refuses("oak -- market", "\"--\" is not a point name; put spaces around - and >");
  });

  it("refuses a chain of one point or none", () => {
    refuses("oak", "a way joins at least two points");
    refuses("", "a way joins at least two points");
    refuses("   ", "a way joins at least two points");
  });

  it("refuses two names without an operator between them", () => {
    refuses("oak market", "expected - or > between oak and market");
    refuses("oak - market depot", "expected - or > between market and depot");
  });

  it("refuses a missing point after an operator", () => {
    refuses("oak -", "expected a point name after -");
    refuses("oak - market >", "expected a point name after >");
    refuses("oak - > market", "expected a point name after -, not >");
  });

  it("refuses a chain that starts with an operator", () => {
    refuses("- oak - market", "a way cannot start with -");
    refuses("> oak", "a way cannot start with >");
  });
});
