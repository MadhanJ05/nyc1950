"use client";

import dynamic from "next/dynamic";
import type { MapDistrict } from "@/components/ThenAndNowMap/ThenAndNowMap";
import type { ResolveResponse } from "@/lib/resolver/types";
import { ANSWER_TEXT } from "@/lib/ui/messages";
import styles from "./answer.module.css";

// The same map chunk as the Record_Page, loaded after the first render.
const ThenAndNowMap = dynamic(() => import("@/components/ThenAndNowMap/ThenAndNowMap").then((m) => m.ThenAndNowMap), {
  ssr: false,
  loading: () => <div className={styles.mapReserve} aria-hidden="true" />,
});

/**
 * The former picker map, kept as evidence of what was read (Req 37.9, 41.7): every searched district's outline,
 * labelled by ED, and a text list of the EDs. It has no button, no `aria-pressed`, no selected outline and no
 * focusable element of its own.
 */
export function SearchedDistrictsMap({ address, eds, resolve }: { address: string; eds: readonly string[]; resolve: ResolveResponse | null }) {
  const drawn: MapDistrict[] = (resolve?.candidates ?? [])
    .filter((c) => c.geometry !== null && eds.includes(c.ed))
    .map((c) => ({ ed: c.ed, sides: c.sides, geometry: c.geometry }));
  return (
    <section className={styles.section} data-searched-districts="" aria-label={ANSWER_TEXT.mapHeading}>
      <h2 className={`label ${styles.sectionHeading}`}>{ANSWER_TEXT.mapHeading}</h2>
      {drawn.length > 0 && resolve !== null && (
        <div className={styles.map}>
          <ThenAndNowMap
            districts={drawn}
            address={address}
            mapPosition={resolve.map_position}
            addressExistsToday={resolve.address_exists_today}
            selectedEd={null}
            labelled
          />
        </div>
      )}
      <ul className={`ref ${styles.eds}`}>
        {eds.map((ed) => (
          <li key={ed}>District {ed}</li>
        ))}
      </ul>
    </section>
  );
}
