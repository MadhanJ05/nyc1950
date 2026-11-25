"use client";

import { PlacementScreen, placementStyles as styles } from "@/components/PlacementScreen/PlacementScreen";
import type { Match } from "@/lib/resolver/types";
import { DISAMBIGUATE_TEXT } from "@/lib/ui/messages";

/**
 * The "which address did you mean" screen (experience Req 15.5): each Resolve_Response match is a button with its
 * matched address and ZIP. Selecting one starts a new Search with that ZIP. No person is shown.
 */
export function Disambiguate({
  address,
  matches,
  onPick,
  onAnother,
}: {
  address: string;
  matches: readonly Match[];
  onPick: (match: Match) => void;
  onAnother?: () => void;
}) {
  return (
    <PlacementScreen
      kind="disambiguate"
      address={address}
      heading={DISAMBIGUATE_TEXT.heading}
      lead={<p className={styles.lead}>{DISAMBIGUATE_TEXT.intro}</p>}
    >
      <ul className={styles.list} aria-label={DISAMBIGUATE_TEXT.listLabel}>
        {matches.map((m) => (
          <li key={m.id} data-match-id={m.id}>
            <button type="button" className={styles.choose} onClick={() => onPick(m)}>
              <span className={styles.matched}>{m.matched}</span>
              <span className="ref">{DISAMBIGUATE_TEXT.zip(m.zip)}</span>
            </button>
          </li>
        ))}
      </ul>
      {onAnother && (
        <button type="button" className={styles.another} onClick={onAnother}>
          {DISAMBIGUATE_TEXT.anotherAddress}
        </button>
      )}
    </PlacementScreen>
  );
}
