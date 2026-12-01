import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.mjs";
import { hashPassword, parsePasswordHash, verifyPassword } from "../src/password.mjs";

const FAST = { N: 1024, r: 8, p: 1 };

describe("admin password hash (C-05)", () => {
  it("hashes with scrypt and verifies only the right password", async () => {
    const h = hashPassword("correct horse battery staple", FAST);
    expect(h).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(h).not.toContain("correct horse");
    const parsed = parsePasswordHash(h);
    expect(await verifyPassword("correct horse battery staple", parsed)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", parsed)).toBe(false);
    expect(await verifyPassword("", parsed)).toBe(false);
    expect(await verifyPassword(undefined, parsed)).toBe(false);
    expect(await verifyPassword("x".repeat(5000), parsed)).toBe(false);
  });
  it("salts every hash", () => {
    expect(hashPassword("same password!", FAST)).not.toBe(hashPassword("same password!", FAST));
  });
  it("refuses malformed or oversized parameters", () => {
    const good = hashPassword("a-long-enough-password", FAST);
    const [, , r, p, salt, hash] = good.split("$");
    for (const bad of [
      "",
      "plain-password",
      `bcrypt$1024$${r}$${p}$${salt}$${hash}`,
      `scrypt$1000$${r}$${p}$${salt}$${hash}`, // not a power of two
      `scrypt$${2 ** 22}$${r}$${p}$${salt}$${hash}`, // too much memory
      `scrypt$1024$64$${p}$${salt}$${hash}`,
      `scrypt$1024$${r}$${p}$c2FsdA$${hash}`, // salt too short
      `scrypt$1024$${r}$${p}$${salt}$${hash}$extra`,
      `scrypt$1024$${r}$${p}$${salt}$not+base64url`,
    ]) {
      expect(parsePasswordHash(bad)).toBeNull();
    }
  });
  it("config takes RUNNER_ADMIN_PASSWORD_HASH and keeps no plain password", async () => {
    const h = hashPassword("from-the-hash-variable", FAST);
    const cfg = loadConfig({ RUNNER_ADMIN_PASSWORD_HASH: h });
    expect(cfg.redactValues).toEqual([]);
    expect(cfg.passwordHashFromPlain).toBeNull();
    expect(JSON.stringify(cfg)).not.toContain("from-the-hash-variable");
    expect(await verifyPassword("from-the-hash-variable", cfg.passwordHash)).toBe(true);
    expect(() => loadConfig({ RUNNER_ADMIN_PASSWORD_HASH: "nope" })).toThrow(/HASH/);
  });
  it("config hashes a plain RUNNER_ADMIN_PASSWORD at start and offers the hash", async () => {
    const cfg = loadConfig({ RUNNER_ADMIN_PASSWORD: "a-long-enough-password" });
    expect(cfg).not.toHaveProperty("password");
    expect(cfg.redactValues).toEqual(["a-long-enough-password"]);
    expect(await verifyPassword("a-long-enough-password", cfg.passwordHash)).toBe(true);
    const offered = parsePasswordHash(cfg.passwordHashFromPlain);
    expect(await verifyPassword("a-long-enough-password", offered)).toBe(true);
  });
});
