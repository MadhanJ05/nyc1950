// Client_Key: an HMAC of the caller's address, used only as a rate-limit counter key (experience Req 21.5, 21.6, 29).
// The raw address is never stored, logged or returned: it exists only as the argument of `clientKey`.
import { createHmac } from "node:crypto";

const MAX_IP_LENGTH = 100;

/** `x-real-ip`, else the first `x-forwarded-for` entry, else "unknown". Trimmed; an empty or over-long value is "unknown". */
export function clientIp(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real !== undefined && real !== "" && real.length <= MAX_IP_LENGTH) return real;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded !== undefined && forwarded !== "" && forwarded.length <= MAX_IP_LENGTH) return forwarded;
  return "unknown";
}

/** HMAC-SHA-256 of `ip` under `secret`, as lowercase hex (64 characters). */
export function clientKey(ip: string, secret: string): string {
  return createHmac("sha256", secret).update(ip, "utf8").digest("hex");
}
