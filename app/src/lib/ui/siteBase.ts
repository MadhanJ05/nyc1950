/**
 * The base of every relative Open Graph and Twitter image URL (the Share_Card): `NEXT_PUBLIC_SITE_URL` when set, else
 * the production domain the host provides in `VERCEL_PROJECT_PRODUCTION_URL`, else the local dev server.
 */
export function siteBase(env: Record<string, string | undefined>): URL {
  const set = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (set) return new URL(set);
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (host) return new URL(`https://${host}`);
  return new URL("http://localhost:3000");
}
