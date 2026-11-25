"use client";

import dynamic from "next/dynamic";
import { useId, useMemo, useState } from "react";
import type { MapDistrict } from "@/components/ThenAndNowMap/ThenAndNowMap";
import type { CoveredCity } from "@/lib/reader/types";
import type { ResolveResponse } from "@/lib/resolver/types";
import { CITY_LABEL, MAP_TEXT, PICKER_TEXT } from "@/lib/ui/messages";
import type { PickerModel } from "@/lib/ui/picker";
import styles from "./DistrictPicker.module.css";

// The same map chunk as the Record_Page, loaded after the first render (Req 27.6).
const ThenAndNowMap = dynamic(() => import("@/components/ThenAndNowMap/ThenAndNowMap").then((m) => m.ThenAndNowMap), {
  ssr: false,
  loading: () => <div className={styles.mapReserve} aria-hidden="true" />,
});

/**
 * The Choose a district screen (experience Req 14, design section 11): the candidate outlines on one etched map, each
 * labelled with its ED, and a list of buttons with each district's Sides as written. It says why it is shown, offers
 * "Try reading again" for a district with unchecked pages, and shows no person, household or name.
 *
 * A button is a toggle (`aria-pressed`): pressing it draws that outline thicker on the map. A district whose outline
 * could not be rebuilt has no outline; its list item says so (the Sides appear once, in the list).
 */
export function DistrictPicker({
  address,
  city,
  picker,
  resolve,
  onReread,
}: {
  /** The address as submitted. */
  address: string;
  city: CoveredCity;
  picker: PickerModel;
  resolve: ResolveResponse;
  /** Req 14.4: start a Search over this ED only. */
  onReread: (ed: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const headingId = useId();
  const drawn = useMemo<MapDistrict[]>(
    () => picker.candidates.filter((c) => c.geometry !== null).map((c) => ({ ed: c.ed, sides: c.sides, geometry: c.geometry })),
    [picker.candidates],
  );

  return (
    <section className={`wrap ${styles.picker}`} data-district-picker="" data-kind={picker.kind} aria-labelledby={headingId}>
      <header className={styles.head}>
        <p className="label">
          {address} &middot; {CITY_LABEL[city]}
        </p>
        <h1 id={headingId} className={styles.heading}>
          {PICKER_TEXT.heading}
        </h1>
        <p className={styles.why} data-picker-why="">
          {picker.why}
        </p>
        <p className={styles.intro}>{PICKER_TEXT.intro}</p>
      </header>

      <div className={styles.body}>
        {drawn.length > 0 && (
          <div className={styles.map}>
            <ThenAndNowMap
              districts={drawn}
              address={address}
              mapPosition={resolve.map_position}
              addressExistsToday={resolve.address_exists_today}
              selectedEd={selected}
              labelled
            />
          </div>
        )}
        <ul className={styles.list} aria-label={PICKER_TEXT.listLabel}>
          {picker.candidates.map((c) => {
            const pressed = selected === c.ed;
            return (
              <li key={c.ed} className={styles.item} data-ed={c.ed}>
                <button
                  type="button"
                  className={styles.choose}
                  aria-pressed={pressed}
                  onClick={() => setSelected((cur) => (cur === c.ed ? null : c.ed))}
                >
                  <span className={`ref ${styles.ed}`}>District {c.ed}</span>
                  {c.sides.length > 0 && (
                    <span className={styles.sides} data-sides="">
                      {MAP_TEXT.sidesHeading} {c.sides.join(" \u00b7 ")}
                    </span>
                  )}
                  {c.geometry === null && <span className={styles.nogeo}>{MAP_TEXT.nullGeometry}</span>}
                </button>
                {picker.uncheckedEds.has(c.ed) && (
                  <button type="button" className={styles.reread} aria-label={PICKER_TEXT.rereadFor(c.ed)} onClick={() => onReread(c.ed)}>
                    {PICKER_TEXT.reread}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
