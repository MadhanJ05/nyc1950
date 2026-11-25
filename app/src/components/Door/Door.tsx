import Link from "next/link";
import styles from "./Door.module.css";

/**
 * A door from Home to an Exhibition_Page (Req 18.9): the neighborhood name in oxblood on a paper card, the city, and one
 * sourced sentence of the page text. The whole card is the link.
 */
export function Door({ href, name, city, sentence }: { href: string; name: string; city: string; sentence: string }) {
  return (
    <Link href={href} className={styles.door}>
      <span className="label">{city}</span>
      <span className={styles.doorName}>{name}</span>
      <span className={styles.sentence}>{sentence}</span>
    </Link>
  );
}
