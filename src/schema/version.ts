import YAML, { Document, isAlias, isMap, isScalar, type Pair, type Scalar, type YAMLMap } from "yaml";

import { isEngineReference } from "./access.js";
import { isSimfileIdentifier } from "./identifier.js";
import { lowerSimfileMap, type SimfileFiles } from "./map-lower.js";
import { CURRENT_SIMFILE_VERSION, SIMFILE_VERSIONS, simfileSchema, type SimfileVersion } from "./model.js";
import { renderVersion01Plan } from "./version-text.js";

const NEW_KEYS = {
  actors: ["access", "senses", "affordances", "entity", "classes", "profile", "speed"],
  cohorts: ["access", "senses", "affordances", "classes", "profile", "group_size", "cohesion", "split", "rejoin"]
} as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

/** Structural equality for lowered raw data and parsed models (ignores undefined object entries). */
export const deepEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (typeof left !== "object") return false;
  const a = left as Raw;
  const b = right as Raw;
  const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
  return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
};

/** The 0.2 keys a holder gains, in the order they are written. */
export interface HolderAdditions {
  access?: string;
  policy?: "agent";
  entity?: string;
  senses?: string[];
  affordances?: string[];
}

/** One actor or cohort the lowering touches; `node` is absent for a world participant with no actor yet. */
export interface HolderPlan {
  section: "actors" | "cohorts";
  id: string;
  pair?: Pair;
  aliased: boolean;
  node?: YAMLMap;
  grants?: Pair;
  add: HolderAdditions;
  lowered?: Raw;
}

/** Everything 0.1 to 0.2 changes, worked out once and written either into data or into the source text. */
export interface Version01Plan {
  sets: [string, { senses: string[]; affordances: string[] }][];
  holders: HolderPlan[];
  aliasUses: Map<string, number>;
  world?: { map: YAMLMap; grants: Pair };
}

/** Refuses 0.2 keys in a file that declares 0.1, and says whether it holds any 0.1 grants to lower. */
const inspect01 = (raw: Raw): boolean => {
  for (const key of ["writes", "event_kinds"])
    if (isObject(raw.dynamics) && Object.hasOwn(raw.dynamics, key))
      throw new Error(`dynamics.${key} is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
  if (isObject(raw.probes)) for (const [id, probe] of Object.entries(raw.probes))
    if (isObject(probe) && Object.hasOwn(probe, "correlate_by"))
      throw new Error(`probes.${id}.correlate_by is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
  for (const key of ["access", "movement_profiles", "groups", "fidelity", "data"] as const)
    if (Object.hasOwn(raw, key)) throw new Error(`${key} is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
  for (const key of ["detail_radius", "openings", "conflicts"] as const)
    if (isObject(raw.navigation) && Object.hasOwn(raw.navigation, key))
      throw new Error(`navigation.${key} is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
  if (isObject(raw.places)) {
    for (const [id, place] of Object.entries(raw.places))
      if (isObject(place)) {
        for (const key of ["classes", "rest_capacity", "frontage"] as const)
          if (Object.hasOwn(place, key))
            throw new Error(`places.${id}.${key} is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
      }
  }
  if (isObject(raw.bodies)) {
    for (const [id, body] of Object.entries(raw.bodies))
      if (isObject(body) && Object.hasOwn(body, "profile"))
        throw new Error(`bodies.${id}.profile is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
  }
  let grants = isObject(raw.world) && Object.hasOwn(raw.world, "grants");
  for (const section of ["actors", "cohorts"] as const) {
    const holders = raw[section];
    if (!isObject(holders)) continue;
    for (const [id, holder] of Object.entries(holders)) {
      if (!isObject(holder)) continue;
      for (const key of NEW_KEYS[section])
        if (Object.hasOwn(holder, key)) throw new Error(`${section}.${id}.${key} is a 0.2 key; this file declares simfile_version "0.1" (run simfile migrate)`);
      grants ||= Object.hasOwn(holder, "grants");
    }
  }
  return grants;
};

/** Gives clear migration guidance when a 0.2 file still uses removed 0.1 `grants` keys. */
const inspect02 = (raw: Raw): void => {
  if (isObject(raw.world) && Object.hasOwn(raw.world, "grants"))
    throw new Error("world.grants was removed in Simfile 0.2; grants moved to actors and access sets (run simfile migrate)");
  for (const section of ["actors", "cohorts"] as const) {
    const holders = raw[section];
    if (!isObject(holders)) continue;
    for (const [id, holder] of Object.entries(holders)) {
      if (isObject(holder) && Object.hasOwn(holder, "grants"))
        throw new Error(`${section}.${id}.grants was removed in Simfile 0.2; grants moved to actors and access sets (run simfile migrate)`);
    }
  }
};

const keyOf = (pair: Pair): string => String(isScalar(pair.key) ? pair.key.value : pair.key);
const pairOf = (map: YAMLMap, key: string): Pair | undefined => map.items.find((pair) => keyOf(pair) === key);
const mapAt = (doc: Document, map: YAMLMap, key: string): YAMLMap | undefined => {
  const node = pairOf(map, key)?.value;
  const resolved = isAlias(node) ? node.resolve(doc) : node;
  return isMap(resolved) ? resolved : undefined;
};

/**
 * Works out the lowering: each holder's `grants` moves onto it (grants shared through a YAML
 * anchor by two or more holders become an `access` set named after the anchor), and each
 * `world.grants` participant joins the actor of its id, created with `policy: agent` when it has
 * neither an actor nor a presence.
 */
const planVersion01 = (doc: Document, raw: Raw): Version01Plan => {
  const root = doc.contents as YAMLMap;
  const holders: HolderPlan[] = [];
  const grantsAnchors = new Map<string, Set<Pair>>();
  const grantSourceByPair = new Map<Pair, Raw>();
  for (const section of ["actors", "cohorts"] as const) {
    const entries = mapAt(doc, root, section);
    for (const pair of entries?.items ?? []) {
      const id = keyOf(pair);
      const aliased = isAlias(pair.value);
      const node = isAlias(pair.value) ? pair.value.resolve(doc) : pair.value;
      const grants = isMap(node) ? pairOf(node, "grants") : undefined;
      if (!isMap(node) || !grants) continue;
      const value = (raw[section] as Raw)[id] as Raw;
      if (!isObject(value.grants)) throw new Error(`${section}.${id}.grants must be a map of senses and affordances`);
      const plan: HolderPlan = { section, id, pair, aliased, node, grants, add: {} };
      holders.push(plan);
      if (!aliased) {
        const anchor = isAlias(grants.value) ? grants.value.source : (grants.value as Scalar | undefined)?.anchor;
        if (anchor !== undefined) {
          const set = grantsAnchors.get(anchor) ?? new Set<Pair>();
          set.add(grants);
          grantsAnchors.set(anchor, set);
          grantSourceByPair.set(grants, value.grants);
        }
      }
    }
  }
  const aliasUses = new Map<string, number>();
  YAML.visit(doc, { Alias: (_key, alias) => { aliasUses.set(alias.source, (aliasUses.get(alias.source) ?? 0) + 1); } });
  const sets: Version01Plan["sets"] = [];
  const setOfGrants = new Map<Pair, string>();
  for (const [anchor, shared] of grantsAnchors) {
    if ((aliasUses.get(anchor) ?? 0) !== shared.size - 1)
      throw new Error(`the grants anchored &${anchor} are also used outside actors and cohorts; write them out before migrating`);
    if (shared.size < 2 || !isSimfileIdentifier(anchor)) continue;
    const firstPair = [...shared][0]!;
    const grants = grantSourceByPair.get(firstPair)!;
    sets.push([anchor, { senses: list(grants.senses), affordances: list(grants.affordances) }]);
    for (const pair of shared) setOfGrants.set(pair, anchor);
  }
  for (const plan of holders) {
    const set = plan.grants ? setOfGrants.get(plan.grants) : undefined;
    const grants = ((raw[plan.section] as Raw)[plan.id] as Raw).grants as Raw;
    plan.add = set !== undefined ? { access: set } : { senses: list(grants.senses), affordances: list(grants.affordances) };
  }
  const worldMap = mapAt(doc, root, "world");
  const worldGrants = worldMap && pairOf(worldMap, "grants");
  const presence = isObject(raw.presence) ? raw.presence : {};
  const participants = isObject(raw.world) && isObject(raw.world.grants) ? raw.world.grants : {};
  const actorMap = mapAt(doc, root, "actors");
  for (const [id, grant] of Object.entries(participants)) {
    if (!isObject(grant)) continue;
    for (const kind of ["senses", "affordances"] as const) {
      for (const reference of list(grant[kind])) {
        if (isEngineReference(reference)) {
          throw new Error(`world.grants.${id}.${kind} uses ${reference}, which is reserved for the goal engine in Simfile 0.2 and cannot be lowered as a world-surface grant`);
        }
      }
    }
    let plan = holders.find((holder) => holder.section === "actors" && holder.id === id);
    if (!plan) {
      const pair = actorMap && pairOf(actorMap, id);
      const aliased = isAlias(pair?.value);
      const node = isAlias(pair?.value) ? pair.value.resolve(doc) : pair?.value;
      plan = { section: "actors", id, ...(pair && { pair }), aliased, add: {}, ...(isMap(node) && { node }) };
      holders.push(plan);
    }
    const actor = isObject(raw.actors) && isObject(raw.actors[id]) ? raw.actors[id] : undefined;
    const policy = actor?.policy === undefined && !Object.hasOwn(presence, id) ? { policy: "agent" as const } : {};
    // A sense both places grant is written once; a repeat within world.grants stays an error, as in 0.1.
    const merged = (kind: "senses" | "affordances") => {
      const held = plan!.add[kind] ?? [];
      return [...held, ...list(grant[kind]).filter((reference) => !held.includes(reference))];
    };
    plan.add = { ...plan.add.access !== undefined && { access: plan.add.access }, ...policy,
      ...grant.entity !== undefined && { entity: String(grant.entity) },
      senses: merged("senses"), affordances: merged("affordances") };
  }
  for (const plan of holders)
    for (const kind of ["senses", "affordances"] as const) if (plan.add[kind]?.length === 0) delete plan.add[kind];

  // Track unmodified aliased holders pointing at a map we are about to edit in place, so they can be materialized.
  const touchedNodes = new Set(holders.filter((holder) => !holder.aliased && holder.node !== undefined).map((holder) => holder.node!));
  for (const section of ["actors", "cohorts"] as const) {
    const entries = mapAt(doc, root, section);
    for (const pair of entries?.items ?? []) {
      if (!isAlias(pair.value)) continue;
      const id = keyOf(pair);
      if (holders.some((holder) => holder.section === section && holder.id === id)) continue;
      const node = pair.value.resolve(doc);
      if (isMap(node) && touchedNodes.has(node)) {
        holders.push({ section, id, pair, aliased: true, node, add: {} });
      }
    }
  }
  for (const holder of holders) {
    const existing = isObject(raw[holder.section]) && isObject((raw[holder.section] as Raw)[holder.id])
      ? structuredClone((raw[holder.section] as Raw)[holder.id] as Raw)
      : {};
    delete existing.grants;
    Object.assign(existing, holder.add);
    holder.lowered = existing;
  }
  return { sets, holders, aliasUses, ...(worldMap && worldGrants && { world: { map: worldMap, grants: worldGrants } }) };
};

/** Writes a plan into parsed data: a lowered copy of `raw`. */
const applyPlan = (raw: Raw, plan: Version01Plan): Raw => {
  const lowered = structuredClone(raw);
  if (plan.sets.length > 0) lowered.access = Object.fromEntries(plan.sets);
  for (const holder of plan.holders) {
    const section = (lowered[holder.section] ??= {}) as Raw;
    const existing = section[holder.id];
    const target: Raw = isObject(existing) ? structuredClone(existing) : {};
    delete target.grants;
    Object.assign(target, holder.add);
    section[holder.id] = target;
  }
  if (isObject(lowered.world)) delete lowered.world.grants;
  return lowered;
};

const documentOf = (raw: Raw, source: string, json: boolean): Document => {
  if (json) return new Document(raw);
  const doc = YAML.parseDocument(source);
  if (doc.errors.length > 0) throw doc.errors[0];
  return doc;
};

/** The raw value of a parsed source, lowered to 0.2's keys when it declares 0.1; its version is left as it is. */
export const lowerVersion01Raw = (raw: unknown, source: string, json: boolean): unknown => {
  if (!isObject(raw)) return raw;
  if (raw.simfile_version === "0.2") {
    inspect02(raw);
    return raw;
  }
  if (raw.simfile_version !== "0.1" || !inspect01(raw)) return raw;
  const doc = documentOf(raw, source, json);
  if (!isMap(doc.contents)) return raw;
  return applyPlan(raw, planVersion01(doc, doc.toJS() as Raw));
};

export interface MigratedSimfile {
  /** The version the source declared. */
  from: SimfileVersion;
  /** The 0.2 text: the source itself when it already declares 0.2. */
  text: string;
  changed: boolean;
}

/** Verifies rewritten 0.2 output parses cleanly and matches the lowered 0.1 model. */
const verifyMigratedOutput = (
  expectedRaw: Raw,
  text: string,
  json: boolean,
  files?: SimfileFiles
): void => {
  let reparsed: unknown;
  if (json) {
    reparsed = JSON.parse(text) as unknown;
  } else {
    const reparsedDoc = YAML.parseDocument(text);
    if (reparsedDoc.errors.length > 0)
      throw new Error(`migration verification failed: rewritten YAML is invalid (${reparsedDoc.errors[0]!.message})`);
    reparsed = reparsedDoc.toJS() as unknown;
  }
  if (!deepEqual(reparsed, expectedRaw))
    throw new Error("migration verification failed: rewritten output does not match the lowered 0.1 model");
  if (typeof expectedRaw.map !== "string" || files?.[expectedRaw.map] !== undefined) {
    const beforeModel = simfileSchema.parse(lowerSimfileMap(expectedRaw, files));
    const afterModel = simfileSchema.parse(lowerSimfileMap(reparsed, files));
    if (!deepEqual(afterModel, beforeModel))
      throw new Error("migration verification failed: rewritten 0.2 model does not match the lowered 0.1 model");
  }
};

/**
 * Rewrites a 0.1 Simfile as 0.2: grants move onto actors and cohorts (grants shared by a YAML
 * anchor become a named `access` set), `world.grants` participants become actors with an
 * `entity`, and the version becomes "0.2". Only those keys change in the text: comments and
 * layout elsewhere stay as written. A 0.2 file comes back unchanged.
 */
export const migrateSimfileSource = (
  source: string,
  options: { path?: string; files?: SimfileFiles } = {}
): MigratedSimfile => {
  const json = options.path?.endsWith(".json") === true;
  const raw = json ? JSON.parse(source) as unknown : YAML.parse(source) as unknown;
  const version = isObject(raw) ? raw.simfile_version : undefined;
  if (!(SIMFILE_VERSIONS as readonly unknown[]).includes(version))
    throw new Error(`simfile_version must be one of ${SIMFILE_VERSIONS.map((known) => `"${known}"`).join(", ")}`);
  const from = version as SimfileVersion;
  if (from === CURRENT_SIMFILE_VERSION) return { from, text: source, changed: false };
  const data = raw as Raw;
  const lowers = inspect01(data);
  const doc = documentOf(data, source, json);
  const plan: Version01Plan = lowers && isMap(doc.contents) ? planVersion01(doc, doc.toJS() as Raw) : { sets: [], holders: [], aliasUses: new Map() };
  const expectedRaw: Raw = { ...applyPlan(data, plan), simfile_version: CURRENT_SIMFILE_VERSION };
  const text = json
    ? `${JSON.stringify(expectedRaw, null, 2)}\n`
    : renderVersion01Plan(source, doc, plan, CURRENT_SIMFILE_VERSION);
  verifyMigratedOutput(expectedRaw, text, json, options.files);
  return { from, text, changed: true };
};
