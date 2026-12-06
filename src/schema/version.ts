import YAML, { Document, isAlias, isMap, isScalar, isSeq, Pair, Scalar, YAMLMap, YAMLSeq, type Node } from "yaml";

import { isSimfileIdentifier } from "./identifier.js";

/** Every Simfile language version this package reads. 0.1 is lowered to 0.2 as it is read. */
export const SIMFILE_VERSIONS = ["0.1", "0.2"] as const;
export type SimfileVersion = typeof SIMFILE_VERSIONS[number];
export const CURRENT_SIMFILE_VERSION: SimfileVersion = "0.2";

const NEW_KEYS = { actors: ["access", "senses", "affordances", "entity"], cohorts: ["access", "senses", "affordances"] } as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);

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

const resolve = (doc: Document, node: unknown): unknown => isAlias(node) ? node.resolve(doc) : node;
const keyOf = (pair: Pair): unknown => isScalar(pair.key) ? pair.key.value : pair.key;
const indexOf = (map: YAMLMap, key: string): number => map.items.findIndex((pair) => keyOf(pair) === key);

/** A copy of a node with every anchor removed, so it can stand beside its original. */
const detached = <T extends Node>(node: T): T => {
  const copy = node.clone() as T;
  YAML.visit(copy, { Node: (_key, child) => { if ("anchor" in child) child.anchor = undefined; } });
  return copy;
};

const scalarList = (doc: Document, node: unknown): string[] => {
  const list = resolve(doc, node);
  return isSeq(list) ? (list.toJSON() as unknown[]).map(String) : [];
};

interface Holder { map: YAMLMap; index: number; grants: YAMLMap; anchor?: string; alias: boolean }

const collectHolders = (doc: Document, root: YAMLMap): Holder[] => {
  const holders: Holder[] = [];
  const seen = new Set<YAMLMap>();
  for (const section of ["actors", "cohorts"]) {
    const entries = resolve(doc, root.get(section, true));
    if (!isMap(entries)) continue;
    for (const pair of entries.items) {
      const map = resolve(doc, pair.value);
      if (!isMap(map) || seen.has(map)) continue;
      seen.add(map);
      const index = indexOf(map, "grants");
      if (index < 0) continue;
      const value = map.items[index]!.value;
      const grants = resolve(doc, value);
      if (!isMap(grants)) throw new Error(`${section}.${String(keyOf(pair))}.grants must be a map of senses and affordances`);
      const anchor = isAlias(value) ? value.source : grants.anchor;
      holders.push({ map, index, grants, alias: isAlias(value), ...(anchor !== undefined && { anchor }) });
    }
  }
  return holders;
};

/**
 * Grants shared through a YAML anchor become a named `access` set, named after the anchor, when
 * at least two holders share it and the anchor is an identifier. Returns the set name per anchor.
 */
const accessSets = (doc: Document, root: YAMLMap, holders: readonly Holder[]): Map<string, string> => {
  const uses = new Map<string, Holder[]>();
  for (const holder of holders) if (holder.anchor !== undefined) uses.set(holder.anchor, [...uses.get(holder.anchor) ?? [], holder]);
  const elsewhere = new Map<string, number>();
  YAML.visit(doc, { Alias: (_key, alias) => { elsewhere.set(alias.source, (elsewhere.get(alias.source) ?? 0) + 1); } });
  const names = new Map<string, string>();
  const sets = new YAMLMap();
  for (const [anchor, shared] of uses) {
    if ((elsewhere.get(anchor) ?? 0) > shared.filter((holder) => holder.alias).length)
      throw new Error(`the grants anchored &${anchor} are also used outside actors and cohorts; write them out before reading this file`);
    if (shared.length < 2 || !isSimfileIdentifier(anchor)) continue;
    names.set(anchor, anchor);
    sets.add(new Pair(new Scalar(anchor), detached(shared[0]!.grants)));
  }
  if (names.size > 0) {
    const at = Math.min(...["actors", "cohorts"].map((key) => indexOf(root, key)).filter((index) => index >= 0));
    root.items.splice(at, 0, new Pair(new Scalar("access"), sets));
  }
  return names;
};

const replacePair = (map: YAMLMap, index: number, pairs: Pair[]): void => {
  const old = map.items[index]!;
  const first = pairs[0];
  if (first && isScalar(old.key) && isScalar(first.key)) {
    first.key.commentBefore = old.key.commentBefore;
    first.key.spaceBefore = old.key.spaceBefore;
  }
  map.items.splice(index, 1, ...pairs);
};

const lowerHolders = (doc: Document, root: YAMLMap): void => {
  const holders = collectHolders(doc, root);
  const sets = accessSets(doc, root, holders);
  const shared = new Set(holders.filter((holder) => holder.alias).map((holder) => holder.grants));
  for (const holder of holders) {
    const set = holder.anchor === undefined ? undefined : sets.get(holder.anchor);
    if (set !== undefined) {
      replacePair(holder.map, holder.index, [new Pair(new Scalar("access"), new Scalar(set))]);
      continue;
    }
    const source = holder.alias || shared.has(holder.grants) ? detached(holder.grants) : holder.grants;
    replacePair(holder.map, holder.index, source.items.filter((pair) => scalarList(doc, pair.value).length > 0 || !isSeq(resolve(doc, pair.value))));
  }
};

/** Each `world.grants` participant becomes, or joins, the actor of the same id. */
const lowerWorldGrants = (doc: Document, root: YAMLMap): void => {
  const world = resolve(doc, root.get("world", true));
  if (!isMap(world)) return;
  const at = indexOf(world, "grants");
  if (at < 0) return;
  const grants = resolve(doc, world.items[at]!.value);
  world.items.splice(at, 1);
  if (!isMap(grants) || grants.items.length === 0) return;
  let actors = resolve(doc, root.get("actors", true));
  if (!isMap(actors)) {
    actors = new YAMLMap();
    root.items.splice(indexOf(root, "world"), 0, new Pair(new Scalar("actors"), actors));
  }
  const actorMap = actors as YAMLMap;
  const presence = resolve(doc, root.get("presence", true));
  const present = new Set(isMap(presence) ? presence.items.map((pair) => String(keyOf(pair))) : []);
  for (const pair of grants.items) {
    const id = String(keyOf(pair));
    const grant = resolve(doc, pair.value);
    if (!isMap(grant)) continue;
    const entity = grant.get("entity");
    const lists = { senses: scalarList(doc, grant.get("senses", true)), affordances: scalarList(doc, grant.get("affordances", true)) };
    const actor = resolve(doc, actorMap.get(id, true));
    if (!isMap(actor)) {
      const fresh = doc.createNode({
        ...(!present.has(id) && { policy: "agent" }), entity,
        ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0))
      }, { flow: true });
      const key = new Scalar(id);
      if (isScalar(pair.key)) { key.commentBefore = pair.key.commentBefore; key.spaceBefore = pair.key.spaceBefore; }
      actorMap.items.push(new Pair(key, fresh));
      continue;
    }
    if (!actor.has("policy") && !present.has(id)) actor.items.unshift(new Pair(new Scalar("policy"), new Scalar("agent")));
    actor.set("entity", entity);
    for (const [kind, list] of Object.entries(lists)) {
      const held = scalarList(doc, actor.get(kind, true));
      const merged = [...new Set([...held, ...list])];
      if (merged.length === held.length) continue;
      const node = doc.createNode(merged, { flow: true }) as YAMLSeq;
      actor.set(kind, node);
    }
  }
};

/** Rewrites a 0.1 document's permission keys into 0.2's, in place; its version is left as it is. */
export const lowerVersion01Document = (doc: Document): void => {
  const root = doc.contents;
  if (!isMap(root)) return;
  const raw = doc.toJS() as unknown;
  if (!isObject(raw) || !inspect01(raw)) return;
  lowerHolders(doc, root);
  lowerWorldGrants(doc, root);
};

/** The raw value of a parsed source, lowered to 0.2's keys when it declares 0.1. */
export const lowerVersion01Raw = (raw: unknown, source: string, json: boolean): unknown => {
  if (!isObject(raw) || raw.simfile_version !== "0.1" || !inspect01(raw)) return raw;
  const doc = json ? new Document(raw) : YAML.parseDocument(source);
  lowerVersion01Document(doc);
  return doc.toJS();
};

export interface MigratedSimfile {
  /** The version the source declared. */
  from: SimfileVersion;
  /** The 0.2 text: the source itself when it already declares 0.2. */
  text: string;
  changed: boolean;
}

const declaredVersion = (value: unknown): SimfileVersion => {
  if (!(SIMFILE_VERSIONS as readonly unknown[]).includes(value))
    throw new Error(`simfile_version must be one of ${SIMFILE_VERSIONS.map((version) => `"${version}"`).join(", ")}`);
  return value as SimfileVersion;
};

/**
 * Rewrites a 0.1 Simfile as 0.2: grants move onto actors and cohorts (grants shared by a YAML
 * anchor become a named `access` set), `world.grants` participants become actors with an
 * `entity`, and the version becomes "0.2". YAML comments and layout are kept where the keys
 * stay; a 0.2 file comes back unchanged.
 */
export const migrateSimfileSource = (source: string, options: { path?: string } = {}): MigratedSimfile => {
  if (options.path?.endsWith(".json")) {
    const raw = JSON.parse(source) as unknown;
    const from = declaredVersion(isObject(raw) ? raw.simfile_version : undefined);
    if (from === CURRENT_SIMFILE_VERSION) return { from, text: source, changed: false };
    const doc = new Document(raw);
    lowerVersion01Document(doc);
    doc.set("simfile_version", CURRENT_SIMFILE_VERSION);
    return { from, text: `${JSON.stringify(doc.toJS(), null, 2)}\n`, changed: true };
  }
  const doc = YAML.parseDocument(source);
  if (doc.errors.length > 0) throw doc.errors[0];
  const version = doc.get("simfile_version", true);
  const from = declaredVersion(isScalar(version) ? version.value : undefined);
  if (from === CURRENT_SIMFILE_VERSION) return { from, text: source, changed: false };
  lowerVersion01Document(doc);
  (version as Scalar).value = CURRENT_SIMFILE_VERSION;
  return { from, text: doc.toString({ lineWidth: 0 }), changed: true };
};
