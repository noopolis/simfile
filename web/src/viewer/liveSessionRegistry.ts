import type { ViewerLiveSession } from "../../../src/viewer-extension/index.js";

// A page that drives a live browser session registers it here; recorded
// replays never do, so their renderer frames carry no live channel.
let active: ViewerLiveSession | undefined;

export function setActiveViewerLiveSession(session: ViewerLiveSession | undefined): void {
  active = session;
}

export function activeViewerLiveSession(): ViewerLiveSession | undefined {
  return active;
}
