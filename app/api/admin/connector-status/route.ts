/**
 * UX audit 2026-11 (U22, U24) — GET /api/admin/connector-status: one status
 * per connector, shared by the Connectors and Health tabs, and what an
 * unattended assistant (access `assist`) can do with each connector.
 *
 * → {
 *     approvalMode: "link" | "confirm",
 *     connectors: [{
 *       id, label, enabled, core,
 *       health: { state, reason?, checkedAt? },          // src/core/connector-status.ts
 *       assistant: { capability, listOnly, ownFolder },
 *       tools: [{ name, effect, egress, assist }]        // effect: "read" | ToolEffect
 *     }]
 *   }
 *
 * The status reads the latest deep health sample (`GET /api/health?deep=1`,
 * tenant-scoped like /api/admin/health-history). The assistant columns are
 * derived from each tool's declared effect / egress / approval with the
 * same rules as the access gate (src/core/tool-access.ts). Admin only.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { resolveRegistryAsync, loadConnectorManifest } from "@/core/registry";
import { getApprovalMode } from "@/core/approvals";
import { getContextKVStore } from "@/core/request-context";
import { kvScanAll } from "@/core/kv-store";
import { assistClassOf } from "@/core/tool-access";
import {
  assistToolClass,
  connectorAssistAccess,
  connectorHealth,
  type HealthCheck,
  type HealthReason,
} from "@/core/connector-status";
import type { ToolDefinition } from "@/core/types";
import { toMsg } from "@/core/error-utils";

interface StoredSample {
  ts: number;
  connectors: Record<string, { ok: boolean; reason?: HealthReason }>;
}

/** The newest deep health sample of this tenant, or null. */
async function latestSample(): Promise<StoredSample | null> {
  const kv = getContextKVStore();
  const keys = await kvScanAll(kv, "health:sample:*");
  let best: { key: string; ts: number } | null = null;
  for (const key of keys) {
    const ts = Number(key.slice("health:sample:".length));
    if (Number.isFinite(ts) && (!best || ts > best.ts)) best = { key, ts };
  }
  if (!best) return null;
  try {
    const raw = await kv.get(best.key);
    const parsed = raw ? (JSON.parse(raw) as StoredSample) : null;
    return parsed && typeof parsed.ts === "number" && parsed.connectors ? parsed : null;
  } catch {
    // silent-swallow-ok: an unreadable sample means "no check yet".
    return null;
  }
}

async function toolsOf(id: string, loaded: readonly ToolDefinition[]): Promise<ToolDefinition[]> {
  if (loaded.length > 0) return [...loaded];
  // Disabled connectors carry a stub manifest: load the real one to say
  // what an assistant could do once it is set up.
  try {
    return [...((await loadConnectorManifest(id))?.tools ?? [])];
  } catch {
    // silent-swallow-ok: a manifest that fails to load lists no tool.
    return [];
  }
}

async function getHandler(): Promise<Response> {
  try {
    const approvalMode = getApprovalMode();
    const [registry, sample] = await Promise.all([
      resolveRegistryAsync(),
      latestSample().catch(() => null),
    ]);
    const connectors = await Promise.all(
      registry.map(async (p) => {
        const tools = await toolsOf(p.manifest.id, p.manifest.tools);
        const classified = tools.map((t) => {
          const cls = assistClassOf(t);
          return {
            name: t.name,
            effect: cls.effect ?? "read",
            egress: cls.egress,
            assist: assistToolClass(t, approvalMode),
          };
        });
        const s = sample?.connectors[p.manifest.id];
        const check: HealthCheck | null =
          s && sample ? { ok: s.ok, reason: s.reason, at: sample.ts } : null;
        return {
          id: p.manifest.id,
          label: p.manifest.label,
          enabled: p.enabled,
          core: p.manifest.core === true,
          health: connectorHealth({ enabled: p.enabled, reason: p.reason, checks: [check] }),
          assistant: connectorAssistAccess(classified.map((t) => t.assist)),
          tools: classified,
        };
      })
    );
    return NextResponse.json(
      { approvalMode, connectors },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: "connector_status_unavailable", message: toMsg(err) },
      { status: 503 }
    );
  }
}

export const GET = withAdminAuth(getHandler);
