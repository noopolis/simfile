// Turns recorded events into plain lines and follows their `cause_event_ids`.
// Only recorded links are followed; nothing here infers a cause.
import type { RuntimeTraceEvent } from 'simfile/browser';
import { causeTree, flattenCauseTree, type CauseNode } from '../../../../../src/cause-tree/causeTree.ts';

export interface Names {
  places: Record<string, { label: string }>;
  rules: Record<string, string>;
}

const payload = (event: RuntimeTraceEvent): Record<string, unknown> =>
  event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};

export const clockText = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** One plain sentence for an event. */
export const describeEvent = (event: RuntimeTraceEvent, names: Names): string => {
  const p = payload(event);
  const place = (id: unknown) => names.places[String(id)]?.label ?? String(id);
  switch (event.kind) {
    case 'clock.sync':
      return `tick ${p.tick} began at ${clockText(Number(p.sim_time ?? event.sim_time ?? 0))}`;
    case 'rule.fired':
      return `rule ${p.rule} fired: ${names.rules[String(p.rule)] ?? 'its condition held'}`;
    case 'presence.left':
      return p.service
        ? `${event.actor} left ${place(p.place)} for the ${p.mode ?? 'service'} at ${p.board}`
        : `${event.actor} left ${place(p.place)} on foot${p.route ? ` by ${p.route}` : ''}`;
    case 'presence.rerouted':
      return `${event.actor} turned toward ${place(p.to)} on foot`;
    case 'presence.arrived':
      return `${event.actor} arrived at ${place(p.place)}`;
    case 'goal.met':
      return `${event.actor} reached ${place(p.place)} in time for its goal`;
    case 'goal.late':
      return `${event.actor} reached ${place(p.place)} ${p.minutes_late} minutes late`;
    case 'goal.missed':
      return `${event.actor} missed its goal at ${place(p.place)}`;
    case 'instrument.published':
      return `${p.instrument} published what it knew at tick ${p.sampled_tick}`;
    case 'instrument.answered':
      return `${event.actor} followed ${p.instrument}'s answer`;
    case 'service.boarded':
      return `${event.actor} boarded ${p.body} at ${p.stop}`;
    case 'service.alighted':
      return `${event.actor} got off ${p.body} at ${p.stop}`;
    default:
      return `${event.kind}${event.actor ? ` by ${event.actor}` : ''}`;
  }
};

export interface CauseStep {
  event: RuntimeTraceEvent;
  depth: number;
}

/** The event and every cause its recorded ids lead to, siblings included: the one traversal the console uses too. */
export const causeTreeOf = (event: RuntimeTraceEvent, byId: ReadonlyMap<string, RuntimeTraceEvent>, maxDepth = 6): CauseNode<RuntimeTraceEvent> =>
  causeTree(event, event.event_id, byId, (e) => e.cause_event_ids, { maxDepth });

/** The tree depth first, each event once. */
export const causeChain = (event: RuntimeTraceEvent, byId: ReadonlyMap<string, RuntimeTraceEvent>, maxDepth = 6): CauseStep[] =>
  flattenCauseTree(causeTreeOf(event, byId, maxDepth)).map(({ depth, node }) => ({ event: node.event, depth }));

/** The variables a fired rule read, with their values on that tick. */
export const ruleInputs = (event: RuntimeTraceEvent, variables: Record<string, number>): string[] => {
  const read = payload(event).variables;
  return Array.isArray(read) ? read.map((name) => `${name} = ${variables[String(name)]}`) : [];
};
