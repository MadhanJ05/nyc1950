"use client";

import type { ComponentProps } from "react";
import { RecordView } from "@/components/RecordView/RecordView";
import { SearchApp } from "./SearchApp";

/**
 * The Record_Page's Search (experience task 11.x): SearchApp in record mode with the RecordView. Its own module, so the
 * RecordView is in the Record_Page's first-load JS and not in Map_Home's (nyc-map Req 29.6).
 */
export function RecordSearchApp(props: Omit<ComponentProps<typeof SearchApp>, "mode" | "recordView">) {
  return <SearchApp {...props} mode="record" recordView={RecordView} />;
}
