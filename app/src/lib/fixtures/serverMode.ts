// The one place outside the route files that reads the process environment: what the server sees at request time.
// `Shell` calls it to decide whether to show the FixtureBadge (Req 24.7). `connection()` opts the page into
// request-time rendering, so the answer comes from the environment of the running server, not from the build:
// the E2E_Suite starts `next start` once per world from one build.
import { connection } from "next/server";
import { fixtureMode, type FixtureMode } from "./mode";

export async function serverFixtureMode(): Promise<FixtureMode> {
  await connection();
  return fixtureMode(process.env);
}

/**
 * What the environment says while a page is prerendered, with no `connection()`: the page stays static. Used by the
 * pages that must remain `○` in the `next build` route table (Home, How it works). A server that runs in Fixture_Mode
 * must have been built in Fixture_Mode for these pages to show the badge.
 */
export function buildTimeFixtureMode(): FixtureMode {
  return fixtureMode(process.env);
}
