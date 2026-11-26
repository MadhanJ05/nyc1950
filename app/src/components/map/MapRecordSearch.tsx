"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { SearchApp as SearchAppComponent } from "@/components/SearchApp/SearchApp";

type SearchAppType = typeof SearchAppComponent;

/**
 * A Map_Record the caches cannot answer (nyc-map task 11.1): its Search, as typed on Map_Home. SearchApp is imported
 * after hydration, so the Map_Record's first-load JS holds only the server-rendered Record_Panel path (Req 29.6); the
 * server-rendered `children` (the address heading) show until it is in, and then inside it, unchanged.
 */
export function MapRecordSearch({ address, versions, children }: { address: string; versions: ComponentProps<SearchAppType>["versions"]; children: ReactNode }) {
  const [App, setApp] = useState<SearchAppType | null>(null);
  useEffect(() => {
    let live = true;
    void import("@/components/SearchApp/SearchApp").then((m) => live && setApp(() => m.SearchApp));
    return () => {
      live = false;
    };
  }, []);
  if (App === null) return <>{children}</>;
  return (
    <App mode="home" versions={versions} autoStart={{ address, city: "Manhattan" }}>
      {children}
    </App>
  );
}
