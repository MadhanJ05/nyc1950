// Vitest setup file (registered in vitest.config.ts `setupFiles`): `next/dynamic` that renders synchronously.
//
// The app splits the end screens, the Service_State, the Reading_Screen and the maps into chunks with `next/dynamic`
// (nyc-map Req 5.1). In a component test there is no Next runtime, so this mock starts each loader when `dynamic()` is
// called (at module evaluation) and a `beforeAll` waits for all of them, so that a test renders the real component on
// the first render, as the app does once the chunk is there. A loader still pending at render time (a module imported
// inside a test) shows its `loading` element and re-renders with the component when the loader resolves.
// `ssr: false` keeps Next's server behaviour: without a `window`, only the `loading` element is rendered.
import { createElement, useEffect, useState, type ComponentType } from "react";
import { beforeAll, vi } from "vitest";

const registry = vi.hoisted(() => ({ pending: [] as Promise<unknown>[] }));

type Loader = () => Promise<ComponentType<Record<string, unknown>> | { default: ComponentType<Record<string, unknown>> }>;
interface Options {
  ssr?: boolean;
  loading?: ComponentType<Record<string, unknown>>;
}

vi.mock("next/dynamic", () => ({
  default: (loader: Loader, options: Options = {}) => {
    let Loaded: ComponentType<Record<string, unknown>> | null = null;
    const ready = Promise.resolve()
      .then(loader)
      .then((mod) => {
        Loaded = mod && typeof mod === "object" && "default" in mod ? mod.default : (mod as ComponentType<Record<string, unknown>>);
      });
    registry.pending.push(ready.catch(() => undefined));
    const loading = (): ReturnType<typeof createElement> | null =>
      options.loading ? createElement(options.loading, { isLoading: true, pastDelay: true, error: null }) : null;
    function DynamicComponent(props: Record<string, unknown>) {
      const [, rerender] = useState(0);
      useEffect(() => {
        if (Loaded === null) void ready.then(() => rerender((n) => n + 1), () => undefined);
      }, []);
      if (options.ssr === false && typeof window === "undefined") return loading();
      return Loaded !== null ? createElement(Loaded, props) : loading();
    }
    return DynamicComponent;
  },
}));

beforeAll(async () => {
  await Promise.all(registry.pending);
});
