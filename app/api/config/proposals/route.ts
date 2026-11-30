/**
 * PRP-04 — GET /api/config/proposals: the brain proposal queue for the
 * Proposals tab (admin).
 *
 * → { proposals: [{ proposal, title, decision, status, current?, conflict }], stats }
 *
 * `title` is what the proposal changes, in one line ("Add to About you",
 * "New fact on …", src/core/proposal-text.ts proposalTitle).
 *
 * `current` (pending proposals only) is the target as it is now — the diff
 * is computed against it, and `conflict` says it changed since the
 * proposal was made (accepting would then be refused). Proposal content is
 * returned as stored; the tab renders it as plain text.
 */
import { NextResponse } from "next/server";
import { withAdminAuth } from "@/core/with-admin-auth";
import {
  listProposalEntries,
  proposalHandler,
  proposalStats,
  statusOf,
  type CurrentTarget,
} from "@/core/brain-proposals";
import { toMsg } from "@/core/error-utils";
import { proposalTitle } from "@/core/proposal-text";

async function getHandler(): Promise<Response> {
  const entries = await listProposalEntries();
  const rows = await Promise.all(
    entries.map(async (e) => {
      const status = statusOf(e);
      let current: CurrentTarget | null = null;
      let currentError: string | null = null;
      if (status === "pending") {
        try {
          current = await (await proposalHandler(e.proposal.type)).current(e.proposal);
        } catch (err) {
          currentError = toMsg(err);
        }
      }
      return {
        proposal: e.proposal,
        title: proposalTitle(e.proposal),
        decision: e.decision,
        status,
        current,
        ...(currentError ? { currentError } : {}),
        conflict: current !== null && current.digest !== e.proposal.base,
      };
    })
  );
  rows.reverse(); // newest first
  return NextResponse.json(
    { proposals: rows, stats: proposalStats(entries) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const GET = withAdminAuth(getHandler);
