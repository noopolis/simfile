import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

import type { RunTimeline } from "../store/timeline.js";
import { EntitiesSidebar } from "./EntitiesSidebar.js";

const emptyTimeline: RunTimeline = {
  elements: [],
  events: [],
  runId: "run:spatial",
  version: "simfile.run-timeline.v1",
};

describe("EntitiesSidebar", () => {
  it("renders Simfile meta and aggregate KPIs for spatial runs without listing raw particles", () => {
    const html = renderToStaticMarkup(createElement(EntitiesSidebar, {
      actionRows: 0,
      cursor: 0,
      meta: {
        description: "Self-driven particles align with nearby neighbors.",
        name: "vicsek-1995",
        title: "Vicsek Flocking",
      },
      onSelectVariable: () => {},
      spatialSamples: [{
        objects: [
          { id: "bird-0", position: [12.5, 4.2], velocity: [0.6, 0.8] },
          { id: "bird-1", position: [3.0, 9.1], velocity: [0.6, 0.8] },
        ],
        occupancy: {},
        tick: 4,
        transit: [],
      }],
      tick: 4,
      timeline: emptyTimeline,
      totalActionRows: 0,
    }));

    assert.match(html, /Vicsek Flocking/);
    assert.match(html, /Self-driven particles align with nearby neighbors\./);
    assert.match(html, /summary/);
    assert.match(html, /entities<\/dt><dd>2<\/dd>/);
    assert.match(html, /tick<\/dt><dd>4<\/dd>/);
    assert.match(html, /alignment<\/dt><dd>1\.00<\/dd>/);
    assert.doesNotMatch(html, /bird-0/);
    assert.doesNotMatch(html, /action log/);
    assert.doesNotMatch(html, /minds · 0/);
  });

  it("replaces generic panels when an extension owns the sidebar surface", () => {
    const html = renderToStaticMarkup(createElement(EntitiesSidebar, {
      actionRows: 0,
      cursor: 0,
      onSelectVariable: () => {},
      renderer: {
        id: "custom-sidebar",
        matches: () => true,
        mount: () => ({ unmount: () => {}, update: () => {} }),
        mountSidebar: () => ({ unmount: () => {}, update: () => {} }),
        ownedPrimarySurfaces: ["sidebar"],
      },
      rendererFrame: {
        nodes: [],
        onSelect: () => {},
        selectedNodeId: "world",
        spatialSamples: [],
        tick: 0,
        tickDurationMs: 100,
      },
      spatialSamples: [{
        objects: [{ id: "bird-0", position: [1, 2], velocity: [0, 0] }],
        occupancy: {},
        tick: 0,
        transit: [],
      }],
      tick: 0,
      timeline: emptyTimeline,
      totalActionRows: 0,
    }));

    assert.match(html, /data-sidebar-renderer="custom-sidebar"/);
    assert.doesNotMatch(html, /summary/);
  });
});
