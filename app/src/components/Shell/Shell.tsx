import Link from "next/link";
import type { ReactNode } from "react";
import { FixtureBadge } from "@/components/FixtureBadge/FixtureBadge";
import { Footer } from "@/components/Footer/Footer";
import { Surface, type SurfaceName } from "@/components/Surface/Surface";
import { buildTimeFixtureMode, serverFixtureMode } from "@/lib/fixtures/serverMode";
import styles from "./Shell.module.css";

const NAV = [
  { key: "west-end", href: "/erased/west-end", label: "West End" },
  { key: "san-juan-hill", href: "/erased/san-juan-hill", label: "San Juan Hill" },
  { key: "how-it-works", href: "/how-it-works", label: "How it works" },
] as const;

export type NavKey = (typeof NAV)[number]["key"];

/**
 * The frame of every screen: the surface, a skip link, the header with its navigation, `<main id="main">`
 * and the footer. The surface belongs to the screen (Home is the Reading_Room, the Record is paper), so each
 * page renders its own Shell. It is a server component: it asks the server, at request time, whether Fixture_Mode
 * is on and then shows the FixtureBadge (Req 24.7).
 */
export async function Shell({
  surface,
  current,
  modeAt = "request",
  children,
}: {
  surface: SurfaceName;
  /** The nav item of the current screen, marked with `aria-current="page"`. */
  current?: NavKey;
  /**
   * When the FixtureBadge is decided. `"request"` (default) reads the environment of the running server, which makes
   * the page dynamic. `"build"` reads it while the page is prerendered, so Home and How it works stay static; a
   * server that runs with READER_FIXTURES=1 must then have been built with it too.
   */
  modeAt?: "build" | "request";
  children: ReactNode;
}) {
  const fixtures = modeAt === "build" ? buildTimeFixtureMode() : await serverFixtureMode();
  return (
    <Surface surface={surface}>
      <div className={styles.frame}>
        {fixtures === "on" ? <FixtureBadge /> : null}
        <a className={styles.skip} href="#main">
          Skip to content
        </a>
        <header className={styles.header}>
          <div className={`wrap ${styles.bar}`}>
            <Link href="/" className={styles.brand}>
              <span>
                The <em>Previous</em> Occupants
              </span>
            </Link>
            <nav aria-label="Primary">
              <ul className={styles.nav}>
                {NAV.map((item) => (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      className={styles.link}
                      aria-current={item.key === current ? "page" : undefined}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
        </header>
        <main id="main" tabIndex={-1} className={styles.main}>
          {children}
        </main>
        <Footer />
      </div>
    </Surface>
  );
}
