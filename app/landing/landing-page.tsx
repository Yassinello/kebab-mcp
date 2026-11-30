import { headers } from "next/headers";
import { wix } from "./fonts";
import { getGitHubStars } from "./github-stars";
import { Walk } from "./walk";

/**
 * The public homepage of the showcase (`INSTANCE_MODE=showcase`): "The Walk".
 * Reads the request's CSP nonce so the tiny before-paint script that picks
 * the layout (live street or vertical fallback) is allowed to run.
 */
export default async function LandingPage() {
  const [h, stars] = await Promise.all([headers(), getGitHubStars()]);
  const nonce = h.get("x-nonce") ?? undefined;
  return <Walk className={wix.variable} nonce={nonce} stars={stars} />;
}
