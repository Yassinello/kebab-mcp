/**
 * "Take your brain to go" — a plain-words strength hint for the passphrase
 * that protects the secrets of a `.dbrain` file. Pure (browser and server).
 * It is a hint, not a rule: the server only enforces the minimum length.
 */

export type PassphraseStrength = "too-short" | "weak" | "fair" | "strong";

const COMMON = [
  "password",
  "passphrase",
  "doggybrain",
  "123456",
  "qwerty",
  "azerty",
  "letmein",
  "welcome",
];

/** Rough entropy estimate in bits (character classes × length, repeats penalised). */
function estimateBits(p: string): number {
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/[0-9]/.test(p)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(p)) pool += 20;
  const unique = new Set(p).size;
  const effectiveLength = Math.min(p.length, unique * 2);
  return effectiveLength * Math.log2(Math.max(pool, 2));
}

export function passphraseStrength(p: string, minLength = 10): PassphraseStrength {
  if (p.length < minLength) return "too-short";
  const lower = p.toLowerCase();
  if (COMMON.some((c) => lower.includes(c)) && p.length < 20) return "weak";
  const bits = estimateBits(p);
  // A sentence of several words is strong even in lowercase.
  const words = p
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3).length;
  if (bits >= 80 || words >= 4) return "strong";
  if (bits >= 55 || words >= 3) return "fair";
  return "weak";
}

export const STRENGTH_TEXT: Record<PassphraseStrength, string> = {
  "too-short": "Too short",
  weak: "Weak: add words or characters",
  fair: "Fair: one more word makes it strong",
  strong: "Strong",
};
