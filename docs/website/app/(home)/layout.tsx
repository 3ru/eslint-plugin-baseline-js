import localFont from "next/font/local";
import type { ReactNode } from "react";
import styles from "./landing.module.css";

const instrument = localFont({
  src: "./fonts/instrument-sans.woff2",
  weight: "400 700",
  display: "swap",
  variable: "--lp-font",
});

const display = localFont({
  src: "./fonts/space-grotesk.woff2",
  weight: "300 700",
  display: "swap",
  variable: "--lp-display",
});

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className={`${styles.page} ${instrument.variable} ${display.variable}`}>{children}</div>
  );
}
