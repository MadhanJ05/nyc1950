import { CITY_LABEL, VANISHED_ADDRESS_LABEL } from "@/lib/ui/messages";
import type { CoveredCity } from "@/lib/reader/types";
import styles from "./AddressHeading.module.css";

/**
 * The `h1` of a Record_Page: the address as submitted (Req 8.1), the city, and, for an address that is not on
 * today's map, the Vanished_Address_Label and the resolver's message (Req 8.19). Server and client render the same
 * markup, so a Record_URL opened directly shows its heading in the first HTML (Req 5.10).
 */
export function AddressHeading({
  address,
  city,
  vanished = false,
  message,
}: {
  address: string;
  city: CoveredCity;
  /** The Resolve_Response `address_exists_today` is false. */
  vanished?: boolean;
  /** The Resolve_Response message; shown only with the Vanished_Address_Label. */
  message?: string;
}) {
  return (
    <header className={styles.heading}>
      <p className="label">April 1950 &middot; The record</p>
      <h1 className={styles.address}>{address}</h1>
      <p className={styles.where}>
        <span>{CITY_LABEL[city]}</span>
        {vanished && (
          <span className={`label ${styles.vanishedLabel}`} data-vanished-address="">
            {VANISHED_ADDRESS_LABEL}
          </span>
        )}
      </p>
      {vanished && message ? <p className={styles.message}>{message}</p> : null}
    </header>
  );
}
