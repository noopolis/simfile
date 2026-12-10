import { stableStringify } from "../ledger/stable.js";

export const PROJECT_VIEWER_EXTENSIONS_VERSION =
  "simfile.project-viewer-extensions.v1" as const;

/** The declaration of a project with no viewer extensions, as every run record writes it. Browser-safe. */
export const emptyProjectViewerExtensionsBytes = (): Uint8Array =>
  new TextEncoder().encode(`${stableStringify({
    version: PROJECT_VIEWER_EXTENSIONS_VERSION,
    extensions: [],
  })}\n`);
