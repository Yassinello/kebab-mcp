"use client";

/**
 * Inbox (UX audit 2026-11, chantier 2) — one outgoing action an assistant
 * prepared (a preview, AGT-02 / TRU-04), as a card: who asks, what, when,
 * and the exact text first. Profiles v3: also any call a profile puts under
 * "Needs approval" (the tool, its connector and its readable arguments). Approve / Refuse use the existing decision
 * route, POST /api/approvals/<id>, with the link signature of the signed
 * approval URL the Approvals route built for the owner — the same check
 * as on /approve/<id> (browser admin session, signature bound to the id
 * and tenant). Agent text is rendered as plain text.
 */
import { Cesar } from "../../components/cesar";
import { BUTTON } from "../../components/buttons";
import { useState } from "react";
import { deriveToolTitle } from "@/core/tool-annotations";
import { PlainText, when } from "./proposals";

export type ApprovalStatus = "pending" | "approved" | "consumed" | "rejected" | "expired";

export interface ApprovalItem {
  id: string;
  tool: string;
  deviceId: string | null;
  requestedBy: string | null;
  tenant: string | null;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  consumedAt?: number;
  approvalUrl?: string;
  preview?: { account: string | null; recipient: string; text: string | null };
  /** Profiles v3 — the profile of the client that asked (null: none / unknown). */
  profileName?: string | null;
  /** Profiles v3 — the client's display name ("Main key" for the main key). */
  clientName?: string | null;
  /** Profiles v3 — the tool's effect class ("outbound" for a send). */
  effect?: string;
  /** The tool's human title, when the server knows it. */
  toolTitle?: string | null;
}

export const APPROVAL_STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: "Waiting for you",
  approved: "Approved, not sent yet",
  consumed: "Approved and sent",
  rejected: "Refused",
  expired: "Expired",
};

/** The settings tool: approving applies a settings change (no message is sent). */
const CONFIG_TOOL = "kebab_config";

const ERRORS: Record<string, string> = {
  not_found: "This action no longer exists (expired or already refused).",
  already_consumed: "This action was already executed.",
  bad_signature: "The approval link is invalid.",
};

/** The signature and tenant of a signed approval URL, and its relative path. */
export function parseApprovalUrl(
  url: string | undefined
): { sig: string; tenant: string | null; path: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url, "http://localhost");
    const sig = u.searchParams.get("sig");
    if (!sig) return null;
    return { sig, tenant: u.searchParams.get("t") || null, path: `${u.pathname}${u.search}` };
  } catch {
    return null;
  }
}

/**
 * Profiles v3 (spec §2): the connector of a preview made by the transport's
 * generic approval gate (any tool under "Needs approval"), whose recipient
 * is "<tool> (<connector>)" and whose text is the readable arguments — or
 * null for a send tool's own preview.
 */
export function genericPreviewConnector(a: ApprovalItem): string | null {
  const r = a.preview?.recipient;
  const prefix = `${a.tool} (`;
  if (!r || !r.startsWith(prefix) || !r.endsWith(")")) return null;
  const connector = r.slice(prefix.length, -1);
  return connector || null;
}

/**
 * Whether the approval is a send (an outgoing message): the server's
 * `effect` when present, else a send tool's own preview (not a settings
 * change, not the generic gate's preview).
 */
export function isOutgoingApproval(a: ApprovalItem): boolean {
  if (a.tool === CONFIG_TOOL) return false;
  if (typeof a.effect === "string" && a.effect) return a.effect === "outbound";
  return genericPreviewConnector(a) === null;
}

/** "write a note" — the tool's title, as a verb phrase after "asked to". */
export function approvalAction(a: ApprovalItem): string {
  if (a.tool === CONFIG_TOOL) return "change a setting";
  const title = a.toolTitle?.trim() || deriveToolTitle(a.tool);
  return title.charAt(0).toLowerCase() + title.slice(1);
}

/** What the action does, in one line. */
export function approvalSummary(a: ApprovalItem): string {
  if (a.tool === CONFIG_TOOL) {
    return a.preview ? `Settings change: ${a.preview.recipient}` : "Settings change";
  }
  const connector = genericPreviewConnector(a);
  if (connector !== null) return `${a.tool} · ${connector}`;
  return a.preview?.recipient ? `${a.tool} to ${a.preview.recipient}` : a.tool;
}

export function ApprovalCard({
  item,
  authorName,
  onDone,
  highlighted = false,
}: {
  item: ApprovalItem;
  authorName: string;
  onDone: () => void;
  highlighted?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const link = parseApprovalUrl(item.approvalUrl);
  const isConfig = item.tool === CONFIG_TOOL;
  const generic = !isConfig && genericPreviewConnector(item) !== null;
  const outgoing = isOutgoingApproval(item);
  const waiting = item.status === "pending";

  const decide = async (decision: "approve" | "reject") => {
    if (!link) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/approvals/${encodeURIComponent(item.id)}`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision, sig: link.sig, tenant: link.tenant }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (res.ok && data.ok) {
        onDone();
        return;
      }
      setMessage(
        data.message ?? ERRORS[data.error ?? ""] ?? `Request failed (HTTP ${res.status}).`
      );
    } catch {
      setMessage("Network error: nothing was decided.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      id={`inbox-item-${item.id}`}
      aria-label={`${outgoing ? "Outgoing action" : "Approval request"} ${item.id}`}
      data-testid="inbox-item"
      data-kind={outgoing ? "outgoing" : "approval"}
      className={`relative min-w-0 ${
        waiting
          ? "sig-card grid grid-cols-[minmax(0,1fr)] gap-x-[18px] p-4 sm:grid-cols-[minmax(0,1fr)_112px] sm:px-[22px] sm:py-5"
          : "rounded-lg border border-border bg-bg-card p-4 sm:p-5"
      } ${highlighted ? "outline-3 outline-offset-2 outline-accent" : ""}`}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold leading-[22px] ${
                waiting ? "bg-orange-bg text-orange" : "bg-bg-soft text-text"
              }`}
            >
              {waiting && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />}
              {isConfig ? "Settings" : outgoing ? "Outgoing" : "Needs approval"}
            </span>
            <h3 className="text-[19px] font-bold leading-tight tracking-[-0.02em] text-text break-words">
              <PlainText text={approvalSummary(item)} />
            </h3>
            {!waiting && (
              <span className="text-xs text-text-muted">{APPROVAL_STATUS_LABEL[item.status]}</span>
            )}
          </div>
          <p className="mt-1 text-[13px] text-text-muted break-words">
            <span className="font-semibold text-text">{authorName}</span> asked to{" "}
            {approvalAction(item)} · {when(item.createdAt)}
            {waiting ? ` · expires ${when(item.expiresAt)}` : ""}
          </p>
        </div>

        {item.preview ? (
          <div className="flex flex-col gap-1">
            {item.preview.account && !isConfig && (
              <p className="text-xs text-text-dim break-words">
                From account <code className="font-mono">{item.preview.account}</code>
              </p>
            )}
            {generic && <p className="text-xs text-text-dim">Arguments</p>}
            {item.preview.text !== null ? (
              <pre
                className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bg-soft px-3.5 py-3 font-mono text-[13px] leading-relaxed"
                data-testid="approval-text"
              >
                <PlainText text={item.preview.text} />
              </pre>
            ) : (
              <p className="text-xs italic text-text-dim">No text: see the full preview.</p>
            )}
          </div>
        ) : (
          waiting && (
            <p className="text-xs text-text-dim">Open the full preview to see the exact action.</p>
          )
        )}

        {waiting && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BUTTON.primary}
              disabled={busy || !link}
              onClick={() => void decide("approve")}
            >
              {isConfig ? "Approve and apply" : "Approve"}
            </button>
            <button
              type="button"
              className={BUTTON.secondary}
              disabled={busy || !link}
              onClick={() => void decide("reject")}
            >
              Refuse
            </button>
            {link && (
              <a
                href={link.path}
                className="text-[13px] text-accent-ink underline underline-offset-2 hover:no-underline"
              >
                Open the full preview
              </a>
            )}
          </div>
        )}
        {item.status === "approved" && (
          <p className="text-xs text-text-dim">
            Approved: the assistant can now run it once, exactly as shown.
          </p>
        )}
        {message && (
          <p role="status" className="text-xs text-red">
            {message}
          </p>
        )}
      </div>
      {waiting && (
        <Cesar
          pose="sit"
          size={112}
          className="hidden self-end justify-self-end sm:-mb-2.5 sm:-mr-1.5 sm:block"
        />
      )}
    </li>
  );
}
