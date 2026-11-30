/**
 * AGT-07 — GET /api/admin/approvals: the approval index for the Approvals
 * tab (admin, root scope only).
 *
 * → { pending: [entry + approvalUrl + preview?], history: [entry] }
 *
 * An entry is METADATA only (tool, device, tenant, dates, status — never
 * the message text, src/core/approvals.ts). The signed decision link of a
 * pending preview is built here, for the owner: an agent never receives it
 * for a transport-gated tool (AGT-02). Deciding still happens behind the
 * browser-session pipeline of POST /api/approvals/<id> (from /approve/<id>
 * or the Inbox card, both with the link signature).
 *
 * U1 / Inbox (UX audit 2026-11): a PENDING entry also carries `preview` —
 * the recipient and the exact text the owner is asked to approve, read from
 * the preview record itself (what /approve/<id> shows to the same admin).
 * It is absent once the preview is gone (expired, rejected, consumed).
 * History entries never carry it.
 *
 * Profiles v3 (review): every entry (pending and history) also carries who
 * asked and what kind of action it is, so the Inbox can group the sends
 * apart from the other approvals:
 *   - `profileName`: the requester's profile (as it was at request time,
 *     else the profile its client uses now), or null;
 *   - `clientLabel`: the client's name in Doggybrain (its label), or null;
 *   - `clientName`: the app it said it was (OAuth client name, clientInfo
 *     or User-Agent), or null;
 *   - `toolTitle`: the tool's human title (as the permission grid shows
 *     it), or null for a tool the registry no longer knows;
 *   - `effect`: "outbound" (reaches other people) | "external" | "memory" |
 *     "open" | "read" — the tool's class (src/core/tool-access.ts), "open"
 *     for a tool the registry no longer knows.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import { getCurrentTenantId, runWithTenant } from "@/core/request-context";
import {
  buildApprovalUrl,
  getPreview,
  listApprovalIndex,
  type ApprovalIndexEntry,
} from "@/core/approvals";
import { toMsg } from "@/core/error-utils";
import { listBoundDevices, listBrainProfiles, registryTools } from "@/core/brain-profiles";
import { readSeenClients } from "@/core/client-seen";
import { assistClassOf } from "@/core/tool-access";
import { toolTitle } from "@/core/tool-annotations";

type ApprovalEffect = "outbound" | "external" | "memory" | "open" | "read";

interface Requester {
  profileName: string | null;
  clientLabel: string | null;
  clientName: string | null;
  toolTitle: string | null;
  effect: ApprovalEffect;
}

/**
 * Who asked, and the tool's class, for each entry. Best effort: a part that
 * cannot be read is null (the card still shows the tool and the link).
 */
async function requesterResolver(): Promise<(e: ApprovalIndexEntry) => Promise<Requester>> {
  const [tools, bound, profiles] = await Promise.all([
    registryTools().catch(() => []),
    listBoundDevices().catch(() => []),
    listBrainProfiles().catch(() => []),
  ]);
  const effects = new Map<string, ApprovalEffect>(
    tools.map((t) => [t.tool.name, assistClassOf(t.tool).effect ?? "read"])
  );
  const titles = new Map(tools.map((t) => [t.tool.name, toolTitle(t.tool)]));
  const devices = new Map(bound.map((d) => [d.deviceId, d]));
  const profileNames = new Map(profiles.map((p) => [p.id, p.name]));
  const seen = new Map<string, Promise<string | null>>();
  const seenName = (deviceId: string) => {
    let p = seen.get(deviceId);
    if (!p) {
      p = readSeenClients(deviceId)
        .then((list) => list[0]?.name ?? null)
        .catch(() => null);
      seen.set(deviceId, p);
    }
    return p;
  };
  return async (e) => {
    const device = e.deviceId ? devices.get(e.deviceId) : undefined;
    return {
      profileName: e.profileName ?? (device ? (profileNames.get(device.profileId) ?? null) : null),
      clientLabel: device?.label ?? e.requestedBy ?? null,
      clientName:
        e.clientName ?? device?.clientName ?? (e.deviceId ? await seenName(e.deviceId) : null),
      toolTitle: titles.get(e.tool) ?? null,
      effect: effects.get(e.tool) ?? "open",
    };
  };
}

/** What the owner is asked to approve, from the preview record (or null). */
async function previewOf(
  e: ApprovalIndexEntry
): Promise<{ account: string | null; recipient: string; text: string | null } | null> {
  try {
    const read = () => getPreview(e.id);
    const rec = await (e.tenant ? runWithTenant(e.tenant, read) : read());
    if (!rec) return null;
    const { account, recipient, text } = rec.summary;
    return { account, recipient, text };
  } catch {
    // silent-swallow-ok: the card falls back to the decision link.
    return null;
  }
}

async function getHandler(): Promise<Response> {
  if (getCurrentTenantId() !== null) {
    return NextResponse.json({ error: "root_only" }, { status: 403 });
  }
  try {
    const [entries, requesterOf] = await Promise.all([listApprovalIndex(), requesterResolver()]);
    const pending = await Promise.all(
      entries
        .filter((e) => e.status === "pending" || e.status === "approved")
        .map(async (e) => {
          const preview = e.status === "pending" ? await previewOf(e) : null;
          return {
            ...e,
            ...(await requesterOf(e)),
            approvalUrl: await buildApprovalUrl(e.id, e.tenant),
            ...(preview ? { preview } : {}),
          };
        })
    );
    const history = await Promise.all(
      entries
        .filter((e) => e.status !== "pending" && e.status !== "approved")
        .map(async (e) => ({ ...e, ...(await requesterOf(e)) }))
    );
    return NextResponse.json({ pending, history }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: "approvals_unavailable", message: toMsg(err) },
      { status: 503 }
    );
  }
}

export const GET = withAdminAuth(getHandler);
