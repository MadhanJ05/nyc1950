import Link from "next/link";
import { PlacementScreen, placementStyles as styles } from "@/components/PlacementScreen/PlacementScreen";
import { EXHIBITION_LINKS, MAP_TEXT, NOT_PLACED_TEXT, notPlacedLead } from "@/lib/ui/messages";

/**
 * The Couldn't place it screen (experience Req 15.1, 15.2, 15.6). An honest, kind miss: the resolver's message, or the
 * statement that the one candidate district's pages did not hold the address (with that district's Sides as written),
 * and links to both Exhibition_Pages. It shows no person, household or name.
 */
export function NotPlaced({
  address,
  message,
  district,
  onAnother,
}: {
  /** The address as searched. */
  address: string;
  /** The Resolve_Response message (Req 15.1). Empty for the one-district case. */
  message: string;
  /** Req 15.2: the ED that was read, with its Sides. */
  district: { ed: string; sides: readonly string[] } | null;
  onAnother?: () => void;
}) {
  return (
    <PlacementScreen
      kind="not-placed"
      address={address}
      heading={NOT_PLACED_TEXT.heading}
      lead={
        district ? (
          <p className={styles.lead} data-not-found-in-ed="">
            {NOT_PLACED_TEXT.notFoundInEd(address, district.ed)}
          </p>
        ) : (
          <p className={styles.lead} data-resolve-message="">
            {notPlacedLead(message)}
          </p>
        )
      }
    >
      {district && district.sides.length > 0 && (
        <p className={styles.sides} data-sides="">
          <span className="label">{MAP_TEXT.sidesHeading}</span>
          <span>{district.sides.join(" \u00b7 ")}</span>
        </p>
      )}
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
