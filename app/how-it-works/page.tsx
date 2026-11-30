import type { Metadata } from "next";
import { getGitHubStars } from "../landing/github-stars";
import { showcaseOnly } from "../landing/showcase-gate";
import { SiteShell } from "../landing/site-shell";
import DocsNav from "./docs-nav";
import h from "./how-it-works.module.css";
import { PartSetUp } from "./part-setup";
import { PartTrust } from "./part-trust";
import { PartUnderstand } from "./part-understand";
import { PartUse } from "./part-use";
import { Cesar } from "./ui";
import { PRODUCT } from "@/core/constants/brand";

export const dynamic = "force-dynamic";

const TITLE = "How it works — Doggybrain";
const DESCRIPTION =
  "The Doggybrain guide: the architecture, a 10-minute set-up on Vercel and Upstash free plans, connecting Claude, ChatGPT and coding tools, every page of the dashboard, profiles and approvals, privacy and security.";

export const metadata: Metadata = {
  metadataBase: new URL(PRODUCT.siteUrl),
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/how-it-works" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/how-it-works",
    siteName: PRODUCT.name,
    type: "article",
  },
};

/**
 * /how-it-works: the public guide, and the user documentation (the
 * dashboard's "Help & docs" opens it). One page with anchors, in four
 * parts: Understand, Set up, Use it, Trust (./sections.ts). Screenshots
 * come from a demo instance (./shots.ts).
 */
export default async function HowItWorksPage() {
  await showcaseOnly();
  const stars = await getGitHubStars();
  return (
    <SiteShell page="how-it-works" stars={stars}>
      <div className={h.docs}>
        <aside className={h.side}>
          <DocsNav />
        </aside>

        <article className={h.content}>
          <header className={h.hero}>
            <p className={h.kicker}>How it works</p>
            <h1>One brain. Every AI client. On your leash.</h1>
            <p className={h.lede}>
              The whole guide on one page: how Doggybrain fits together, how to set it up in about
              ten minutes, and how to use every page of your dashboard. For developers, the{" "}
              <a href={`${PRODUCT.repoUrl}#readme`}>documentation on GitHub</a> goes deeper.
            </p>
            <ul className={h.jump} aria-label="Start here">
              <li>
                <a href="#in-one-minute">New here? Start with the minute</a>
              </li>
              <li>
                <a href="#set-up">Ready? Set it up</a>
              </li>
              <li>
                <a href="#overview">Already in? The user guide</a>
              </li>
            </ul>
            <Cesar says="Sit. Read this first." />
          </header>

          <PartUnderstand />
          <PartSetUp />
          <PartUse />
          <PartTrust />
        </article>
      </div>
    </SiteShell>
  );
}
