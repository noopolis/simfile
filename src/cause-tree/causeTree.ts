/**
 * One recorded cause tree: an event and every event its recorded cause ids
 * lead to, each event once. The console and the site both draw it, so a
 * planner-assisted departure with several causes shows all of them. Only
 * recorded links are followed; nothing here infers a cause.
 */
export interface CauseNode<T> {
  readonly children: readonly CauseNode<T>[];
  readonly event: T;
  readonly id: string | undefined;
  /** Known causes left unfollowed because the depth or size limit was reached. */
  readonly truncated: number;
  /** Cause ids the record does not contain (withheld or outside the retained window). */
  readonly withheld: number;
}

export interface CauseTreeOptions {
  /** Deepest cause followed; the start is depth 0. */
  readonly maxDepth?: number;
  /** Most events in the tree, the start included. */
  readonly maxNodes?: number;
}

export const defaultCauseDepth = 6;
export const defaultCauseNodes = 24;

export const causeTree = <T>(
  start: T,
  startId: string | undefined,
  byId: ReadonlyMap<string, T>,
  causesOf: (event: T) => readonly string[] | undefined,
  { maxDepth = defaultCauseDepth, maxNodes = defaultCauseNodes }: CauseTreeOptions = {},
): CauseNode<T> => {
  const seen = new Set<string>();
  if (startId !== undefined) seen.add(startId);
  let count = 1;
  const visit = (event: T, id: string | undefined, depth: number): CauseNode<T> => {
    const children: CauseNode<T>[] = [];
    let truncated = 0;
    let withheld = 0;
    for (const causeId of causesOf(event) ?? []) {
      const cause = byId.get(causeId);
      if (cause === undefined) {
        withheld += 1;
        continue;
      }
      if (seen.has(causeId)) continue;
      if (depth >= maxDepth || count >= maxNodes) {
        truncated += 1;
        continue;
      }
      seen.add(causeId);
      count += 1;
      children.push(visit(cause, causeId, depth + 1));
    }
    return { children, event, id, truncated, withheld };
  };
  return visit(start, startId, 0);
};

/** The tree depth first, each node with its depth: the start first. */
export const flattenCauseTree = <T>(root: CauseNode<T>): Array<{ depth: number; node: CauseNode<T> }> => {
  const out: Array<{ depth: number; node: CauseNode<T> }> = [];
  const walk = (node: CauseNode<T>, depth: number): void => {
    out.push({ depth, node });
    for (const child of node.children) walk(child, depth + 1);
  };
  walk(root, 0);
  return out;
};

/** A plain note for the causes a node does not show, or undefined when it shows all of them. */
export const causeGapNote = (node: { readonly truncated: number; readonly withheld: number }): string | undefined => {
  const parts: string[] = [];
  if (node.truncated > 0) parts.push(`${node.truncated} more cause${node.truncated === 1 ? "" : "s"} not followed`);
  if (node.withheld > 0) parts.push(`${node.withheld} cause${node.withheld === 1 ? "" : "s"} not in the record`);
  return parts.length > 0 ? parts.join(", ") : undefined;
};
