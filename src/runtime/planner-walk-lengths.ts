/** Adjacency of the open walk graph: per node, `[to, metres, wait ticks?]`. */
export type WalkAdjacency = readonly (readonly [number, number, number?][])[];

/** All-pairs shortest open-graph walk distances between places, shared across walking speeds. */
export interface WalkLengths {
  readonly placeCount: number;
  /** Flat P x P matrix of distances in metres; -1 when unreachable or sharing a standing node. */
  readonly dist: Float64Array;
  /** Optional expected cyclic timed-opening wait in ticks per pair (present only when openings exist). */
  readonly wait?: Float64Array;
  /** True when two distinct places stand on the same map node (omitting their direct derived walk). */
  readonly hasSharedSpots: boolean;
}

/**
 * Walk lengths for the places' own standing nodes plus, from each place, the raw Dijkstra distance to every
 * `extra` node (the standing nodes actors declare for themselves), so an actor's matrix is patched rather than
 * recomputed: only its own places need new searches.
 */
export interface BaseWalkLengths {
  readonly lengths: WalkLengths;
  readonly placeNodes: Int32Array;
  readonly extraIndex: ReadonlyMap<number, number>;
  /** Flat P x X distances from each place's node to each extra node; Infinity when unreachable. */
  readonly toExtra: Float64Array;
  readonly waitToExtra?: Float64Array;
}

/** Single-source Dijkstra distances on a directed node adjacency list with parallel array binary heap. */
const singleSourceDistances = (outgoing: WalkAdjacency,
  start: number, dist: Float64Array, wait?: Float64Array, waitMetresPerTick = 0): void => {
  dist.fill(Number.POSITIVE_INFINITY);
  if (wait) wait.fill(0);
  const score = wait ? new Float64Array(dist.length).fill(Number.POSITIVE_INFINITY) : dist;
  dist[start] = 0;
  score[start] = 0;
  const heapDist: number[] = [0], heapNode: number[] = [start];
  while (heapNode.length > 0) {
    const d = heapDist[0]!, u = heapNode[0]!;
    const lastD = heapDist.pop()!, lastU = heapNode.pop()!;
    if (heapNode.length > 0) {
      let i = 0;
      const n = heapNode.length;
      for (;;) {
        let child = (i << 1) + 1;
        if (child >= n) break;
        if (child + 1 < n && heapDist[child + 1]! < heapDist[child]!) child += 1;
        if (lastD <= heapDist[child]!) break;
        heapDist[i] = heapDist[child]!;
        heapNode[i] = heapNode[child]!;
        i = child;
      }
      heapDist[i] = lastD;
      heapNode[i] = lastU;
    }
    if (d !== score[u]) continue;
    for (const [v, len, edgeWait] of outgoing[u]!) {
      const nextScore = d + len + (edgeWait ?? 0) * waitMetresPerTick;
      if (nextScore >= score[v]!) continue;
      score[v] = nextScore;
      dist[v] = dist[u]! + len;
      if (wait) wait[v] = wait[u]! + (edgeWait ?? 0);
      let i = heapNode.length;
      heapDist.push(nextScore);
      heapNode.push(v);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (nextScore >= heapDist[parent]!) break;
        heapDist[i] = heapDist[parent]!;
        heapNode[i] = heapNode[parent]!;
        i = parent;
      }
      heapDist[i] = nextScore;
      heapNode[i] = v;
    }
  }
};

const nodesOf = (places: readonly string[], spots: ReadonlyMap<string, number>): Int32Array =>
  Int32Array.from(places, (place) => spots.get(place) ?? -1);

const hasShared = (placeNodes: Int32Array): boolean => {
  const seen = new Set<number>();
  for (const node of placeNodes) {
    if (node < 0) continue;
    if (seen.has(node)) return true;
    seen.add(node);
  }
  return false;
};

/** Writes row `from` (every place's distance from `start`) after one Dijkstra pass left in `scratch`. */
const writeRow = (matrix: Float64Array, waitMatrix: Float64Array | undefined, placeNodes: Int32Array, from: number,
  start: number, scratch: Float64Array, waitScratch: Float64Array | undefined): void => {
  const placeCount = placeNodes.length;
  for (let toIdx = 0; toIdx < placeCount; toIdx += 1) {
    const endNode = placeNodes[toIdx]!;
    if (endNode < 0 || endNode === start || toIdx === from) continue;
    const d = scratch[endNode]!;
    if (!Number.isFinite(d)) continue;
    matrix[from * placeCount + toIdx] = d;
    if (waitMatrix && waitScratch) waitMatrix[from * placeCount + toIdx] = waitScratch[endNode]!;
  }
};

const compute = (nodeCount: number, outgoing: WalkAdjacency, placeNodes: Int32Array, extras: readonly number[],
  hasOpenings: boolean, waitMetresPerTick: number): BaseWalkLengths => {
  const placeCount = placeNodes.length, extraCount = extras.length;
  const byNode = new Map<number, number[]>();
  for (let i = 0; i < placeCount; i += 1) {
    const node = placeNodes[i]!;
    if (node < 0) continue;
    const list = byNode.get(node);
    if (list) list.push(i);
    else byNode.set(node, [i]);
  }
  const matrix = new Float64Array(placeCount * placeCount).fill(-1);
  const waitMatrix = hasOpenings ? new Float64Array(placeCount * placeCount) : undefined;
  const toExtra = new Float64Array(placeCount * extraCount).fill(Number.POSITIVE_INFINITY);
  const waitToExtra = hasOpenings && extraCount > 0 ? new Float64Array(placeCount * extraCount) : undefined;
  const scratch = new Float64Array(nodeCount);
  const waitScratch = hasOpenings ? new Float64Array(nodeCount) : undefined;
  for (const [startNode, fromIndices] of byNode) {
    singleSourceDistances(outgoing, startNode, scratch, waitScratch, waitMetresPerTick);
    for (const fromIdx of fromIndices) {
      writeRow(matrix, waitMatrix, placeNodes, fromIdx, startNode, scratch, waitScratch);
      for (let k = 0; k < extraCount; k += 1) {
        toExtra[fromIdx * extraCount + k] = scratch[extras[k]!]!;
        if (waitToExtra && waitScratch) waitToExtra[fromIdx * extraCount + k] = waitScratch[extras[k]!]!;
      }
    }
  }
  const lengths: WalkLengths = { placeCount, dist: matrix, ...(waitMatrix && { wait: waitMatrix }), hasSharedSpots: hasShared(placeNodes) };
  return { lengths, placeNodes, extraIndex: new Map(extras.map((node, k) => [node, k])), toExtra, ...(waitToExtra && { waitToExtra }) };
};

/**
 * Computes all-pairs shortest walk distances between places in O(P) single-source Dijkstra passes
 * instead of O(P^2) pairwise searches. Matches `shortestWay` path lengths bit for bit.
 */
export const computeWalkLengths = (nodeCount: number, outgoing: WalkAdjacency, places: readonly string[],
  spots: ReadonlyMap<string, number>, hasOpenings = false, waitMetresPerTick = 0): WalkLengths =>
  compute(nodeCount, outgoing, nodesOf(places, spots), [], hasOpenings, waitMetresPerTick).lengths;

/** `computeWalkLengths` that also keeps each place's distance to every `extras` node, for `patchWalkLengths`. */
export const computeBaseWalkLengths = (nodeCount: number, outgoing: WalkAdjacency, places: readonly string[],
  spots: ReadonlyMap<string, number>, extras: readonly number[], hasOpenings = false, waitMetresPerTick = 0): BaseWalkLengths =>
  compute(nodeCount, outgoing, nodesOf(places, spots), extras, hasOpenings, waitMetresPerTick);

/**
 * The walk lengths for `spots`, which move a few places off the base's standing nodes, equal bit for bit to
 * `computeWalkLengths` over the same graph: rows of moved places are searched again from their new nodes, their
 * columns read the base's distances to those nodes, and every other pair keeps the base's value. Undefined when a
 * moved place stands on a node the base kept no distances to.
 */
export const patchWalkLengths = (base: BaseWalkLengths, nodeCount: number, outgoing: WalkAdjacency,
  places: readonly string[], spots: ReadonlyMap<string, number>, waitMetresPerTick = 0): WalkLengths | undefined => {
  const placeNodes = nodesOf(places, spots), placeCount = placeNodes.length, extraCount = base.extraIndex.size;
  const moved: number[] = [];
  for (let i = 0; i < placeCount; i += 1) if (placeNodes[i] !== base.placeNodes[i]) moved.push(i);
  if (moved.length === 0) return base.lengths;
  const movedExtra = moved.map((j) => placeNodes[j]! < 0 ? -1 : base.extraIndex.get(placeNodes[j]!));
  if (movedExtra.some((k) => k === undefined)) return undefined;
  const matrix = base.lengths.dist.slice();
  const waitMatrix = base.lengths.wait?.slice();
  const isMoved = new Uint8Array(placeCount);
  for (const j of moved) isMoved[j] = 1;
  for (let i = 0; i < placeCount; i += 1) {
    if (isMoved[i]) continue;
    const startNode = placeNodes[i]!;
    for (let m = 0; m < moved.length; m += 1) {
      const j = moved[m]!, k = movedExtra[m]!, at = i * placeCount + j;
      const d = startNode < 0 || k < 0 || placeNodes[j] === startNode ? Number.POSITIVE_INFINITY : base.toExtra[i * extraCount + k]!;
      matrix[at] = Number.isFinite(d) ? d : -1;
      if (waitMatrix) waitMatrix[at] = Number.isFinite(d) ? base.waitToExtra![i * extraCount + k]! : 0;
    }
  }
  const scratch = new Float64Array(nodeCount);
  const waitScratch = waitMatrix ? new Float64Array(nodeCount) : undefined;
  for (const i of moved) {
    matrix.fill(-1, i * placeCount, (i + 1) * placeCount);
    waitMatrix?.fill(0, i * placeCount, (i + 1) * placeCount);
    const startNode = placeNodes[i]!;
    if (startNode < 0) continue;
    singleSourceDistances(outgoing, startNode, scratch, waitScratch, waitMetresPerTick);
    writeRow(matrix, waitMatrix, placeNodes, i, startNode, scratch, waitScratch);
  }
  return { placeCount, dist: matrix, ...(waitMatrix && { wait: waitMatrix }), hasSharedSpots: hasShared(placeNodes) };
};
