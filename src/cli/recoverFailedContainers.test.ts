import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBootstrapComposedPhaseJournal, createComposedPhaseJournal } from "../compose/journal.js";
import { writeComposedPhaseJournal } from "../compose/journalStore.js";
import { lifecycleRequest } from "../compose/lifecycle.test-helper.js";
import { removeFailedRunContainers } from "./recoverFailedContainers.js";
import { runRecoverCli } from "./recover.js";

const sha = (character: string): `sha256:${string}` =>
  `sha256:${character.repeat(64)}`;

test("a failed run's organization container is removed with its world container", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "simfile-recover-org-"));
  const log = path.join(root, "docker.log");
  const docker = path.join(root, "docker");
  try {
    await writeFile(docker, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\n`);
    await chmod(docker, 0o755);
    const auth = path.join(root, "auth");
    await mkdir(path.join(auth, "target", "world-authority"), { recursive: true });
    await writeFile(path.join(auth, "target", "world-authority", "world.service.json"),
      JSON.stringify({ container_id: "b".repeat(64) }));
    const request = lifecycleRequest();
    const journal = createComposedPhaseJournal(request, "2026-08-16T00:00:00.000Z", {
      configuration: {
        organization_expectation: {
          deployment_name: "organization-unit", member_engines: {},
          moltnet_release: { architecture: "amd64", asset_sha256: sha("1"),
            release_version: "v1", source_revision: "a".repeat(40) },
          selected_target_receipt_digest: sha("2"), unit_id: "organization-unit-container",
          world_binding_digest: request.organization.world_bindings_digest,
        },
        readiness_expectation: { artifact_digest: null, bundle_digest: request.world.bundle_digest,
          capability_manifest_digests: [sha("3")], mechanics_sha256: sha("4"),
          normalized_checkpoint_sha256: sha("5"), run_id: request.run_id, world_instance_id: "world" },
        terminal_tick: 1,
        topology_expectation: { selected_target: { fingerprint: `sha256:${"6".repeat(32)}`,
          handle: `opaque_${"7".repeat(16)}` } },
      },
      provider: {
        compiled_output_directory: path.join(root, "compiled"),
        evidence_destination_directory: path.join(root, "evidence"),
        evidence_mount_path: "/var/lib/simfile/evidence",
        lifecycle_invocations: { down: `lci_${"a".repeat(16)}`, export: `lci_${"b".repeat(16)}`,
          up: `lci_${"c".repeat(16)}` },
        organization_handoff: { env_file: path.join(root, "env"),
          selected_target_receipt_file: path.join(root, "target"),
          world_bindings_file: path.join(root, "bindings") },
        organization_container_name: "simfile-org-failed",
        organization_image_tag: "organization-unit:run",
        organization_path: path.join(root, "Spawnfile"),
        process_environment: { SPAWNFILE_HOME: auth },
        spawnfile_bin: process.execPath, spawnfile_cwd: root,
        spawnfile_executable_sha256: sha("8"),
        terminal_artifact: { id: "terminal", max_bytes: 1024,
          path: "/tmp/spawnfile-public/terminal.json" },
        world_readiness_port: 8080,
      },
      secret_bindings: [{ name: "world_key", scope: "world", source_handle: `opaque_${"9".repeat(16)}` }],
      version: "simfile.composed-execution.v1",
    });
    const names = await removeFailedRunContainers({ ...journal, bootstrap: {
      provider: { docker_command: docker, process_environment: {} },
    } } as typeof journal);
    assert.deepEqual(names, ["simfile-org-failed", "b".repeat(64)]);
    assert.match(await readFile(log, "utf8"), /rm\n--force\nsimfile-org-failed/u);
  } finally { await rm(root, { force: true, recursive: true }); }
});

test("failed recover removes the run containers and names them", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "simfile-recover-rm-"));
  const support = path.join(root, "support");
  const auth = path.join(support, "auth");
  const journalPath = path.join(support, "journal.json");
  const log = path.join(root, "docker.log");
  const docker = path.join(root, "docker");
  try {
    await mkdir(path.join(auth, "target", "world-authority"), { recursive: true });
    await writeFile(path.join(auth, "target", "world-authority", "world.service.json"),
      JSON.stringify({ container_id: "a".repeat(64) }));
    await writeFile(docker, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\n`);
    await chmod(docker, 0o755);
    await chmod(support, 0o755);
    const runId = "run-recover-rm";
    const request = {
      descriptor_digest: sha("a"), mode: "live",
      organization: { artifact_digest: sha("b"), source_digest: sha("c"),
        world_bindings_digest: sha("d") },
      required_world_capabilities: ["simfile.world-decision-claim.v1"],
      run_id: runId, source_digest: sha("e"),
      target: { auth_profile: "scripted-no-model-auth", selector: "local_test" },
      version: "simfile.composed-run-request.v1",
      world: { artifact_manifest_digest: sha("f"), bundle_digest: sha("1"),
        runtime_abi: "simfile.world-sidecar-runtime.v1" },
    } as const;
    const capsule = {
      command_mode: "lifecycle-replay-smoke" as const,
      paths: {
        compiled: path.join(support, "compiled"), env_file: path.join(support, "env"),
        grants_file: path.join(support, "grants"), journal: journalPath,
        organization_evidence: path.join(support, "org-evidence"),
        organization_path: path.join(root, "Spawnfile"),
        preflight_report: path.join(support, "preflight-report.json"),
        prepared_plan: path.join(support, "plan"), run: path.join(root, "run"),
        selected_target_file: path.join(support, "selected"),
        simfile: path.join(root, "Simfile"), support_root: support,
        world_bindings_file: path.join(support, "bindings"),
        world_evidence: path.join(support, "world-evidence"),
        world_evidence_archive: path.join(support, "world.tar"),
      },
      project: { compile_fingerprint: "sf1:aaaaaaaaaaaa", descriptor_digest: sha("a"),
        preflight_report_digest: sha("0"), seed: "seed", simfile_source_digest: sha("e"),
        spawnfile_source_digest: sha("c") },
      provider: { base_image: "node:22-bookworm-slim", capability_contract_digest: sha("2"),
        context: "local_test", docker_command: docker,
        process_environment: { NOOPOLIS_RUN_ID: runId, SPAWNFILE_HOME: auth },
        spawnfile_bin: path.join(root, "spawnfile"), spawnfile_cwd: root,
        spawnfile_executable_sha256: sha("3"), spawnfile_package_version: "0.1.55" as const },
      run_id: runId, version: "simfile.composed-bootstrap-capsule.v2" as const,
    };
    const journal = createBootstrapComposedPhaseJournal(request, capsule,
      "2026-08-16T00:00:00.000Z");
    await writeComposedPhaseJournal(journalPath, journal);
    const stderr: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      const code = await runRecoverCli([
        "--journal", journalPath, "--run-id", runId,
        "--authority-digest", journal.authority_digest,
      ]);
      assert.equal(code, 1);
    } finally { process.stderr.write = original; }
    assert.match(stderr.join(""), new RegExp(`removed containers: ${"a".repeat(64)}`));
    assert.match(await readFile(log, "utf8"), new RegExp(`rm\\n--force\\n${"a".repeat(64)}`));
  } finally { await rm(root, { force: true, recursive: true }); }
});
