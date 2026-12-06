import React, { useMemo } from "react";

import { ActivityStrip } from "../shell/index.js";
import { setCursor, type TimelineEvent } from "../store/timeline.js";
import {
  activityBuckets,
  bucketIndexAt,
  causeBranches,
  latestActivityIndex,
  timelineActivity,
  timelineEventTicks,
} from "./activityModel.js";
import { CauseCard } from "./CauseCard.js";

/** Who an event is about: its actor, else the first agent it names. */
const subjectName = (event: TimelineEvent): string | undefined =>
  event.actor && !event.actor.startsWith("@")
    ? event.actor
    : event.subjects.find((subject) => subject.startsWith("agent:"))?.slice("agent:".length);

/**
 * The run console's activity strip and cause card, both read from the one
 * timeline cursor. Seeking from a bar moves that same cursor.
 */
export const useRunActivity = (
  events: readonly TimelineEvent[] | undefined,
  cursor: number,
  tick: number | undefined,
): { card: React.ReactNode; strip: React.ReactNode } => {
  const model = useMemo(() => {
    if (!events || events.length === 0) return undefined;
    const ticks = timelineEventTicks(events);
    const first = Math.min(...ticks);
    const last = Math.max(...ticks);
    return {
      buckets: activityBuckets(timelineActivity(events), first, last),
      byId: new Map(events.map((event) => [event.eventId, event] as const)),
      ticks,
      types: events.map((event) => event.type),
    };
  }, [events]);

  return useMemo(() => {
    if (!model || !events) return { card: null, strip: null };
    const cursorTick = tick ?? model.ticks[cursor];
    const strip = (
      <ActivityStrip
        buckets={model.buckets}
        cursorIndex={bucketIndexAt(model.buckets, cursorTick)}
        onSeek={(bucket) => {
          let target = 0;
          for (let index = 0; index < model.ticks.length; index += 1) {
            if (model.ticks[index]! <= bucket.toTick) target = index;
          }
          setCursor(target);
        }}
      />
    );
    const index = latestActivityIndex(model.types, cursor);
    const event = index >= 0 ? events[index]! : undefined;
    const card = event ? (
      <CauseCard
        causes={causeBranches(event.eventId, model.byId, (cause, id) => ({
          id,
          type: cause.type,
          ...(cause.actor ? { actor: cause.actor } : {}),
        }))}
        event={{
          ...(subjectName(event) ? { actor: subjectName(event)! } : {}),
          tickLabel: `tick ${model.ticks[index]}`,
          ...(event.text ? { text: event.text } : {}),
          type: event.type,
        }}
      />
    ) : null;
    return { card, strip };
  }, [cursor, events, model, tick]);
};
