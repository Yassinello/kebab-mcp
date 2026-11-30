import type { Metadata } from "next";
import { Dog } from "../landing/art";
import { signatureFont } from "../landing/fonts";
import { getGitHubStars } from "../landing/github-stars";
import { showcaseOnly } from "../landing/showcase-gate";
import { ADOPT_HREF } from "../landing/site-links";
import { SiteShell } from "../landing/site-shell";
import { MANIFESTO, MANIFESTO_TITLE, SIGNATURE } from "./manifesto-text";
import m from "./manifesto.module.css";
import { PRODUCT } from "@/core/constants/brand";

export const dynamic = "force-dynamic";

const TITLE = "Manifesto — Doggybrain";
const DESCRIPTION =
  "Why Doggybrain exists: AI runtimes change every few months, your brain should stay. One identity, one memory, one skills library on your own account, for every AI client.";

export const metadata: Metadata = {
  metadataBase: new URL(PRODUCT.siteUrl),
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/manifesto" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/manifesto",
    siteName: PRODUCT.name,
    type: "article",
  },
};

export default async function ManifestoPage() {
  await showcaseOnly();
  const stars = await getGitHubStars();
  return (
    <SiteShell page="manifesto" stars={stars} className={signatureFont.variable}>
      <article className={m.page}>
        <header className={m.head}>
          <p className={m.kicker}>Manifesto</p>
          <h1>{MANIFESTO_TITLE}</h1>
        </header>
        <div className={m.body}>
          {MANIFESTO.map((b, i) =>
            b.kind === "quote" ? (
              <blockquote key={i} className={m.quote}>
                <p>{b.text}</p>
              </blockquote>
            ) : (
              <p key={i}>{b.text}</p>
            )
          )}
        </div>
        <footer className={m.sign}>
          <p className={m.signature} data-testid="signature">
            {SIGNATURE.name}
          </p>
          <svg className={m.flourish} viewBox="0 0 240 24" aria-hidden="true">
            <path d="M4 16 C60 4 120 22 170 12 S226 6 236 10" />
          </svg>
          <p className={m.role}>{SIGNATURE.role}</p>
        </footer>
        <div className={m.end}>
          <div className={m.dog} aria-hidden="true">
            <Dog />
          </div>
          <a className={m.cta} href={ADOPT_HREF}>
            Adopt him, free
          </a>
          <a className={m.more} href="/how-it-works">
            See how it works
          </a>
        </div>
      </article>
    </SiteShell>
  );
}
