import { redirect } from "next/navigation";
import { getConfig } from "@/core/config-facade";
import { isFirstRunMode, rehydrateBootstrapAsync } from "@/core/first-run";

/**
 * The public site (/, /how-it-works, /manifesto) only exists on the
 * showcase (`INSTANCE_MODE=showcase`, doggybrain.ai). On a real instance
 * every one of these routes behaves like `/` always has:
 *   - token present (setup done) → /config (the dashboard, admin-gated);
 *   - otherwise → /welcome to mint the token.
 * One rule for every public page, so a marketing page is never served from
 * someone's personal instance.
 *
 * Cold-lambda note: on Vercel the Node-side bootstrap cache is per process;
 * without `rehydrateBootstrapAsync()` a token living in KV would look
 * missing and a set-up instance would send its owner back to /welcome.
 * Same pattern as app/config/page.tsx — keep them in sync.
 */
export async function showcaseOnly(): Promise<void> {
  await rehydrateBootstrapAsync();
  if (getConfig("INSTANCE_MODE") === "showcase") return;
  // hasToken is true when the boot env has MCP_AUTH_TOKEN or the bootstrap
  // cache was populated from KV; isFirstRunMode() is its inverse.
  if (!isFirstRunMode()) redirect("/config");
  redirect("/welcome");
}
