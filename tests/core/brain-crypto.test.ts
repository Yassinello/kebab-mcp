/**
 * "Take your brain to go" — the secrets block: scrypt + AES-256-GCM, bound
 * to its file id; the passphrase strength hint.
 */
import { describe, it, expect } from "vitest";
import { openSecrets, sealSecrets, SecretsError } from "@/core/brain-crypto";
import { passphraseStrength } from "@/core/passphrase-strength";

const PASS = "a long enough passphrase";

describe("brain secrets encryption", () => {
  it("round-trips with the right passphrase; the ciphertext holds no plain value", async () => {
    const sealed = await sealSecrets({ values: { NOTION_API_KEY: "secret_x" } }, PASS, "file-1");
    expect(JSON.stringify(sealed)).not.toContain("secret_x");
    expect(await openSecrets(sealed, PASS, "file-1")).toEqual({
      values: { NOTION_API_KEY: "secret_x" },
    });
  });

  it("fails on a wrong passphrase, another file id, or a changed ciphertext", async () => {
    const sealed = await sealSecrets({ a: 1 }, PASS, "file-1");
    await expect(openSecrets(sealed, "another passphrase", "file-1")).rejects.toBeInstanceOf(
      SecretsError
    );
    await expect(openSecrets(sealed, PASS, "file-2")).rejects.toMatchObject({
      code: "wrong_passphrase",
    });
    const data = Buffer.from(sealed.data, "base64");
    data[0] = data[0]! ^ 1;
    await expect(
      openSecrets({ ...sealed, data: data.toString("base64") }, PASS, "file-1")
    ).rejects.toMatchObject({ code: "wrong_passphrase" });
  });

  it("refuses a short passphrase and absurd key-derivation parameters", async () => {
    await expect(sealSecrets({}, "short", "f")).rejects.toMatchObject({ code: "weak_passphrase" });
    const sealed = await sealSecrets({}, PASS, "f");
    await expect(
      openSecrets({ ...sealed, kdf: { ...sealed.kdf, N: 2 ** 24 } }, PASS, "f")
    ).rejects.toMatchObject({ code: "unreadable" });
  });

  it("gives a plain strength hint", () => {
    expect(passphraseStrength("abc")).toBe("too-short");
    expect(passphraseStrength("password123")).toBe("weak");
    expect(passphraseStrength("bakery opens at seven daily")).toBe("strong");
    expect(passphraseStrength("Tr0ub4dor&3xyz")).not.toBe("too-short");
  });
});
