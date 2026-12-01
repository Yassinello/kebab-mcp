import { DoggybrainLogo } from "../components/doggybrain-logo";
import { GitHubIcon } from "./github-icon";
import { formatStars } from "./github-stars";
import { ADOPT_HREF, SITE_PAGES, type SitePage } from "./site-links";
import SiteMenu from "./site-menu";
import st from "./site.module.css";
import { PRODUCT } from "@/core/constants/brand";

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

function NavLinks({ page, stars }: { page: SitePage; stars: number | null }) {
  const count = formatStars(stars);
  return (
    <ul className={st.links}>
      {SITE_PAGES.map((p) => (
        <li key={p.page}>
          <a href={p.href} aria-current={p.page === page ? "page" : undefined}>
            {p.label}
          </a>
        </li>
      ))}
      <li>
        <a href={PRODUCT.repoUrl} className={st.gh}>
          <GitHubIcon />
          GitHub
          {count && (
            <span className={st.stars}>
              <span aria-hidden="true">★ </span>
              {count}
              <span className={st.sr}> stars</span>
            </span>
          )}
        </a>
      </li>
    </ul>
  );
}

/**
 * The top navigation of every public page: logo, How it works, Manifesto,
 * GitHub (with the star count only from 100 stars) and "Adopt him, free".
 *
 * `overlay` (the home): fixed over the street, transparent, the CTA holds
 * César's leash (`data-w="hand"`, read by the walk engine). `solid` (the
 * other pages): sticky, on the cream page colour.
 * On a phone the links fold into a disclosure menu; the CTA stays visible.
 */
export function SiteHeader({
  page,
  stars,
  variant = "solid",
}: {
  page: SitePage;
  stars: number | null;
  variant?: "solid" | "overlay";
}) {
  return (
    <header className={cx(st.bar, variant === "overlay" ? st.overlay : st.solid)} data-site-bar="">
      <a href="/" className={st.brand} aria-current={page === "home" ? "page" : undefined}>
        <DoggybrainLogo size={52} />
        <span>{PRODUCT.name}</span>
      </a>
      <nav className={st.nav} aria-label="Main">
        <NavLinks page={page} stars={stars} />
      </nav>
      <a className={st.cta} href={ADOPT_HREF} data-w="hand">
        Adopt him, free
      </a>
      <SiteMenu>
        <NavLinks page={page} stars={stars} />
      </SiteMenu>
    </header>
  );
}
