import React from "react";

import { SeedMark } from "./SeedMark.js";

// The family wordmark, `[ simfile ]`, shared with simfile.org, spawnfile.com and moltnet.dev,
// with the seed mark ahead of it. `running` animates the mark as a simulation ticking.
export function Wordmark({ running = false }: { readonly running?: boolean }) {
  return (
    <span className="brand" aria-label="Simfile">
      <SeedMark running={running} />
      <span aria-hidden="true">[ <b>simfile</b> ]</span>
    </span>
  );
}
