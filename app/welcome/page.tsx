import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isFirstRunMode, isBootstrapActive } from "@/core/first-run";
import { checkAdminAuth, extractToken, parseTokens } from "@/core/auth";
import { isManagedToken } from "@/core/managed-token";
import { WelcomeShell } from "./WelcomeShell";
import { getConfig } from "@/core/config-facade";

export const dynamic = "force-dynamic";

/**
 * Same rule as every admin route (A-01: ADMIN_AUTH_TOKEN, else the main key
 * only — never a device key), applied to this page's request.
 */
async function isAdminAuthed(): Promise<boolean> {
  const hdrs = await headers();
  const request = new Request("http://welcome.local/welcome", { headers: new Headers(hdrs) });
  if (!extractToken(request)) return false;
  return (await checkAdminAuth(request).catch(() => new Response(null, { status: 500 }))) === null;
}

export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string }>;
}) {
  const { preview } = await searchParams;
  const previewRequested = preview === "1";

  const alreadyInitialized = !isFirstRunMode() && !isBootstrapActive();

  // Preview mode: admin-gated, non-destructive. Re-renders /welcome against
  // the live instance with the real permanent token so the operator can
  // visually verify the flow without resetting state or invalidating clients.
  if (previewRequested) {
    const authed = await isAdminAuthed();
    if (!authed) {
      // Don't leak the preview surface to unauthed visitors — send them to
      // the normal redirect path. They can sign in at /config first.
      if (alreadyInitialized) redirect("/config");
    } else {
      // The main key: the first legacy token of the list (never a device key).
      const token = parseTokens(getConfig("MCP_AUTH_TOKEN")).find((t) => !isManagedToken(t)) ?? "";
      const hdrs = await headers();
      const host = hdrs.get("x-forwarded-host") || hdrs.get("host") || "";
      const proto = hdrs.get("x-forwarded-proto") || "https";
      const instanceUrl = host ? `${proto}://${host}` : "";
      return (
        <WelcomeShell
          initialBootstrap={false}
          previewMode
          previewToken={token}
          previewInstanceUrl={instanceUrl}
        />
      );
    }
  }

  if (alreadyInitialized) {
    redirect("/config");
  }

  // Sticky banner if recovery-reset is still on. Without this, users see
  // the wizard, click Generate, and end up with a token that the very
  // next cold lambda wipes — mysterious 503s afterwards. Make the
  // foot-gun visible BEFORE they spend time on the flow.
  const recoveryResetActive = getConfig("KEBAB_RECOVERY_RESET") === "1";

  return (
    <WelcomeShell
      initialBootstrap={isBootstrapActive()}
      recoveryResetActive={recoveryResetActive}
    />
  );
}
