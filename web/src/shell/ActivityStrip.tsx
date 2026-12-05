import React from "react";

export interface ActivityStripBucket {
  readonly agentic: number;
  readonly fromTick: number;
  readonly toTick: number;
  readonly total: number;
}

/**
 * One bar per tick (or run of ticks): height is how many recorded events
 * happened then, the accent part how many of them an agent decided. Bars up
 * to the cursor are lit; clicking a bar seeks to it.
 */
export function ActivityStrip({
  buckets,
  cursorIndex,
  onSeek,
}: {
  buckets: readonly ActivityStripBucket[];
  cursorIndex: number;
  onSeek: (bucket: ActivityStripBucket, index: number) => void;
}) {
  if (buckets.length === 0) return null;
  const max = Math.max(1, ...buckets.map((bucket) => bucket.total));
  return (
    <div aria-label="Activity per tick" className="activity-strip" role="group">
      {buckets.map((bucket, index) => {
        const label = bucket.fromTick === bucket.toTick ? `tick ${bucket.fromTick}` : `ticks ${bucket.fromTick} to ${bucket.toTick}`;
        const state = index === cursorIndex ? "current" : index < cursorIndex ? "past" : "future";
        return (
          <button
            aria-label={`${label}: ${bucket.total} events, ${bucket.agentic} by agents`}
            className="activity-bar"
            data-state={state}
            key={bucket.fromTick}
            onClick={() => onSeek(bucket, index)}
            title={`${label} · ${bucket.total} events${bucket.agentic ? ` · ${bucket.agentic} by agents` : ""}`}
            type="button"
          >
            <span className="activity-fill" style={{ height: `${bucket.total === 0 ? 0 : 12 + 88 * bucket.total / max}%` }}>
              {bucket.agentic > 0 ? <span className="activity-agentic" style={{ height: `${100 * bucket.agentic / bucket.total}%` }} /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
