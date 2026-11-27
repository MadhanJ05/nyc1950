"use client";

import { PlacementScreen, placementStyles as styles } from "@/components/PlacementScreen/PlacementScreen";
import { FIXTURE_MISS_TEXT, TRY_EXAMPLES, type TryExample } from "@/lib/ui/messages";

/**
 * The Offline_Demo screen (experience Req 24.7): Fixture_Mode only, for an address that is not among the recorded ones.
 * It says plainly that this copy runs on recorded data, offers the one recorded example as a search, and the usual way
 * back to Home. It uses the PlacementScreen frame of the other placement screens and shows no person.
 */
export function FixtureMiss({
  address,
  onTry,
  onAnother,
}: {
  address: string;
  onTry: (example: TryExample) => void;
  onAnother?: () => void;
}) {
  return (
    <PlacementScreen
      kind="fixture-miss"
      screen="offline-demo-screen"
      address={address}
      heading={FIXTURE_MISS_TEXT.heading}
      lead={
        <p className={styles.leadText} data-fixture-miss="">
          {FIXTURE_MISS_TEXT.body}
        </p>
      }
    >
      <button type="button" className={styles.another} onClick={() => onTry(TRY_EXAMPLES[0])}>
        {FIXTURE_MISS_TEXT.trySearch}
      </button>
      {onAnother && (
        <button type="button" className={styles.another} onClick={onAnother}>
          {FIXTURE_MISS_TEXT.anotherAddress}
        </button>
      )}
    </PlacementScreen>
  );
}
