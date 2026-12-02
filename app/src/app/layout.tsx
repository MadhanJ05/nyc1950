import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter_Tight, Instrument_Serif } from "next/font/google";
import type { ReactNode } from "react";
import { siteBase } from "../lib/ui/siteBase";
import "./styles/tokens.css";
import "./styles/base.css";

// Self-hosted at build time by next/font: no request to a font host at runtime.
const display = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-display",
});

const text = Inter_Tight({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-text",
});

const data = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-data",
});

export const metadata: Metadata = {
  metadataBase: siteBase(process.env),
  title: {
    default: "1950 New York",
    template: "%s · 1950 New York",
  },
  description:
    "New York City in 1950: every street under its 1950 name, the 1951 aerial survey, 1939–41 photographs of its buildings, its lost landmarks and, in Manhattan, the 1950 census.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${text.variable} ${data.variable}`}>
      <body>{children}</body>
    </html>
  );
}
