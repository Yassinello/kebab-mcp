import { headers } from "next/headers";
import { PRODUCT } from "@/core/constants/brand";
import { DoggybrainLogo } from "../../components/doggybrain-logo";
import {
  OAuthError,
  isCustomSchemeRedirect,
  readAuthorizeParams,
  validateAuthorize,
} from "@/core/oauth";
import { findOAuthDeviceByClientId, type OAuthDeviceSettings } from "@/core/devices";
import { getConfig } from "@/core/config-facade";
import { AuthorizeForm } from "./authorize-form";
import { consentProfileOf, loadConsentProfiles, type ConsentProfile } from "./consent-profiles";

export const dynamic = "force-dynamic";

/**
 * Kebab House phase 1 (OAU-06) — OAuth consent page. Owner-only: the edge
 * proxy gates it like /config. Client and redirect errors are shown here
 * and never redirected (the redirect target is not trusted yet).
 *
 * Profiles v3 (spec §6.2): the owner picks the profile the client connects
 * with — the client's current one on a re-consent, else `default`.
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string") sp.set(k, v);

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const override = getConfig("KEBAB_PUBLIC_URL")?.trim();
  const origin = override ? new URL(override).origin : `${proto}://${host}`;

  let error: string | null = null;
  let client: {
    name: string;
    id: string;
    redirectTarget: string;
    redirectIsApp: boolean;
    kind: string;
  } | null = null;
  try {
    const v = await validateAuthorize(readAuthorizeParams(sp), origin);
    // Audit 2026-11 (A3): a native app's own scheme (cursor://…) opens an
    // app on this computer — show the whole target, not just a host.
    const redirectIsApp = isCustomSchemeRedirect(v.redirect_uri);
    client = {
      name: v.client.client_name,
      id: v.client.client_id,
      redirectTarget: redirectIsApp ? v.redirect_uri : new URL(v.redirect_uri).host,
      redirectIsApp,
      kind: v.client.kind,
    };
  } catch (err) {
    error = err instanceof OAuthError ? err.message : "Invalid authorization request.";
  }

  const profiles: ConsentProfile[] = client ? await loadConsentProfiles() : [];
  // Re-authorization: preselect the profile of the client's existing device.
  let existing: OAuthDeviceSettings | null = null;
  if (client) {
    try {
      existing = await findOAuthDeviceByClientId(client.id);
    } catch {
      existing = null;
    }
  }
  const existingProfileId = existing ? await consentProfileOf(existing.id) : null;

  return (
    <main className="min-h-screen bg-bg-app text-text flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md border border-border rounded-lg p-6 bg-bg-card">
        <p className="mb-4 flex items-center gap-2.5 font-display text-lg font-extrabold tracking-[-0.03em] text-text">
          <DoggybrainLogo size={30} />
          {PRODUCT.name}
        </p>
        {error || !client ? (
          <>
            <h1 className="text-xl font-extrabold tracking-[-0.02em] mb-2">
              This connection request is not valid
            </h1>
            <p className="text-sm text-text-dim">{error}</p>
            <p className="text-xs text-text-muted mt-4">
              Go back to your AI client and try adding the connector again.
            </p>
          </>
        ) : (
          <AuthorizeForm
            query={sp.toString()}
            clientName={client.name}
            clientId={client.id}
            clientKind={client.kind}
            redirectTarget={client.redirectTarget}
            redirectIsApp={client.redirectIsApp}
            profiles={profiles}
            existing={existing ? { label: existing.label, profileId: existingProfileId } : null}
          />
        )}
      </div>
    </main>
  );
}
