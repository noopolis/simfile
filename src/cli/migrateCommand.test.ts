import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { runCli } from "./index.js";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** Every artifact of a local run, by name; the manifest without the source identity that names the file's own bytes. */
const runBytes = async (simfile: string, out: string): Promise<Record<string, string>> => {
  assert.equal(await runCli(["run", simfile, "--local", "--ticks", "80", "--out", out]), 0);
  const files: Record<string, string> = {};
  for (const name of (await readdir(out)).sort()) {
    const text = await readFile(path.join(out, name), "utf8");
    if (name !== "manifest.yaml") files[name] = text;
    else {
      const { simfile_version: _version, source: { sha256: _sha, ...source }, ...manifest } = YAML.parse(text) as Record<string, any>;
      files[name] = YAML.stringify({ ...manifest, source });
    }
  }
  return files;
};

describe("simfile migrate", () => {
  it("rewrites a 0.1 world that then runs to the same bytes, checks in CI and migrates once", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-migrate-"));
    try {
      const simfile = path.join(dir, "Simfile");
      await copyFile(path.join(root, "fixtures/maps/closure-day/Simfile"), simfile);
      const before = await runBytes(simfile, path.join(dir, "before"));
      assert.equal(await runCli(["migrate", simfile, "--check"]), 1);
      assert.equal(await runCli(["migrate", simfile]), 0);
      const migrated = await readFile(simfile, "utf8");
      assert.match(migrated, /^simfile_version: "0\.2"$/mu);
      assert.equal(await runCli(["migrate", simfile, "--check"]), 0);
      assert.equal(await runCli(["migrate", simfile]), 0);
      assert.equal(await readFile(simfile, "utf8"), migrated);
      assert.deepEqual(await runBytes(simfile, path.join(dir, "after")), before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a missing path and unknown flags", async () => {
    assert.equal(await runCli(["migrate"]), 1);
    assert.equal(await runCli(["migrate", "Simfile", "--write"]), 1);
    assert.equal(await runCli(["migrate", path.join(tmpdir(), "no-such-simfile")]), 1);
  });
});
