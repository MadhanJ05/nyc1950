"use client";

import { useSelectedLayoutSegments } from "next/navigation";
import { mapWorld } from "@/lib/map/world";

/**
 * The skip link (nyc-map task 16.1; Req 27.4): "Skip to the record" on a Map_Record, else "Skip to the panel"; it moves
 * focus to the Panel's heading (the first `h1` in `<main>`, else `<main>` itself). Without JavaScript it is a plain
 * link to `#main`.
 */
export function SkipLink({ className }: { className?: string }) {
  const record = mapWorld(useSelectedLayoutSegments()) === "record";
  return (
    <a
      className={className}
      href="#main"
      onClick={(e) => {
        const h = document.querySelector<HTMLElement>("#main h1:not([hidden] *)") ?? document.getElementById("main");
        if (!h) return;
        e.preventDefault();
        if (!h.hasAttribute("tabindex")) h.tabIndex = -1;
        h.focus();
      }}
    >
      {record ? "Skip to the record" : "Skip to the panel"}
    </a>
  );
}
