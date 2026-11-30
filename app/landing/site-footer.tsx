import { LICENSE_URL, SITE_PAGES } from "./site-links";
import st from "./site.module.css";
import { PRODUCT } from "@/core/constants/brand";

/** The footer of every public page. */
export function SiteFooter() {
  const links = [
    ...SITE_PAGES.map((p) => ({ label: p.label, href: p.href })),
    { label: "GitHub", href: PRODUCT.repoUrl },
    { label: "License (AGPL-3.0)", href: LICENSE_URL },
  ];
  return (
    <footer className={st.footer}>
      <div className={st.footerIn}>
        <p className={st.footerName}>
          <b>{PRODUCT.name}</b>
          <span>Take your brain to go. Open source, on your own account.</span>
        </p>
        <nav aria-label="Footer">
          <ul className={st.footerLinks}>
            {links.map((l) => (
              <li key={l.label}>
                <a href={l.href}>{l.label}</a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
