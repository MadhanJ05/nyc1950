import Link from "next/link";
import type { Exhibition as ExhibitionData } from "@/lib/content/exhibition";
import { boundedBy, UNREAD_STATEMENT, type StreetIndex } from "@/lib/content/streetIndex";
import styles from "./Exhibition.module.css";

const shown = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The body of an Exhibition_Page (Req 18): the sourced text with numbered footnotes, the Street_Index, and the further
 * reading. Quiet by design: no motion, no person, no name. Server component.
 */
export function ExhibitionView({ exhibition, index }: { exhibition: ExhibitionData; index: StreetIndex }) {
  const { info } = exhibition;
  return (
    <article className={`wrap ${styles.page}`} aria-labelledby="exhibition-title">
      <header className={styles.head}>
        <p className="label">The erased neighborhoods · {info.cityName}</p>
        <h1 id="exhibition-title" className={styles.exhibitionTitle}>
          {info.heading.replace(/^The /, "")}
        </h1>
      </header>

      <section className={styles.text} aria-label="Introduction">
        {exhibition.paragraphs.map((para, i) => (
          <p key={i} className={i === 0 ? styles.first : undefined}>
            {para.map((seg, j) =>
              seg.t === "text" ? (
                seg.text
              ) : (
                <sup key={j} className={styles.mark}>
                  <a href={`#fn-${seg.n}`} id={`fnref-${seg.n}-${j}`} aria-label={`Source ${seg.n}`}>
                    {seg.n}
                  </a>
                </sup>
              ),
            )}
          </p>
        ))}
      </section>

      <section className={styles.block} aria-labelledby="exhibition-sources">
        <h2 id="exhibition-sources" className={styles.exhibitionHeading}>
          Sources
        </h2>
        <ol className={styles.sources}>
          {exhibition.footnotes.map((f) => (
            <li key={f.n} id={`fn-${f.n}`} value={f.n}>
              {f.text} <a href={f.url}>{shown(f.url)}</a>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.block} aria-labelledby="exhibition-index" data-street-index="">
        <h2 id="exhibition-index" className={styles.exhibitionHeading}>
          Street index
        </h2>
        {index.anyCached ? (
          <p className={styles.note}>
            House numbers found on the 1950 pages that have been read so far. Each opens its record.
          </p>
        ) : (
          <>
            <p className={styles.note} data-unread="">
              {UNREAD_STATEMENT}
            </p>
            {index.districts.length > 0 && (
              <ul className={styles.districts} aria-label="Districts of this neighborhood">
                {index.districts.map((d) => {
                  const bounds = boundedBy(d.boundary);
                  return (
                    <li key={d.ed}>
                      <span className="ref">District {d.ed}</span>
                      {bounds !== "" && ` · ${bounds}`}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
        {index.streets.length > 0 && (
          <ul className={styles.streets}>
            {index.streets.map((s) => (
              <li key={s.street} className={styles.street}>
                <span className={styles.streetName}>{s.display}</span>
                {s.houses.length > 0 && (
                  <ul className={styles.houses} aria-label={`House numbers on ${s.display}`}>
                    {s.houses.map((h) => (
                      <li key={h.house}>
                        <Link href={h.href}>{h.house}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.block} aria-labelledby="exhibition-further">
        <h2 id="exhibition-further" className={styles.exhibitionHeading}>
          Further reading
        </h2>
        <ul className={styles.further}>
          {exhibition.further.map((item, i) => (
            <li key={i}>
              {item.parts.map((p, j) => (p.em ? <em key={j}>{p.text}</em> : p.text))}
              {item.url && (
                <>
                  {" "}
                  <a href={item.url}>{shown(item.url)}</a>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
