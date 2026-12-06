import YAML, { Document, isAlias, isMap, isScalar, type Pair, type Scalar, type YAMLMap } from "yaml";

import { isSimfileIdentifier } from "./identifier.js";
import { CURRENT_SIMFILE_VERSION, SIMFILE_VERSIONS, type SimfileVersion } from "./model.js";
import { renderVersion01Plan } from "./version-text.js";


const NEW_KEYS = { actors: ["access", "senses", "affordances", "entity"], cohorts: ["access", "senses", "affordances"] } as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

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
  node?: YAMLMap;
  grants?: Pair;
  add: HolderAdditions;
}

/** Everything 0.1 to 0.2 changes, worked out once and written either into data or into the source text. */
export interface Version01Plan {
  sets: [string, { senses: string[]; affordances: string[] }][];
  holders: HolderPlan[];
  world?: { map: YAMLMap; grants: Pair };
}

/** Refuses 0.2 keys in a file that declares 0.1, and says whether it holds any 0.1 grants to lower. */
const inspect01 = (raw: Raw): boolean => {
  if (Object.hasOwn(raw, "access")) throw new Error("access is a 0.2 key; this file declares simfile_version \"0.1\" (run simfile migrate)");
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
  const anchors = new Map<string, HolderPlan[]>();
  for (const section of ["actors", "cohorts"] as const) {
    const entries = mapAt(doc, root, section);
    for (const pair of entries?.items ?? []) {
      const id = keyOf(pair);
      const node = isAlias(pair.value) ? pair.value.resolve(doc) : pair.value;
      const grants = isMap(node) ? pairOf(node, "grants") : undefined;
      if (!isMap(node) || !grants) continue;
      const value = (raw[section] as Raw)[id] as Raw;
      if (!isObject(value.grants)) throw new Error(`${section}.${id}.grants must be a map of senses and affordances`);
      const plan: HolderPlan = { section, id, node, grants, add: {} };
      holders.push(plan);
      const anchor = isAlias(grants.value) ? grants.value.source : (grants.value as Scalar | undefined)?.anchor;
      if (anchor !== undefined) anchors.set(anchor, [...anchors.get(anchor) ?? [], plan]);
    }
  }
  const uses = new Map<string, number>();
  YAML.visit(doc, { Alias: (_key, alias) => { uses.set(alias.source, (uses.get(alias.source) ?? 0) + 1); } });
  const sets: Version01Plan["sets"] = [];
  const setOf = new Map<HolderPlan, string>();
  for (const [anchor, shared] of anchors) {
    if ((uses.get(anchor) ?? 0) !== shared.length - 1)
      throw new Error(`the grants anchored &${anchor} are also used outside actors and cohorts; write them out before migrating`);
    if (shared.length < 2 || !isSimfileIdentifier(anchor)) continue;
    const grants = ((raw[shared[0]!.section] as Raw)[shared[0]!.id] as Raw).grants as Raw;
    sets.push([anchor, { senses: list(grants.senses), affordances: list(grants.affordances) }]);
    for (const plan of shared) setOf.set(plan, anchor);
  }
  for (const plan of holders) {
    const set = setOf.get(plan);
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
    let plan = holders.find((holder) => holder.section === "actors" && holder.id === id);
    if (!plan) {
      const pair = actorMap && pairOf(actorMap, id);
      const node = isAlias(pair?.value) ? pair.value.resolve(doc) : pair?.value;
      plan = { section: "actors", id, add: {}, ...(isMap(node) && { node }) };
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
  return { sets, holders, ...(worldMap && worldGrants && { world: { map: worldMap, grants: worldGrants } }) };
};

/** Writes a plan into parsed data: a lowered copy of `raw`. */
const applyPlan = (raw: Raw, plan: Version01Plan): Raw => {
  const lowered = structuredClone(raw);
  if (plan.sets.length > 0) lowered.access = Object.fromEntries(plan.sets);
  for (const holder of plan.holders) {
    const section = (lowered[holder.section] ??= {}) as Raw;
    const target = (section[holder.id] ??= {}) as Raw;
    delete target.grants;
    Object.assign(target, holder.add);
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
  if (!isObject(raw) || raw.simfile_version !== "0.1" || !inspect01(raw)) return raw;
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

/**
 * Rewrites a 0.1 Simfile as 0.2: grants move onto actors and cohorts (grants shared by a YAML
 * anchor become a named `access` set), `world.grants` participants become actors with an
 * `entity`, and the version becomes "0.2". Only those keys change in the text: comments and
 * layout elsewhere stay as written. A 0.2 file comes back unchanged.
 */
export const migrateSimfileSource = (source: string, options: { path?: string } = {}): MigratedSimfile => {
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
  const plan: Version01Plan = lowers && isMap(doc.contents) ? planVersion01(doc, doc.toJS() as Raw) : { sets: [], holders: [] };
  if (json) return { from, text: `${JSON.stringify({ ...applyPlan(data, plan), simfile_version: CURRENT_SIMFILE_VERSION }, null, 2)}\n`, changed: true };
  return { from, text: renderVersion01Plan(source, doc, plan, CURRENT_SIMFILE_VERSION), changed: true };
};
