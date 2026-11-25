import type { ReactNode } from "react";
import { Grain } from "@/components/Grain/Grain";
import styles from "./Surface.module.css";

export type SurfaceName = "room" | "paper";

/**
 * One full-height surface: the Reading_Room (`room`, ink with the lamp vignette) or the Record_Surface
 * (`paper`). The colours, the vignette and the focus ring come from base.css through `data-surface`.
 */
export function Surface({ surface, children }: { surface: SurfaceName; children: ReactNode }) {
  return (
    <div className={styles.surface} data-surface={surface}>
      <Grain />
      {children}
    </div>
  );
}
