import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "./parse.js";
import { linkAllowedForProfile, placeRestAllowed, resolveMovementProfile } from "./profiles.js";

const BASE_WORLD = `simfile_version: "0.2"
name: apron-schema
clock: { seed: s1, tick: 1s, sim_per_tick: 5s }
places:
  gate: { at: p0, classes: [terminal, apron] }
  stand: { at: p2, classes: [stand, apron] }
  depot: { at: p3, classes: [bay] }
map:
  points:
    p0: [0, 0]
    p1: [50, 0]
    p2: [100, 0]
    p3: [50, 40]
    air1: [50, 0, 120]
    air2: [100, 0, 120]
  ways:
    - { chain: "p0 - p1", section: s_walk, classes: [walkway, apron] }
    - { chain: "p1 - p2", section: s_shared, classes: [walkway, service_lane, taxiway] }
    - { chain: "p1 - p3", section: s_bay, classes: [service_lane] }
    - { chain: "p2 - air2 - air1", section: s_air, classes: [corridor] }
movement_profiles:
  walker:
    speed: 1.4
    size: [0.65, 0.65, 1.7]
    classes: [walkway]
    rest_classes: [terminal, apron]
    yield_priority: 10
  tug:
    speed: 8.5
    size: [4.2, 2.0, 2.2]
    classes: [service_lane]
    rest_classes: [bay, apron]
    yield_priority: 5
  craft:
    speed: 45
    size: [18, 16, 6]
    classes: [taxiway, corridor]
    rest_classes: [stand]
    yield_priority: 20
    altitude: [0, 300]
navigation:
  foot_spacing: 0.65
  openings:
    - { section: s_shared, cycle_ticks: 10, open_ticks: 4, offset_ticks: 2, classes: [service_lane] }
    - { node: p1, cycle_ticks: 8, open_ticks: 5 }
access:
  crew:
    senses: [sense:agenda, sense:here]
    affordances: [affordance:go]
    profile: walker
    classes: [apron]
  tug_op:
    senses: [sense:agenda, sense:here]
    affordances: [affordance:go]
    profile: tug
policies:
  mover: { kind: goal_seeker, margin: 10s }
presence: { ada: gate, ben: gate, cy: depot }
actors:
  ada: { policy: mover, access: crew, goals: [{ at: stand, by: "00:05" }] }
  ben: { policy: mover, access: crew, speed: 1.8, goals: [{ at: stand, by: "00:05" }] }
  cy: { policy: mover, access: tug_op, goals: [{ at: stand, by: "00:05" }] }
groups:
  pair:
    members: [ada, ben]
    leader: ada
    cohesion: 4
    split: on_wait
    rejoin: at_destination
cohorts:
  crew_teams:
    count: 6
    policy: mover
    access: crew
    group_size: { uniform: [2, 3] }
    cohesion: 5
    split: on_capacity
    rejoin: at_destination
    params: { speed: { uniform: [1.1, 1.6] } }
    anchors: { start: [gate], dest: [stand] }
    goals: [{ at: dest, by: "00:10" }]
`;

describe("movement profiles, classes, openings, and groups schema", () => {
  it("parses profiles, access classes, lowered map classes/openings, and linked groups", () => {
    const { simfile, warnings } = parseSimfileSource(BASE_WORLD);
    assert.deepEqual(warnings, []);
    assert.equal(simfile.movement_profiles?.tug?.speed, 8.5);
    assert.equal(simfile.movement_profiles?.craft?.speed, 45);
    assert.deepEqual(simfile.movement_profiles?.craft?.altitude, [0, 300]);
    assert.equal(simfile.navigation?.openings?.length, 2);
    assert.equal(typeof simfile.navigation?.openings?.[1]?.node, "number");
    assert.equal(simfile.groups?.pair?.leader, "ada");
    assert.deepEqual(simfile.cohorts?.crew_teams?.group_size, { uniform: [2, 3] });

    const adaProfile = resolveMovementProfile(simfile, "ada");
    assert.equal(adaProfile.id, "walker");
    assert.equal(adaProfile.speed, 1.4);
    assert.equal(adaProfile.yieldPriority, 10);
    assert.deepEqual([...adaProfile.classes!].sort(), ["apron", "walkway"]);

    const benProfile = resolveMovementProfile(simfile, "ben");
    assert.equal(benProfile.speed, 1.8);

    const cyProfile = resolveMovementProfile(simfile, "cy");
    assert.equal(cyProfile.id, "tug");
    assert.equal(cyProfile.speed, 8.5);
    assert.equal(cyProfile.diameter, 4.2);

    assert.equal(linkAllowedForProfile(["walkway"], 0, 0, adaProfile.classes, adaProfile.altitude), true);
    assert.equal(linkAllowedForProfile(["taxiway"], 0, 0, adaProfile.classes, adaProfile.altitude), false);
    assert.equal(linkAllowedForProfile(["corridor"], 0, 120, new Set(["corridor"]), [0, 100]), false);
    assert.equal(linkAllowedForProfile(["corridor"], 0, 120, new Set(["corridor"]), [0, 300]), true);
    assert.equal(placeRestAllowed(["bay"], ["stand"]), false);
    assert.equal(placeRestAllowed(["stand", "apron"], ["stand"]), true);
  });

  it("reads GeoJSON classes tags onto lowered navigation links", () => {
    const geojson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [0, 0] }, properties: { id: "a" } },
        { type: "Feature", geometry: { type: "Point", coordinates: [20, 0] }, properties: { id: "b" } },
        { type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [20, 0]] }, properties: { section: "s1", classes: "walkway, service_lane" } }
      ]
    });
    const source = `simfile_version: "0.2"
name: geo-classes
clock: { seed: g, tick: 1s }
places: { a: { at: a }, b: { at: b } }
map: ./net.geojson
`;
    const { simfile } = parseSimfileSource(source, { files: { "./net.geojson": geojson } });
    const first = simfile.navigation!.links[0]!;
    const options = typeof first[2] === "object" ? first[2] : first[3];
    assert.deepEqual(options?.classes, ["walkway", "service_lane"]);
  });

  it("refuses unknown profiles, disallowed rest places, invalid openings, and malformed groups", () => {
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("profile: tug", "profile: missing")), /unknown movement profile missing/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("at: stand, by: \"00:05\"", "at: depot, by: \"00:05\"")), /does not allow profile walker to rest/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("open_ticks: 4", "open_ticks: 10")), /open_ticks must be less than cycle_ticks/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("section: s_shared, cycle_ticks", "section: no_such, cycle_ticks")), /unknown navigation opening section/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("leader: ada", "leader: cy")), /group leader must be one of its members/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("group_size: { uniform: [2, 3] }", "group_size: 10")), /group_size minimum 10 exceeds cohort count 6/u);
    assert.throws(() => parseSimfileSource(BASE_WORLD.replace("    group_size: { uniform: [2, 3] }\n", "")), /group options .* without group_size/u);
  });

  it("refuses new 0.2 movement profile and group keys in 0.1 files", () => {
    const v01Base = `simfile_version: "0.1"
name: old
clock: { seed: o, tick: 1s }
places: { a: {}, b: {} }
`;
    assert.throws(() => parseSimfileSource(`${v01Base}movement_profiles: { w: { speed: 1.4 } }\n`), /movement_profiles is a 0\.2 key/u);
    assert.throws(() => parseSimfileSource(`${v01Base}groups: { g: { members: [a, b] } }\n`), /groups is a 0\.2 key/u);
    assert.throws(() => parseSimfileSource(`${v01Base}navigation:\n  nodes: [[0,0,0,0],[10,0,0,0]]\n  links: [[0,1]]\n  openings: [{ node: 0, cycle_ticks: 4, open_ticks: 2 }]\n`), /navigation\.openings is a 0\.2 key/u);
    assert.throws(() => parseSimfileSource(`simfile_version: "0.1"\nname: old\nclock: { seed: o, tick: 1s }\nplaces: { a: { rest_capacity: { foot: 2 } } }\n`), /places\.a\.rest_capacity is a 0\.2 key/u);
  });

  it("validates switch_to and places.rest_capacity references and initial occupancy", () => {
    const valid = parseSimfileSource(`
simfile_version: "0.2"
name: switch-cap-ok
clock: { seed: "x", tick: 1s }
movement_profiles:
  walker: { speed: 1.5, classes: [walkway], rest_classes: [office, bay] }
  cruiser: { speed: 10, classes: [road], rest_classes: [bay], switch_to: [walker] }
places:
  lot: { at: 0, classes: [bay], rest_capacity: { cruiser: 1 } }
  office: { at: 1, classes: [office] }
presence: { ada: lot }
access: { seeker: { senses: [sense:agenda, sense:here], affordances: [affordance:go] } }
policies: { p: { kind: goal_seeker } }
actors:
  ada: { profile: cruiser, access: seeker, policy: p, goals: [{ at: office, not_before: "00:01" }] }
navigation:
  nodes: [[0, 0, 0, 0], [10, 0, 0, 0]]
  links: [[0, 1, { classes: [walkway] }]]
`);
    assert.deepEqual(valid.simfile.movement_profiles?.cruiser?.switch_to, ["walker"]);
    assert.deepEqual(valid.simfile.places.lot?.rest_capacity, { cruiser: 1 });

    assert.throws(() => parseSimfileSource(`
simfile_version: "0.2"
name: self-switch
clock: { seed: "x", tick: 1s }
movement_profiles: { cruiser: { speed: 10, switch_to: [cruiser] } }
places: { a: { at: 0 } }
presence: { ada: a }
navigation: { nodes: [[0, 0, 0, 0], [10, 0, 0, 0]], links: [[0, 1]] }
`), /switch_to cannot name itself/u);

    assert.throws(() => parseSimfileSource(`
simfile_version: "0.2"
name: bad-rest-cap-profile
clock: { seed: "x", tick: 1s }
places: { a: { rest_capacity: { ghost: 1 } } }
presence: { ada: a }
`), /unknown movement profile ghost/u);

    assert.throws(() => parseSimfileSource(`
simfile_version: "0.2"
name: over-initial-cap
clock: { seed: "x", tick: 1s }
movement_profiles: { cruiser: { speed: 10 } }
places: { lot: { at: 0, rest_capacity: { cruiser: 1 } } }
presence: { ada: lot, ben: lot }
actors: { ada: { profile: cruiser }, ben: { profile: cruiser } }
navigation: { nodes: [[0, 0, 0, 0], [10, 0, 0, 0]], links: [[0, 1]] }
`), /exceeding rest_capacity 1/u);
  });
});
