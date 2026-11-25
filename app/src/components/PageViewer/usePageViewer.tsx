"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Evidence } from "@/lib/reader/types";
import type { AssetVersions } from "@/lib/ui/evidence";
import { createDwellPreloader } from "@/lib/ui/dwellPreload";
import { pageImageSrc, type ViewerOpen } from "@/lib/ui/pageViewer";
import type { ViewerHandle } from "./PageViewer";

type ViewerComponent = ComponentType<{ versions: AssetVersions; ref?: React.Ref<ViewerHandle> }>;

let loading: Promise<ViewerComponent> | null = null;
/** The Page_Viewer code is a separate chunk, fetched on the first hover, focus or click of an opener (Req 27.6). */
const loadViewer = (): Promise<ViewerComponent> => (loading ??= import("./PageViewer")
    .then((m) => m.PageViewer)
    .catch((err) => {
      loading = null; // a failed chunk load can be tried again
      throw err;
    }));

/**
 * The host of the Page_Viewer for one Record_Page. `onPreload` (hover or focus of an opener, held for 150 ms; `null`
 * when it leaves) fetches the viewer chunk and the page's `preview` image, one preload at a time, so that the zoom
 * starts with the page ready. `onOpen` opens the viewer. The viewer
 * is mounted on the first open and stays mounted, closed, afterwards.
 */
export function usePageViewer(versions: AssetVersions): {
  onOpen: (req: ViewerOpen) => void;
  onPreload: (evidence: Evidence | null) => void;
  viewer: ReactNode;
} {
  const [Viewer, setViewer] = useState<ViewerComponent | null>(null);
  const handle = useRef<ViewerHandle>(null);
  const preloaded = useRef(new Set<string>());

  // A hover or focus preloads only after a 150 ms dwell, one preload at a time (Req 11.11). `null` is "left".
  const preloader = useMemo(
    () =>
      createDwellPreloader<Evidence>((evidence) => {
        void loadViewer().catch(() => undefined);
        const src = pageImageSrc(evidence.ed, evidence.file, "preview", versions);
        if (preloaded.current.has(src)) return;
        preloaded.current.add(src);
        return new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = img.onerror = () => resolve();
          img.src = src;
        });
      }),
    [versions],
  );
  useEffect(() => () => preloader.request(null), [preloader]);
  const onPreload = useCallback((evidence: Evidence | null) => preloader.request(evidence), [preloader]);

  const onOpen = useCallback((req: ViewerOpen) => {
    void (async () => {
      const Component = await loadViewer();
      if (!handle.current) flushSync(() => setViewer(() => Component));
      await handle.current?.open(req);
    })().catch(() => undefined);
  }, []);

  return { onOpen, onPreload, viewer: Viewer ? <Viewer ref={handle} versions={versions} /> : null };
}
