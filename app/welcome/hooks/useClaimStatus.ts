"use client";

import { useCallback, useEffect, useState } from "react";
import { toMsg } from "@/core/error-utils";

/**
 * Claim-status hook (UX-02c / Phase 45 Task 3).
 *
 * Extracted from `welcome-client.tsx` lines ~207–268: issues a single
 * POST /api/welcome/claim on mount to establish whether this browser
 * is the first-run claimer, is waiting behind another claimer, or is
 * hitting an instance that was already initialized.
 *
 * Encapsulates: 1 useEffect (mount + unmount-abort) + 3 useState
 * (claim, error, refetchToken). Uses AbortController so a fast
 * unmount does not leak a setState-on-unmounted warning. Callers
 * trigger a re-fetch via `refetch()` (e.g. after the user clicks
 * "I added Upstash — recheck").
 */
export type ClaimStatus =
  | "loading"
  | "new"
  | "claimer"
  | "claimed-by-other"
  | "already-initialized"
  /** A-03: the instance asks for its setup password / setup code first. */
  | "setup-token-required";

/** Where the expected setup proof comes from (see src/core/first-run/setup-proof.ts). */
export type SetupProofSource = "env" | "log";

export interface UseClaimStatusResult {
  claim: ClaimStatus;
  error: string | null;
  refetch: () => Promise<void>;
  /** Set when `claim === "setup-token-required"`. */
  setupSource: SetupProofSource | null;
  /** True when the last proof sent was refused. */
  setupRejected: boolean;
  /** True while the instance refuses every proof after too many wrong ones. */
  setupLocked: boolean;
  /** True when KEBAB_SETUP_TOKEN is set but too short, hence ignored. */
  setupTokenTooShort: boolean;
  /** Retry the claim with a setup password / code typed by the owner. */
  submitSetup: (code: string) => void;
}

export function useClaimStatus(initialClaim: ClaimStatus = "loading"): UseClaimStatusResult {
  const [claim, setClaim] = useState<ClaimStatus>(initialClaim);
  const [error, setError] = useState<string | null>(null);
  // A token that `refetch()` flips to force a new run of the effect.
  const [fetchNonce, setFetchNonce] = useState(0);
  const [setupSource, setSetupSource] = useState<SetupProofSource | null>(null);
  const [setupCode, setSetupCode] = useState<string | null>(null);
  const [setupRejected, setSetupRejected] = useState(false);
  const [setupLocked, setSetupLocked] = useState(false);
  const [setupTokenTooShort, setSetupTokenTooShort] = useState(false);

  const submitSetup = useCallback((code: string) => {
    setSetupCode(code.trim());
    setFetchNonce((n) => n + 1);
  }, []);

  const refetch = useCallback(async (): Promise<void> => {
    setFetchNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    (async () => {
      try {
        // A-03: the setup proof typed on the page, sent in a header only —
        // never read from or put in the URL (logs, history).
        const setup = setupCode;
        const res = await fetch("/api/welcome/claim", {
          method: "POST",
          signal: controller.signal,
          headers: setup ? { "x-kebab-setup-token": setup } : {},
        });
        if (cancelled) return;
        const data = (await res.json()) as {
          status?: ClaimStatus;
          error?: string;
          source?: SetupProofSource;
          locked?: boolean;
          setupTokenTooShort?: boolean;
        };
        if (cancelled) return;
        if (data.status === "setup-token-required") {
          setSetupSource(data.source === "env" ? "env" : "log");
          setSetupLocked(Boolean(data.locked));
          setSetupRejected(Boolean(setup) && !data.locked);
          setSetupTokenTooShort(Boolean(data.setupTokenTooShort));
          setClaim("setup-token-required");
          setError(null);
          return;
        }
        // 423 Locked + "claimed-by-other": another browser is running the
        // setup. That is a state to explain, not a connection error.
        if ((res.ok || data.status === "claimed-by-other") && data.status) {
          setClaim(data.status);
          setError(null);
        } else {
          // Non-OK — either an error body or an already-initialized
          // signal that arrived as a non-2xx. Fall back to a generic
          // message; the UI's error ribbon is the surface.
          setError(data.error || `claim request failed: ${res.status}`);
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setError(toMsg(err));
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fetchNonce, setupCode]);

  return {
    claim,
    error,
    refetch,
    setupSource,
    setupRejected,
    setupLocked,
    setupTokenTooShort,
    submitSetup,
  };
}
