import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

import {
  SimfileRunsStage,
  WorkspaceNav,
  buildWorkspaceGroups,
  type WorkspaceCatalog,
} from "./WorkspaceNav.js";

describe("WorkspaceNav & SimfileRunsStage", () => {
  it("indexes Simfiles in the left rail and orders each Simfile's runs newest-first", () => {
    const catalog: WorkspaceCatalog = {
      version: "simfile.workspace.v1",
      rootName: "experiments",
      defaultRunId: "flocking/vicsek/runs/console-new",
      runs: [
        {
          id: "flocking/vicsek/runs/console-old",
          group: "flocking/vicsek",
          runId: "vicsek-old",
          name: "vicsek-1995",
          title: "Vicsek Flocking",
          createdAt: "2026-11-21T10:00:00Z",
          ticks: 200,
          hasSpatial: true,
        },
        {
          id: "flocking/vicsek/runs/console-new",
          group: "flocking/vicsek",
          runId: "vicsek-new",
          name: "vicsek-1995",
          title: "Vicsek Flocking",
          createdAt: "2026-11-22T10:00:00Z",
          ticks: 1000,
          hasSpatial: true,
        },
      ],
      simfiles: [
        {
          id: "primer/greenbeard/scenarios/Simfile",
          group: "primer/greenbeard",
          name: "greenbeard",
          title: "Green Beard Altruism",
        },
      ],
    };

    const navHtml = renderToStaticMarkup(createElement(WorkspaceNav, {
      catalog,
      onOpenSimfile: () => {},
      onSelectGroup: () => {},
      selectedGroupId: "flocking/vicsek",
    }));

    assert.match(navHtml, /Simulations/);
    assert.match(navHtml, /Open Simfile/);
    assert.match(navHtml, /Vicsek Flocking/);
    assert.match(navHtml, /Green Beard Altruism/);
    assert.match(navHtml, /aria-current="page"/);
    assert.doesNotMatch(navHtml, /console-old/);

    const groups = buildWorkspaceGroups(catalog);
    const vicsek = groups.find((group) => group.id === "flocking/vicsek")!;
    assert.equal(vicsek.runs[0]?.id, "flocking/vicsek/runs/console-new");
    assert.equal(vicsek.runs[1]?.id, "flocking/vicsek/runs/console-old");

    const stageHtml = renderToStaticMarkup(createElement(SimfileRunsStage, {
      group: vicsek,
      onSelectRun: () => {},
    }));
    assert.match(stageHtml, /Runs \(2\)/);
    assert.match(stageHtml, /console-new/);
    assert.match(stageHtml, /1000t/);
  });
});
