"use client";

import { PRODUCT } from "@/core/constants/brand";
import { useCallback, useEffect, useRef } from "react";
import {
  WelcomeStateProvider,
  useWelcomeDispatch,
  useWelcomeState,
  type WelcomeState,
} from "./WelcomeStateContext";
import { StorageStep } from "./steps/storage";
import { MintStep } from "./steps/mint";
import { TestStep } from "./steps/test";
import { AlreadyInitializedPanel } from "./steps/already-initialized";
import { SetupProofPanel } from "./steps/setup-proof";
import { useClaimStatus } from "./hooks/useClaimStatus";
import {
  PreviewBanner,
  RecoveryFooter,
  RecoveryResetBanner,
  Shell,
  WizardStepper,
  type WizardStep,
} from "./chrome";
import { shouldSkipStorageStep } from "./wizard-steps";

/**
 * WelcomeShell — Phase 47 orchestrator (WIRE-03 + WIRE-04). Reducer-
 * driven step router, zero useState. Step JSX lives in
 * `./steps/{storage,mint,test,already-initialized}.tsx`; chrome in
 * `./chrome.tsx`; state in `./WelcomeStateContext.tsx`.
 */

function ClaimErrorPanel({ error, onRetry }: { error: string; onRetry: () => Promise<void> }) {
  const isUpstashMissing = error.includes("signing_secret_unavailable");
  return (
    <div className="rounded-xl border border-orange/40 bg-orange-bg px-6 py-5 text-sm space-y-3">
      <p className="text-orange font-semibold text-base">
        {isUpstashMissing ? "Storage not connected" : "Could not reach this instance"}
      </p>
      {isUpstashMissing ? (
        <div className="space-y-2 text-text-dim leading-relaxed text-sm">
          <p>
            {PRODUCT.name} needs an Upstash KV store to safely initialize your instance. The
            integration was added, but its environment variables haven&apos;t been linked to this
            project yet.
          </p>
          <ol className="list-decimal list-inside space-y-1.5 text-text-dim">
            <li>
              Open{" "}
              <strong className="text-text">
                Vercel → your project → Settings → Environment Variables
              </strong>
            </li>
            <li>
              Confirm that <code className="text-orange">KV_REST_API_URL</code> and{" "}
              <code className="text-orange">KV_REST_API_TOKEN</code> are listed
            </li>
            <li>If missing, go to Storage → your KV store → Connect to project</li>
            <li>Trigger a redeploy, then reload this page</li>
          </ol>
        </div>
      ) : (
        <p className="text-text-dim leading-relaxed">{error}</p>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 inline-flex items-center gap-2 rounded-md bg-orange-bg border border-orange/40 text-orange hover:bg-orange-bg transition-colors px-4 py-2 text-xs font-medium"
      >
        Retry connection
      </button>
    </div>
  );
}

interface WelcomeClientProps {
  initialBootstrap: boolean;
  /** MYMCP_RECOVERY_RESET=1 banner: minting now hands the user a doomed credential. */
  recoveryResetActive?: boolean;
  previewMode?: boolean;
  previewToken?: string;
  previewInstanceUrl?: string;
}

export type { WelcomeClientProps };

function deriveProviderInitial(props: WelcomeClientProps): Partial<WelcomeState> {
  return {
    claim: props.previewMode ? "claimer" : "loading",
    step: "storage",
    token: props.previewMode ? (props.previewToken ?? null) : null,
    instanceUrl: props.previewMode ? (props.previewInstanceUrl ?? "") : "",
    tokenSaved: Boolean(props.initialBootstrap),
    permanent: Boolean(props.previewMode),
  };
}

export function WelcomeShell(props: WelcomeClientProps) {
  return (
    <WelcomeStateProvider initial={deriveProviderInitial(props)}>
      <WelcomeShellBody {...props} />
    </WelcomeStateProvider>
  );
}

function WelcomeShellBody({
  initialBootstrap,
  recoveryResetActive = false,
  previewMode = false,
  previewToken = "",
  previewInstanceUrl = "",
}: WelcomeClientProps) {
  const state = useWelcomeState();
  const dispatch = useWelcomeDispatch();

  // Reducer uses "storage"|"mint"|"test"|"done"; stepper takes 1|2|3.
  const step: WizardStep = state.step === "storage" ? 1 : state.step === "mint" ? 2 : 3;
  const setStep = useCallback(
    (next: WizardStep) => {
      dispatch({
        type: "STEP_SET",
        step: next === 1 ? "storage" : next === 2 ? "mint" : "test",
      });
    },
    [dispatch]
  );

  // Claim hook → reducer bridge.
  const claimHook = useClaimStatus(previewMode ? "claimer" : "loading");
  const claim = previewMode ? "claimer" : claimHook.claim;
  useEffect(() => {
    if (previewMode) return;
    if (claim === "loading") return;
    if (claim === "new" || claim === "claimer") {
      dispatch({ type: "CLAIM_RESOLVED", claim: "claimer" });
    } else if (claim === "already-initialized") {
      dispatch({ type: "CLAIM_RESOLVED", claim: "already-initialized" });
    }
  }, [claim, previewMode, dispatch]);
  useEffect(() => {
    if (claimHook.error) {
      dispatch({ type: "ERROR_SET", error: "Could not reach this instance. Try refreshing." });
    }
  }, [claimHook.error, dispatch]);

  // DEP-03: Upstash already attached (Deploy Button instance) → nothing to
  // decide on the storage step; jump to the token step once. The ref keeps
  // "← Storage" usable: going back never re-triggers the skip.
  const storageAutoSkipped = useRef(false);
  useEffect(() => {
    if (storageAutoSkipped.current) return;
    if (!shouldSkipStorageStep(state)) return;
    storageAutoSkipped.current = true;
    dispatch({ type: "STEP_SET", step: "mint" });
  }, [state, dispatch]);

  // Derived flags (reducer is truth).
  const storageReady = state.storage.healthy;
  const durableBackend = Boolean(state.storage.durable);
  const persistenceReady = state.permanent || durableBackend;
  // Translate reducer mode (upstash|filesystem|memory) → MintStep's legacy kv|file|static|null.
  const legacyStorageMode =
    state.storage.mode === "upstash"
      ? ("kv" as const)
      : state.storage.mode === "filesystem"
        ? ("file" as const)
        : state.storage.mode === "memory" && state.storage.healthy
          ? ("static" as const)
          : null;
  const legacyStorageEphemeral = state.storage.mode === "filesystem" && !state.storage.durable;

  // ── Render branches ─────────────────────────────────────────────────

  if (claim === "loading") {
    return (
      <Shell>
        {claimHook.error ? (
          <ClaimErrorPanel error={claimHook.error} onRetry={claimHook.refetch} />
        ) : (
          <p className="text-text-dim">Connecting to this instance…</p>
        )}
      </Shell>
    );
  }

  if (claim === "already-initialized") {
    return (
      <Shell>
        <AlreadyInitializedPanel skipClaimSync />
        <RecoveryFooter />
      </Shell>
    );
  }

  if (claim === "setup-token-required") {
    return (
      <Shell>
        <SetupProofPanel
          source={claimHook.setupSource ?? "log"}
          rejected={claimHook.setupRejected}
          locked={claimHook.setupLocked}
          setupTokenTooShort={claimHook.setupTokenTooShort}
          onSubmit={claimHook.submitSetup}
        />
        <RecoveryFooter />
      </Shell>
    );
  }

  if (claim === "claimed-by-other") {
    return (
      <Shell>
        <h1 className="text-2xl font-bold text-text mb-2">Setup in progress</h1>
        <p className="text-text-dim">
          Setup is in progress in another browser. Finish it there, or use &apos;Locked out? Recover
          access&apos;.
        </p>
        <RecoveryFooter />
      </Shell>
    );
  }

  // claim === "new"|"claimer": render the 3-step wizard.
  // step 1 = Storage; step 2 = Auth token; step 3 = Connect.
  return (
    <Shell wide>
      {previewMode && <PreviewBanner />}
      {recoveryResetActive && <RecoveryResetBanner />}

      <WizardStepper
        current={step}
        storageReady={Boolean(storageReady)}
        tokenSavedConfirmed={Boolean(state.token) && state.tokenSaved && persistenceReady}
        testOk={state.testStatus === "ok"}
        onGoTo={(target) => {
          if (target < step) {
            setStep(target);
            return;
          }
          if (target === 2 && storageReady) setStep(2);
          else if (target === 3 && storageReady && state.tokenSaved && persistenceReady) setStep(3);
        }}
      />

      <div className="mt-8">
        {step === 1 && <StorageStep onContinue={() => setStep(2)} />}
        {step === 2 && (
          <MintStep
            initialBootstrap={initialBootstrap}
            previewMode={previewMode}
            previewToken={previewToken}
            previewInstanceUrl={previewInstanceUrl}
            recoveryResetActive={recoveryResetActive}
            onBack={() => setStep(1)}
            onContinue={() => setStep(3)}
            storageMode={legacyStorageMode}
            storageEphemeral={legacyStorageEphemeral}
          />
        )}
        {step === 3 && <TestStep durableBackend={durableBackend} onBack={() => setStep(2)} />}
      </div>

      <RecoveryFooter />
    </Shell>
  );
}
