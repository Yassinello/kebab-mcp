import { z } from "zod";
import { runActor } from "../lib/client";
import { safeFetch } from "@/core/safe-fetch";
import { toolUrlSafety } from "@/core/instance-origins";

export const APIFY_LINKEDIN_POST_ACTOR = "supreme_coder/linkedin-post";

const SHORTLINK_HOSTS = new Set(["lnkd.in", "www.lnkd.in"]);
const RESOLVE_TIMEOUT_MS = 10_000;

export const apifyLinkedinPostSchema = {
  url: z
    .string()
    .url()
    .describe(
      "LinkedIn post URL (https://www.linkedin.com/posts/...). lnkd.in short links are resolved automatically."
    ),
};

function isShortlink(url: string): boolean {
  try {
    return SHORTLINK_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Resolve an lnkd.in short link to its LinkedIn target. lnkd.in either
 * redirects (3xx) or serves an interstitial HTML page that embeds the
 * destination; handle both. Non-shortlinks are returned unchanged, and
 * any resolution failure falls back to the original URL.
 */
export async function resolveLinkedinShortlink(url: string): Promise<string> {
  if (!isShortlink(url)) return url;
  try {
    // SEC-08: hops are re-validated by the SSRF guard (was redirect:"follow").
    // AGT-05: no hop may land on this instance itself.
    const { response: res, finalUrl } = await safeFetch(
      url,
      {},
      { timeoutMs: RESOLVE_TIMEOUT_MS, maxRedirects: 5, urlSafety: toolUrlSafety() }
    );
    if (finalUrl && !isShortlink(finalUrl)) {
      await res.body?.cancel().catch(() => undefined);
      return finalUrl;
    }
    const html = await res.text();
    const match = html.match(/https?:\/\/(?:[a-z]+\.)?linkedin\.com\/[^"'<>\s]+/i);
    if (match) return match[0].replace(/&amp;/g, "&");
  } catch {
    // fall through — let the actor try the original URL
  }
  return url;
}

export async function handleApifyLinkedinPost(params: { url: string }) {
  const url = await resolveLinkedinShortlink(params.url);
  const items = await runActor(APIFY_LINKEDIN_POST_ACTOR, { urls: [url] });
  return {
    content: [{ type: "text" as const, text: JSON.stringify(items, null, 2) }],
  };
}
