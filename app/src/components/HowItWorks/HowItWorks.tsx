import { sharePercent, type BaselineFigure } from "@/lib/content/baselines";
import styles from "./HowItWorks.module.css";

// The How_It_Works_Page body (requirement 19). Every accuracy figure comes in through `figures`, read from the Baseline_Files;
// the prose below carries no accuracy figure. Server component.

const STEPS: { name: string; text: string }[] = [
  { name: "Address", text: "You type a Boston or Manhattan address. The U.S. Census Geocoder turns it into a point on the map. Any other address gets a plain message that it is not covered yet." },
  { name: "District", text: "The point is matched to a 1950 enumeration district, the small area one census taker walked. The district outlines were rebuilt from the National Archives boundary descriptions and Census TIGER/Line street files, so they work for streets that no longer exist." },
  { name: "Pages", text: "A district has many sheets. A model looks only at the printed address column of each sheet and reports which sheets list your house number. Where a census taker came back for part of an address, the later sheet is included." },
  { name: "Reading", text: "A stronger model reads the household lines on those sheets. It spells every name as the census taker wrote it. When it cannot read a word it says so, and it never replaces a word with a guess." },
  { name: "Record", text: "You get the household with the handwritten line beside it. Every person shows the district, the sheet and the line number they were read from, and you can open the original page. When the address cannot be placed with confidence, the site says so and offers the district map instead of a family." },
];

const CREDITS: { name: string; url?: string; text: string }[] = [
  { name: "National Archives, 1950 census", url: "https://1950census.archives.gov/", text: "the page images, the enumeration district descriptions and the metadata." },
  { name: "AWS Open Data bucket nara-1950-census", url: "https://registry.opendata.aws/nara-1950-census/", text: "where the page images are fetched from." },
  { name: "U.S. Census Geocoder", url: "https://geocoding.geo.census.gov/geocoder/", text: "address to point." },
  { name: "Census TIGER/Line 2024", url: "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html", text: "streets, railroads and water, used to rebuild the 1950 district outlines, and the five boroughs and their waters, which give the map its city line." },
  { name: "City of New York aerial surveys", url: "https://creativecommons.org/licenses/by/4.0/", text: "the 1924 and 1951 photographs of the map, © City of New York, used under CC BY 4.0 (the link is the licence)." },
  { name: "NYC PLUTO 26v3", url: "https://data.cityofnewyork.us/d/64uk-42ks", text: "the year each building there today was built, from NYC Open Data. Only Manhattan lots are used." },
  { name: "1940s Tax Department photographs", url: "https://nycrecords.access.preservica.com/1940s-tax-photographs/", text: "the building photos on the cards, taken 1939 to 1941 in all five boroughs, Courtesy of the Municipal Archives, City of New York." },
  { name: "NYC Planning Labs GeoSearch", url: "https://geosearch.planninglabs.nyc/", text: "which tax lot a tap outside Manhattan is on, from the NYC Department of City Planning’s Property Address Directory (NYC Open Data). Only the tapped point is sent." },
  { name: "New York City Guide (1939)", url: "https://archive.org/details/newyorkcityguide00federich", text: "the Federal Writers’ Project guide to the five boroughs; a neighbourhood or place name on the map is drawn when the Guide names it, or when a dated reason says it was in use in 1950." },
  { name: "Wikidata", url: "https://www.wikidata.org/", text: "the stations, churches, theatres, hospitals, museums and schools open in April 1950, with their dates, from its public-domain dedication." },
  { name: "Wikipedia", url: "https://en.wikipedia.org/", text: "where the neighbourhood names sit on the map (article coordinates) and the source pages of the borough, water and big-place names." },
  { name: "MapLibre GL JS", url: "https://maplibre.org/", text: "the map engine, used under the BSD-3-Clause licence." },
  { name: "1950 landmarks", text: "each landmark card lists its own sources, by title, with links." },
  { name: "Anthropic Claude", url: "https://www.anthropic.com/claude", text: "finds the right sheets and reads the handwritten households." },
  { name: "IBM Plex Mono", url: "https://github.com/IBM/plex", text: "the typeface of the district, sheet and line references and of the street and district names on the Manhattan map, used under the SIL Open Font License." },
  { name: "Inter Tight", url: "https://github.com/rsms/inter-tight", text: "the typeface of the text and of the neighbourhood and landmark names on the Manhattan map, used under the SIL Open Font License." },
];

export function HowItWorksView({ figures }: { figures: readonly BaselineFigure[] }) {
  return (
    <article className={`wrap ${styles.page}`} aria-labelledby="title">
      <header className={styles.head}>
        <p className="label">Method and sources</p>
        <h1 id="title" className={styles.title}>
          How it <em>works</em>
        </h1>
        <p className={`lede ${styles.lede}`}>
          How each page is read, how accurate the readings are, where the data comes from, and how a person asks to be removed.
        </p>
      </header>

      <section className={styles.block} aria-labelledby="steps">
        <h2 id="steps" className={styles.heading}>
          Five steps
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((s) => (
            <li key={s.name}>
              <strong>{s.name}.</strong> {s.text}
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.block} aria-labelledby="accuracy">
        <h2 id="accuracy" className={styles.heading}>
          How accurate it is
        </h2>
        <p className={styles.text}>
          These figures were measured against answer keys written by hand from the original pages. Each is shown with its count and its total. Names are counted as a close match, which allows a small difference in spelling.
        </p>
        <table className={styles.figures}>
          <caption className="label">Measured accuracy</caption>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">Count</th>
              <th scope="col">Share</th>
            </tr>
          </thead>
          <tbody>
            {figures.map((f) => (
              <tr key={f.label}>
                <th scope="row">{f.label}</th>
                <td className="ref">
                  {f.count} of {f.total}
                </td>
                <td className="ref">{sharePercent(f)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={styles.note}>
          Measured in {[...new Set(figures.map((f) => f.source))].map((src, i) => (
            <span key={src}>
              {i > 0 ? ", " : ""}
              <code>{src}</code>
            </span>
          ))}.
        </p>
        <p className={styles.text}>
          A reading can still be wrong. That is why every person comes with the handwritten line to check it against.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="colour">
        <h2 id="colour" className={styles.heading}>
          Colour and the drawn map
        </h2>
        <p className={styles.text} data-map-coverage="">
          The 1951 photograph covers the whole city, all five boroughs; the 1924 photograph is shown for Manhattan only.
          Everything else on the map is Manhattan&rsquo;s: the 1950 census districts, the street names, the landmarks, the
          building years, and the census search. So are the house numbers. The building photos, taken 1939 to 1941, cover all
          five boroughs. The names of the boroughs, the water,
          the neighbourhoods and the places of 1950 are drawn across the whole city, each by its 1950 name: Richmond,
          not Staten Island; Welfare Island, Bedloe&rsquo;s Island, Idlewild. Street names stay Manhattan-only, because the
          street files of the other boroughs carry only today&rsquo;s names. Outside the city&rsquo;s line the map is dark, because the
          city photographed only its own ground. Boston records remain at their own pages, without the map.
        </p>
        <p className={styles.text}>
          The city&rsquo;s old aerial photographs are black and white. The colour you see is an interpretation drawn from map
          data, not from the photograph: water, parks and streets come from public map files of the city, and the light
          and dark of every roof come from the photograph itself. No colour comes from a model.
        </p>
        <p className={styles.text}>
          Press &ldquo;Show original&rdquo; on the map to see the photograph exactly as it was taken.
        </p>
        <p className={styles.text}>
          &ldquo;Map&rdquo; switches to a drawn map of the city in 1950: its water, parks, rail lines and every street under
          its 1950 name. It draws no buildings, because no record of every building of that year exists, and today&rsquo;s
          buildings did not all stand then. Land made later, such as Battery Park City, is drawn as the river it was.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="map-names">
        <h2 id="map-names" className={styles.heading}>
          Street names, building years and taps
        </h2>
        <p className={styles.text} data-street-names="">
          The street names on the map are the names of 1950. They come from the streets the 1950 district descriptions
          name, with a cited table for the streets renamed since. A street the data cannot show existed in 1950 has no
          label.
        </p>
        <p className={styles.text} data-year-built="">
          The year a building went up comes from NYC PLUTO. When the building there today went up after 1950, the record
          says so first, because the people on the page lived in an older building on that lot. The years of old
          buildings are often estimates, and an estimate reads &ldquo;about&rdquo;.
        </p>
        <p className={styles.text} data-tap="">
          A tap on the map finds the nearest lot centre, so on a large building it can name the lot next door.
        </p>
        <p className={styles.text} data-lot-photos="">
          The building photos were taken by the city between 1939 and 1941, when its tax department photographed every
          building in New York, ten years before the census. They are found by today&rsquo;s block and lot number, so a
          lot that was merged or renumbered since has no photo, and the card says so. In Manhattan the lot comes from the
          city&rsquo;s lot list; in the other four boroughs NYC Planning Labs GeoSearch finds the lot at the tapped point, and the
          card is headed by the address the city wrote on the photo at the time.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="credits">
        <h2 id="credits" className={styles.heading}>
          Sources and credits
        </h2>
        <ul className={styles.list}>
          {CREDITS.map((c) => (
            <li key={c.name}>
              {c.url ? <a href={c.url}>{c.name}</a> : c.name}: {c.text}
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.block} aria-labelledby="kiro">
        <h2 id="kiro" className={styles.heading}>
          Built with Kiro
        </h2>
        <p className={styles.text}>
          The site was built with <a href="https://kiro.dev/">Kiro</a>. Specs (requirements, design and tasks) describe each part before it is built. Steering files fix the stack, the accuracy floors and the evidence and privacy rules. Hooks guard the work: one blocks risky commands, paid model calls and edits to the answer keys, and one runs the regression checks when a turn ends.
        </p>
      </section>

      <section className={styles.block} aria-labelledby="privacy">
        <h2 id="privacy" className={styles.heading}>
          Privacy and removal
        </h2>
        <ul className={styles.list}>
          <li>The 1950 census is a public record. It was opened to the public under the 72-year rule.</li>
          <li>Race is never read out, stored or shown as text. It appears only inside the original page image.</li>
          <li>The address you type is used to find the page. It is not stored with any person.</li>
          <li>
            Anyone who may still be alive, or their family, can ask for a removal with the <a href="/report">report an error or request removal</a> form. No account is needed.
          </li>
          <li>A removal hides the person on this site only. The original page image stays public at the U.S. National Archives.</li>
        </ul>
      </section>
    </article>
  );
}
