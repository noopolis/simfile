import React, { type ReactNode } from "react";

import { Icon } from "./icons.js";

export interface TransportProps {
  readonly atEnd?: boolean;
  readonly atStart?: boolean;
  readonly onJumpEnd: () => void;
  readonly onJumpStart: () => void;
  readonly onStepBack: () => void;
  readonly onStepForward: () => void;
  readonly onTogglePlay: () => void;
  readonly playDisabled?: boolean;
  readonly playTitle?: string;
  readonly playing: boolean;
}

/** The one playback footer: icon transport, a labelled scrubber and the speed control. */
export function ReplayBar({
  activity,
  current,
  end,
  label = "Replay controls",
  scrubber,
  speed,
  status,
  transport,
}: {
  /** An optional strip above the controls, such as the activity bars. */
  activity?: ReactNode;
  current: ReactNode;
  end: ReactNode;
  label?: string;
  scrubber: ReactNode;
  speed?: ReactNode;
  status?: ReactNode;
  transport: TransportProps;
}) {
  return (
    <footer aria-label={label} className={activity ? "replay-bar has-activity" : "replay-bar"}>
      {activity ? <div className="replay-activity">{activity}</div> : null}
      <div className="transport-controls">
        <button aria-label="Jump to start" className="icon-button" disabled={transport.atStart} onClick={transport.onJumpStart} title="Jump to start" type="button">
          <Icon name="jumpStart" />
        </button>
        <button aria-label="Previous frame" className="icon-button" disabled={transport.atStart} onClick={transport.onStepBack} title="Previous frame" type="button">
          <Icon name="stepBack" />
        </button>
        <button
          aria-label={transport.playing ? "Pause" : "Play"}
          aria-pressed={transport.playing}
          className="play-button"
          disabled={transport.playDisabled}
          onClick={transport.onTogglePlay}
          title={transport.playTitle ?? "Play or pause"}
          type="button"
        >
          <Icon name={transport.playing ? "pause" : "play"} />
        </button>
        <button aria-label="Next frame" className="icon-button" disabled={transport.atEnd} onClick={transport.onStepForward} title="Next frame" type="button">
          <Icon name="stepForward" />
        </button>
        <button aria-label="Jump to end" className="icon-button" disabled={transport.atEnd} onClick={transport.onJumpEnd} title="Jump to end" type="button">
          <Icon name="jumpEnd" />
        </button>
      </div>
      <div className="scrubber-wrap">
        <span className="time-label">{current}</span>
        <div className="scrubber-track">{scrubber}</div>
        <span className="time-label time-end">{end}</span>
      </div>
      <div className="replay-trailing">
        {status ? <span className="replay-status-text">{status}</span> : null}
        {speed}
      </div>
    </footer>
  );
}
