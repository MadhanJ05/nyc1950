/**
 * Shared constants of the Home_Print (Req 32): the crop of the Fixture_Page_Image that Home shows as one real piece of the
 * 1950 census, and the aspect ratio that reserves its box.
 *
 * The fixture image is 2400 x 2869. Measured on it (the numbers the Print_Builder test re-derives): the numbered
 * column-index row ends at about y = 766, a printed rule runs at y = 773 to 780, and the first population line, found by
 * `computeGeometry`, starts at y = 792.6. The box ends at y = 770: below the last numeral, above the rule and above every
 * stroke of every population line, so no name, age, occupation or race column is in it.
 */
export const PRINT_FIXTURE_FILE = "43290879-New_York-009353-0008.jpg";

export const PRINT_CROP_BOX = { left: 0, top: 0, width: 2400, height: 770 } as const;

/** Width / height of the crop box. */
export const PRINT_ASPECT = PRINT_CROP_BOX.width / PRINT_CROP_BOX.height;

/** Width in pixels of the encoded files (2x the 632 CSS px the print is shown at, rounded). */
export const PRINT_OUTPUT_WIDTH = 1264;

/** The rendered size in CSS pixels: `<img width height>` reserve this box. */
export const PRINT_CSS_WIDTH = 632;
export const PRINT_CSS_HEIGHT = Math.round(PRINT_CSS_WIDTH / PRINT_ASPECT);

export const PRINT_MAX_BYTES = 40 * 1024;
