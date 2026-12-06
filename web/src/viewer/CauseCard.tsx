import React from "react";

import type { CauseBranch, CauseForest } from "./activityModel.js";

export interface CauseCardEvent {
  readonly actor?: string;
  readonly text?: string;
  readonly tickLabel: string;
  readonly type: string;
}

const describe = (link: { actor?: string; type: string }): string =>
  link.actor && !link.actor.startsWith("@") ? `${link.type} (${link.actor})` : link.type;

function Branches({ branches }: { branches: readonly CauseBranch[] }) {
  return (
    <ul className="cause-tree">
      {branches.map((branch) => (
        <li key={branch.link.id}>
          <span title={branch.link.id}>{describe(branch.link)}</span>
          {branch.note ? <span className="cause-gap"> ({branch.note})</span> : null}
          {branch.children.length > 0 ? <Branches branches={branch.children} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** The event at the cursor and every recorded cause behind it, siblings included. */
export function CauseCard({ causes, event }: { causes: CauseForest; event: CauseCardEvent }) {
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
      <div className="cause-chain">
        <span className="cause-label">{causes.branches.length > 1 ? "Causes:" : "Cause:"}</span>{" "}
        {causes.branches.length > 0 ? <Branches branches={causes.branches} /> : <span className="cause-none">none recorded</span>}
        {causes.note ? <span className="cause-gap"> ({causes.note})</span> : null}
      </div>
    </section>
  );
}
