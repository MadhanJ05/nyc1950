import styles from "./Grain.module.css";

/**
 * Paper grain: inline SVG feTurbulence noise at 4% opacity. It makes no request, is hidden from assistive
 * technology and ignores the pointer. One instance per page (the filter id is fixed).
 */
export function Grain() {
  return (
    <svg className={styles.grain} aria-hidden="true" focusable="false" width="100%" height="100%">
      <filter id="po-grain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#po-grain)" />
    </svg>
  );
}
