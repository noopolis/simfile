import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import type { RoadDeadlockState } from "../runtime/clearance-deadlock.js";
import { createWasmCoreInstanceDetailed, type WasmCoreExports } from "./loader.js";

/** Minimal body shape required by the Wasm clearance sweep bridge. */
export interface WasmClearanceBody {
  readonly id: string;
  readonly size: BodySpec["size"];
  at: BodyPose;
  place?: string;
  trail?: BodyPose[];
  waiting: boolean;
  readonly yieldPriority: number;
  deadlock?: RoadDeadlockState;
}

/** Minimal active trip state required by the Wasm clearance sweep bridge. */
export interface WasmClearanceTrip {
  readonly path: ClearanceCourse;
  progressSteps: number;
  readonly totalSteps: number;
  readonly stopAt?: number;
  readonly motion: number[];
  readonly hasReportMap: boolean;
  readonly reportProgress: (progress: number) => number;
}

export interface WasmActiveBodyEntry {
  readonly body: WasmClearanceBody;
  readonly trip: WasmClearanceTrip;
  readonly canDrive: boolean;
  readonly deadlock?: RoadDeadlockState;
}

interface PathHandle {
  readonly offset: number;
  readonly length: number;
}

interface MappedViews {
  buffer: ArrayBuffer;
  posX: Float64Array;
  posY: Float64Array;
  posZ: Float64Array;
  heading: Float64Array;
  sizeL: Float64Array;
  sizeW: Float64Array;
  sizeH: Float64Array;
  progressSteps: Float64Array;
  totalSteps: Float64Array;
  stopAt: Float64Array;
  yieldPriority: Float64Array;
  deadlockRole: Int32Array;
  deadlockSqueeze: Int32Array;
  canDrive: Int32Array;
  pathOffset: Int32Array;
  pathLen: Int32Array;
  partnerOffset: Int32Array;
  partnerCount: Int32Array;
  partnerIds: Int32Array;
  pathArena: Float64Array;
  outPosX: Float64Array;
  outPosY: Float64Array;
  outPosZ: Float64Array;
  outHeading: Float64Array;
  outProgressSteps: Float64Array;
  outWaiting: Int32Array;
  outMoved: Int32Array;
  outTrail: Float64Array;
  outSliceSteps: Float64Array;
  outWaitPairs: Int32Array;
  outNextOverlapPairs: Int32Array;
}

const DEFAULT_MAX_BODIES = 64;
const DEFAULT_MAX_PARTNERS = 256;
const DEFAULT_MAX_WAIT_PAIRS = 1024;
const DEFAULT_PATH_FLOATS = 32768;
// Fits safely inside Wasm's 2 GiB linear memory cap (pathFloats * 8 <= ~1 GiB).
const MAX_PATH_FLOATS = 134_217_728;

const freezeCourse = (path: ClearanceCourse): void => {
  if (Object.isFrozen(path)) return;
  for (let i = 0; i < path.length; i += 1) {
    const station = path[i];
    if (station && !Object.isFrozen(station)) Object.freeze(station);
  }
  Object.freeze(path);
};

const nextCapacity = (current: number, needed: number, maxCap: number): number => {
  let cap = Math.max(1, current);
  while (cap < needed && cap < maxCap) cap *= 2;
  return cap >= needed ? cap : needed;
};

/**
 * Isolated per-world Wasm SoA host bridge for the 48-slice `ClearanceWorld` body sweep.
 * Treats cached `ClearanceCourse` arrays as immutable, compacts dead paths before growing,
 * and grows capacities directly in one step with zero retry loops.
 */
export class WasmClearanceBridge {
  private readonly exports: WasmCoreExports;
  private capBodies = 0;
  private capSlices = 0;
  private capPartners = 0;
  private capWaitPairs = 0;
  private capPathFloats = 0;
  private pathArenaUsedFloats = 0;
  private views?: MappedViews;
  private pathCache = new WeakMap<ClearanceCourse, PathHandle>();

  private constructor(exports: WasmCoreExports, slicesPerTick: number) {
    this.exports = exports;
    this.reconfigure(DEFAULT_MAX_BODIES, slicesPerTick, DEFAULT_MAX_PARTNERS, DEFAULT_MAX_WAIT_PAIRS, DEFAULT_PATH_FLOATS);
  }

  /** Creates a bridge or returns an explicit `fallbackReason` for JS fallback. */
  static createDetailed(slicesPerTick: number): { bridge?: WasmClearanceBridge; fallbackReason?: string } {
    const result = createWasmCoreInstanceDetailed();
    if (!result.exports) return { fallbackReason: result.fallbackReason };
    try {
      return { bridge: new WasmClearanceBridge(result.exports, slicesPerTick) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { fallbackReason: `Wasm bridge initialization failed: ${detail}` };
    }
  }

  /** Creates a bridge if the Wasm core instantiates cleanly, else returns `undefined` for JS fallback. */
  static create(slicesPerTick: number): WasmClearanceBridge | undefined {
    return WasmClearanceBridge.createDetailed(slicesPerTick).bridge;
  }

  get pathArenaCapacityFloats(): number { return this.capPathFloats; }
  get memoryByteLength(): number { return this.exports.memory.buffer.byteLength; }
  get poolHighWaterBytes(): number { return this.exports.poolHighWaterBytes(); }

  private reconfigure(
    maxBodies: number,
    slicesPerTick: number,
    maxPartners: number,
    maxWaitPairs: number,
    pathFloatsCap: number
  ): void {
    const gen = this.exports.configure(maxBodies, slicesPerTick, maxPartners, maxWaitPairs, pathFloatsCap);
    if (gen < 0) throw new Error("Wasm linear memory layout allocation failed");
    this.capBodies = maxBodies;
    this.capSlices = slicesPerTick;
    this.capPartners = maxPartners;
    this.capWaitPairs = maxWaitPairs;
    this.capPathFloats = pathFloatsCap;
    this.pathArenaUsedFloats = 0;
    this.pathCache = new WeakMap();
    this.views = undefined;
    this.syncViews();
  }

  private syncViews(): MappedViews {
    const buffer = this.exports.memory.buffer;
    if (this.views && this.views.buffer === buffer) return this.views;
    const ex = this.exports;
    const b = this.capBodies;
    const s = this.capSlices;
    this.views = {
      buffer,
      posX: new Float64Array(buffer, ex.getPosXPtr(), b),
      posY: new Float64Array(buffer, ex.getPosYPtr(), b),
      posZ: new Float64Array(buffer, ex.getPosZPtr(), b),
      heading: new Float64Array(buffer, ex.getHeadingPtr(), b),
      sizeL: new Float64Array(buffer, ex.getSizeLPtr(), b),
      sizeW: new Float64Array(buffer, ex.getSizeWPtr(), b),
      sizeH: new Float64Array(buffer, ex.getSizeHPtr(), b),
      progressSteps: new Float64Array(buffer, ex.getProgressStepsPtr(), b),
      totalSteps: new Float64Array(buffer, ex.getTotalStepsPtr(), b),
      stopAt: new Float64Array(buffer, ex.getStopAtPtr(), b),
      yieldPriority: new Float64Array(buffer, ex.getYieldPriorityPtr(), b),
      deadlockRole: new Int32Array(buffer, ex.getDeadlockRolePtr(), b),
      deadlockSqueeze: new Int32Array(buffer, ex.getDeadlockSqueezePtr(), b),
      canDrive: new Int32Array(buffer, ex.getCanDrivePtr(), b),
      pathOffset: new Int32Array(buffer, ex.getPathOffsetPtr(), b),
      pathLen: new Int32Array(buffer, ex.getPathLenPtr(), b),
      partnerOffset: new Int32Array(buffer, ex.getPartnerOffsetPtr(), b),
      partnerCount: new Int32Array(buffer, ex.getPartnerCountPtr(), b),
      partnerIds: new Int32Array(buffer, ex.getPartnerIdsPtr(), this.capPartners),
      pathArena: new Float64Array(buffer, ex.getPathArenaPtr(), this.capPathFloats),
      outPosX: new Float64Array(buffer, ex.getOutPosXPtr(), b),
      outPosY: new Float64Array(buffer, ex.getOutPosYPtr(), b),
      outPosZ: new Float64Array(buffer, ex.getOutPosZPtr(), b),
      outHeading: new Float64Array(buffer, ex.getOutHeadingPtr(), b),
      outProgressSteps: new Float64Array(buffer, ex.getOutProgressStepsPtr(), b),
      outWaiting: new Int32Array(buffer, ex.getOutWaitingPtr(), b),
      outMoved: new Int32Array(buffer, ex.getOutMovedPtr(), b),
      outTrail: new Float64Array(buffer, ex.getOutTrailPtr(), b * s * 4),
      outSliceSteps: new Float64Array(buffer, ex.getOutSliceStepsPtr(), b * s),
      outWaitPairs: new Int32Array(buffer, ex.getOutWaitPairsPtr(), this.capWaitPairs * 2),
      outNextOverlapPairs: new Int32Array(buffer, ex.getOutNextOverlapPairsPtr(), this.capWaitPairs * 2)
    };
    return this.views;
  }

  private writePathIntoArena(path: ClearanceCourse): PathHandle {
    const offset = this.exports.allocPath(path.length);
    if (offset < 0) throw new Error("Wasm path arena allocation failed");
    this.pathArenaUsedFloats += path.length * 5;
    const arena = this.syncViews().pathArena;
    let cursor = offset;
    for (let i = 0; i < path.length; i += 1) {
      const station = path[i]!;
      arena[cursor++] = station[0];
      arena[cursor++] = station[1];
      arena[cursor++] = station[2];
      arena[cursor++] = station[3];
      arena[cursor++] = station[4];
    }
    const handle: PathHandle = { offset, length: path.length };
    this.pathCache.set(path, handle);
    return handle;
  }

  private ensureCapacityAndPaths(
    active: readonly WasmActiveBodyEntry[],
    totalBodies: number,
    slicesPerTick: number,
    neededPartners: number,
    neededPairs: number
  ): PathHandle[] {
    const activeCount = active.length;
    const seen = new Set<ClearanceCourse>();
    const uniquePaths: ClearanceCourse[] = [];
    let activeTotalFloats = 0;
    let missingFloats = 0;

    for (let i = 0; i < activeCount; i += 1) {
      const path = active[i]!.trip.path;
      if (seen.has(path)) continue;
      seen.add(path);
      freezeCourse(path);
      uniquePaths.push(path);
      const floats = path.length * 5;
      activeTotalFloats += floats;
      if (!this.pathCache.has(path)) missingFloats += floats;
    }

    const needLayoutGrow =
      totalBodies > this.capBodies
      || slicesPerTick > this.capSlices
      || neededPartners > this.capPartners
      || neededPairs > this.capWaitPairs
      || activeTotalFloats > this.capPathFloats;

    if (needLayoutGrow) {
      if (activeTotalFloats > MAX_PATH_FLOATS) {
        throw new Error(`Wasm path arena requirement (${activeTotalFloats} floats) exceeds limit`);
      }
      const nextBodies = totalBodies > this.capBodies ? nextCapacity(this.capBodies, totalBodies, 1_048_576) : this.capBodies;
      const nextPartners = neededPartners > this.capPartners ? nextCapacity(this.capPartners, neededPartners, 4_194_304) : this.capPartners;
      const nextPairs = neededPairs > this.capWaitPairs ? nextCapacity(this.capWaitPairs, neededPairs, 16_777_216) : this.capWaitPairs;
      const nextPathCap = activeTotalFloats > this.capPathFloats
        ? nextCapacity(this.capPathFloats, activeTotalFloats, MAX_PATH_FLOATS)
        : this.capPathFloats;
      this.reconfigure(nextBodies, Math.max(this.capSlices, slicesPerTick), nextPartners, nextPairs, nextPathCap);
    } else if (this.pathArenaUsedFloats + missingFloats > this.capPathFloats) {
      // Compact dead paths from completed journeys/detours without ratcheting capPathFloats.
      this.exports.resetPaths();
      this.pathArenaUsedFloats = 0;
      this.pathCache = new WeakMap();
    }

    for (let i = 0; i < uniquePaths.length; i += 1) {
      const path = uniquePaths[i]!;
      if (!this.pathCache.has(path)) this.writePathIntoArena(path);
    }

    const handles: PathHandle[] = new Array(activeCount);
    for (let i = 0; i < activeCount; i += 1) {
      handles[i] = this.pathCache.get(active[i]!.trip.path)!;
    }
    return handles;
  }

  private packBodies(
    active: readonly WasmActiveBodyEntry[],
    stationary: readonly WasmClearanceBody[],
    slicesPerTick: number,
    includeWaitPairs: boolean
  ): number {
    const activeCount = active.length;
    const totalCount = activeCount + stationary.length;
    let totalPartners = 0;
    for (let i = 0; i < activeCount; i += 1) {
      const dl = active[i]!.deadlock;
      totalPartners += dl?.partners.size ?? 0;
    }
    const neededPairs = includeWaitPairs ? Math.max(16, activeCount * activeCount) : this.capWaitPairs;
    const handles = this.ensureCapacityAndPaths(active, totalCount, slicesPerTick, Math.max(16, totalPartners), neededPairs);

    const views = this.syncViews();
    const indexById = totalPartners > 0 ? new Map<string, number>() : undefined;
    if (indexById) {
      for (let i = 0; i < activeCount; i += 1) indexById.set(active[i]!.body.id, i);
      for (let i = 0; i < stationary.length; i += 1) indexById.set(stationary[i]!.id, activeCount + i);
    }

    let partnerCursor = 0;
    for (let i = 0; i < activeCount; i += 1) {
      const entry = active[i]!;
      const { body, trip } = entry;
      const dl = entry.deadlock;
      views.posX[i] = body.at[0];
      views.posY[i] = body.at[1];
      views.posZ[i] = body.at[2];
      views.heading[i] = body.at[3];
      views.sizeL[i] = body.size[0];
      views.sizeW[i] = body.size[1];
      views.sizeH[i] = body.size[2];
      views.progressSteps[i] = trip.progressSteps;
      views.totalSteps[i] = trip.totalSteps;
      views.stopAt[i] = trip.stopAt ?? -1;
      views.yieldPriority[i] = body.yieldPriority;
      views.deadlockRole[i] = dl ? (dl.role === "winner" ? 1 : 2) : 0;
      views.deadlockSqueeze[i] = dl?.squeeze ? 1 : 0;
      views.canDrive[i] = entry.canDrive ? 1 : 0;
      views.pathOffset[i] = handles[i]!.offset;
      views.pathLen[i] = handles[i]!.length;

      if (dl && dl.partners.size > 0 && indexById) {
        views.partnerOffset[i] = partnerCursor;
        let count = 0;
        for (const partnerId of dl.partners) {
          const target = indexById.get(partnerId);
          if (target !== undefined) {
            views.partnerIds[partnerCursor++] = target;
            count += 1;
          }
        }
        views.partnerCount[i] = count;
      } else {
        views.partnerOffset[i] = 0;
        views.partnerCount[i] = 0;
      }
    }

    for (let s = 0; s < stationary.length; s += 1) {
      const idx = activeCount + s;
      const body = stationary[s]!;
      views.posX[idx] = body.at[0];
      views.posY[idx] = body.at[1];
      views.posZ[idx] = body.at[2];
      views.heading[idx] = body.at[3];
      views.sizeL[idx] = body.size[0];
      views.sizeW[idx] = body.size[1];
      views.sizeH[idx] = body.size[2];
    }

    return totalCount;
  }

  /** Computes slice-0 `yieldWaiters` and driving `nextSwept` overlap edges inside Wasm. */
  computeDeadlockEdges(
    active: readonly WasmActiveBodyEntry[],
    stationary: readonly WasmClearanceBody[],
    slicesPerTick: number
  ): { waiters: Map<string, Set<string>>; nextOverlaps: Map<string, Set<string>> } {
    const totalCount = this.packBodies(active, stationary, slicesPerTick, true);
    const rc = this.exports.computeDeadlockWaitGraph(totalCount, active.length);
    if (rc < 0 || this.exports.memoryErrorCode() !== 0) {
      throw new Error("Wasm deadlock edge computation failed (memory allocation error)");
    }
    const views = this.syncViews();
    const waiters = new Map<string, Set<string>>();
    const yieldCount = this.exports.getYieldWaitCount();
    for (let k = 0; k < yieldCount; k += 1) {
      const waiterId = active[views.outWaitPairs[k * 2]!]!.body.id;
      const blockerId = active[views.outWaitPairs[k * 2 + 1]!]!.body.id;
      let set = waiters.get(waiterId);
      if (!set) { set = new Set(); waiters.set(waiterId, set); }
      set.add(blockerId);
    }
    const nextOverlaps = new Map<string, Set<string>>();
    const overlapCount = this.exports.getNextOverlapCount();
    for (let k = 0; k < overlapCount; k += 1) {
      const uId = active[views.outNextOverlapPairs[k * 2]!]!.body.id;
      const vId = active[views.outNextOverlapPairs[k * 2 + 1]!]!.body.id;
      let set = nextOverlaps.get(uId);
      if (!set) { set = new Set(); nextOverlaps.set(uId, set); }
      set.add(vId);
    }
    return { waiters, nextOverlaps };
  }

  /** Executes all `slicesPerTick` slices for active bodies in a single Wasm call. */
  stepBodies(
    active: readonly WasmActiveBodyEntry[],
    stationary: readonly WasmClearanceBody[],
    slicesPerTick: number
  ): void {
    const totalCount = this.packBodies(active, stationary, slicesPerTick, false);
    const rc = this.exports.stepClearanceBodies(totalCount, active.length, slicesPerTick);
    if (rc < 0 || this.exports.memoryErrorCode() !== 0) {
      throw new Error("Wasm clearance sweep failed (memory allocation error)");
    }
    const views = this.syncViews();

    for (let i = 0; i < active.length; i += 1) {
      const { body, trip } = active[i]!;
      const moved = views.outMoved[i] !== 0;
      body.waiting = views.outWaiting[i] !== 0;
      trip.progressSteps = views.outProgressSteps[i]!;

      const stepBase = i * slicesPerTick;
      const total = trip.totalSteps;
      if (trip.hasReportMap) {
        for (let s = 0; s < slicesPerTick; s += 1) {
          trip.motion.push(trip.reportProgress(views.outSliceSteps[stepBase + s]! / total));
        }
      } else {
        for (let s = 0; s < slicesPerTick; s += 1) {
          trip.motion.push(views.outSliceSteps[stepBase + s]! / total);
        }
      }

      if (moved) {
        delete body.place;
        const trail = body.trail!;
        const trailBase = i * slicesPerTick * 4;
        for (let s = 0; s < slicesPerTick; s += 1) {
          const p = trailBase + s * 4;
          trail.push([views.outTrail[p]!, views.outTrail[p + 1]!, views.outTrail[p + 2]!, views.outTrail[p + 3]!]);
        }
        body.at = trail[slicesPerTick]!;
      } else {
        delete body.trail;
      }
    }
  }
}
