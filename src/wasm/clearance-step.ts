import { resolveRoadDeadlocks, roadStallTicks, type RoadBodyNode, type RoadDeadlockState } from "../runtime/clearance-deadlock.js";
import type { Envelope } from "../runtime/clearance-geometry.js";
import { effectiveStopAt, reported, type GuidedTrip } from "../runtime/navigation-trip.js";
import type { BodyPose, BodySpec } from "../schema/movement.js";
import type { WasmActiveBodyEntry, WasmClearanceBridge, WasmClearanceBody } from "./clearance-bridge.js";

export interface WasmSteppableBody extends WasmClearanceBody {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  footprint: Envelope;
  stalledTicks?: number;
  deadlock?: RoadDeadlockState;
  journey?: GuidedTrip & {
    departed: number;
    motion: number[];
    forecast?: unknown;
  };
}

const EMPTY_WAITERS: ReadonlyMap<string, Set<string>> = new Map();

/**
 * Runs deadlock resolution and the 48-slice body sweep through `WasmClearanceBridge`,
 * matching `ClearanceWorld.advanceBodies` semantics with zero per-tick JS geometry allocations.
 */
export const advanceBodiesViaWasm = (
  bridge: WasmClearanceBridge,
  allBodies: Iterable<WasmSteppableBody>,
  active: WasmSteppableBody[],
  tick: number,
  slicesPerTick: number
): void => {
  const stationary: WasmClearanceBody[] = [];
  for (const body of allBodies) {
    if (!body.journey) stationary.push(body);
  }

  active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));

  const toEntry = (b: WasmSteppableBody): WasmActiveBodyEntry => {
    const trip = b.journey!;
    const stop = effectiveStopAt(trip);
    const canDrive = stop === undefined || trip.progressSteps < stop;
    return {
      body: b,
      canDrive,
      trip: {
        path: trip.path,
        get progressSteps() { return trip.progressSteps; },
        set progressSteps(value: number) { trip.progressSteps = value; },
        totalSteps: trip.totalSteps,
        stopAt: stop,
        motion: trip.motion,
        hasReportMap: trip.navigation?.report !== undefined,
        reportProgress: (progress: number) => reported(trip, progress)
      }
    };
  };

  const entries = active.map(toEntry);
  const deadlockNodes: RoadBodyNode[] = entries.map((entry, idx) => {
    const b = active[idx]!;
    return {
      id: b.id,
      footprint: b.footprint,
      stalledTicks: b.stalledTicks,
      deadlock: b.deadlock,
      canDrive: entry.canDrive
    };
  });

  const needsDeadlockEdges =
    deadlockNodes.length >= 2
    && deadlockNodes.some((node) => node.canDrive && (node.stalledTicks ?? 0) >= roadStallTicks);

  if (needsDeadlockEdges) {
    const { waiters, nextOverlaps } = bridge.computeDeadlockEdges(entries, stationary, slicesPerTick);
    resolveRoadDeadlocks(deadlockNodes, waiters, tick, nextOverlaps);
  } else {
    resolveRoadDeadlocks(deadlockNodes, EMPTY_WAITERS, tick);
  }

  for (let i = 0; i < active.length; i += 1) {
    active[i]!.deadlock = deadlockNodes[i]!.deadlock;
    delete active[i]!.journey!.forecast;
  }

  const rank = (b: WasmSteppableBody): number =>
    b.deadlock?.role === "winner" ? 0 : b.deadlock?.role === "loser" ? 2 : 1;
  active.sort((a, b) => rank(a) - rank(b) || a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));

  bridge.stepBodies(active.map(toEntry), stationary, slicesPerTick);
};
