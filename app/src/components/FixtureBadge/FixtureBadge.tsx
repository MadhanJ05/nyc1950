import styles from "./FixtureBadge.module.css";

/**
 * Shown on every screen while Fixture_Mode is on (Req 24.7), so recorded data is never mistaken for a live reading.
 * A plain `role="status"` note at the top of the frame: no motion, no colour of its own.
 */
export function FixtureBadge() {
  return (
    <p className={`label ${styles.badge}`} role="status" data-fixture-badge="">
      <span className={styles.name}>Fixture data</span>
      <span className={styles.note}>Recorded pages, no live reading</span>
    </p>
  );
}
