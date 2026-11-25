// The page-image source of Fixture_Mode (experience Req 24.1, 24.10; design section 15).
//
// Answers the NARA S3 URL of each of the two Fixture_Page_Images with the committed file, and every other URL with
// HTTP 503 (the routes turn that into 502 `source_unavailable`). It reads files from `tests/fixtures/ui/pages/` and
// opens no socket: there is no call to the platform's network function in this module.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pageUrl, type FetchLike } from "../reader/images";
import { loadPageIndex, type PageIndex } from "../reader/pageIndex";

/** The Fixture_Page_Images: the ED, the S3 file name (also the committed file name) of each. */
export const FIXTURE_PAGES = [
  { ed: "31-533", file: "43290879-New_York-009353-0008.jpg" },
  { ed: "15-1029", file: "43290879-Massachusetts-170358-0011.jpg" },
] as const;

export const FIXTURE_PAGES_DIR = ["tests", "fixtures", "ui", "pages"] as const;

/** The bytes of a Fixture_Page_Image, from `<cwd>/tests/fixtures/ui/pages/<file>`. */
export function fixturePageBytes(file: string): Promise<Uint8Array> {
  if (!FIXTURE_PAGES.some((p) => p.file === file)) return Promise.reject(new Error("not a fixture page"));
  return readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), ...FIXTURE_PAGES_DIR, file));
}

export interface FixtureFetchOptions {
  /** Default: the committed Page_Index. */
  pageIndex?: () => Promise<PageIndex>;
  /** Default: `fixturePageBytes`. */
  readBytes?: (file: string) => Promise<Uint8Array>;
}

const NO_SOURCE = (): Response => new Response(null, { status: 503 });

/**
 * A `FetchLike` that serves the two Fixture_Page_Images and answers 503 to every other URL. The URL of a page is the
 * one the reader builds from the Page_Index (`pageUrl(folder, file)`), so a route that fetches a page of the
 * fixture cannot tell this from S3. The URL table is built on first use.
 */
export function createFixtureFetch(options: FixtureFetchOptions = {}): FetchLike {
  const index = options.pageIndex ?? loadPageIndex;
  const read = options.readBytes ?? fixturePageBytes;
  let table: Promise<ReadonlyMap<string, string>> | null = null;

  const urls = (): Promise<ReadonlyMap<string, string>> => {
    if (table === null) {
      const attempt = (async () => {
        const pages = await index();
        const map = new Map<string, string>();
        for (const f of FIXTURE_PAGES) {
          const page = pages.page(f.ed, f.file);
          if (page !== undefined) map.set(pageUrl(page.folder, page.file), page.file);
        }
        return map;
      })();
      table = attempt;
      attempt.catch(() => {
        if (table === attempt) table = null;
      });
    }
    return table;
  };

  return async (url) => {
    let file: string | undefined;
    try {
      file = (await urls()).get(url);
    } catch {
      return NO_SOURCE();
    }
    if (file === undefined) return NO_SOURCE();
    try {
      const bytes = await read(file);
      return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "image/jpeg" } });
    } catch {
      return NO_SOURCE();
    }
  };
}

/** The process-wide fixture fetch. */
export const fixtureFetch: FetchLike = createFixtureFetch();
