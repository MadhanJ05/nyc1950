// Fixture_Mode switch (experience Req 24.1, 24.2; design section 15).
//
// Pure: takes the environment as an argument and never reads the process environment itself (the route files
// and `serverMode.ts` are the only readers).
//
//   READER_FIXTURES !== "1"                          -> "off"      the real back ends
//   READER_FIXTURES === "1", VERCEL_ENV !== "production" -> "on"       recorded data, no network, no model call
//   READER_FIXTURES === "1", VERCEL_ENV === "production" -> "refused"  every route refuses; nothing is served
//
// The comparison is exact: "true", "01" or " 1" do not turn the mode on.

export type FixtureMode = "off" | "on" | "refused";

/** The three data worlds of Fixture_Mode (design open point 3). */
export type FixtureWorld = "main" | "calibrated" | "withheld";

export type FixtureEnv = Readonly<Record<string, string | undefined>>;

export function fixtureMode(env: FixtureEnv): FixtureMode {
  if (env.READER_FIXTURES !== "1") return "off";
  return env.VERCEL_ENV === "production" ? "refused" : "on";
}

/** `READER_FIXTURE_WORLD`, or `main` for an unset or unknown value. */
export function fixtureWorld(env: FixtureEnv): FixtureWorld {
  const w = env.READER_FIXTURE_WORLD;
  return w === "calibrated" || w === "withheld" ? w : "main";
}
