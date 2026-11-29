"use client";

import dynamic from "next/dynamic";

/**
 * The Place_Facts (nyc-map Req 61.6) as their own chunk, declared once for every caller (MapSearch and SearchApp), so
 * Map_Home's first-load JS does not grow and the build emits one lazy entry for them.
 */
export const LazyPlaceFacts = dynamic(() => import("./PlaceFacts").then((m) => m.PlaceFacts), { ssr: false });
