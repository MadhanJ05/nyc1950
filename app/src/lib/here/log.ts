// Log lines of the Here_Route (nyc-map Req 30.10, design section 16.3 "Logging").
// One line per request, built only from a fixed code, `found` and the elapsed milliseconds. The signature takes no
// string from the request, so no position, BBL, address or client address can reach the log.

export type HereLogCode = "here_ok" | "here_bad_request" | "here_not_found" | "here_error";

export type HereLogLine =
  | { event: "here_ok"; found: boolean; ms: number }
  | { event: "here_bad_request" | "here_not_found" | "here_error" };

/** The JSON log line of a request; `found` and `ms` are written only for `here_ok`. */
export function hereLogLine(code: HereLogCode, found?: boolean, ms?: number): string {
  const line: HereLogLine =
    code === "here_ok" ? { event: code, found: found === true, ms: Math.max(0, Math.round(ms ?? 0)) } : { event: code };
  return JSON.stringify(line);
}

/** Default sink: `here_error` to stderr, every other code to stdout. */
export function defaultHereLog(code: HereLogCode, line: string): void {
  if (code === "here_error") console.error(line);
  else console.info(line);
}
