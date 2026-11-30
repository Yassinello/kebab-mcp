import { UPSTREAM_FULL_NAME } from "@/core/constants/brand";

/** Below this, the header shows "GitHub" alone (owner decision). */
export const STARS_SHOWN_FROM = 100;

/** How long a star count is reused before GitHub is asked again (seconds). */
const REVALIDATE_SECONDS = 6 * 60 * 60;

/**
 * The repository's star count, from the public GitHub API, cached in the
 * Next data cache for six hours (one unauthenticated call per period, far
 * under the 60-per-hour limit). Any failure (offline build, rate limit,
 * slow answer, odd payload) gives `null`: the header then shows "GitHub"
 * without a number.
 */
export async function getGitHubStars(): Promise<number | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${UPSTREAM_FULL_NAME}`, {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { stargazers_count?: unknown };
    const n = data.stargazers_count;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch {
    return null;
  }
}

/** The label shown next to "GitHub": `null` under the threshold, "1.2k" style above. */
export function formatStars(stars: number | null | undefined): string | null {
  if (stars == null || stars < STARS_SHOWN_FROM) return null;
  if (stars < 1000) return String(stars);
  const k = stars / 1000;
  return `${k >= 10 ? Math.floor(k) : Math.floor(k * 10) / 10}k`;
}
