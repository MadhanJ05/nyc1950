import type { MapNoticeText } from "@/lib/map/notice";
import styles from "./MapNotice.module.css";

/**
 * The Map_Notice slot (nyc-map Req 14.4, 14.5; design section 11): a polite status region at the top left of the
 * visible map area, always in the DOM so a notice that appears is announced, absolutely positioned so it moves nothing
 * (Req 29.12). DOM text in the self-hosted fonts (Req 7.3). Where the Panel is depends on the width, so both texts are
 * rendered and CSS shows the one for the current width (the hidden one is `display: none`, so it is not read either).
 */
export function MapNotice({ text }: { text: MapNoticeText | null }) {
  return (
    <div className={styles.slot} role="status" aria-live="polite" data-map-notice={text ? "shown" : ""}>
      {text ? (
        <p className={styles.notice}>
          {text.narrow === text.wide ? (
            text.wide
          ) : (
            <>
              <span className={styles.narrow}>{text.narrow}</span>
              <span className={styles.wide}>{text.wide}</span>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
