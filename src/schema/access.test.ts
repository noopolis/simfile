import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { namedActors } from "../runtime/goal-actors.js";
import { engineGrants, holderGrants, worldAccess, worldParticipants } from "./access.js";
import { parseSimfileSource } from "./parse.js";

const world = (extra = "", actors = `
actors:
  analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }
  cy: { policy: commuter, access: commuter, goals: [{ at: works, by: "09:00" }] }
  ana: { policy: agent, access: commuter, entity: entity:ana, senses: [sense:dream], affordances: [affordance:wave] }`) => `simfile_version: "0.2"
name: one-place
clock: { seed: one-place, tick: 1m }
places: { home: {}, works: {} }
presence: { cy: home, ana: home }
routes:
  home-works: { from: home, to: works, travel_ticks: 3 }
policies:
  commuter: { kind: goal_seeker }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  residents: { count: 3, policy: commuter, access: commuter, anchors: { base: [home] }, goals: [{ at: works, by: "09:00" }] }
${actors}
world:
  id: studio
${extra}`;

describe("one permission place", () => {
  it("gives each holder its access set and what it adds inline", () => {
    const { simfile } = parseSimfileSource(world());
    assert.deepEqual(holderGrants(simfile, simfile.actors!.ana!), {
      senses: ["sense:agenda", "sense:here", "sense:dream"], affordances: ["affordance:go", "affordance:wave"]
    });
    assert.deepEqual(engineGrants(simfile, simfile.actors!.ana!), { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] });
    assert.deepEqual(engineGrants(simfile, simfile.cohorts!.residents!), { senses: ["sense:agenda", "sense:here"], affordances: ["affordance:go"] });
  });

  it("seats in the world server exactly the actors with an entity, with their world-surface grants", () => {
    const { simfile } = parseSimfileSource(world());
    assert.deepEqual(worldParticipants(simfile), ["ana", "analyst"]);
    assert.deepEqual(worldAccess(simfile), {
      id: "studio",
      grants: {
        analyst: { entity: "entity:analyst", senses: ["sense:dream"], affordances: [] },
        ana: { entity: "entity:ana", senses: ["sense:dream"], affordances: ["affordance:wave"] }
      }
    });
    // The engine runs bodies: the analyst is a mind with no presence, so only the world server seats it.
    assert.deepEqual(namedActors(simfile, new Map()).map((actor) => [actor.id, [...actor.senses], actor.affordances]), [
      ["ana", ["sense:agenda", "sense:here"], ["affordance:go"]],
      ["cy", ["sense:agenda", "sense:here"], ["affordance:go"]]
    ]);
  });

  it("follows a change to the one place everywhere it is read", () => {
    const narrowed = world().replace("affordances: [affordance:go] }\ncohorts", "affordances: [] }\ncohorts");
    assert.throws(() => parseSimfileSource(narrowed), /policy commuter acts by affordance:go, which actor cy is not granted/u);
    const { simfile } = parseSimfileSource(narrowed
      .replace("residents: { count: 3, policy: commuter, access: commuter,", "residents: { count: 3, policy: commuter, access: commuter, affordances: [affordance:go],")
      .replace("cy: { policy: commuter, access: commuter,", "cy: { policy: commuter, access: commuter, affordances: [affordance:go],"));
    assert.deepEqual(engineGrants(simfile, simfile.actors!.ana!).affordances, []);
    assert.deepEqual(namedActors(simfile, new Map()).find((actor) => actor.id === "ana")!.affordances, []);
    assert.deepEqual(worldAccess(simfile)!.grants.ana!.affordances, ["affordance:wave"]);
  });

  it("refuses every other place a grant could be written, with migration guidance on 0.1 grants keys", () => {
    const valid = world();
    assert.doesNotThrow(() => parseSimfileSource(valid));
    for (const [label, source, pattern] of [
      ["world.grants", valid.replace("  id: studio\n", "  id: studio\n  grants: { analyst: { entity: entity:analyst } }\n"), /world\.grants.*0\.2.*actors.*access.*simfile migrate/u],
      ["actor grants", valid.replace("cy: { policy: commuter, access: commuter,", "cy: { policy: commuter, grants: { senses: [sense:here] },"), /actors\.cy\.grants.*0\.2.*actors.*access.*simfile migrate/u],
      ["cohort grants", valid.replace("residents: { count: 3, policy: commuter, access: commuter,", "residents: { count: 3, policy: commuter, grants: { senses: [sense:here] },"), /cohorts\.residents\.grants.*0\.2.*actors.*access.*simfile migrate/u],
      ["top-level grants", `${valid}grants: {}\n`, /Unrecognized key/u],
      ["an unknown access key", valid.replace("affordances: [affordance:go] }\ncohorts", "affordances: [affordance:go], entity: entity:x }\ncohorts"), /Unrecognized key/u]
    ] as const) assert.throws(() => parseSimfileSource(source), pattern, label);
  });

  it("checks names, entities and where world-surface grants may go", () => {
    const valid = world();
    const refused: [string, RegExp][] = [
      [valid.replace("cy: { policy: commuter, access: commuter,", "cy: { policy: commuter, access: walker,"), /actor cy uses unknown access set walker/u],
      [valid.replace("residents: { count: 3, policy: commuter, access: commuter,", "residents: { count: 3, policy: commuter, access: walker,"), /cohort residents uses unknown access set walker/u],
      [valid.replace("analyst: { policy: agent, entity: entity:analyst,", "analyst: { policy: agent,"), /actor analyst holds sense:dream, a world-surface resource, but has no entity/u],
      [valid.replace("residents: { count: 3, policy: commuter, access: commuter,", "residents: { count: 3, policy: commuter, access: commuter, senses: [sense:dream],"), /cohort residents holds sense:dream, a world-surface resource/u],
      [valid.replace("world:\n  id: studio\n", ""), /actor analyst has an entity, but the world declares no id/u],
      [valid.replace("analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }", "analyst: { policy: agent, senses: [sense:agenda] }"), /actor analyst has a policy but no presence/u],
      [valid.replace("access: commuter, goals", "access: commuter, senses: [sense:here], goals"), /^(?!)/u]
    ];
    for (const [source, message] of refused.slice(0, -1)) assert.throws(() => parseSimfileSource(source), message);
    // Inline senses add to an access set, so repeating one is harmless.
    assert.doesNotThrow(() => parseSimfileSource(refused.at(-1)![0]));
  });

  it("refuses an unused access set with an undeclared instrument or world-surface reference", () => {
    const withUnusedInstrument = world().replace(
      "access:\n",
      "access:\n  unused: { senses: [sense:instrument/missing] }\n"
    );
    assert.throws(
      () => parseSimfileSource(withUnusedInstrument),
      /access set unused grants sense:instrument\/missing, but no instrument missing is declared/u
    );
    const noWorld = `simfile_version: "0.2"
name: no-world
clock: { seed: no-world, tick: 1m }
places: { home: {} }
access:
  unused: { senses: [sense:phantom] }
`;
    assert.throws(
      () => parseSimfileSource(noWorld),
      /access set unused holds sense:phantom, a world-surface resource, but the world declares no id/u
    );
    assert.throws(
      () => parseSimfileSource(noWorld.replace("senses: [sense:phantom]", "affordances: [affordance:phantom]")),
      /access set unused holds affordance:phantom, a world-surface resource, but the world declares no id/u
    );
  });

  it("warns when a seat-only agent holds engine grants like sense:here or affordance:go", () => {
    const seatedWithInline = world().replace(
      "analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }",
      "analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream, sense:here], affordances: [affordance:go] }"
    );
    const { warnings: inlineWarnings } = parseSimfileSource(seatedWithInline);
    assert.ok(
      inlineWarnings.some((warning) => /actor "analyst".*sense:here.*affordance:go/u.test(warning)),
      `expected seat-only warning, got: ${JSON.stringify(inlineWarnings)}`
    );
    const seatedWithSet = world().replace(
      "analyst: { policy: agent, entity: entity:analyst, senses: [sense:dream] }",
      "analyst: { policy: agent, access: commuter, entity: entity:analyst, senses: [sense:dream] }"
    );
    const { warnings: setWarnings } = parseSimfileSource(seatedWithSet);
    assert.ok(
      setWarnings.some((warning) => /actor "analyst".*sense:here.*affordance:go/u.test(warning)),
      `expected seat-only warning via access set, got: ${JSON.stringify(setWarnings)}`
    );
    // An agent with a presence is an engine actor and gets no seat-only warning.
    assert.deepEqual(parseSimfileSource(world()).warnings, []);
  });
});
