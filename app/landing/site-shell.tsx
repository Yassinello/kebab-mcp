import type { ReactNode } from "react";
import { wix } from "./fonts";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import type { SitePage } from "./site-links";
import st from "./site.module.css";

/**
 * The frame of the public pages other than the home (which draws its own
 * street around the same header and footer): cream page, Wix Madefor,
 * the top navigation, the page, the footer.
 */
export function SiteShell({
  page,
  stars,
  className,
  children,
}: {
  page: Exclude<SitePage, "home">;
  stars: number | null;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={[st.site, wix.variable, className].filter(Boolean).join(" ")}>
      <a className={st.skip} href="#content">
        Skip to content
      </a>
      <SiteHeader page={page} stars={stars} />
      <main id="content" tabIndex={-1} className={st.main}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
