import type { Metadata } from "next";
import { HowItWorksView } from "@/components/HowItWorks/HowItWorks";
import { Shell } from "@/components/Shell/Shell";
import { loadBaselineFigures } from "@/lib/content/baselines";

export const metadata: Metadata = { title: "How it works" };

// Static. The accuracy figures are read from the Baseline_Files at build time (requirement 19.2); a missing figure throws, so
// the build fails instead of printing a page without it.
export default async function HowItWorks() {
  const figures = await loadBaselineFigures();
  return (
    <Shell surface="paper" current="how-it-works" modeAt="build">
      <HowItWorksView figures={figures} />
    </Shell>
  );
}
