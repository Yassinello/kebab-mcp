"use client";

import { useState, type JSX } from "react";
import { PRODUCT } from "@/core/constants/brand";
import { BUTTON } from "../../components/buttons";
import type { SetupProofSource } from "../hooks/useClaimStatus";

/**
 * SetupProofPanel — A-03 (2026-11 audit).
 *
 * Before anyone can claim a fresh instance, they prove they own its
 * hosting: either the setup password chosen at deploy time
 * (KEBAB_SETUP_TOKEN), or the one-time setup code the instance printed in
 * its logs. Written for an owner who has never opened a terminal.
 */
export function SetupProofPanel({
  source,
  rejected,
  onSubmit,
}: {
  source: SetupProofSource;
  rejected: boolean;
  onSubmit: (code: string) => void;
}): JSX.Element {
  const [value, setValue] = useState("");
  const isEnv = source === "env";
  return (
    <section aria-labelledby="setup-proof-title" className="max-w-xl">
      <h1 id="setup-proof-title" className="text-2xl font-bold text-text mb-2">
        {isEnv ? "Enter your setup password" : "Enter your setup code"}
      </h1>
      <p className="text-text-dim mb-4 leading-relaxed">
        This step makes sure that only you, the owner of this {PRODUCT.name}, can set it up — not
        someone who found its address first.
      </p>
      {isEnv ? (
        <p className="text-sm text-text-dim mb-4 leading-relaxed">
          It is the password you chose when you deployed. Forgot it? On Vercel: your project →{" "}
          <strong className="text-text">Settings → Environment Variables</strong>, value of{" "}
          <code className="font-mono">KEBAB_SETUP_TOKEN</code>.
        </p>
      ) : (
        <ol className="list-decimal list-inside space-y-1.5 text-sm text-text-dim mb-4 leading-relaxed">
          <li>
            On Vercel: open your project, then the <strong className="text-text">Logs</strong> tab.
            With Docker: run <code className="font-mono">docker compose logs</code>.
          </li>
          <li>
            Search for <code className="font-mono">Setup code</code>. It looks like{" "}
            <code className="font-mono">ABCDE-FGHJK-MNPQR</code>.
          </li>
          <li>Type it below. It works once, until this instance has its key.</li>
        </ol>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSubmit(value);
        }}
      >
        <label
          htmlFor="setup-proof-input"
          className="block mb-2 text-[11px] uppercase tracking-wider text-text-muted font-semibold"
        >
          {isEnv ? "Setup password" : "Setup code"}
        </label>
        <input
          id="setup-proof-input"
          type={isEnv ? "password" : "text"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize={isEnv ? "none" : "characters"}
          className="w-full font-mono text-sm bg-bg-app border border-border rounded-md px-3 py-2 text-text focus:outline-none focus:border-accent mb-2"
        />
        {rejected && (
          <p role="alert" className="text-sm text-red mb-2">
            {isEnv
              ? "That is not the setup password of this instance."
              : "That is not the current setup code. Check the latest one in the logs."}
          </p>
        )}
        <button type="submit" className={`${BUTTON.primary} mt-2`} disabled={!value.trim()}>
          Continue
        </button>
      </form>
    </section>
  );
}
