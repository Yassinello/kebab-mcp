"use client";

import { PRODUCT } from "@/core/constants/brand";
import type { ReactNode } from "react";
import { DoggybrainLogo } from "../components/doggybrain-logo";

/**
 * Welcome-flow chrome: outer layout shell, stepper, recovery footer.
 * Extracted from WelcomeShell.tsx in Phase 47 WIRE-03 to keep the
 * orchestrator at ≤ 200 LOC.
 */

export type WizardStep = 1 | 2 | 3;

// ── Outer layout: brand bar + centered content column. ────────────────

export function Shell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen bg-bg-app text-text">
      {/* Brand bar: logo + name pinned top-left so the product identity is
          visible throughout the wizard flow. Full-width so the mark anchors
          to the viewport edge instead of shifting with each step's narrow
          content column. */}
      <header className="border-b border-border px-6 py-4">
        <div className="flex items-center gap-2.5 text-text">
          <DoggybrainLogo size={34} className="text-text" />
          <span className="font-display text-[21px] font-extrabold tracking-[-0.03em]">
            {PRODUCT.name}
          </span>
        </div>
      </header>
      {/* The wizard layout needs more horizontal room for the 3-card storage
          chooser; max-w-3xl gives enough breathing room without becoming a
          wide-and-thin desktop layout that's hard to scan. The narrow
          variant (max-w-xl) is kept for early-flow pages like "Generate
          token" where there's only one CTA to focus on. */}
      <div className={`mx-auto px-6 py-12 sm:py-16 ${wide ? "max-w-3xl" : "max-w-xl"}`}>
        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.09em] text-accent-ink">
          First-run setup
        </p>
        {children}
      </div>
    </div>
  );
}

// ── Wizard stepper: 1|2|3 progress indicator with reachability gates. ─

export function WizardStepper({
  current,
  storageReady,
  tokenSavedConfirmed,
  testOk,
  onGoTo,
}: {
  current: WizardStep;
  storageReady: boolean;
  tokenSavedConfirmed: boolean;
  testOk: boolean;
  onGoTo: (step: WizardStep) => void;
}) {
  const steps: { n: WizardStep; label: string; done: boolean }[] = [
    { n: 1, label: "Storage", done: storageReady },
    { n: 2, label: "Admin key", done: tokenSavedConfirmed },
    { n: 3, label: "Connect", done: testOk },
  ];
  return (
    <ol className="flex items-center gap-2 sm:gap-3 flex-wrap" aria-label="Setup progress">
      {steps.map((s, i) => {
        const isCurrent = current === s.n;
        const reachable =
          s.n === 1 ||
          (s.n === 2 && storageReady) ||
          (s.n === 3 && storageReady && tokenSavedConfirmed) ||
          s.n < current; // backward always allowed
        return (
          <li key={s.n} className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => reachable && onGoTo(s.n)}
              disabled={!reachable}
              aria-current={isCurrent ? "step" : undefined}
              className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                isCurrent
                  ? "bg-accent-soft text-accent-ink ring-1 ring-accent/40"
                  : s.done
                    ? "text-green hover:bg-green-bg"
                    : reachable
                      ? "text-text-dim hover:bg-bg-soft"
                      : "text-text-muted cursor-not-allowed"
              }`}
            >
              <span
                aria-hidden
                className={`flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold ${
                  s.done
                    ? "bg-green text-on-accent"
                    : isCurrent
                      ? "bg-accent text-on-accent"
                      : "bg-bg-soft text-text-dim"
                }`}
              >
                {s.done ? "✓" : s.n}
              </span>
              <span>{s.label}</span>
            </button>
            {i < steps.length - 1 && (
              <span aria-hidden className="text-text-muted text-xs">
                ›
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// ── Recovery footer: MYMCP_RECOVERY_RESET escape hatch. ───────────────

export function RecoveryFooter() {
  return (
    <details className="mt-12 text-xs text-text-muted">
      <summary className="cursor-pointer hover:text-text-dim">Locked out? Recover access</summary>
      <p className="mt-2 leading-relaxed">
        If you&apos;ve lost access to this instance, set{" "}
        <code className="text-text-muted">MYMCP_RECOVERY_RESET=1</code> in your Vercel
        project&apos;s environment variables and trigger a redeploy. After the new deployment boots,
        the bootstrap state will be cleared and you can claim this instance again from{" "}
        <code>/welcome</code>. Remove <code className="text-text-muted">MYMCP_RECOVERY_RESET</code>{" "}
        after recovery — otherwise it resets on every cold start.
      </p>
    </details>
  );
}

// ── Static banners. ───────────────────────────────────────────────────

export function PreviewBanner() {
  return (
    <div className="mb-6 rounded-lg border border-border bg-bg-soft px-4 py-3 text-sm text-text">
      <strong className="font-semibold">Preview mode</strong> — read-only rendering against your
      live instance. No state is mutated. Close this tab when done.
    </div>
  );
}

export function RecoveryResetBanner() {
  return (
    <div className="mb-6 rounded-lg border border-red/40 bg-red-bg px-4 py-3 text-sm text-red">
      <p className="font-semibold mb-1">⚠ MYMCP_RECOVERY_RESET=1 is still set</p>
      <p className="text-xs leading-relaxed text-red">
        Every cold lambda on this deployment wipes the bootstrap (it&apos;s the recovery escape
        hatch). Any token you mint right now will vanish within a few minutes, and the instance will
        silently drop back to first-run mode. <strong>Remove the env var</strong> from Vercel
        Settings → Environment Variables, redeploy, then reload this page before running through the
        wizard.
      </p>
    </div>
  );
}
