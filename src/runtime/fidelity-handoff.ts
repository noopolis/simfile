import { poseOnCourse, reverseCourse } from "../kernel/course.js";
import type { Simfile } from "../schema/model.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import { overlaps } from "./clearance-geometry.js";
import type { ClearanceWorld } from "./clearance-world.js";
import { materializeCoarseBodies } from "./coarse-bodies.js";
import { setFoot, type FootJourney } from "./foot-journey.js";
import type { FootTraffic } from "./foot-traffic.js";
import type { LinkedGroups, LinkedGroupState } from "./linked-groups.js";
import type { ProfileRestTracker } from "./profile-rest.js";
import type { TransitState } from "./types.js";

export interface HandoffVerification {
  readonly ok: boolean;
  readonly tick: number;
  readonly violations: readonly string[];
  readonly stats: {
    readonly materializedMovers: number;
    readonly materializedBodies: number;
    readonly materializedWaiters: number;
    readonly materializedResting: number;
  };
}

export interface HandoffContext {
  readonly tick: number;
  readonly simfile: Simfile;
  readonly clearance?: ClearanceWorld;
  readonly presence: Readonly<Record<string, string>>;
  readonly transit: Map<string, TransitState>;
  readonly groups?: LinkedGroups;
  readonly restTracker?: ProfileRestTracker;
}

const alignLinkedGroups = (
  groups: LinkedGroups,
  walkByActor: ReadonlyMap<string, FootJourney>,
  transit: ReadonlyMap<string, TransitState>
): void => {
  const seen = new Map<string, LinkedGroupState>();
  for (const actor of walkByActor.keys()) {
    const state = groups.groupOf(actor);
    if (state) seen.set(state.spec.id, state);
  }
  for (const id of [...seen.keys()].sort()) {
    const state = seen.get(id)!;
    const byDest = new Map<string, { actor: string; walk: FootJourney }[]>();
    for (const member of state.spec.members) {
      if (!state.linked.has(member)) continue;
      const walk = walkByActor.get(member);
      const tr = transit.get(member);
      if (!walk || walk.done || !tr) continue;
      const list = byDest.get(tr.to) ?? [];
      list.push({ actor: member, walk });
      byDest.set(tr.to, list);
    }
    for (const party of byDest.values()) {
      if (party.length < 2) continue;
      const anchor = party.find((p) => p.actor === state.spec.leader) ?? party[0]!;
      const anchorFrac = anchor.walk.trip.progressSteps / Math.max(1, anchor.walk.trip.totalSteps);
      const anchorAt = poseOnCourse(anchor.walk.trip.path, anchorFrac);
      // Cohesion holds between every pair, not only each member and the anchor: within 0.4 of cohesion of the
      // anchor, any two members stand within 0.8 of it, so the full step that follows starts inside the bound.
      const limit = state.spec.cohesion * 0.4;
      for (const member of party) {
        if (member === anchor) continue;
        const mFrac = member.walk.trip.progressSteps / Math.max(1, member.walk.trip.totalSteps);
        const mAt = poseOnCourse(member.walk.trip.path, mFrac);
        if (Math.hypot(mAt[0] - anchorAt[0], mAt[2] - anchorAt[2]) <= limit) continue;
        // Align along the shared leg so handoff never triggers a spurious group.split.
        member.walk.trip.progressSteps = Math.min(
          member.walk.trip.totalSteps,
          Math.max(0, Math.round(anchorFrac * member.walk.trip.totalSteps))
        );
      }
    }
  }
};

const placeRestingActor = (feet: FootTraffic, actor: string, baseAt: BodyPose, diameter: number): boolean => {
  if (feet.arrive(actor, baseAt, diameter)) return true;
  for (let ring = 1; ring <= 12; ring += 1) {
    const r = ring * diameter * 0.6;
    for (let k = 0; k < 8; k += 1) {
      const a = (k * Math.PI) / 4;
      if (feet.arrive(actor, [baseAt[0] + Math.cos(a) * r, baseAt[1], baseAt[2] + Math.sin(a) * r, baseAt[3]], diameter)) return true;
    }
  }
  return false;
};

const attachFootMover = (feet: FootTraffic, walk: FootJourney): void => {
  const trip = walk.trip;
  const origSteps = trip.progressSteps;
  let account = feet.join(walk.actorId, walk.isHeld, walk.courseAccessForHandoff(), walk.profile?.yieldPriority);
  if (!account.at && origSteps > 0) {
    const via = trip.navigation?.via;
    const origFrac = origSteps / Math.max(1, trip.totalSteps);
    let linkStartStep = 0;
    if (via && via.length >= 2) {
      let idx = 0;
      while (idx + 1 < via.length - 1 && via[idx + 1]![0] <= origFrac + 1e-9) idx += 1;
      linkStartStep = Math.floor(via[idx]![0] * trip.totalSteps);
    }
    const pace = Math.max(1e-4, trip.navigation?.pace ?? 0.1);
    const diameter = walk.profile?.diameter ?? feet.spacing;
    const halfBodySteps = Math.max(1, Math.ceil((0.5 * diameter) / pace));
    for (let candidate = origSteps - halfBodySteps; candidate >= linkStartStep; candidate -= halfBodySteps) {
      feet.release(account);
      trip.progressSteps = candidate;
      account = feet.join(walk.actorId, walk.isHeld, walk.courseAccessForHandoff(), walk.profile?.yieldPriority);
      if (account.at) break;
    }
    if (!account.at) {
      feet.release(account);
      trip.progressSteps = origSteps;
      account = feet.join(walk.actorId, walk.isHeld, walk.courseAccessForHandoff(), walk.profile?.yieldPriority);
    }
  }
  walk.setHandoffState(account, false);
};

/** Verifies all four handoff invariants before tick `T` steps in `full` fidelity. */
export const verifyHandoffInvariants = (ctx: HandoffContext, stats: HandoffVerification["stats"]): HandoffVerification => {
  const violations: string[] = [];

  // 1. Service passenger capacities and FIFO wait-queue monotonicity.
  const serviceSnap = ctx.clearance?.services?.handoffSnapshot();
  if (serviceSnap) {
    for (const run of serviceSnap.runs.values()) {
      const cap = serviceSnap.lines.get(run.line)?.capacity;
      if (cap !== undefined && run.passengers.size > cap) {
        violations.push(`service body ${run.id} (${run.line}) exceeds capacity: ${run.passengers.size} > ${cap}`);
      }
    }
    for (const [stopKey, queue] of serviceSnap.waitQueues) {
      const seen = new Set<string>();
      for (let i = 0; i < queue.length; i += 1) {
        const entry = queue[i]!;
        if (seen.has(entry.actorId)) violations.push(`duplicate waiting rider ${entry.actorId} at ${stopKey}`);
        seen.add(entry.actorId);
        if (i > 0) {
          const prev = queue[i - 1]!;
          if (entry.enteredTick < prev.enteredTick || (entry.enteredTick === prev.enteredTick && entry.order <= prev.order)) {
            violations.push(`FIFO queue violation at ${stopKey}: ${prev.actorId} before ${entry.actorId}`);
          }
        }
      }
    }
  }

  // 2. Place rest_capacity bounds.
  if (ctx.restTracker) {
    for (const [placeId, place] of Object.entries(ctx.simfile.places)) {
      for (const [profileId, cap] of Object.entries(place.rest_capacity ?? {})) {
        const occ = ctx.restTracker.occupied(placeId, profileId);
        if (occ > cap) violations.push(`place ${placeId} profile ${profileId} exceeds rest_capacity: ${occ} > ${cap}`);
      }
    }
  }

  // 3. Zero overlapping body footprints and zero overlapping materialized foot positions.
  if (ctx.clearance) {
    const bodies = [...ctx.clearance.bodiesForHandoff().bodies.values()];
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        if (overlaps(bodies[i]!.footprint, bodies[j]!.footprint)) {
          violations.push(`overlapping body footprints at handoff: ${bodies[i]!.id} and ${bodies[j]!.id}`);
        }
      }
    }
  }

  const feet = ctx.clearance?.navigation?.feet;
  if (feet) {
    const positions = feet.handoffPositions();
    const seenActors = new Set<string>();
    for (let i = 0; i < positions.length; i += 1) {
      const a = positions[i]!;
      if (seenActors.has(a.actor)) violations.push(`duplicate foot placement for actor ${a.actor}`);
      seenActors.add(a.actor);
      for (let j = i + 1; j < positions.length; j += 1) {
        const b = positions[j]!;
        const minDist = (a.diameter + b.diameter) / 2 - 1e-3;
        const dist = Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]);
        if (dist < minDist) {
          violations.push(`overlapping foot footprints at handoff: ${a.actor} and ${b.actor} (dist=${dist.toFixed(3)} < ${minDist.toFixed(3)})`);
        }
      }
    }
  }

  // 4. Linked group cohesion on shared legs.
  if (ctx.groups && ctx.clearance) {
    const seenGroups = new Set<LinkedGroupState>();
    for (const actor of ctx.clearance.walkByActor.keys()) {
      const g = ctx.groups.groupOf(actor);
      if (g) seenGroups.add(g);
    }
    for (const g of seenGroups) {
      const walking: { id: string; at: BodyPose; to: string }[] = [];
      for (const m of g.spec.members) {
        if (!g.linked.has(m)) continue;
        const w = ctx.clearance.walkByActor.get(m);
        const tr = ctx.transit.get(m);
        if (!w || w.done || !tr || !w.pose.at) continue;
        walking.push({ id: m, at: w.pose.at, to: tr.to });
      }
      for (let i = 0; i < walking.length; i += 1) {
        for (let j = i + 1; j < walking.length; j += 1) {
          if (walking[i]!.to !== walking[j]!.to) continue;
          const d = Math.hypot(walking[i]!.at[0] - walking[j]!.at[0], walking[i]!.at[2] - walking[j]!.at[2]);
          if (d > g.spec.cohesion + 1e-3) {
            violations.push(`linked group ${g.spec.id} cohesion exceeded at handoff: ${walking[i]!.id} and ${walking[j]!.id} (dist=${d.toFixed(2)} > ${g.spec.cohesion})`);
          }
        }
      }
    }
  }

  return { ok: violations.length === 0, tick: ctx.tick, violations, stats };
};

/**
 * Deterministic `coarse -> full` handoff at target tick `T`, executed before tick `T` steps.
 * Materializes bodies, resting actors, FIFO stop queues, and active movers, then verifies all invariants.
 */
export const handoffCoarseToFull = (ctx: HandoffContext): HandoffVerification => {
  const { clearance, presence, transit, simfile, groups, tick } = ctx;
  let materializedBodies = 0;
  let materializedResting = 0;
  let materializedWaiters = 0;
  let materializedMovers = 0;

  if (clearance) {
    clearance.syncCoarse(tick, transit);
    clearance.coarseMovement?.clear();
    if (clearance.navigation) clearance.navigation.coarseMode = false;

    for (const walk of clearance.walks.keys()) {
      walk.trip.progressSteps = Math.min(walk.trip.totalSteps, Math.max(0, Math.round(walk.trip.progressSteps)));
    }
    if (groups) alignLinkedGroups(groups, clearance.walkByActor, transit);
    const serviceSnap = clearance.services?.handoffSnapshot();
    const runSince = serviceSnap ? new Map([...serviceSnap.runs].map(([id, run]) => [id, run.since])) : undefined;
    const bodiesMap = clearance.bodiesForHandoff().bodies;
    const outgoingPaths = new Map<string, ClearanceCourse[]>();
    const addOutgoing = (bodyId: string, path: ClearanceCourse) => {
      const list = outgoingPaths.get(bodyId);
      if (list) list.push(path); else outgoingPaths.set(bodyId, [path]);
    };
    if (serviceSnap) {
      for (const run of serviceSnap.runs.values()) if (run.nextPath) addOutgoing(run.id, run.nextPath);
    }
    for (const route of Object.values(simfile.routes ?? {})) {
      for (const binding of Object.values(route.clearance ?? {})) {
        if ("blocked" in binding) continue;
        const body = bodiesMap.get(binding.body);
        if (!body || body.journey || !body.place) continue;
        if (route.from === body.place) addOutgoing(binding.body, binding.path);
        if (route.direction === "bidirectional" && route.to === body.place) addOutgoing(binding.body, binding.reverse_path ?? reverseCourse(binding.path));
      }
    }
    materializedBodies = materializeCoarseBodies(bodiesMap, transit, runSince, outgoingPaths);

    const nav = clearance.navigation;
    const feet = nav?.feet;
    const crowd = nav?.crowdDetail;
    const materializedWaiterSet = new Set<string>();

    if (nav && feet) {
      feet.resetForHandoff();
      for (const actor of [
        ...Object.keys(presence).sort()
      ]) {
        const place = presence[actor]!;
        if (nav.indoors?.(actor)) continue;
        const node = nav.restingNodeOf(actor, place) ?? (place === simfile.presence[actor] ? simfile.navigation?.foot_starts?.[actor] : undefined) ?? simfile.places[place]?.at;
        if (node !== undefined && nav.nodes[node] && placeRestingActor(feet, actor, nav.nodes[node]!, feet.nodeSize(node))) materializedResting += 1;
      }

      if (crowd) {
        crowd.updateTick(presence, transit, (actor) => feet.poseOf(actor), (id) => clearance.bodyPose(id));
      }

      // Waiting riders at stops in strict FIFO queue order.
      if (serviceSnap) {
        for (const [, queue] of serviceSnap.waitQueues) {
          for (const entry of queue) {
            const booking = serviceSnap.bookings.get(entry.actorId);
            const tr = transit.get(entry.actorId);
            if (!booking?.walk || !tr) continue;
            const walk = booking.walk;
            const diam = walk.profile?.diameter ?? feet.spacing;
            const endAt = poseOnCourse(walk.trip.path, 1);
            const observed = !crowd || crowd.isObservedPoint(entry.actorId, endAt);
            if (observed) {
              const held = feet.holdStationary(entry.actorId, walk.trip.path, diam);
              walk.setHandoffState(undefined, held);
              if (held) materializedWaiters += 1;
            } else {
              walk.setHandoffState(undefined, false);
            }
            delete tr.corridor;
            setFoot(tr, walk.pose);
            materializedWaiterSet.add(entry.actorId);
          }
        }
      }

      // Active in-transit foot/profile movers in deterministic actorId order.
      const activeWalks: FootJourney[] = [...clearance.walks.keys()];
      if (serviceSnap) {
        for (const [actorId, booking] of serviceSnap.bookings) {
          if (booking.walk && !booking.walk.done && !materializedWaiterSet.has(actorId)) activeWalks.push(booking.walk);
        }
      }
      const { bodies, exiting } = clearance.bodiesForHandoff();
      for (const body of bodies.values()) if (body.journey?.foot) activeWalks.push(...body.journey.foot.activeLegs());
      for (const trip of exiting) if (trip.foot) activeWalks.push(...trip.foot.activeLegs());

      activeWalks.sort((a, b) => (a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0));
      for (const walk of activeWalks) {
        const footScale = !walk.profile?.diameter || walk.profile.diameter <= feet.spacing * 2.5;
        const frac = walk.trip.progressSteps / Math.max(1, walk.trip.totalSteps);
        const at = poseOnCourse(walk.trip.path, frac);
        const observed = !crowd || crowd.isObservedPoint(walk.actorId, at);
        if (footScale && observed) {
          attachFootMover(feet, walk);
          materializedMovers += 1;
        } else {
          walk.setHandoffState(undefined, false);
        }
        const tr = transit.get(walk.actorId);
        if (tr) {
          delete tr.corridor;
          setFoot(tr, walk.pose);
        }
      }
    } else {
      for (const tr of transit.values()) delete tr.corridor;
    }
  }

  const verification = verifyHandoffInvariants(ctx, { materializedMovers, materializedBodies, materializedWaiters, materializedResting });
  if (!verification.ok) throw new Error(`coarse-to-full handoff invariant failure at tick ${tick}: ${verification.violations.join("; ")}`);
  return verification;
};
