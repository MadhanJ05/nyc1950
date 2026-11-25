import Link from "next/link";
import { PlacementScreen, placementStyles as styles } from "@/components/PlacementScreen/PlacementScreen";
import { EXHIBITION_LINKS, NOT_PLACED_TEXT, notPlacedLead } from "@/lib/ui/messages";

/**
 * The Couldn't place it screen (experience Req 15.1, 15.2, 15.6). An honest, kind miss: the resolver's message, or the
 * and links to both Exhibition_Pages. It shows no person, household or name.
 */
export function NotPlaced({
  address,
  message,
  onAnother,
}: {
  /** The address as searched. */
  address: string;
  /** The Resolve_Response message (Req 15.1). Empty for the one-district case. */
  message: string;
  onAnother?: () => void;
}) {
  return (
    <PlacementScreen
      kind="not-placed"
      screen="not-placed-screen"
      address={address}
      heading={NOT_PLACED_TEXT.heading}
      lead={
        <p className={styles.lead} data-resolve-message="">
          {notPlacedLead(message)}
        </p>
      }
    >
      <p className={styles.text}>{NOT_PLACED_TEXT.kind}</p>
      <p className={styles.text}>{NOT_PLACED_TEXT.exhibitionsLead}</p>
      <ul className={styles.links} data-exhibition-links="">
        {EXHIBITION_LINKS.map((l) => (
          <li key={l.href}>
            <Link className={styles.link} href={l.href}>
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
      {onAnother && (
        <button type="button" className={styles.another} onClick={onAnother}>
          {NOT_PLACED_TEXT.anotherAddress}
        </button>
      )}
    </PlacementScreen>
  );
}
