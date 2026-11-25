"use client";

import { PlacementScreen, placementStyles as styles } from "@/components/PlacementScreen/PlacementScreen";
import { TryChips } from "@/components/TryChips/TryChips";
import { NOT_COVERED_TEXT, type TryExample } from "@/lib/ui/messages";

/**
 * The not-covered screen (experience Req 15.3): "We only cover Manhattan and Boston for now" with the two Try_Chips.
 * The screen itself starts no reader request: the Search ended at the resolver. A chip starts a new Search.
 */
export function NotCovered({
  address,
  onTry,
  onAnother,
}: {
  address: string;
  onTry: (example: TryExample) => void;
  onAnother?: () => void;
}) {
  return (
    <PlacementScreen kind="not-covered" screen="not-covered-screen" address={address} heading={NOT_COVERED_TEXT.heading}>
      <TryChips onPick={onTry} />
      {onAnother && (
        <button type="button" className={styles.another} onClick={onAnother}>
          {NOT_COVERED_TEXT.anotherAddress}
        </button>
      )}
    </PlacementScreen>
  );
}
