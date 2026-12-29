import { transitFootFields } from "./foot-journey.js";
import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import type { SimfileRuleAction } from "../schema/model.js";
import { clampAndRound, type RangeSpec } from "./numeric.js";
import type { TravelResolver, TravelRoute } from "./trace-compile.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";
import type { ClearanceWorld } from "./clearance-world.js";
import type { LinkedGroups } from "./linked-groups.js";
import type { ProfileRestTracker } from "./profile-rest.js";
import { ledgerSlot, type TripStreams } from "./trip-streams.js";

const WORLD_ACTOR = "@world";

const replaceTemplateValues = (
  source: string,
  variables: Readonly<Record<string, number>>,
  precision: number
): string => source.replace(
  /\{([a-z][a-z0-9_-]*)\}/giu,
  (match, variableId) => {
    const value = variables[variableId as string];
    return Number.isFinite(value) ? value.toFixed(precision) : match;
  }
);

/** Unique, deterministic identifier for a single world act (rule-emitted action). */
const actId = (runId: string, seq: number): string => `${runId}:act:${seq}`;

const createActionEvent = (
  runId: string,
  seq: number,
  kind: "presence.left" | "world.message" | "world.dm",
  simTime: number,
  actor: string,
  target: string,
  scope: string,
  payload: Record<string, unknown>,
  causeEventIds: readonly string[],
  streamId: string = DEFAULT_EMITTER_STREAM_ID
): RuntimeTraceEvent => createCanonicalEventEnvelope({
  runId,
  seq,
  kind,
  simTime,
  provenance: "mechanical",
  actor,
  target,
  scope,
  payload,
  streamId,
  principalId: DEFAULT_PRINCIPAL_ID,
  causeEventIds
}) as RuntimeTraceEvent;

/**
 * world.act payload minimum: {sim_time, provenance, actor, target, scope,
 * act_id, action, value}. Rule-emitted world events (world.message and world.dm)
 * are simfile's world.act variants, so every one of these
 * carries the minimum keys directly in payload alongside its existing fields.
 */
const worldActPayload = (
  fields: {
    simTime: number;
    actor: string;
    target: string;
    scope: string;
    seq: number;
    runId: string;
    action: string;
    value: unknown;
  },
  extra: Record<string, unknown>
): Record<string, unknown> => ({
  sim_time: fields.simTime,
  provenance: "mechanical",
  actor: fields.actor,
  target: fields.target,
  scope: fields.scope,
  act_id: actId(fields.runId, fields.seq),
  action: fields.action,
  value: fields.value,
  ...extra
});

/** `{ variables: variableIds }` when non-empty, else `{}` — spread into a payload's `extra` so a rule with no variable condition emits byte-identical payloads to before this field existed (never a fabricated empty array). */
const variablesExtra = (variableIds: readonly string[]): { variables?: string[] } =>
  variableIds.length > 0 ? { variables: [...variableIds] } : {};

export interface SpatialActionContext {
  clearance?: ClearanceWorld;
  presence: Record<string, string>;
  transit: Map<string, TransitState>;
  travel: TravelResolver;
  /** The run's crowd streams, when it has cohorts: where each traveller's events go. */
  streams?: TripStreams;
  /** Linked groups coordinator, when the world declares groups or cohort group_size. */
  groups?: LinkedGroups;
  /** Live place resting capacity and active profile switch tracker, when declared. */
  restTracker?: ProfileRestTracker;
}

const transitingAgentTarget = (target: string, transit: ReadonlyMap<string, TransitState>): boolean =>
  transit.has(target) || (target.startsWith("agent:") && transit.has(target.slice("agent:".length)));

export interface PartyDeparture {
  with?: readonly string[];
  /** The leading actor first, then its companions. */
  riders: readonly string[];
  to: string;
  /** Whether the move named its route, which the departure then records. */
  named: boolean;
  travel: TravelRoute | undefined;
  /** Linked group id when departing as a linked party. */
  group?: string;
  /** Extra fields for each `presence.left` payload. */
  extra?: Record<string, unknown>;
  /** A ride with no alight stop yet: the rider stays aboard until it leaves at a stop. */
  openRide?: boolean;
}

/**
 * Sets a party off from the place its leader stands at: the one movement path behind rule
 * moves and `go` acts. Nothing happens, and no event is minted, when any rider is elsewhere
 * or travelling, or the travel cannot start.
 */
export const departParty = (
  runId: string,
  seq: number,
  tick: number,
  simTime: number,
  departure: PartyDeparture,
  causeEventIds: readonly string[],
  spatial: SpatialActionContext,
  emit: (event: RuntimeTraceEvent) => void
): { seq: number; departed: boolean } => {
  const { riders, travel } = departure;
  const agent = riders[0]!, from = spatial.presence[agent];
  const stay = { seq, departed: false };
  if (from === undefined || riders.some(id => spatial.transit.has(id) || spatial.presence[id] !== from)) return stay;
  if (!travel || (travel.ride && ("blocked" in travel.ride || !spatial.clearance?.services))) return stay;
  if (travel.walk && ("blocked" in travel.walk || !spatial.clearance?.navigation)) return stay;
  const walk = travel.walk && !("blocked" in travel.walk)
    ? spatial.clearance!.startWalk(travel.walk, !!travel.reverse, travel.ticks, riders, departure.with) : undefined;
  const binding = travel.clearance?.[agent];
  if (binding && !spatial.clearance?.depart(binding, !!travel.reverse, from, departure.to, tick, travel.ticks, riders)) return stay;
  const body = binding && "body" in binding ? { body: binding.body, driver: agent } : undefined;
  const ride = travel.ride && "line" in travel.ride ? travel.ride : undefined;
  const chosen = {
    ...(departure.named || travel.mode ? { route: travel.id } : {}),
    ...(travel.mode ? { mode: travel.mode } : {}), ...body,
    ...(ride && { service: ride.line, board: travel.reverse ? ride.alight : ride.board, ...(!departure.openRide && { alight: travel.reverse ? ride.board : ride.alight }) })
  };
  const through = travel.through && { through: travel.through.map((mark) => mark.place) };
  const coarse = !!spatial.clearance?.navigation?.coarseMode;
  for (const id of riders) {
    const profileId = spatial.clearance?.hasProfiles ? (travel.profile ?? spatial.clearance.profileOf?.(id)?.id) : undefined;
    spatial.restTracker?.onLeave(id, from, profileId);
    if (!coarse) spatial.clearance?.navigation?.feet?.vacate(id);
    delete spatial.presence[id];
    spatial.transit.set(id, { agent: id, from, to: departure.to, ...chosen,
      ...(profileId !== undefined && { profile: profileId }),
      ...(departure.group !== undefined && { group: departure.group }),
      ...(travel.through && { through: travel.through }), arrivalTick: tick + travel.ticks,
      ...((body || walk) && { departedAt: tick, progress: 0 }), ...(!coarse && walk && walk.get(id)!.pose) });
    if (body) {
      if (coarse) spatial.clearance!.bodiesForHandoff().bodies.get(body.body)?.journey?.foot?.observeCoarse(spatial.transit.get(id)!, tick);
      else spatial.clearance!.privateDeparture(body.body, spatial.transit.get(id)!, tick);
    }
  }
  if (coarse && walk) {
    const seen = new Set<object>();
    for (const [rider, journey] of walk) {
      if (seen.has(journey)) continue;
      seen.add(journey);
      const groupRiders = spatial.clearance!.walks.get(journey) ?? [rider];
      spatial.clearance!.trackCoarseWalk(journey, groupRiders, tick, spatial.transit);
    }
  }
  if (ride) spatial.clearance!.services!.register(ride, !!travel.reverse, [...riders], tick, spatial.transit, causeEventIds, departure.openRide);
  let next = seq;
  for (const id of riders) {
    const slot = ledgerSlot(spatial.streams, id, "presence.left", next);
    emit(createActionEvent(runId, slot.seq, "presence.left", simTime, id, from, from, {
      agent: id, place: from, tick, ...chosen, ...(departure.group !== undefined && { group: departure.group }), ...through, ...departure.extra, ...transitFootFields(spatial.transit.get(id)!)
    }, causeEventIds, slot.stream));
    next = slot.next;
  }
  return { seq: next, departed: true };
};

const emitRuleActionEvents = (
  runId: string,
  seq: number,
  ruleId: string,
  tick: number,
  simTime: number,
  phase: string | undefined,
  action: SimfileRuleAction,
  templateVariables: Readonly<Record<string, number>>,
  precision: number,
  causeEventIds: readonly string[],
  variableIds: readonly string[],
  spatial: SpatialActionContext,
  emit: (event: RuntimeTraceEvent) => void
): number => {
  if (action.action === "variable:set" || action.action === "variable:delta") {
    return seq;
  }

  if (action.action === "move") {
    const from = spatial.presence[action.agent];
    const party = from !== undefined && !action.with && spatial.groups
      ? spatial.groups.departureParty(action.agent, from, (id) => spatial.presence[id], spatial.transit, undefined, tick, causeEventIds)
      : { riders: [action.agent, ...(action.with ?? [])] };
    let travel = from === undefined ? undefined : spatial.travel(party.riders, from, action.to, action.route);
    let riders = party.riders;
    if (travel?.excluded?.length) {
      if (party.groupId && spatial.groups) {
        spatial.groups.splitMembers(party.groupId, travel.excluded, "no_route", tick, from!, causeEventIds);
        const dropped = new Set(travel.excluded);
        riders = riders.filter((id) => !dropped.has(id));
      } else travel = undefined;
    }
    return departParty(runId, seq, tick, simTime, { riders, to: action.to, named: action.route !== undefined, travel, ...(party.groupId && { group: party.groupId }) }, causeEventIds, spatial, emit).seq;
  }

  // Frozen-in-transit agents cannot receive agent-targeted effects. The
  // ignored action emits no event, making the deterministic no-op observable.
  if (action.action === "moltnet:dm" && transitingAgentTarget(action.to, spatial.transit)) {
    return seq;
  }

  if (action.action === "moltnet:message") {
    const content = replaceTemplateValues(action.content, templateVariables, precision);
    emit(createActionEvent(runId, seq, "world.message", simTime, WORLD_ACTOR, action.to, action.to, worldActPayload(
      { simTime, actor: WORLD_ACTOR, target: action.to, scope: action.to, seq, runId, action: action.action, value: content },
      { rule: ruleId, content, tick, phase, ...variablesExtra(variableIds) }
    ), causeEventIds));
    return seq + 1;
  }

  if (action.action === "moltnet:dm") {
    const content = replaceTemplateValues(action.content, templateVariables, precision);
    emit(createActionEvent(runId, seq, "world.dm", simTime, WORLD_ACTOR, action.to, action.to, worldActPayload(
      { simTime, actor: WORLD_ACTOR, target: action.to, scope: action.to, seq, runId, action: action.action, value: content },
      { rule: ruleId, content, tick, phase, ...variablesExtra(variableIds) }
    ), causeEventIds));
    return seq + 1;
  }

  return seq;
};

export const runRuleActions = (
  runId: string,
  seq: number,
  ruleId: string,
  tick: number,
  simTime: number,
  phase: string | undefined,
  actions: readonly SimfileRuleAction[],
  templateVariables: Readonly<Record<string, number>>,
  precision: number,
  ranges: Map<string, RangeSpec>,
  nextVariables: Record<string, number>,
  causeEventIds: readonly string[],
  variableIds: readonly string[],
  spatial: SpatialActionContext,
  emit: (event: RuntimeTraceEvent) => void,
  speech?: ((seq: number) => number)[]
): number => {
  let nextSeq = seq;
  for (const action of actions) {
    if (action.action === "variable:set") {
      const range = ranges.get(action.variable);
      if (!range) {
        throw new Error(`action variable:set references unknown variable ${action.variable}`);
      }
      nextVariables[action.variable] = clampAndRound(action.value, range, precision);
      continue;
    }

    if (action.action === "variable:delta") {
      const range = ranges.get(action.variable);
      if (!range) {
        throw new Error(`action variable:delta references unknown variable ${action.variable}`);
      }
      nextVariables[action.variable] = clampAndRound((nextVariables[action.variable] ?? 0) + action.value, range, precision);
      continue;
    }

    const apply = (sequence: number) => emitRuleActionEvents(
      runId, sequence, ruleId, tick, simTime, phase, action, templateVariables, precision,
      causeEventIds, variableIds, spatial, emit
    );
    if (speech && (action.action === "moltnet:message" || action.action === "moltnet:dm")) speech.push(apply);
    else nextSeq = apply(nextSeq);
  }
  return nextSeq;
};
