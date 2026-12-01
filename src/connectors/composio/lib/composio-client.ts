import { Composio } from "@composio/core";
import { getConfig } from "@/core/config-facade";
import { TenantKeyedCache, credentialFingerprint } from "@/core/tenant-cache";

// F-2 (2026-11 audit): one client per tenant and API key — a single slot
// handed tenant A's Composio key to tenant B on a warm instance.
const clients = new TenantKeyedCache<Composio>(32);

export function getComposioClient(): Composio {
  const apiKey = getConfig("COMPOSIO_API_KEY");
  if (!apiKey) throw new Error("COMPOSIO_API_KEY not configured");
  return clients.getOrCreate([credentialFingerprint(apiKey)], () => new Composio({ apiKey }));
}

export async function executeAction(
  actionName: string,
  params: Record<string, unknown>,
  connectedAccountId?: string
): Promise<string> {
  const composio = getComposioClient();
  const body: Record<string, unknown> = { ...params };
  if (connectedAccountId) {
    body.connectedAccountId = connectedAccountId;
  }
  const result = await composio.tools.execute(actionName, body);

  if (typeof result === "string") return result;
  return JSON.stringify(result, null, 2);
}

export async function listAvailableActions(appName: string): Promise<string[]> {
  const composio = getComposioClient();
  const tools = await composio.tools.get("default", { toolkits: [appName] });
  return (tools as unknown as { slug?: string }[]).map((t) => t.slug || "").filter(Boolean);
}
