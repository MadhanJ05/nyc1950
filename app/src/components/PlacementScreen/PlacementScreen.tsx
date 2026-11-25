import { useId, type ReactNode } from "react";
import styles from "./PlacementScreen.module.css";

/**
 * The frame of the three "address could not be placed" screens (experience Req 15): a label with the address as
 * searched, the heading, an optional lead, and the body. Shows no person, household or name.
 */
export function PlacementScreen({
  kind,
  screen,
  address,
  heading,
  lead,
  children,
}: {
  kind: "not-placed" | "not-covered" | "fixture-miss";
  /**
   * The stable code marker of the calling screen (nyc-map Req 5.2): a literal in each screen's own module, so that the
   * Budget_Check can tell whether that screen's code sits in a first-load chunk.
   */
  screen: `${string}-screen`;
  address: string;
  heading: string;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={`wrap ${styles.screen}`} data-placement={kind} data-screen={screen} aria-labelledby={headingId}>
      <header className={styles.head}>
        <p className="label">{address}</p>
        <h1 id={headingId} className={styles.heading}>
          {heading}
        </h1>
        {lead}
      </header>
      <div className={styles.body}>{children}</div>
    </section>
  );
}

export { styles as placementStyles };
