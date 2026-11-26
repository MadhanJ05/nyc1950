// Design_Token values for the Map_Engine style (nyc-map Req 12.8; design sections 1 and 5).
//
// MapLibre paint properties take colour strings, not CSS variables, so the style needs the token values themselves.
// They mirror app/src/app/styles/tokens.css exactly, and tests/map/style.test.ts fails when the two differ (the same
// guard TONE uses in lib/tiles/tone.ts). Pure: no I/O, no DOM.

export const MAP_TOKENS = Object.freeze({
  ink: "#0E0D0B",
  paper: "#F3EDE1",
  sepia: "#2E241B",
  lamp: "#E8B45A",
  lampSoft: "rgba(232,180,90,.14)",
  oxblood: "#7A2E2A",
});

/** The CSS custom property each MAP_TOKENS entry mirrors. */
export const MAP_TOKEN_VARS: Readonly<Record<keyof typeof MAP_TOKENS, string>> = Object.freeze({
  ink: "--ink",
  paper: "--paper",
  sepia: "--sepia",
  lamp: "--lamp",
  lampSoft: "--lamp-soft",
  oxblood: "--oxblood",
});

/**
 * The Drawn_Map palette (nyc-map Req 58.3): `.kiro/steering/design-system.md` "Map view (light paper)", the only colours
 * of the drawn map besides the Design_Tokens (labels `--sepia` on `--paper`, District_Layer `--lamp`, Vanished_Streets
 * `--oxblood`). tests/map/drawnMap.test.ts compares it with the steering table.
 */
export const MAP_VIEW_PALETTE = Object.freeze({
  manhattanLand: "#EFE9DF",
  otherLand: "#E6E0D5",
  water: "#AFC6CC",
  park: "#C9D4B4",
  parkEdge: "#B4C29C",
  street: "#FFFDF8",
  streetCasing: "#DCD3C4",
  avenue: "#FFFFFF",
  avenueCasing: "#CFC4B2",
  rail: "#A99F92",
  el: "#3A332C",
});
