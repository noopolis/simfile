import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import type { RoadDeadlockState } from "../runtime/clearance-deadlock.js";
import { createWasmCoreInstance, type WasmCoreExports } from "./loader.js";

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

/**
 * Isolated per-world Wasm SoA host bridge for the 48-slice `ClearanceWorld` body sweep.
 * Reuses linear-memory typed-array views across ticks and caches registered paths via WeakMap.
 */
export class WasmClearanceBridge {
  private readonly exports: WasmCoreExports;
  private capBodies = 0;
  private capSlices = 0;
  private capPartners = 0;
  private capWaitPairs = 0;
  private capPathFloats = 0;
  private views?: MappedViews;
  private pathCache = new WeakMap<ClearanceCourse, PathHandle>();

  private constructor(exports: WasmCoreExports, slicesPerTick: number) {
    this.exports = exports;
    this.reconfigure(DEFAULT_MAX_BODIES, slicesPerTick, DEFAULT_MAX_PARTNERS, DEFAULT_MAX_WAIT_PAIRS, DEFAULT_PATH_FLOATS);
  }

  /** Creates a bridge if the Wasm core instantiates cleanly, else returns `undefined` for JS fallback. */
  static create(slicesPerTick: number): WasmClearanceBridge | undefined {
    const exports = createWasmCoreInstance();
    if (!exports) return undefined;
    try {
      return new WasmClearanceBridge(exports, slicesPerTick);
    } catch {
      return undefined;
    }
  }

  private reconfigure(
    maxBodies: number,
    slicesPerTick: number,
    maxPartners: number,
    maxWaitPairs: number,
    pathFloatsCap: number
  ): void {
    const gen = this.exports.configure(maxBodies, slicesPerTick, maxPartners, maxWaitPairs, pathFloatsCap);
    if (gen < 0) throw new Error("failed to configure Wasm linear memory layout");
    this.capBodies = maxBodies;
    this.capSlices = slicesPerTick;
    this.capPartners = maxPartners;
    this.capWaitPairs = maxWaitPairs;
    this.capPathFloats = pathFloatsCap;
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

  private ensureCapacity(totalBodies: number, slicesPerTick: number, neededPartners: number, neededPairs: number): void {
    if (
      totalBodies <= this.capBodies
      && slicesPerTick <= this.capSlices
      && neededPartners <= this.capPartners
      && neededPairs <= this.capWaitPairs
    ) {
      return;
    }
    let nextBodies = this.capBodies;
    while (nextBodies < totalBodies) nextBodies *= 2;
    let nextPartners = this.capPartners;
    while (nextPartners < neededPartners) nextPartners *= 2;
    let nextPairs = this.capWaitPairs;
    while (nextPairs < neededPairs) nextPairs *= 2;
    this.reconfigure(nextBodies, Math.max(this.capSlices, slicesPerTick), nextPartners, nextPairs, this.capPathFloats);
  }

  private registerPath(path: ClearanceCourse): PathHandle {
    const cached = this.pathCache.get(path);
    if (cached) return cached;
    let offset = this.exports.allocPath(path.length);
    if (offset < 0) {
      let nextCap = this.capPathFloats * 2;
      while (nextCap < path.length * 5) nextCap *= 2;
      this.reconfigure(this.capBodies, this.capSlices, this.capPartners, this.capWaitPairs, nextCap);
      offset = this.exports.allocPath(path.length);
      if (offset < 0) throw new Error("Wasm path arena allocation failed");
    }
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
      totalPartners += active[i]!.body.deadlock?.partners.size ?? 0;
    }
    const neededPairs = includeWaitPairs ? Math.max(16, activeCount * activeCount) : this.capWaitPairs;
    this.ensureCapacity(totalCount, slicesPerTick, Math.max(16, totalPartners), neededPairs);

    // Register all active paths first (may trigger a layout growth that invalidates the WeakMap).
    const handles: PathHandle[] = new Array(activeCount);
    let attempts = 0;
    while (true) {
      let grew = false;
      const beforeCap = this.capPathFloats;
      for (let i = 0; i < activeCount; i += 1) {
        handles[i] = this.registerPath(active[i]!.trip.path);
        if (this.capPathFloats !== beforeCap) {
          grew = true;
          break;
        }
      }
      if (!grew) break;
      attempts += 1;
      if (attempts > 4) throw new Error("Wasm path arena growth loop exceeded limit");
    }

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
      const dl = body.deadlock;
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
    this.exports.computeDeadlockWaitGraph(totalCount, active.length);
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
    this.exports.stepClearanceBodies(totalCount, active.length, slicesPerTick);
    const views = this.syncViews();

    for (let i = 0; i < active.length; i += 1) {
      const { body, trip } = active[i]!;
      const moved = views.outMoved[i] !== 0;
      body.waiting = views.outWaiting[i] !== 0;
      trip.progressSteps = views.outProgressSteps[i]!;

      const stepBase = i * slicesPerTick;
      if (trip.hasReportMap) {
        const total = trip.totalSteps;
        for (let s = 0; s < slicesPerTick; s += 1) {
          trip.motion.push(trip.reportProgress(views.outSliceSteps[stepBase + s]! / total));
        }
      } else {
        const total = trip.totalSteps;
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
