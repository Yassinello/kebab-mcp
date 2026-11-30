import { PRODUCT } from "@/core/constants/brand";

/** "Adopt him, free": the set-up guide, whose first step is the Vercel button. */
export const ADOPT_HREF = "/how-it-works#set-up";

export const LICENSE_URL = `${PRODUCT.repoUrl}/blob/main/LICENSE`;

/** Which public page is showing (marks its link as the current page). */
export type SitePage = "home" | "how-it-works" | "manifesto";

/** The two site pages of the top navigation (GitHub is added after them). */
export const SITE_PAGES = [
  { page: "how-it-works", label: "How it works", href: "/how-it-works" },
  { page: "manifesto", label: "Manifesto", href: "/manifesto" },
] as const satisfies readonly { page: SitePage; label: string; href: string }[];
