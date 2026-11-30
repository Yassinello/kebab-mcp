import { z } from "zod";
import type { ToolResult } from "@/core/types";
import { getInstanceConfigAsync } from "@/core/config";
import { getCallerMeta } from "@/core/token-scope";
import { shouldPropose } from "@/core/tool-rules";
import { toMsg } from "@/core/error-utils";
import {
  DEFAULT_PROFILE,
  MAX_PROFILE_BYTES,
  ProfileError,
  getDefaultProfileMode,
  getProfileContent,
  profileExists,
  saveProfile,
} from "@/core/profiles";
import { proposeProfileChange, sourceField } from "./proposals";

/**
 * Kebab House phase 0 (CTX-01/02/05) — `my_context` and `my_context_update`.
 *
 * Resolution order for `my_context` (CTX-02):
 *   0. PRP-06: the profiles bound to the token, in order (device entry
 *      `profiles`, max 5): each one under a heading naming it, a missing
 *      one skipped. With one profile left, the output is exactly the
 *      single-profile output below;
 *   1. the profile bound to the calling token (device entry `profile`);
 *   2. the default profile — inline Markdown in KV when its mode is inline;
 *   3. the vault file at the configured `contextPath` when the default
 *      profile is in vault mode — read through the vault backend interface
 *      (VLT-07), so it works on the GitHub and the KV backend alike;
 *   4. a short help message pointing at /config → Settings.
 */

function text(t: string): ToolResult {
  return { content: [{ type: "text", text: t }] };
}

const EMPTY_HELP =
  "No About you yet (the owner's personal context). Call kebab_setup to run the guided setup (a short interview, then " +
  "a draft the user validates, saved with my_context_update). The user can also write it in the Kebab House dashboard " +
  "(Kebab House → About you).";

/**
 * The profiles bound to the caller, in order: the device's `profiles` list
 * when it has one (PRP-06), else its single `profile`, else `default`.
 * Names only — existence is checked by the callers.
 */
export function boundProfileNames(): string[] {
  const meta = getCallerMeta();
  if (meta?.profiles && meta.profiles.length > 0) return [...meta.profiles];
  return [meta?.profile || DEFAULT_PROFILE];
}

/** Bound profiles that exist, in order. `default` always exists. */
async function existingBoundProfiles(): Promise<string[]> {
  const out: string[] = [];
  for (const name of boundProfileNames()) {
    if (out.includes(name)) continue;
    if (name === DEFAULT_PROFILE || (await profileExists(name))) out.push(name);
  }
  return out;
}

/** The profile name this call should use (bound profile if it exists, else default). */
async function resolveProfileName(): Promise<string> {
  return (await existingBoundProfiles())[0] ?? DEFAULT_PROFILE;
}

/** Lazy import: the vault backends are only loaded for vault-mode profiles. */
async function vaultBackend() {
  const { getVaultBackend } = await import("@/connectors/vault/lib/select");
  return getVaultBackend();
}

async function defaultVaultPath(): Promise<string> {
  const cfg = await getInstanceConfigAsync();
  return cfg.contextPath || "System/context.md";
}

/** The profile served to the current caller, wherever it is stored. */
export interface ActiveProfile {
  /** Profile name (`default` or the hat bound to the caller's token). */
  name: string;
  /** `vault`: the default profile is a note in the vault; `inline`: stored in KV. */
  mode: "inline" | "vault";
  /** Markdown content; empty when there is no profile yet. */
  content: string;
  /** Vault path of the profile note (vault mode only). */
  path?: string;
  /** Vault mode: the note does not exist yet. */
  missing?: boolean;
}

/**
 * Resolve and read the caller's profile: the bound hat, else the default
 * profile — inline, or the vault note when the default is in vault mode.
 * The single source for my_context, kebab_setup and kebab_status, so a
 * vault-mode profile is never reported missing. Throws on a vault read
 * error other than "not found" (callers decide how to degrade).
 */
export async function readActiveProfile(): Promise<ActiveProfile> {
  return readProfileNamed(await resolveProfileName());
}

/** Read one profile by name, wherever it is stored (vault for `default` in vault mode). */
async function readProfileNamed(name: string): Promise<ActiveProfile> {
  if (name === DEFAULT_PROFILE && (await getDefaultProfileMode()) === "vault") {
    const path = await defaultVaultPath();
    try {
      const file = await (await vaultBackend()).read(path);
      return { name, mode: "vault", content: file.content, path };
    } catch (err) {
      if (/not found/i.test(toMsg(err))) {
        return { name, mode: "vault", content: "", path, missing: true };
      }
      throw err;
    }
  }
  return { name, mode: "inline", content: (await getProfileContent(name)) ?? "" };
}

/**
 * COS-02 — every bound profile that exists, in the device's order, read
 * wherever it is stored (the projections render them as files). Same
 * resolution as `my_context`; empty profiles are kept (the caller decides).
 */
export async function readBoundProfiles(): Promise<ActiveProfile[]> {
  const out: ActiveProfile[] = [];
  for (const name of await existingBoundProfiles()) out.push(await readProfileNamed(name));
  return out;
}

export const myContextSchema = {};

export async function handleMyContext(): Promise<ToolResult> {
  const names = await existingBoundProfiles();
  if (names.length > 1) return composedContext(names);
  const profile = await readActiveProfile();
  return singleContext(profile);
}

/**
 * PRP-06 — several bound profiles: each under a heading naming it, in the
 * device's order. An empty one is skipped; if all are empty, the help text.
 */
async function composedContext(names: string[]): Promise<ToolResult> {
  const sections: string[] = [];
  for (const name of names) {
    const p = await readProfileNamed(name);
    if (!p.content.trim()) continue;
    sections.push(`# Profile: ${name}\n\n${p.content.replace(/\s+$/, "")}`);
  }
  if (sections.length === 0) return text(EMPTY_HELP);
  return text(sections.join("\n\n"));
}

function singleContext(profile: ActiveProfile): ToolResult {
  if (profile.mode === "vault") {
    if (profile.missing) {
      return text(
        `Profile file not found at "${profile.path}" in the vault. Create it, or switch the profile to inline in /config → Settings.`
      );
    }
    return text(profile.content);
  }
  if (!profile.content.trim()) return text(EMPTY_HELP);
  return text(
    profile.name !== DEFAULT_PROFILE
      ? `<!-- profile: ${profile.name} -->\n${profile.content}`
      : profile.content
  );
}

export const myContextUpdateSchema = {
  mode: z
    .enum(["append", "replace"])
    .describe(
      "append: add the content at the end of the profile (default). replace: overwrite the whole profile."
    )
    .optional(),
  content: z
    .string()
    .min(1)
    .max(MAX_PROFILE_BYTES)
    .describe("Markdown to append, or the full new profile when mode is replace."),
  profile: z
    .string()
    .max(40)
    .optional()
    .describe(
      "Which of this client's profiles to update (default: its first one). Only a profile bound to this client is accepted."
    ),
  source: sourceField
    .optional()
    .describe(
      "Where this comes from (e.g. 'the user said so in this conversation'). Required when this client's profile is Asks first: its change becomes a proposal the owner reviews."
    ),
};

export async function handleMyContextUpdate(args: {
  mode?: "append" | "replace" | undefined;
  content: string;
  profile?: string | undefined;
  source?: string | undefined;
}): Promise<ToolResult> {
  let name: string;
  if (args.profile !== undefined) {
    // PRP-02: only a profile bound to this client.
    const wanted = args.profile.trim().toLowerCase() || DEFAULT_PROFILE;
    if (!boundProfileNames().includes(wanted)) {
      return profileError(
        new ProfileError(
          `Profile "${wanted}" is not bound to this client. It may update: ${boundProfileNames().join(", ")}.`,
          "not_found"
        )
      );
    }
    if (wanted !== DEFAULT_PROFILE && !(await profileExists(wanted))) {
      return profileError(new ProfileError(`Profile "${wanted}" does not exist.`, "not_found"));
    }
    name = wanted;
  } else {
    name = await resolveProfileName();
  }
  const mode = args.mode ?? "append";
  const merge = (current: string) =>
    mode === "append" && current.trim()
      ? `${current.replace(/\s+$/, "")}\n\n${args.content}`
      : args.content;
  // PRP-02: a client whose profile asks first never writes the profile; its
  // change becomes a proposal the owner accepts in the dashboard. Profiles
  // v3: so does a client whose profile sets this tool to Needs approval.
  const propose = shouldPropose("my_context_update", getCallerMeta());

  // The default profile may live in the vault: update the file there instead
  // of silently switching the profile back to inline mode.
  if (name === DEFAULT_PROFILE && (await getDefaultProfileMode()) === "vault") {
    const path = await defaultVaultPath();
    const vault = await vaultBackend();
    let current = "";
    let sha: string | undefined;
    try {
      const file = await vault.read(path);
      current = file.content;
      sha = file.sha;
    } catch (err) {
      if (!/not found/i.test(toMsg(err))) throw err;
    }
    const next = merge(current);
    if (new TextEncoder().encode(next).length > MAX_PROFILE_BYTES) {
      return profileError(new ProfileError("Profile too large.", "too_large"));
    }
    if (propose) {
      return proposeProfileChange({
        target: { profile: name, storage: "vault", path },
        payload: { mode, content: args.content, text: next },
        current,
        source: args.source ?? "",
      });
    }
    await vault.write(path, next, {
      message: "Update profile (my_context_update)",
      expectedVersion: sha,
    });
    return text(`Updated About you, the note "${path}" in the vault (${mode}).`);
  }

  const current = (await getProfileContent(name)) ?? "";
  const next = merge(current);
  if (propose) {
    if (new TextEncoder().encode(next).length > MAX_PROFILE_BYTES) {
      return profileError(new ProfileError("Profile too large.", "too_large"));
    }
    return proposeProfileChange({
      target: { profile: name, storage: "inline" },
      payload: { mode, content: args.content, text: next },
      current,
      source: args.source ?? "",
    });
  }
  try {
    await saveProfile(name, next);
  } catch (err) {
    if (err instanceof ProfileError) return profileError(err);
    throw err;
  }
  const where = name === DEFAULT_PROFILE ? "About you" : `the instructions "${name}"`;
  return text(`Updated ${where} (${mode}, ${next.length} characters).`);
}

function profileError(err: ProfileError): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: err.code, message: err.message }) }],
    isError: true,
  };
}
