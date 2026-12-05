import React from "react";

import type { CauseLink } from "./activityModel.js";

export interface CauseCardEvent {
  readonly actor?: string;
  readonly text?: string;
  readonly tickLabel: string;
  readonly type: string;
}

const describe = (link: { actor?: string; type: string }): string =>
  link.actor && !link.actor.startsWith("@") ? `${link.type} (${link.actor})` : link.type;

/** The event at the cursor and the recorded chain of causes behind it. */
export function CauseCard({ chain, event }: { chain: readonly CauseLink[]; event: CauseCardEvent }) {
  return (
    <section aria-label="Event at the cursor" className="cause-card">
      <header className="cause-card-head">
        <span className="cause-tag">Event</span>
        <span className="cause-time">{event.tickLabel}</span>
      </header>
      <p className="cause-title">
        {event.actor && !event.actor.startsWith("@") ? <b>{event.actor} </b> : null}
        {event.type}
        {event.text && event.text !== event.type ? <span className="cause-text"> · {event.text}</span> : null}
      </p>
      <p className="cause-chain">
        <span className="cause-label">Cause:</span>{" "}
        {chain.length > 0 ? chain.map((link, index) => (
          <span key={link.id}>
            {index > 0 ? <span aria-hidden="true"> ← </span> : null}
            <span title={link.id}>{describe(link)}</span>
          </span>
        )) : <span className="cause-none">none recorded</span>}
      </p>
    </section>
  );
}
