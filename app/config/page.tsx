import { PRODUCT } from "@/core/constants/brand";
import { AppShell } from "../sidebar";
import { BUTTON } from "../components/buttons";
import { getInstanceConfigAsync } from "@/core/config";
import { resolveRegistryAsync } from "@/core/registry";
import { getRecentLogs } from "@/core/logging";
import { isFirstRunMode, rehydrateBootstrapAsync, getBootstrapAuthToken } from "@/core/first-run";
import { loadDocs } from "@/core/docs";
import { getDisabledTools } from "@/core/tool-toggles";
import { ConfigTabs } from "./tabs";
import {
  CONNECT_CLIENT_HREF,
  legacyConfigRedirect,
  resolveSettingsSection,
  resolveTab,
} from "./tab-aliases";
import { DryRunBanner } from "./dry-run-banner";
import { DestructiveVarsBanner } from "./banner";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import packageJson from "../../package.json";
import { getConfig } from "@/core/config-facade";

export const dynamic = "force-dynamic";

function asString(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

const PAGE_META: Record<string, { title: string; subtitle: string }> = {
  overview: {
    title: "Overview",
    subtitle: "What your assistants are doing, and what every AI client knows about you.",
  },
  profile: {
    title: "About you",
    subtitle: "What your AI clients know about you, so you never have to repeat it.",
  },
  profiles: {
    title: "Profiles",
    subtitle: "The role each AI plays for you, what it may use, and what it asks you first.",
  },
  memory: {
    title: "Memory",
    subtitle: "Your notes, your facts, and how your AI clients find them.",
  },
  inbox: {
    title: "Inbox",
    subtitle: "What your assistants are waiting for: actions to approve and proposed changes.",
  },
  connectors: {
    title: "Connectors",
    subtitle: "The services your AI clients can use: turn them on, add credentials, test them.",
  },
  skills: {
    title: "Skills",
    subtitle: "Your personal skills library — one place, every AI client.",
  },
  activity: {
    title: "Activity",
    subtitle: "What each AI client did, and what came of it.",
  },
  devices: {
    title: "AI clients",
    subtitle: "The AI apps that can reach your hub: connect, rename, rotate, revoke.",
  },
  settings: {
    title: "Settings",
    subtitle: `Your details, storage, health and help for ${PRODUCT.name}.`,
  },
};

/**
 * C1.1: public origin of this instance, for the MCP endpoint shown in the
 * dashboard. KEBAB_PUBLIC_URL wins; otherwise the host the browser used
 * (so a server on port 4800, behind a proxy or on a custom domain shows
 * its real address), then VERCEL_URL, then the dev default.
 */
async function requestBaseUrl(): Promise<string> {
  const override = getConfig("KEBAB_PUBLIC_URL")?.trim();
  if (override) {
    try {
      return new URL(override).origin;
    } catch {
      // fall through to the request host
    }
  }
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0]?.trim();
  if (host && /^[a-z0-9.\-:[\]]+$/i.test(host)) {
    const fwdProto = (h.get("x-forwarded-proto") ?? "").split(",")[0]?.trim();
    const local = /^(localhost|127\.|\[::1\])/i.test(host);
    const proto = fwdProto === "http" || fwdProto === "https" ? fwdProto : local ? "http" : "https";
    return `${proto}://${host}`;
  }
  const vercelUrl = getConfig("VERCEL_URL");
  return vercelUrl ? `https://${vercelUrl}` : "http://localhost:3000";
}

export default async function ConfigPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  // Simplification 2026-11: Tools, Playground, Health, Storage,
  // Documentation and Logs are sections of Settings now; their old links
  // (and the C1.5 ?tab=settings&sub=devices|storage links) land there.
  const legacy = legacyConfigRedirect(params);
  if (legacy) redirect(legacy);
  // UX audit 2026-11: ?tab=proposals opens the Inbox, ?tab=approvals the
  // Activity log; ?tab=clients is the AI clients page (?tab=devices).
  const rawTab = typeof params.tab === "string" ? params.tab : undefined;
  const tab = resolveTab(rawTab);
  const section = tab === "settings" ? resolveSettingsSection(asString(params.section)) : null;
  const meta = PAGE_META[tab] || PAGE_META.overview || { title: "Dashboard", subtitle: "" };
  const config = await getInstanceConfigAsync();

  // Tenant scoping: read from cookie (set by admin) or query param.
  // Validate that the tenant was deliberately configured (env var exists)
  // to prevent unauthenticated tenant impersonation.
  const cookieStore = await cookies();
  const rawTenantId = cookieStore.get("mymcp-tenant")?.value || asString(params.tenant) || null;
  const tenantId =
    rawTenantId && getConfig(`MCP_AUTH_TOKEN_${rawTenantId.toUpperCase()}`) ? rawTenantId : null;

  // PERF-01: lazy resolve. RSC frame is already async; cost-free to await.
  const registry = await resolveRegistryAsync();
  const logs = getRecentLogs(100);

  // Phase 53 / OBS-06: discover tenant IDs for the Health tab selector.
  // Convention (Phase 48): each tenant has its own MCP_AUTH_TOKEN_<UPPER>
  // env var. Suffix after `MCP_AUTH_TOKEN_` (lowercased) = tenantId.
  // Scoped admins pass an empty list — TenantSelector renders null for
  // them regardless.
  const tenantIds = Object.keys(process.env)
    .filter((k) => k.startsWith("MCP_AUTH_TOKEN_"))
    .map((k) => k.slice("MCP_AUTH_TOKEN_".length).toLowerCase())
    .filter((id) => id.length > 0)
    .sort();

  const enabled = registry.filter((p) => p.enabled);
  const totalTools = enabled.reduce((s, p) => s + p.manifest.tools.length, 0);

  const baseUrl = await requestBaseUrl();

  const connectorSummaries = registry.map((p) => ({
    id: p.manifest.id,
    label: p.manifest.label,
    description: p.manifest.description,
    enabled: p.enabled,
    reason: p.reason,
    toolCount: p.manifest.tools.length,
    requiredEnvVars: p.manifest.requiredEnvVars,
    guide: p.manifest.guide,
    core: p.manifest.core,
    tools: p.manifest.tools.map((t) => ({
      name: t.name,
      description: t.description,
      deprecated: t.deprecated,
      destructive: t.destructive,
      ...(t.destructive && t.effect ? { effect: t.effect } : {}),
    })),
  }));

  // Dry-run mode: instance has no MCP_AUTH_TOKEN. The user reached this page
  // via the /welcome claim cookie (checkAdminAuth's isClaimer bypass) and is
  // exploring before minting a token.
  //
  // Edge middleware (proxy.ts) rehydrates the Edge-side cache, but Server
  // Components run in Node, where bootstrapAuthTokenCache is separate. On a
  // cold Node lambda whose Edge sibling already warmed up, isFirstRunMode()
  // would falsely return true even though the token lives in Upstash KV.
  // Calling rehydrateBootstrapAsync() before the check pulls KV → Node-side
  // cache. The function is idempotent and short-circuits if KV is already
  // mirrored to module state, so warm lambdas pay zero cost.
  await rehydrateBootstrapAsync();
  const dryRunMode = isFirstRunMode();

  const vaultEnabled = registry.some((p) => p.manifest.id === "vault" && p.enabled);
  // Documentation content is loaded only for the Settings → Documentation
  // section. Keeps cold-start cost and payload off every other view.
  const docs = section === "documentation" ? loadDocs() : [];
  // Token presence is exposed (so the Reveal button knows what to show)
  // but the value itself is fetched on click via /api/config/auth-token,
  // never serialized into the page payload.
  // Mirror /api/config/auth-token's resolution order: env/KV-credential
  // MCP_AUTH_TOKEN first, then the welcome-minted bootstrap token. Without
  // the bootstrap fallback, zero-config (welcome-flow) instances rendered an
  // empty MCP-install panel even though the endpoint accepts the bootstrap
  // token. rehydrateBootstrapAsync() above has already populated the cache.
  const hasAuthToken =
    !!(getConfig("MCP_AUTH_TOKEN") || "").split(",")[0]?.trim() || !!getBootstrapAuthToken();
  const version = packageJson.version;
  const commitSha = getConfig("VERCEL_GIT_COMMIT_SHA")?.slice(0, 8) || undefined;

  // RSC-01: Fetch disabled tools server-side so the Tools tab renders
  // instantly without a loading spinner / client-side fetch.
  const disabledToolsSet = await getDisabledTools();
  const disabledTools = Array.from(disabledToolsSet);

  // Wide content area for tabs that benefit from it: documentation needs
  // room for the TOC + reading column; tools is dense with banners.
  const wide = tab === "settings" || tab === "memory";

  return (
    <AppShell
      title={meta.title}
      subtitle={meta.subtitle}
      displayName={config.displayName}
      wide={wide}
      actions={
        // Redesign 2026-11: the one primary of the AI clients page.
        tab === "devices" && !tenantId ? (
          <a href={CONNECT_CLIENT_HREF} className={BUTTON.primary}>
            Connect an AI client
          </a>
        ) : undefined
      }
    >
      <DestructiveVarsBanner />
      {dryRunMode && <DryRunBanner />}
      <ConfigTabs
        activeTab={tab}
        settingsSection={section ?? "general"}
        connectors={connectorSummaries}
        totalTools={totalTools}
        enabledCount={enabled.length}
        logs={logs}
        baseUrl={baseUrl}
        config={config}
        docs={docs}
        vaultEnabled={vaultEnabled}
        hasAuthToken={hasAuthToken}
        version={version}
        commitSha={commitSha}
        tenantId={tenantId}
        disabledTools={disabledTools}
        tenantIds={tenantIds}
      />
    </AppShell>
  );
}
