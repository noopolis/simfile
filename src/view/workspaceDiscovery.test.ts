import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { fileURLToPath } from "node:url";

import { discoverWorkspace } from "./workspaceDiscovery.js";

describe("discoverWorkspace", () => {
  it("discovers Simfiles and recorded runs grouped by project folder", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "simfile-workspace-"));
    try {
      const simDir = path.join(root, "flocking", "vicsek", "scenarios");
      const runDir = path.join(root, "flocking", "vicsek", "runs", "pilot-1");
      await mkdir(simDir, { recursive: true });
      await mkdir(runDir, { recursive: true });

      await writeFile(path.join(simDir, "Simfile"), [
        'simfile_version: "0.1"',
        "meta:",
        "  name: vicsek-1995",
        "  title: Vicsek Flocking",
        "  description: Self-driven particles align with nearby neighbors.",
        "clock:",
        "  seed: s1",
        "  tick: 1s",
        "  phases:",
        '    day: "09:00"',
      ].join("\n"), "utf8");

      await writeFile(path.join(runDir, "manifest.json"), JSON.stringify({
        version: "simfile.run-manifest.v1",
        run_id: "vicsek-pilot-1",
        created_at: "2026-11-28T10:00:00.000Z",
        contract_versions: {},
        artifacts: [{ path: "dynamics/spatial.jsonl", sha256: "a".repeat(64) }],
        engine: "simfile.dynamics.local",
        world: {
          ticks: 100,
          simfile_name: "vicsek-1995",
          meta: { name: "vicsek-1995", title: "Vicsek Flocking" },
        },
      }), "utf8");

      const workspace = await discoverWorkspace(root);
      assert.ok(workspace !== null);
      assert.equal(workspace.runs.length, 1);
      assert.equal(workspace.runs[0]?.id, "flocking/vicsek/runs/pilot-1");
      assert.equal(workspace.runs[0]?.group, "flocking/vicsek");
      assert.equal(workspace.runs[0]?.title, "Vicsek Flocking");
      assert.equal(workspace.runs[0]?.hasSpatial, true);
      assert.equal(workspace.simfiles.length, 1);
      assert.equal(workspace.simfiles[0]?.group, "flocking/vicsek");
      assert.equal(workspace.simfiles[0]?.title, "Vicsek Flocking");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("lists the repository's examples folder, 0.2 worlds included", async () => {
    const workspace = await discoverWorkspace(fileURLToPath(new URL("../../examples", import.meta.url)));
    assert.ok(workspace !== null);
    assert.deepEqual(workspace.simfiles.map((simfile) => simfile.id).sort(),
      ["ants/Simfile", "apron/Simfile", "composed-development/Simfile", "jungian-dialogue/Simfile", "small-town/Simfile"]);
  });
});
