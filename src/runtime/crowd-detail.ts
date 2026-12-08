import { poseOnCourse, upperBound } from "../kernel/course.js";
import { holderGrants, isEngineReference } from "../schema/access.js";
import { MEMBER_EVENT_KINDS, reactiveEventAtoms } from "../schema/event-atoms.js";
import type { Simfile } from "../schema/model.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import { standingNode } from "../schema/walking.js";
import type { CohortMembers } from "./cohort-members.js";
import { conditionVariableIds, type ConditionNode } from "./condition.js";
import { placeSpotNodes } from "./place-spots.js";
import type { TransitState } from "./types.js";

/** Default radius around in-world observers, in multiples of `foot_spacing` (~19.5 m at 0.65 m). */
export const DEFAULT_DETAIL_RADIUS_MULTIPLIER = 30;
/** Minimum physical contact radius around an observer point so nearby bodies never clip into it. */
const MIN_CONTACT_MULTIPLIER = 3;
/** Vertical tolerance around observer poses, matching `foot-interest.ts`. */
const HEIGHT_MARGIN = 1.2;
const ROOM_SCOPE = /^room:[^:]+:([^:]+)$/u;

const roomPlace = (scope: string | undefined, places: Readonly<Record<string, unknown>>): string | undefined => {
  if (!scope) return undefined;
  const match = ROOM_SCOPE.exec(scope);
  return match && Object.hasOwn(places, match[1]!) ? match[1]! : undefined;
};

const dedupPoses = (poses: readonly BodyPose[]): BodyPose[] => {
  const seen = new Set<string>();
  const out: BodyPose[] = [];
  for (const pose of poses) {
    const key = `${pose[0]},${pose[1]},${pose[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pose);
  }
  return out;
};

/**
 * Observer-driven crowd detail for worlds with cohorts and `foot_spacing`.
 *
 * Derived solely from the world file and current run state (never from a viewer camera):
 * - In-world observer actors: every non-cohort actor with a physical presence or transit.
 * - Watched places, stops and bodies: anything measured by a rule, generator, probe, marker
 *   or granted sense (`sense:<place>` on a declared actor).
 *
 * Cohort members inside `detail_radius` of any active observer run at full physical detail;
 * elsewhere they run coarse and skip spacing work.
 */
export class CrowdDetail {
  readonly radius: number;
  readonly watchedPlaces: ReadonlySet<string>;
  readonly watchedMembers: ReadonlySet<string>;
  readonly observeAll: boolean;

  private readonly nodes: readonly BodyPose[];
  private readonly placePoses = new Map<string, BodyPose[]>();
  private readonly stopPoses = new Map<string, BodyPose>();
  private readonly staticPoses: BodyPose[];
  private readonly watchedBodies = new Set<string>();
  private readonly observerActors: string[];
  private readonly activePlaces = new Set<string>();
  private boxes = new Float64Array(64 * 6);
  private boxCount = 0;
  private readonly columns = new Map<number, number[]>();
  private readonly columnWidth: number;
  private hasUnindexedBoxes = false;

  constructor(private readonly simfile: Simfile, private readonly members: CohortMembers) {
    const spacing = simfile.navigation?.foot_spacing ?? 0;
    this.radius = Math.max(simfile.navigation?.detail_radius ?? DEFAULT_DETAIL_RADIUS_MULTIPLIER * spacing, MIN_CONTACT_MULTIPLIER * spacing);
    this.columnWidth = Math.max(1, this.radius * 2);
    this.nodes = simfile.navigation?.nodes ?? [];

    const spots = placeSpotNodes(simfile);
    for (const [id, place] of Object.entries(simfile.places)) {
      const nodeIds = new Set<number>(spots.get(id) ?? []);
      if (place.at !== undefined) nodeIds.add(place.at);
      const poses = [...nodeIds].flatMap((node) => this.nodes[node] ? [this.nodes[node]!] : []);
      if (poses.length > 0) this.placePoses.set(id, dedupPoses(poses));
    }

    const stopsById = new Map<string, BodyPose[]>();
    for (const [lineId, service] of Object.entries(simfile.services ?? {})) {
      for (const stop of service.stops) {
        const at = stop.path[0]!.slice(1) as BodyPose;
        this.stopPoses.set(`${lineId}/${stop.id}`, at);
        const list = stopsById.get(stop.id) ?? [];
        list.push(at);
        stopsById.set(stop.id, list);
      }
    }

    const placeStops = new Map<string, BodyPose[]>();
    const linkPlaceStop = (place: string, line: string, stopId: string): void => {
      const at = this.stopPoses.get(`${line}/${stopId}`);
      if (!at) return;
      const list = placeStops.get(place) ?? [];
      list.push(at);
      placeStops.set(place, list);
    };
    for (const route of Object.values(simfile.routes)) {
      if (!route.ride || "blocked" in route.ride) continue;
      linkPlaceStop(route.from, route.ride.line, route.ride.board);
      linkPlaceStop(route.to, route.ride.line, route.ride.alight);
      if (route.direction === "bidirectional") {
        linkPlaceStop(route.to, route.ride.line, route.ride.board);
        linkPlaceStop(route.from, route.ride.line, route.ride.alight);
      }
    }

    const watchedPlaces = new Set<string>();
    const watchedMembers = new Set<string>();
    const extraStatic: BodyPose[] = [];
    let observeAll = false;

    for (const atom of reactiveEventAtoms(simfile)) {
      if (atom.actor !== undefined && members.cohortOf(atom.actor) !== undefined) watchedMembers.add(atom.actor);
      if (atom.target !== undefined) {
        if (Object.hasOwn(simfile.places, atom.target)) watchedPlaces.add(atom.target);
        if (stopsById.has(atom.target)) extraStatic.push(...stopsById.get(atom.target)!);
        if (Object.hasOwn(simfile.bodies ?? {}, atom.target)) this.watchedBodies.add(atom.target);
      }
      const scopedPlace = roomPlace(atom.scope, simfile.places);
      if (scopedPlace) watchedPlaces.add(scopedPlace);
      if (MEMBER_EVENT_KINDS.has(atom.event) && atom.actor === undefined && atom.target === undefined && atom.scope === undefined) {
        observeAll = true;
      }
    }

    const measuredVariables = new Set<string>();
    for (const rule of Object.values(simfile.rules))
      for (const id of conditionVariableIds(rule.when as ConditionNode)) measuredVariables.add(id);
    for (const probe of Object.values(simfile.probes)) {
      for (const id of conditionVariableIds(probe.when as ConditionNode)) measuredVariables.add(id);
      if (probe.after) for (const id of conditionVariableIds(probe.after as ConditionNode)) measuredVariables.add(id);
    }
    for (const [id, variable] of Object.entries(simfile.variables)) {
      if (variable.measure !== undefined) measuredVariables.add(id);
    }
    for (const id of measuredVariables) {
      const variable = simfile.variables[id];
      if (!variable) continue;
      const scopePlace = roomPlace(variable.scope, simfile.places);
      if (scopePlace) watchedPlaces.add(scopePlace);
      const measurePlace = roomPlace(variable.measure?.scope, simfile.places);
      if (measurePlace) watchedPlaces.add(measurePlace);
    }

    for (const marker of Object.values(simfile.markers)) {
      for (const scope of marker.scopes) {
        const place = roomPlace(scope, simfile.places);
        if (place) watchedPlaces.add(place);
      }
    }

    for (const actor of Object.values(simfile.actors ?? {})) {
      for (const sense of holderGrants(simfile, actor).senses) {
        if (isEngineReference(sense) || !sense.startsWith("sense:")) continue;
        const target = sense.slice("sense:".length);
        if (Object.hasOwn(simfile.places, target)) watchedPlaces.add(target);
      }
    }

    this.watchedPlaces = watchedPlaces;
    this.watchedMembers = watchedMembers;
    this.observeAll = observeAll;
    for (const place of watchedPlaces) {
      extraStatic.push(...(this.placePoses.get(place) ?? []), ...(placeStops.get(place) ?? []));
    }
    for (const poses of stopsById.values()) extraStatic.push(...poses);
    this.staticPoses = dedupPoses(extraStatic);
    this.observerActors = Object.keys(simfile.presence).filter((id) => members.cohortOf(id) === undefined).sort();
  }

  /** Whether `actor` belongs to a cohort (only cohort members can run coarse). */
  isMember(actor: string): boolean {
    return this.members.cohortOf(actor) !== undefined;
  }

  /** The cohort id of `actor`, if it is a cohort member. */
  cohortOf(actor: string): string | undefined {
    return this.members.cohortOf(actor);
  }

  private pushBox(at: BodyPose | undefined): void {
    if (!at) return;
    const offset = this.boxCount * 6;
    if (offset + 6 > this.boxes.length) {
      const grown = new Float64Array(this.boxes.length * 2);
      grown.set(this.boxes);
      this.boxes = grown;
    }
    const r = this.radius;
    const h = r + HEIGHT_MARGIN;
    this.boxes[offset] = at[0] - r;
    this.boxes[offset + 1] = at[1] - h;
    this.boxes[offset + 2] = at[2] - r;
    this.boxes[offset + 3] = at[0] + r;
    this.boxes[offset + 4] = at[1] + h;
    this.boxes[offset + 5] = at[2] + r;
    this.boxCount += 1;
    const left = this.column(this.boxes[offset]!), right = this.column(this.boxes[offset + 3]!);
    if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || right - left > 16) {
      this.hasUnindexedBoxes = true;
      return;
    }
    for (let x = left; x <= right; x++) {
      const bucket = this.columns.get(x);
      if (bucket) bucket.push(offset); else this.columns.set(x, [offset]);
    }
  }

  /** Rebuilds the active observer zones for the current tick from run state alone. */
  updateTick(
    presence: Readonly<Record<string, string>>,
    transit: ReadonlyMap<string, TransitState>,
    footPoseOf: (actor: string) => BodyPose | undefined,
    bodyPoseOf: (bodyId: string) => BodyPose | undefined
  ): void {
    this.boxCount = 0;
    this.columns.clear();
    this.hasUnindexedBoxes = false;
    this.activePlaces.clear();
    for (const place of this.watchedPlaces) this.activePlaces.add(place);
    if (this.observeAll) return;

    for (const pose of this.staticPoses) this.pushBox(pose);
    for (const bodyId of this.watchedBodies) this.pushBox(bodyPoseOf(bodyId));

    for (const id of this.observerActors) {
      const travel = transit.get(id);
      if (travel) {
        if (travel.at) this.pushBox(travel.at);
        else if (travel.body) this.pushBox(bodyPoseOf(travel.body));
        else for (const pose of this.placePoses.get(travel.from) ?? []) this.pushBox(pose);
        if (travel.service) {
          if (travel.stage === "access" || travel.stage === "waiting")
            this.pushBox(this.stopPoses.get(`${travel.service}/${travel.board}`));
          if (travel.stage === "riding" || travel.stage === "egress")
            this.pushBox(this.stopPoses.get(`${travel.service}/${travel.alight}`));
        }
        continue;
      }
      const place = presence[id];
      if (place === undefined) continue;
      this.activePlaces.add(place);
      const spot = footPoseOf(id);
      if (spot) {
        this.pushBox(spot);
      } else {
        const node = standingNode(this.simfile, id, place);
        if (node !== undefined) this.pushBox(this.nodes[node]);
        else for (const pose of this.placePoses.get(place) ?? []) this.pushBox(pose);
      }
    }
  }

  private column(x: number): number {
    return Math.floor(x / this.columnWidth);
  }

  private hitsBox(i: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    const boxes = this.boxes;
    return maxX >= boxes[i]! && minX <= boxes[i + 3]! && maxZ >= boxes[i + 2]! && minZ <= boxes[i + 5]! &&
      maxY >= boxes[i + 1]! && minY <= boxes[i + 4]!;
  }

  private overlapsBox(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    const left = this.column(minX), right = this.column(maxX);
    if (!this.hasUnindexedBoxes && Number.isSafeInteger(left) && Number.isSafeInteger(right) && right - left <= 16) {
      for (let x = left; x <= right; x++) {
        const bucket = this.columns.get(x);
        if (!bucket) continue;
        for (const i of bucket) if (this.hitsBox(i, minX, minY, minZ, maxX, maxY, maxZ)) return true;
      }
    } else {
      for (let i = 0; i < this.boxCount * 6; i += 6)
        if (this.hitsBox(i, minX, minY, minZ, maxX, maxY, maxZ)) return true;
    }
    return false;
  }

  /** True when `actor` at `at` needs full physical detail this tick. */
  isObservedPoint(actor: string, at: BodyPose): boolean {
    if (!this.isMember(actor) || this.observeAll || this.watchedMembers.has(actor)) return true;
    if (this.boxCount === 0) return false;
    return this.overlapsBox(at[0], at[1], at[2], at[0], at[1], at[2]);
  }

  /** True when `actor`'s segment along `course` from `from` to `to` meets any observer zone. */
  isObservedCourse(actor: string, course: ClearanceCourse, from: number, to: number, current?: BodyPose): boolean {
    if (!this.isMember(actor) || this.observeAll || this.watchedMembers.has(actor)) return true;
    if (this.boxCount === 0) return false;
    const start = poseOnCourse(course, from);
    const end = poseOnCourse(course, to);
    let minX = Math.min(start[0], end[0]), maxX = Math.max(start[0], end[0]);
    let minY = Math.min(start[1], end[1]), maxY = Math.max(start[1], end[1]);
    let minZ = Math.min(start[2], end[2]), maxZ = Math.max(start[2], end[2]);
    if (current) {
      if (current[0] < minX) minX = current[0];
      if (current[0] > maxX) maxX = current[0];
      if (current[1] < minY) minY = current[1];
      if (current[1] > maxY) maxY = current[1];
      if (current[2] < minZ) minZ = current[2];
      if (current[2] > maxZ) maxZ = current[2];
    }
    for (let i = upperBound(course, from); i < course.length && course[i]![0] < to; i += 1) {
      const row = course[i]!;
      if (row[1] < minX) minX = row[1];
      if (row[1] > maxX) maxX = row[1];
      if (row[2] < minY) minY = row[2];
      if (row[2] > maxY) maxY = row[2];
      if (row[3] < minZ) minZ = row[3];
      if (row[3] > maxZ) maxZ = row[3];
    }
    return this.overlapsBox(minX, minY, minZ, maxX, maxY, maxZ);
  }

  /** True when a place is currently watched or occupied by an observer, or within `radius` of one. */
  isObservedPlace(place: string): boolean {
    if (this.observeAll || this.activePlaces.has(place)) return true;
    const poses = this.placePoses.get(place);
    if (!poses || this.boxCount === 0) return false;
    return poses.some((at) => this.overlapsBox(at[0], at[1], at[2], at[0], at[1], at[2]));
  }

  /** True when a walking crowd trip starts, ends or passes inside an observer zone. */
  isObservedTrip(actor: string, ends: readonly string[], passed: readonly string[] = []): boolean {
    if (this.observeAll || this.watchedMembers.has(actor)) return true;
    return ends.some((place) => this.isObservedPlace(place)) || passed.some((place) => this.isObservedPlace(place));
  }
}
