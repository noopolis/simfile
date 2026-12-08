import { z } from "zod";

/** Release capabilities a Moltnet identity may declare: Spawnfile 0.1.55 adds daimon-bridge beside pi-bridge. */
export const moltnetCapabilities = z.array(z.enum(["daimon-bridge", "pi-bridge"]))
  .refine((items) => items.includes("pi-bridge"), "invalid moltnet capabilities: pi-bridge is required");
