/**
 * 2026-12 review: a `.dbrain` import writes only the credential names the
 * connectors declare (registry `requiredEnvVars` + `credentialEnvVars`).
 * Every key the dashboard asks for, and every key an export carries, must
 * be declared — otherwise it would be lost on the way back in.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declaredCredentialNames } from "@/core/registry";
import {
  CONNECTOR_CONFIG_KEYS,
  isImportableConnectorSetting,
  isImportableSecretName,
  isSecretName,
} from "@/core/brain-file";
import { isProtectedConfigName } from "@/core/credential-names";

describe("declared connector credentials", () => {
  const declared = declaredCredentialNames();

  it("cover every key of the Connectors forms (pack-defs)", () => {
    const src = readFileSync(join(process.cwd(), "app/config/pack-defs.tsx"), "utf8");
    const keys = [...src.matchAll(/key: "([A-Z0-9_]+)"/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) expect(declared.has(k), k).toBe(true);
  });

  it("cover every key an export carries, which then imports (secret or setting)", () => {
    for (const k of CONNECTOR_CONFIG_KEYS) {
      expect(declared.has(k), k).toBe(true);
      // Endpoints (DSN, URL) are exported for the owner's backup, never imported.
      if (/_(URL|DSN)$/.test(k)) continue;
      const importable = isSecretName(k)
        ? isImportableSecretName(k)
        : isImportableConnectorSetting(k);
      expect(importable, k).toBe(true);
    }
  });

  it("never include a security setting", () => {
    for (const k of declared) expect(isProtectedConfigName(k), k).toBe(false);
  });
});
