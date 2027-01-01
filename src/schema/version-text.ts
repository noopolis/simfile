import YAML, { isMap, isScalar, isSeq, type Document, type Pair, type YAMLMap } from "yaml";

import type { HolderAdditions, Version01Plan } from "./version.js";

/**
 * Writes a 0.1 to 0.2 plan into the source text itself, so only the keys that change are
 * rewritten: every other line, comment and layout choice stays exactly as the author wrote it.
 */

interface Edit { at: number; end: number; text: string; order: number }
type Range = [number, number, number];
interface KeyComments { before: string[]; inline?: string }
interface BlockComments { leading: string[]; byKey: Partial<Record<"senses" | "affordances", KeyComments>> }

const rangeOf = (node: unknown): Range => (node as { range: Range }).range;

const scalarText = (value: string): string => /^[a-z][a-z0-9:/_.-]*$/u.test(value) ? value : JSON.stringify(value);
const valueText = (value: string | string[]): string => Array.isArray(value) ? `[${value.map(scalarText).join(", ")}]` : scalarText(value);
const ADDITION_KEYS = ["access", "policy", "entity", "senses", "affordances"] as const;
const pairEntries = (add: HolderAdditions): [string, string][] =>
  ADDITION_KEYS.flatMap((key) => add[key] === undefined ? [] : [[key, `${key}: ${valueText(add[key]!)}`] as [string, string]]);
const pairsText = (add: HolderAdditions): string[] => pairEntries(add).map(([, text]) => text);

const sameList = (a?: readonly string[], b?: readonly string[]): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((item, index) => item === b?.[index]);
const sameAdditions = (a: HolderAdditions, b: HolderAdditions): boolean =>
  a.access === b.access && a.policy === b.policy && a.entity === b.entity
  && sameList(a.senses, b.senses) && sameList(a.affordances, b.affordances);

const lineStart = (source: string, at: number): number => source.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (source: string, at: number): number => {
  const end = source.indexOf("\n", at);
  return end < 0 ? source.length : end;
};
/** The end of a node's own text, before any newlines a block node carries. */
const contentEnd = (source: string, end: number): number => {
  let at = end;
  while (at > 0 && /\s/u.test(source[at - 1]!)) at -= 1;
  return at;
};
/** Where a top-level key's block starts: the comment lines directly above it belong to it. */
const blockStart = (source: string, at: number): number => {
  let start = lineStart(source, at);
  while (start > 0) {
    const previous = lineStart(source, start - 1);
    if (!source.slice(previous, start).trimStart().startsWith("#")) break;
    start = previous;
  }
  return start;
};
const column = (source: string, at: number): number => at - lineStart(source, at);

const keyAt = (pair: Pair): number => rangeOf(pair.key)[0];
const valueEnd = (source: string, pair: Pair): number => contentEnd(source, rangeOf(pair.value ?? pair.key)[1]);

const commentLines = (text?: string | null): string[] =>
  text === undefined || text === null ? [] : text.split("\n").map((line) => `#${line}`);

/** Extracts comments inside a block `grants:` map so they survive rewriting. */
const grantsBlockComments = (grants: Pair): BlockComments => {
  if (!isMap(grants.value) || grants.value.flow) return { leading: [], byKey: {} };
  const leading = commentLines(grants.value.commentBefore);
  const byKey: BlockComments["byKey"] = {};
  for (const pair of grants.value.items) {
    const name = String(isScalar(pair.key) ? pair.key.value : pair.key);
    if (name !== "senses" && name !== "affordances") continue;
    const before = [
      ...commentLines(isScalar(pair.key) ? pair.key.commentBefore : undefined),
      ...commentLines(isScalar(pair.key) ? pair.key.comment : undefined),
      ...commentLines((pair.value as { commentBefore?: string | null } | null)?.commentBefore),
    ];
    if (isSeq(pair.value)) {
      for (const item of pair.value.items) {
        const meta = item as { commentBefore?: string | null; comment?: string | null } | null;
        before.push(...commentLines(meta?.commentBefore), ...commentLines(meta?.comment));
      }
    }
    const inlineLines = commentLines((pair.value as { comment?: string | null } | null)?.comment);
    const inline = inlineLines.length === 1 ? inlineLines[0] : undefined;
    if (inlineLines.length > 1) before.push(...inlineLines);
    if (before.length > 0 || inline !== undefined) byKey[name] = { before, ...(inline !== undefined && { inline }) };
  }
  return { leading, byKey };
};

const allCommentsOf = (comments: BlockComments): string[] => [
  ...comments.leading,
  ...(["senses", "affordances"] as const).flatMap((key) => {
    const info = comments.byKey[key];
    return info ? [...info.before, ...(info.inline ? [info.inline] : [])] : [];
  }),
];

/** Removes one pair from a map, with its separator. */
const removePair = (source: string, map: YAMLMap, pair: Pair, order: number): Edit => {
  const index = map.items.indexOf(pair);
  if (!map.flow) return { at: lineStart(source, keyAt(pair)), end: Math.min(source.length, lineEnd(source, valueEnd(source, pair)) + 1), text: "", order };
  if (index > 0) return { at: valueEnd(source, map.items[index - 1]!), end: valueEnd(source, pair), text: "", order };
  const next = map.items[1];
  return { at: keyAt(pair), end: next ? keyAt(next) : valueEnd(source, pair), text: "", order };
};

/** Replaces an empty-after-migration single-entry block holder with `{}` so it never becomes null. */
const replaceEmptyBlockHolder = (
  source: string,
  holderPair: Pair,
  map: YAMLMap,
  grants: Pair,
  comments: BlockComments,
  order: number
): Edit => {
  const colonEnd = source.indexOf(":", rangeOf(holderPair.key)[1]) + 1;
  let afterHeader = colonEnd;
  if (map.anchor !== undefined) {
    const token = `&${map.anchor}`;
    const anchorAt = source.indexOf(token, colonEnd);
    if (anchorAt >= 0 && anchorAt < keyAt(grants)) afterHeader = anchorAt + token.length;
  }
  const kept = allCommentsOf(comments);
  if (/^\s*$/u.test(source.slice(afterHeader, keyAt(grants))) && kept.length === 0) {
    return { at: afterHeader, end: valueEnd(source, grants), text: " {}", order };
  }
  const indent = " ".repeat(column(source, keyAt(grants)));
  const text = kept.length > 0 ? `${kept.join(`\n${indent}`)}\n${indent}{}` : "{}";
  return { at: keyAt(grants), end: valueEnd(source, grants), text, order };
};

/** Puts pairs where `pair` stands, or removes it when there are none (preserving block comments and empty holders). */
const replaceGrantsPair = (
  source: string,
  holderPair: Pair | undefined,
  map: YAMLMap,
  pair: Pair,
  entries: [string, string][],
  order: number
): Edit => {
  const comments = map.flow ? { leading: [], byKey: {} } : grantsBlockComments(pair);
  if (entries.length === 0) {
    if (!map.flow && map.items.length === 1 && holderPair) {
      return replaceEmptyBlockHolder(source, holderPair, map, pair, comments, order);
    }
    const kept = allCommentsOf(comments);
    if (!map.flow && kept.length > 0) {
      const indent = " ".repeat(column(source, keyAt(pair)));
      return { at: keyAt(pair), end: valueEnd(source, pair), text: kept.join(`\n${indent}`), order };
    }
    return removePair(source, map, pair, order);
  }
  if (map.flow) return { at: keyAt(pair), end: valueEnd(source, pair), text: entries.map(([, text]) => text).join(", "), order };
  const indent = " ".repeat(column(source, keyAt(pair)));
  const emittedKeys = new Set(entries.map(([key]) => key));
  const lines: string[] = [...comments.leading];
  for (const key of ["senses", "affordances"] as const) {
    const info = comments.byKey[key];
    if (info && !emittedKeys.has(key)) lines.push(...info.before, ...(info.inline ? [info.inline] : []));
  }
  for (const [key, text] of entries) {
    const info = key === "senses" || key === "affordances" ? comments.byKey[key] : undefined;
    if (info) {
      lines.push(...info.before);
      lines.push(info.inline ? `${text} ${info.inline}` : text);
    } else {
      lines.push(text);
    }
  }
  return { at: keyAt(pair), end: valueEnd(source, pair), text: lines.join(`\n${indent}`), order };
};

/** Adds pairs after a map's last pair. */
const appendPairs = (source: string, map: YAMLMap, pairs: string[], order: number): Edit => {
  const last = map.items.at(-1);
  if (map.flow) {
    if (!last) {
      const close = source.lastIndexOf("}", rangeOf(map)[1]);
      return { at: close, end: close, text: ` ${pairs.join(", ")} `, order };
    }
    const at = valueEnd(source, last);
    return { at, end: at, text: `, ${pairs.join(", ")}`, order };
  }
  if (!last) throw new Error("cannot add to an empty block map");
  const indent = " ".repeat(column(source, keyAt(last)));
  const at = lineEnd(source, valueEnd(source, last));
  return { at, end: at, text: pairs.map((pair) => `\n${indent}${pair}`).join(""), order };
};

const topPair = (root: YAMLMap, key: string): Pair | undefined =>
  root.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

const materializeFlow = (value: Record<string, unknown>): string =>
  YAML.stringify(value, { collectionStyle: "flow", lineWidth: 0 }).trim();

/** Rejects overlapping or duplicate range edits before applying them. */
const applyEdits = (source: string, edits: readonly Edit[]): string => {
  const ascending = [...edits].sort((a, b) => a.at - b.at || a.end - b.end || a.order - b.order);
  for (let index = 0; index < ascending.length; index += 1) {
    const current = ascending[index]!;
    if (current.at < 0 || current.end < current.at || current.end > source.length)
      throw new Error("internal migration error: source edit range is out of bounds");
    if (index === 0) continue;
    const previous = ascending[index - 1]!;
    if (current.at < previous.end || (current.at === previous.at && current.end === previous.end && previous.at < previous.end))
      throw new Error("internal migration error: overlapping or duplicate source edit range");
  }
  return [...edits].sort((a, b) => b.at - a.at || b.order - a.order)
    .reduce((text, change) => text.slice(0, change.at) + change.text + text.slice(change.end), source);
};

export const renderVersion01Plan = (source: string, doc: Document, plan: Version01Plan, version: string): string => {
  const root = doc.contents;
  if (!isMap(root) || root.flow) throw new Error("simfile migrate reads a Simfile whose top level is a block map");
  const edits: Edit[] = [];
  const edit = (change: Omit<Edit, "order">) => edits.push({ ...change, order: edits.length });
  const versionNode = topPair(root, "simfile_version")!.value;
  const [start, end] = rangeOf(versionNode);
  edit({ at: start, end, text: source.slice(start, end).replace(/0\.[12]/u, version) });
  if (plan.sets.length > 0) {
    const first = ["actors", "cohorts"].map((key) => topPair(root, key)).filter((pair) => pair !== undefined)
      .map(keyAt).sort((a, b) => a - b)[0]!;
    const sets = plan.sets.map(([name, set]) => `  ${name}: { ${pairsText(set).join(", ")} }\n`).join("");
    edit({ at: blockStart(source, first), end: blockStart(source, first), text: `access:\n${sets}\n` });
  }
  const ownerByNode = new Map<YAMLMap, typeof plan.holders[number]>();
  for (const holder of plan.holders) {
    if (!holder.aliased && holder.node) ownerByNode.set(holder.node, holder);
  }
  const created: string[] = [];
  for (const holder of plan.holders) {
    if (holder.aliased) {
      const owner = holder.node ? ownerByNode.get(holder.node) : undefined;
      if (owner && sameAdditions(owner.add, holder.add)) continue;
      const [aliasStart, aliasEnd] = rangeOf(holder.pair!.value);
      edit({ at: aliasStart, end: contentEnd(source, aliasEnd), text: materializeFlow(holder.lowered!) });
      continue;
    }
    const entries = pairEntries(holder.add);
    if (holder.node) {
      if (holder.node.anchor !== undefined) {
        const handled = plan.holders.filter((item) => item.aliased && item.node === holder.node).length;
        if ((plan.aliasUses.get(holder.node.anchor) ?? 0) > handled) {
          throw new Error(`cannot migrate anchored ${holder.section}.${holder.id} (&${holder.node.anchor}) because it is also aliased outside actors and cohorts; expand the alias before migrating`);
        }
      }
      if (holder.grants) edit(replaceGrantsPair(source, holder.pair, holder.node, holder.grants, entries, edits.length));
      else if (entries.length > 0) edit(appendPairs(source, holder.node, entries.map(([, text]) => text), edits.length));
    } else {
      created.push(`${holder.id}: { ${entries.map(([, text]) => text).join(", ")} }`);
    }
  }
  if (plan.world) edit(removePair(source, plan.world.map, plan.world.grants, edits.length));
  if (created.length > 0) {
    const actors = topPair(root, "actors");
    if (actors && isMap(actors.value)) edit(appendPairs(source, actors.value, created, edits.length));
    else {
      const at = blockStart(source, keyAt(topPair(root, "world")!));
      edit({ at, end: at, text: `actors:\n${created.map((line) => `  ${line}\n`).join("")}\n` });
    }
  }
  return applyEdits(source, edits);
};
