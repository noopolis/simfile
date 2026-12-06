import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { engineGrants, worldAccess } from "./access.js";
import { readSimfileFiles } from "./map-file.js";
import { parseSimfileSource } from "./parse.js";
import { migrateSimfileSource } from "./version.js";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

const simfilesUnder = async (dir: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== "runs") found.push(...await simfilesUnder(full));
    else if (entry.isFile() && entry.name === "Simfile") found.push(full);
  }
  return found.sort();
};

// The small-town fixtures are that example's history and borrow its map file.
const town = { "./town.geojson": await readFile(path.join(root, "examples/small-town/town.geojson"), "utf8") };

/** Every 0.1 Simfile in this repository's fixtures, with the files its map references. */
const corpus = await Promise.all((await simfilesUnder(path.join(root, "fixtures"))).map(async (file) => {
  const source = await readFile(file, "utf8");
  return { file: path.relative(root, file), source, files: await readSimfileFiles(file, source).catch(() => town) };
}));
const v01 = corpus.filter(({ source }) => /^simfile_version: "0\.1"/mu.test(source));

type Raw = Record<string, any>;
const listsOf = (grants: Raw | undefined) => ({ senses: grants?.senses ?? [], affordances: grants?.affordances ?? [] });
const withoutVersion = (simfile: Raw): Raw => ({ ...simfile, simfile_version: undefined });

describe("Simfile 0.1 lowering", () => {
  it("covers a corpus with actor, cohort and world grants", () => {
    assert.ok(v01.length >= 10, `found ${v01.length} 0.1 fixtures`);
    const raw = v01.map(({ source }) => YAML.parse(source) as Raw);
    assert.ok(raw.some((world) => Object.values(world.actors ?? {}).some((actor: any) => actor.grants)));
    assert.ok(raw.some((world) => Object.keys(world.world?.grants ?? {}).length > 0));
  });

  it("gives every 0.1 holder exactly the grants its 0.1 file wrote", () => {
    for (const { file, source, files } of v01) {
      const raw = YAML.parse(source) as Raw;
      const { simfile } = parseSimfileSource(source, { files });
      assert.equal(simfile.simfile_version, "0.1", file);
      for (const [id, actor] of Object.entries<Raw>(raw.actors ?? {}))
        if (actor.grants) assert.deepEqual(engineGrants(simfile, simfile.actors![id]!), listsOf(actor.grants), `${file} actor ${id}`);
      for (const [id, cohort] of Object.entries<Raw>(raw.cohorts ?? {}))
        assert.deepEqual(engineGrants(simfile, simfile.cohorts![id]!), listsOf(cohort.grants), `${file} cohort ${id}`);
      const participants = Object.entries<Raw>(raw.world?.grants ?? {})
        .map(([id, grant]) => [id, { entity: grant.entity, ...listsOf(grant) }] as const);
      if (raw.world) assert.deepEqual(worldAccess(simfile), { id: raw.world.id, grants: Object.fromEntries(participants) }, file);
      else assert.equal(worldAccess(simfile), undefined, file);
    }
  });

  it("migrates every 0.1 fixture to 0.2 that reads back the same, and only once", () => {
    for (const { file, source, files } of v01) {
      const migrated = migrateSimfileSource(source);
      assert.equal(migrated.changed, true, file);
      assert.match(migrated.text, /^simfile_version: "0\.2"$/mu, file);
      assert.doesNotMatch(migrated.text, /^\s*grants:/mu, file);
      const before = parseSimfileSource(source, { files });
      const after = parseSimfileSource(migrated.text, { files });
      assert.equal(after.simfile.simfile_version, "0.2", file);
      assert.deepEqual(withoutVersion(after.simfile), withoutVersion(before.simfile), file);
      assert.deepEqual(after.warnings, before.warnings, file);
      assert.deepEqual(migrateSimfileSource(source), migrated, `${file} migrates deterministically`);
      assert.deepEqual(migrateSimfileSource(migrated.text), { from: "0.2", text: migrated.text, changed: false }, `${file} migrates once`);
    }
  });

  it("runs every migrated trace fixture to the same events and samples as its 0.1 file", () => {
    for (const { file, source, files } of v01) {
      const before = parseSimfileSource(source, { files }).simfile;
      if (before.dynamics !== undefined) continue;
      const after = parseSimfileSource(migrateSimfileSource(source).text, { files }).simfile;
      const run = (simfile: typeof before) => runSimfileTrace(simfile, { runId: "lowering", seed: simfile.clock.seed, ticks: 40 });
      const [a, b] = [run(before), run(after)];
      assert.deepEqual(b.events.map(stableStringify), a.events.map(stableStringify), file);
      assert.deepEqual(b.samples.map(stableStringify), a.samples.map(stableStringify), file);
    }
  });
});

const world01 = `simfile_version: "0.1"
name: anchors
# The town clock.
clock: { seed: anchors, tick: 1s }
places: { home: {}, work: {} }
presence: { ana: home, bo: home }
policies:
  commuter: { kind: goal_seeker }
routes:
  home-work: { from: home, to: work, travel_ticks: 3 }
actors:
  # Ana walks.
  ana: { policy: commuter, grants: &commuter { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:01" }] }
  bo:
    policy: commuter
    grants: *commuter
    goals: [{ at: work, by: "00:02" }]
world:
  id: town
  grants:
    ana: { entity: entity:ana, senses: [sense:view] }
    analyst:
      entity: entity:analyst
      senses: [sense:view]
`;

describe("simfile migrate", () => {
  it("turns grants shared by an anchor into an access set, keeps comments and seats world participants", () => {
    const { text } = migrateSimfileSource(world01);
    const migrated = YAML.parse(text) as Raw;
    assert.deepEqual(migrated.access, { commuter: { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] } });
    assert.equal(migrated.actors.bo.access, "commuter");
    assert.deepEqual(migrated.actors.ana, { policy: "commuter", access: "commuter", goals: [{ at: "work", by: "00:01" }], entity: "entity:ana", senses: ["sense:view"] });
    assert.deepEqual(migrated.actors.analyst, { policy: "agent", entity: "entity:analyst", senses: ["sense:view"] });
    assert.deepEqual(migrated.world, { id: "town" });
    assert.match(text, /# The town clock\./u);
    assert.match(text, /# Ana walks\./u);
    assert.doesNotMatch(text, /[&*]commuter/u);
    const before = parseSimfileSource(world01).simfile;
    const after = parseSimfileSource(text).simfile;
    assert.deepEqual(engineGrants(after, after.actors!.ana!), { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] });
    assert.deepEqual(worldAccess(after), worldAccess(before));
    assert.deepEqual(worldAccess(after)!.grants.ana, { entity: "entity:ana", senses: ["sense:view"], affordances: [] });
  });

  it("rewrites only the keys that change, in block and flow maps alike", () => {
    const source = `simfile_version: "0.1"
name: blocks
clock: { seed: blocks, tick: 1s }
places: { home: {}, work: {} }
presence: { cy: home }
policies:
  commuter: { kind: goal_seeker }
cohorts:
  crowd:
    count: 3
    policy: commuter
    # Every member senses and goes.
    grants:
      senses:
        - sense:agenda
        - sense:here
      affordances: [affordance:go]
    anchors: { home: [home] }
    goals:
      - { at: work, by: "00:01" }
actors:
  cy:
    policy: commuter
    grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
    goals: [{ at: work }]
  dee:
    walk_speed: 1.2
world: { id: town, grants: { cy: { entity: entity:cy, senses: [sense:view] }, dee: { entity: entity:dee } } }
`;
    assert.equal(migrateSimfileSource(source).text, `simfile_version: "0.2"
name: blocks
clock: { seed: blocks, tick: 1s }
places: { home: {}, work: {} }
presence: { cy: home }
policies:
  commuter: { kind: goal_seeker }
cohorts:
  crowd:
    count: 3
    policy: commuter
    # Every member senses and goes.
    senses: [sense:agenda, sense:here]
    affordances: [affordance:go]
    anchors: { home: [home] }
    goals:
      - { at: work, by: "00:01" }
actors:
  cy:
    policy: commuter
    entity: entity:cy
    senses: [sense:agenda, sense:here, sense:view]
    affordances: [affordance:go]
    goals: [{ at: work }]
  dee:
    walk_speed: 1.2
    policy: agent
    entity: entity:dee
world: { id: town }
`);
  });

  it("migrates JSON Simfiles as JSON", () => {
    const source = JSON.stringify(YAML.parse(world01));
    const { text, changed } = migrateSimfileSource(source, { path: "world.json" });
    assert.equal(changed, true);
    const migrated = JSON.parse(text) as Raw;
    assert.equal(migrated.simfile_version, "0.2");
    assert.equal(migrated.world.grants, undefined);
    assert.deepEqual(worldAccess(parseSimfileSource(text, { path: "world.json" }).simfile), worldAccess(parseSimfileSource(world01).simfile));
  });

  it("refuses an unknown version and 0.2 keys in a file that declares 0.1", () => {
    assert.throws(() => migrateSimfileSource(world01.replace('"0.1"', '"0.3"')), /simfile_version must be one of/u);
    assert.throws(() => parseSimfileSource(world01.replace("actors:", "access: {}\nactors:")), /access is a 0\.2 key/u);
    assert.throws(() => parseSimfileSource(world01.replace("  bo:\n", "  bo:\n    senses: [sense:here]\n")), /actors\.bo\.senses is a 0\.2 key/u);
    const withRadius = `${world01}navigation:\n  nodes: [[0,0,0,0],[10,0,0,0]]\n  links: [[0,1]]\n  foot_spacing: 0.65\n  detail_radius: 25\n`;
    assert.throws(() => parseSimfileSource(withRadius), /navigation\.detail_radius is a 0\.2 key/u);
    const v02 = `simfile_version: "0.2"\nname: radius\nclock: { seed: r, tick: 1s }\nnavigation:\n  nodes: [[0,0,0,0],[10,0,0,0]]\n  links: [[0,1]]\n  foot_spacing: 0.65\n  detail_radius: 25\n`;
    assert.equal(parseSimfileSource(v02).simfile.navigation?.detail_radius, 25);
    assert.throws(() => parseSimfileSource(v02.replace("  foot_spacing: 0.65\n", "")), /detail_radius requires foot_spacing/u);
  });

  it("migrates whole-actor YAML aliases without corrupting ranges or leaking world grants", () => {
    const sharedActor = `simfile_version: "0.1"
name: aliased-actors
clock: { seed: aliased, tick: 1s }
places: { home: {}, work: {} }
presence: { gaius: home, livia: home }
policies:
  commuter: { kind: goal_seeker }
routes:
  home-work: { from: home, to: work, travel_ticks: 3 }
actors:
  gaius: &base { policy: commuter, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:01" }] }
  livia: *base
`;
    const migrated = migrateSimfileSource(sharedActor);
    assert.equal(migrated.changed, true);
    assert.doesNotMatch(migrated.text, /\]s:/u);
    const before = parseSimfileSource(sharedActor);
    const after = parseSimfileSource(migrated.text);
    assert.deepEqual(withoutVersion(after.simfile), withoutVersion(before.simfile));

    // When only one aliased holder receives a world grant, materialize the diverging alias without leaking it.
    const divergingOnAlias = `${sharedActor}world:
  id: rome
  grants:
    livia: { entity: entity:livia, senses: [sense:forum] }
`;
    const migratedAlias = migrateSimfileSource(divergingOnAlias);
    assert.deepEqual(
      withoutVersion(parseSimfileSource(migratedAlias.text).simfile),
      withoutVersion(parseSimfileSource(divergingOnAlias).simfile)
    );
    assert.equal(parseSimfileSource(migratedAlias.text).simfile.actors!.gaius!.entity, undefined);
    assert.equal(parseSimfileSource(migratedAlias.text).simfile.actors!.livia!.entity, "entity:livia");

    const divergingOnOwner = `${sharedActor}world:
  id: rome
  grants:
    gaius: { entity: entity:gaius, senses: [sense:forum] }
`;
    const migratedOwner = migrateSimfileSource(divergingOnOwner);
    assert.deepEqual(
      withoutVersion(parseSimfileSource(migratedOwner.text).simfile),
      withoutVersion(parseSimfileSource(divergingOnOwner).simfile)
    );
    assert.equal(parseSimfileSource(migratedOwner.text).simfile.actors!.gaius!.entity, "entity:gaius");
    assert.equal(parseSimfileSource(migratedOwner.text).simfile.actors!.livia!.entity, undefined);

    // An anchored grants block inside an anchored actor does not double-count anchor uses.
    const nestedAnchor = sharedActor.replace("grants: {", "grants: &g {");
    const migratedNested = migrateSimfileSource(nestedAnchor);
    assert.deepEqual(
      withoutVersion(parseSimfileSource(migratedNested.text).simfile),
      withoutVersion(parseSimfileSource(nestedAnchor).simfile)
    );
  });

  it("migrates empty block-style actor grants to a valid empty actor map instead of null", () => {
    const emptyBlock = `simfile_version: "0.1"
name: empty-grants
clock: { seed: empty-grants, tick: 1s }
places: { home: {} }
presence: { livia: home }
actors:
  livia:
    grants: {}
`;
    const { text } = migrateSimfileSource(emptyBlock);
    assert.match(text, /livia: \{\}/u);
    const after = parseSimfileSource(text).simfile;
    assert.deepEqual(after.actors!.livia, {});
    assert.deepEqual(withoutVersion(after), withoutVersion(parseSimfileSource(emptyBlock).simfile));

    const emptyAnchored = `simfile_version: "0.1"
name: empty-anchored
clock: { seed: empty-anchored, tick: 1s }
places: { home: {} }
presence: { gaius: home, livia: home }
actors:
  gaius: &base
    grants: {}
  livia: *base
`;
    const anchoredResult = migrateSimfileSource(emptyAnchored);
    assert.deepEqual(
      withoutVersion(parseSimfileSource(anchoredResult.text).simfile),
      withoutVersion(parseSimfileSource(emptyAnchored).simfile)
    );
  });

  it("preserves comments inside a rewritten block grants map", () => {
    const commented = `simfile_version: "0.1"
name: comments
clock: { seed: comments, tick: 1s }
places: { home: {}, work: {} }
presence: { cy: home }
policies:
  commuter: { kind: goal_seeker }
routes:
  home-work: { from: home, to: work, travel_ticks: 3 }
actors:
  cy:
    policy: commuter
    grants: # actor permissions
      # read schedule and place
      senses:
        # agenda comes first
        - sense:agenda
        - sense:here
      # allowed to move
      affordances: [affordance:go] # travel act
    goals: [{ at: work, by: "00:01" }]
`;
    const { text } = migrateSimfileSource(commented);
    assert.match(text, /# actor permissions/u);
    assert.match(text, /# read schedule and place/u);
    assert.match(text, /# agenda comes first/u);
    assert.match(text, /# allowed to move/u);
    assert.match(text, /# travel act/u);
    assert.deepEqual(
      withoutVersion(parseSimfileSource(text).simfile),
      withoutVersion(parseSimfileSource(commented).simfile)
    );
  });

  it("refuses 0.1 world.grants that name engine-reserved senses or affordances instead of dropping them", () => {
    for (const [field, reference] of [
      ["senses", "sense:here"],
      ["senses", "sense:agenda"],
      ["affordances", "affordance:go"]
    ] as const) {
      const source = `simfile_version: "0.1"
name: reserved-world
clock: { seed: reserved-world, tick: 1s }
world:
  id: studio
  grants:
    tester:
      entity: entity:tester
      ${field}: [${reference}]
`;
      assert.throws(() => parseSimfileSource(source), /reserved for the goal engine/u, reference);
      assert.throws(() => migrateSimfileSource(source), /reserved for the goal engine/u, reference);
    }
  });
});
