// Committed constants of the page reader.
// Spec: .kiro/specs/page-reader/design.md sections 7 and 10; requirements 9.8 and 11.6.
//
// This file reads no environment variable. Only the route files do (requirement 12.5).

/**
 * The "report an error / request removal" link returned with every result that holds a
 * Line_Match. Site-relative, so it follows the deployment. The page behind it is not part
 * of this spec: the owner must create it before launch.
 */
export const REPORT_LINK = "/report";

/** Default Lookup_Caps (zero-choice lookup, design 24.1: 200 Pages cover every adjacent ED triple; 250 = 1.25 calls per Page). READER_MAX_PAGES and READER_MAX_CALLS override them (requirement 11.7). */
export const DEFAULT_MAX_PAGES = 200;
export const DEFAULT_MAX_CALLS = 250;
