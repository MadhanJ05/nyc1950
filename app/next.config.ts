import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Ship the resolver data (copied into app/data/ by scripts/copy-data.mjs)
  // with the one route handler that reads it.
  outputFileTracingIncludes: {
    "/api/resolve": ["./data/**"],
  },
};

export default nextConfig;
