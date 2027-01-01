import { advanceIsolated, isolatedCourses } from "./isolated-courses.js";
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

const cloneDeadlock = (dl: RoadDeadlockState | undefined): RoadDeadlockState | undefined =>
  dl ? { role: dl.role, until: dl.until, partners: new Set(dl.partners), squeeze: dl.squeeze } : undefined;

/**
 * Runs deadlock resolution and the 48-slice body sweep through `WasmClearanceBridge`,
 * keeping all JS body/trip mutations atomic so any Wasm failure leaves JS state untouched
 * for an exact deterministic JS fallback.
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

  const ordered = [...active].sort(
    (a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1)
  );

  const toEntry = (b: WasmSteppableBody, deadlock: RoadDeadlockState | undefined): WasmActiveBodyEntry => {
    const trip = b.journey!;
    const stop = effectiveStopAt(trip);
    const canDrive = stop === undefined || trip.progressSteps < stop;
    return {
      body: b,
      canDrive,
      deadlock,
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

  const initialEntries = ordered.map((b) => toEntry(b, b.deadlock));
  const deadlockNodes: RoadBodyNode[] = initialEntries.map((entry, idx) => {
    const b = ordered[idx]!;
    return {
      id: b.id,
      footprint: b.footprint,
      stalledTicks: b.stalledTicks,
      deadlock: cloneDeadlock(b.deadlock),
      canDrive: entry.canDrive
    };
  });

  const needsDeadlockEdges =
    deadlockNodes.length >= 2
    && deadlockNodes.some((node) => node.canDrive && (node.stalledTicks ?? 0) >= roadStallTicks);

  if (needsDeadlockEdges) {
    const { waiters, nextOverlaps } = bridge.computeDeadlockEdges(initialEntries, stationary, slicesPerTick);
    resolveRoadDeadlocks(deadlockNodes, waiters, tick, nextOverlaps);
  } else {
    resolveRoadDeadlocks(deadlockNodes, EMPTY_WAITERS, tick);
  }

  const resolvedDeadlocks = new Map<WasmSteppableBody, RoadDeadlockState | undefined>();
  for (let i = 0; i < ordered.length; i += 1) {
    resolvedDeadlocks.set(ordered[i]!, deadlockNodes[i]!.deadlock);
  }

  const rank = (b: WasmSteppableBody): number => {
    const role = resolvedDeadlocks.get(b)?.role;
    return role === "winner" ? 0 : role === "loser" ? 2 : 1;
  };
  ordered.sort((a, b) => rank(a) - rank(b) || a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));

  // Runs Wasm completely before committing any JS deadlock/body mutations.
  const { shared, isolated } = isolatedCourses(ordered.map((b) => toEntry(b, resolvedDeadlocks.get(b))), stationary, slicesPerTick);
  if (shared.length) bridge.stepBodies(shared, stationary, slicesPerTick);
  for (const entry of isolated) advanceIsolated(entry, slicesPerTick);

  for (let i = 0; i < ordered.length; i += 1) {
    const b = ordered[i]!;
    b.deadlock = resolvedDeadlocks.get(b);
    delete b.journey!.forecast;
    active[i] = b;
  }
};
