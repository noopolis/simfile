import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import type { Envelope } from "./clearance-geometry.js";
import { overlaps, overlapsAny, poseOnCourse, sweptEnvelope } from "./clearance-geometry.js";
import { seededHash } from "./seeded-random.js";

export const roadStallTicks = 2;
export const roadSqueezeTicks = 4;

export interface RoadDeadlockState {
  role: "winner" | "loser";
  until: number;
  partners: Set<string>;
  squeeze: boolean;
}

export interface RoadBodyNode {
  id: string;
  footprint: Envelope;
  stalledTicks?: number;
  deadlock?: RoadDeadlockState;
  canDrive: boolean;
  nextSwept?: readonly Envelope[];
}

// Tarjan's strongly connected components over the road wait graph.
function findCycles(nodes: readonly RoadBodyNode[], edges: Map<string, Set<string>>): RoadBodyNode[][] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: RoadBodyNode[][] = [];
  let next = 0;

  function visit(v: string): void {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!byId.has(w)) continue;
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) !== index.get(v)) return;
    const group: RoadBodyNode[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      group.push(byId.get(w)!);
    } while (w !== v);
    if (group.length > 1) cycles.push(group);
  }

  for (const node of nodes) if (!index.has(node.id)) visit(node.id);
  return cycles;
}

// Expire finished deadlock assignments and resolve any stalled wait cycles with a
// deterministic seeded-random winner and jittered loser backoff.
export function resolveRoadDeadlocks(
  nodes: readonly RoadBodyNode[],
  yieldWaiters: ReadonlyMap<string, Set<string>>,
  tick: number,
  precomputedNextOverlaps?: ReadonlyMap<string, Set<string>>
): void {
  const activeIds = new Set(nodes.map(n => n.id));
  for (const node of nodes) {
    const dl = node.deadlock;
    if (!dl) continue;
    const hasPartner = [...dl.partners].some(id => activeIds.has(id));
    if (tick > dl.until || !hasPartner) node.deadlock = undefined;
  }

  const driving = nodes.filter(n => n.canDrive);
  if (driving.length < 2) return;
  if (!driving.some(n => (n.stalledTicks ?? 0) >= roadStallTicks)) return;

  const edges = new Map<string, Set<string>>();
  for (const u of driving) {
    const wait = new Set<string>();
    if (precomputedNextOverlaps) {
      const overlapsForU = precomputedNextOverlaps.get(u.id);
      if (overlapsForU) {
        for (const targetId of overlapsForU) {
          if (targetId !== u.id) wait.add(targetId);
        }
      }
    } else if (u.nextSwept) {
      for (const v of driving) {
        if (v.id !== u.id && u.nextSwept.some(s => overlaps(s, v.footprint))) wait.add(v.id);
      }
    }
    const yieldTargets = yieldWaiters.get(u.id);
    if (yieldTargets) {
      for (const targetId of yieldTargets) {
        if (targetId !== u.id) wait.add(targetId);
      }
    }
    edges.set(u.id, wait);
  }

  for (const group of findCycles(driving, edges)) {
    const maxStall = group.reduce((max, n) => Math.max(max, n.stalledTicks ?? 0), 0);
    if (maxStall < roadStallTicks) continue;

    const existingWinner = group.find(n => n.deadlock?.role === "winner");
    if (existingWinner) {
      if ((existingWinner.stalledTicks ?? 0) >= roadSqueezeTicks && !existingWinner.deadlock!.squeeze) {
        existingWinner.deadlock!.squeeze = true;
        existingWinner.deadlock!.until = tick + 2;
        for (const member of group) {
          if (member === existingWinner) continue;
          const jitter = seededHash(tick, member.id, 2) % 3;
          member.deadlock = { role: "loser", until: tick + 2 + jitter, partners: new Set([existingWinner.id]), squeeze: false };
        }
      }
      continue;
    }

    // Pick a deterministic seeded-random winner to break symmetric standoffs.
    let winner = group[0];
    let bestScore = seededHash(tick, winner.id, 1);
    for (let i = 1; i < group.length; i++) {
      const candidate = group[i];
      const score = seededHash(tick, candidate.id, 1);
      if (score > bestScore || (score === bestScore && candidate.id < winner.id)) {
        winner = candidate;
        bestScore = score;
      }
    }

    const loserIds = new Set(group.filter(m => m !== winner).map(m => m.id));
    const squeeze = maxStall >= roadSqueezeTicks;
    winner.deadlock = { role: "winner", until: tick + 2, partners: loserIds, squeeze };
    for (const member of group) {
      if (member === winner) continue;
      const jitter = seededHash(tick, member.id, 2) % 3;
      member.deadlock = { role: "loser", until: tick + 2 + jitter, partners: new Set([winner.id]), squeeze: false };
    }
  }
}

export function stepRoadBackOff(
  id: string,
  size: BodySpec["size"],
  at: BodyPose,
  path: ClearanceCourse,
  progressSteps: number,
  totalSteps: number,
  budget: number,
  occupied: Map<string, readonly Envelope[]>
): { at: BodyPose; footprint: Envelope; progressSteps: number } | undefined {
  if (progressSteps <= 0) return;
  const backStep = Math.max(0, progressSteps - budget);
  const backTo = poseOnCourse(path, backStep / totalSteps);
  const swept = sweptEnvelope(size, [at, backTo]);
  for (const [other, space] of occupied) {
    if (other !== id && overlapsAny([swept], space)) return;
  }
  occupied.set(id, [swept]);
  return { at: backTo, footprint: sweptEnvelope(size, [backTo]), progressSteps: backStep };
}
