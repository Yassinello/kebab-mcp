import type { Metadata } from "next";
import LandingPage from "./landing/landing-page";
import { showcaseOnly } from "./landing/showcase-gate";
import { PRODUCT } from "@/core/constants/brand";

export const dynamic = "force-dynamic";

const LANDING_TITLE = "Doggybrain — Take your brain to go";
const LANDING_DESCRIPTION =
  "Doggybrain is your personal AI cockpit. One identity. One memory. One skills library. One set of connectors. Plugged into Claude, ChatGPT, Hermes, OpenClaw and the rest.";

export const metadata: Metadata = {
  metadataBase: new URL(PRODUCT.siteUrl),
  title: LANDING_TITLE,
  description: LANDING_DESCRIPTION,
  openGraph: {
    title: LANDING_TITLE,
    description: LANDING_DESCRIPTION,
    siteName: "Doggybrain",
  },
};

/**
 * `/`: the marketing landing on the showcase (`INSTANCE_MODE=showcase`, e.g.
 * doggybrain.ai). Anywhere else (real deployments, including fresh forks
 * that set no env var at all) `showcaseOnly()` redirects: to /config once
 * the instance has a token, to /welcome before. Local dev without a token
 * lands on /welcome too; set INSTANCE_MODE=showcase to preview the site.
 * /how-it-works and /manifesto follow the same rule.
 */
export default async function HomePage() {
  await showcaseOnly();
  return <LandingPage />;
}
