import styles from "./ZoomButtons.module.css";

/**
 * The zoom-in and zoom-out buttons of the Map_View (nyc-map Req 12.6, 12.9; design section 4): two native buttons
 * named "Zoom in" and "Zoom out", 44 × 44 px each, at the right edge of the visible map area, so zoom works with one
 * pointer and no drag. Absolutely positioned at a fixed size, so showing them moves nothing (Req 29.12). They change
 * the view only; neither is a Choice_Control.
 */
export function ZoomButtons({ onZoomIn, onZoomOut }: { onZoomIn: () => void; onZoomOut: () => void }) {
  return (
    <div className={styles.zoom} data-map-control="zoom">
      <button type="button" className={styles.button} aria-label="Zoom in" onClick={onZoomIn}>
        <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
          <path d="M8 2v12M2 8h12" />
        </svg>
      </button>
      <button type="button" className={styles.button} aria-label="Zoom out" onClick={onZoomOut}>
        <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
          <path d="M2 8h12" />
        </svg>
      </button>
    </div>
  );
}
