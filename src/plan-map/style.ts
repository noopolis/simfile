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
  readonly halo: string;
  readonly land: string;
  readonly line: string;
  readonly lineHi: string;
  readonly path: string;
  readonly place: string;
  readonly placeEdge: string;
  readonly placeText: string;
  readonly platform: string;
  readonly plaza: string;
  readonly plazaEdge: string;
  readonly road: string;
  readonly sidewalk: string;
  readonly sleeper: string;
  readonly streetText: string;
  readonly trackBed: string;
  readonly walker: { readonly home: string; readonly moving: string; readonly waiting: string };
}

export const planMapStyle: PlanMapStyle = {
  block: "#14171c",
  building: "#1d2027",
  buildingEdge: "#252930",
  casing: "#0a0b0e",
  halo: "#101217",
  land: "#111318",
  line: "#7c5cff",
  lineHi: "#a891ff",
  path: "#5b6270",
  place: "#323845",
  placeEdge: "#525a6b",
  placeText: "#dde2ea",
  platform: "#3d3375",
  plaza: "#1c2028",
  plazaEdge: "#2f3540",
  road: "#383d48",
  sidewalk: "#1a1d23",
  sleeper: "rgba(124, 92, 255, 0.42)",
  streetText: "#9ba3b0",
  trackBed: "#17151f",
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
