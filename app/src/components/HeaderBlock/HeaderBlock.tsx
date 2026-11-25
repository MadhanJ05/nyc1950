import type { SegmentOut } from "@/lib/reader/types";
import { isWithheldPage } from "@/lib/ui/evidence";
import { headerFallbackText, RECORD_TEXT } from "@/lib/ui/messages";
import styles from "./HeaderBlock.module.css";

/** One sheet header to show: the fields of a Page's first segment. */
export type HeaderPage = Pick<SegmentOut, "ed" | "file" | "image_index" | "header" | "header_crop_url" | "suppressed_lines" | "geometry_source">;

/** Header_Crop size: BOX_HEADER is 32% by 11% of the page, about 2.4 to 1. Fixed, so loading moves nothing. */
const CROP = { width: 720, height: 300 } as const;

/**
 * The sheet header of each matched Page (Req 8.2, 8.3, 16.8).
 *
 * - a Header_Reading with an enumerator name: the Header_Crop with "The enumerator signed the sheet:" and the name
 *   exactly as written;
 * - a null header (not read, suppressed or `header_failed`): no date, no name, no crop, but the ED and image index
 *   in their place;
 * - a Withheld_Page: no Header_Crop and no request for one, but the header text stays (the date, in the facts, and
 *   "The enumerator signed the sheet:" with the name as written): an official's signature, not a person on the page;
 * - a header with no enumerator name: nothing here (its date is in the facts).
 */
export function HeaderBlock({ pages }: { pages: readonly HeaderPage[] }) {
  if (pages.length === 0) return null;
  return (
    <div className={styles.block}>
      {pages.map((p, i) => {
        const name = p.header?.enumerator_name;
        if (isWithheldPage(p)) {
          if (typeof name !== "string" || name.trim() === "") return null;
          return (
            <p key={`${p.ed}/${p.file}`} className={styles.caption} data-header-text="">
              {RECORD_TEXT.enumeratorCaption} <strong>{name}</strong>
            </p>
          );
        }
        if (p.header === null) {
          return (
            <p key={`${p.ed}/${p.file}`} className={`ref ${styles.fallback}`} data-header-fallback="">
              {headerFallbackText(p.ed, p.image_index)}
            </p>
          );
        }
        if (typeof name !== "string" || name.trim() === "") return null;
        return (
          <figure key={`${p.ed}/${p.file}`} className={styles.sig} data-header="">
            {/* eslint-disable-next-line @next/next/no-img-element -- the route answers the final JPEG */}
            <img
              className={styles.img}
              src={p.header_crop_url}
              alt={`Sheet header in ink. Enumerator's signature: ${name}`}
              width={CROP.width}
              height={CROP.height}
              loading={i === 0 ? "eager" : "lazy"}
              fetchPriority={i === 0 ? "high" : "auto"}
              decoding="async"
            />
            <figcaption className={styles.caption}>
              {RECORD_TEXT.enumeratorCaption} <strong>{name}</strong>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
