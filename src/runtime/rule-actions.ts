import { transitFootFields } from "./foot-journey.js";
import { createCanonicalEventEnvelope, DEFAULT_EMITTER_STREAM_ID, DEFAULT_PRINCIPAL_ID } from "../ledger/stable.js";
import type { SimfileRuleAction } from "../schema/model.js";
import { clampAndRound, type RangeSpec } from "./numeric.js";
import { routeKey, type TravelRoute } from "./trace-compile.js";
import type { RuntimeTraceEvent, TransitState } from "./types.js";
import type { ClearanceWorld } from "./clearance-world.js";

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
  causeEventIds: readonly string[]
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
  streamId: DEFAULT_EMITTER_STREAM_ID,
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
  travelRoutes: ReadonlyMap<string, TravelRoute>;
}

const transitingAgentTarget = (target: string, transit: ReadonlyMap<string, TransitState>): boolean =>
  transit.has(target) || (target.startsWith("agent:") && transit.has(target.slice("agent:".length)));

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
    const riders = [action.agent, ...(action.with ?? [])];
    if (from === undefined || riders.some(id => spatial.transit.has(id) || spatial.presence[id] !== from)) {
      return seq;
    }
    const travel = spatial.travelRoutes.get(routeKey(from, action.to, action.route));
    if (!travel || (travel.ride && ("blocked" in travel.ride || !spatial.clearance?.services))) {
      return seq;
    }
    if (travel.walk && ("blocked" in travel.walk || !spatial.clearance?.navigation)) return seq;
    const walk = travel.walk && !("blocked" in travel.walk)
      ? spatial.clearance!.startWalk(travel.walk, !!travel.reverse, travel.ticks, riders) : undefined;
    const binding = travel.clearance?.[action.agent];
    if (binding && !spatial.clearance?.depart(binding, !!travel.reverse, from, action.to, tick, travel.ticks, riders)) return seq;
    const body = binding && "body" in binding ? { body: binding.body, driver: action.agent } : undefined;
    const ride = travel.ride && "line" in travel.ride ? travel.ride : undefined;
    const chosen = {
      ...(action.route || travel.mode ? { route: travel.id } : {}),
      ...(travel.mode ? { mode: travel.mode } : {}), ...body,
      ...(ride && { service: ride.line, board: travel.reverse ? ride.alight : ride.board, alight: travel.reverse ? ride.board : ride.alight })
    };
    for (const agent of riders) {
      spatial.clearance?.navigation?.feet?.vacate(agent);
      delete spatial.presence[agent];
      spatial.transit.set(agent, { agent, from, to: action.to, ...chosen, arrivalTick: tick + travel.ticks,
        ...((body || walk) && { departedAt: tick, progress: 0 }), ...(walk && walk.get(agent)!.pose) });
      if (body) spatial.clearance!.privateDeparture(body.body, spatial.transit.get(agent)!, tick);
    }
    if (ride) spatial.clearance!.services!.register(ride, !!travel.reverse, riders, tick, spatial.transit, causeEventIds);
    for (const agent of riders) {
      emit(createActionEvent(runId, seq++, "presence.left", simTime, agent, from, from, {
        agent, place: from, tick, ...chosen, ...transitFootFields(spatial.transit.get(agent)!)
      }, causeEventIds));
    }
    return seq;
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
  emit: (event: RuntimeTraceEvent) => void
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

    nextSeq = emitRuleActionEvents(
      runId,
      nextSeq,
      ruleId,
      tick,
      simTime,
      phase,
      action,
      templateVariables,
      precision,
      causeEventIds,
      variableIds,
      spatial,
      emit
    );
  }
  return nextSeq;
};
