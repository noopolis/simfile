/**
 * The dark city-plan style, after the night map styles it studies (CARTO
 * Dark Matter, OpenFreeMap dark, Apple and Google night maps): near-black
 * land, blocks a shade lighter, buildings lighter again, grey streets over a
 * darker casing, thin dashed footpaths, and one colour for the transit line.
 * The family accent appears only for the line, its vehicles and selection.
 */
export interface PlanMapStyle {
  readonly block: string;
  readonly building: string;
  readonly buildingEdge: string;
  readonly casing: string;
  /** Inside a building: floors, walls, furniture and room names. */
  readonly floor: string;
  readonly furniture: string;
  readonly halo: string;
  readonly land: string;
  readonly lawn: string;
  readonly line: string;
  readonly lineHi: string;
  readonly park: string;
  readonly path: string;
  readonly place: string;
  readonly placeEdge: string;
  readonly placeText: string;
  readonly platform: string;
  readonly plaza: string;
  readonly plazaEdge: string;
  readonly road: string;
  readonly roomText: string;
  readonly sidewalk: string;
  readonly sleeper: string;
  readonly softFurniture: string;
  readonly stall: string;
  readonly streetText: string;
  readonly trackBed: string;
  readonly tree: string;
  readonly treeEdge: string;
  readonly wall: string;
  readonly walker: { readonly home: string; readonly moving: string; readonly waiting: string };
}

export const planMapStyle: PlanMapStyle = {
  block: "#171a20",
  building: "#1d2027",
  buildingEdge: "#252930",
  casing: "#0a0b0e",
  floor: "#272b34",
  furniture: "#3b414d",
  halo: "#101217",
  land: "#121419",
  lawn: "#18231c",
  line: "#7c5cff",
  lineHi: "#a891ff",
  park: "#141b16",
  path: "#5b6270",
  place: "#323845",
  placeEdge: "#525a6b",
  placeText: "#dde2ea",
  platform: "#3d3375",
  plaza: "#1c2028",
  plazaEdge: "#2f3540",
  road: "#383d48",
  roomText: "#8a92a0",
  sidewalk: "#1a1d23",
  sleeper: "rgba(124, 92, 255, 0.42)",
  softFurniture: "#454c5a",
  stall: "#30353f",
  streetText: "#9ba3b0",
  trackBed: "#17151f",
  tree: "#1f3026",
  treeEdge: "#2b4133",
  wall: "#5a6273",
  walker: { home: "#7f8896", moving: "#f3f5f8", waiting: "#f6c177" },
};

export interface PlanMapFonts {
  readonly mono: string;
  readonly sans: string;
}

export const defaultPlanMapFonts: PlanMapFonts = {
  mono: "\"Geist Mono\", ui-monospace, monospace",
  sans: "Geist, system-ui, sans-serif",
};
