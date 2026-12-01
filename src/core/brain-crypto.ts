/**
 * "Take your brain to go" — the encryption of the secrets inside a
 * `.dbrain` file (only when the owner ticks "Include secrets").
 *
 *   - Key: scrypt (node:crypto) of the owner's passphrase with a random
 *     16-byte salt, N = 2^15, r = 8, p = 1 → 32 bytes. The parameters are
 *     written next to the ciphertext so a later version can raise them.
 *   - Cipher: AES-256-GCM, random 12-byte IV, 16-byte tag. The additional
 *     data binds the ciphertext to its file (`aad`, the file id), so a
 *     secrets block cannot be moved into another export unnoticed.
 *   - The passphrase is never stored, logged or sent back. A wrong
 *     passphrase and a modified ciphertext fail the same way (GCM tag).
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from "node:crypto";

export const SECRETS_CIPHER = "aes-256-gcm";
export const SECRETS_KDF = "scrypt";
/** Shortest passphrase accepted (the UI shows a strength hint on top). */
export const MIN_PASSPHRASE_LENGTH = 10;
const MAX_PASSPHRASE_LENGTH = 1024;
const DEFAULT_PARAMS = { N: 32768, r: 8, p: 1 } as const;
/** Refuse parameters that would make decryption a denial of service. */
const MAX_N = 1 << 20;

export interface SealedSecrets {
  v: 1;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  cipher: "aes-256-gcm";
  iv: string;
  tag: string;
  /** Base64 ciphertext of the JSON payload. */
  data: string;
}

export class SecretsError extends Error {
  constructor(
    readonly code: "weak_passphrase" | "wrong_passphrase" | "unreadable",
    message: string
  ) {
    super(message);
    this.name = "SecretsError";
  }
}

function deriveKey(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(
      passphrase.normalize("NFKC"),
      salt,
      32,
      // maxmem: 128 * N * r bytes plus headroom (32 MB at the defaults).
      { N: params.N, r: params.r, p: params.p, maxmem: 256 * params.N * params.r + 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
}

/**
 * The AES-256-GCM primitive shared by the `.dbrain` secrets block (above,
 * key from a passphrase) and the instance's secret store (secret-box.ts,
 * key from the master key): random 12-byte IV, 16-byte tag, `aad` bound.
 */
export function aesGcmSeal(
  key: Buffer,
  plaintext: Buffer,
  aad: string
): { iv: Buffer; tag: Buffer; data: Buffer } {
  const iv = randomBytes(12);
  const cipher = createCipheriv(SECRETS_CIPHER, key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}

/** Inverse of `aesGcmSeal`. Throws on a wrong key, a wrong `aad` or a modified ciphertext. */
export function aesGcmOpen(
  key: Buffer,
  iv: Buffer,
  tag: Buffer,
  data: Buffer,
  aad: string
): Buffer {
  // A short tag would weaken the authentication: accept exactly 16 bytes.
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Malformed ciphertext");
  const decipher = createDecipheriv(SECRETS_CIPHER, key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export function checkPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new SecretsError(
      "weak_passphrase",
      `Choose a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`
    );
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw new SecretsError("weak_passphrase", "This passphrase is too long.");
  }
  return passphrase;
}

/** Encrypt a JSON-serialisable payload with a passphrase. */
export async function sealSecrets(
  payload: unknown,
  passphrase: string,
  aad: string
): Promise<SealedSecrets> {
  checkPassphrase(passphrase);
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, DEFAULT_PARAMS);
  const { iv, tag, data } = aesGcmSeal(key, Buffer.from(JSON.stringify(payload), "utf8"), aad);
  return {
    v: 1,
    kdf: { name: SECRETS_KDF, ...DEFAULT_PARAMS, salt: salt.toString("base64") },
    cipher: SECRETS_CIPHER,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: data.toString("base64"),
  };
}

function isSealed(v: unknown): v is SealedSecrets {
  if (!v || typeof v !== "object") return false;
  const s = v as Partial<SealedSecrets>;
  const k = s.kdf;
  return (
    s.v === 1 &&
    s.cipher === SECRETS_CIPHER &&
    !!k &&
    k.name === SECRETS_KDF &&
    Number.isInteger(k.N) &&
    k.N >= 1024 &&
    k.N <= MAX_N &&
    (k.N & (k.N - 1)) === 0 &&
    Number.isInteger(k.r) &&
    k.r >= 1 &&
    k.r <= 32 &&
    Number.isInteger(k.p) &&
    k.p >= 1 &&
    k.p <= 4 &&
    typeof k.salt === "string" &&
    typeof s.iv === "string" &&
    typeof s.tag === "string" &&
    typeof s.data === "string"
  );
}

/** Decrypt a sealed block. Throws `SecretsError("wrong_passphrase")` on any authentication failure. */
export async function openSecrets(
  sealed: unknown,
  passphrase: unknown,
  aad: string
): Promise<unknown> {
  if (!isSealed(sealed)) {
    throw new SecretsError("unreadable", "The secrets in this file are unreadable.");
  }
  if (typeof passphrase !== "string" || !passphrase) {
    throw new SecretsError("wrong_passphrase", "Type the passphrase chosen at export.");
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw new SecretsError("wrong_passphrase", "This passphrase is not the right one.");
  }
  const key = await deriveKey(passphrase, Buffer.from(sealed.kdf.salt, "base64"), sealed.kdf);
  try {
    const plain = aesGcmOpen(
      key,
      Buffer.from(sealed.iv, "base64"),
      Buffer.from(sealed.tag, "base64"),
      Buffer.from(sealed.data, "base64"),
      aad
    );
    return JSON.parse(plain.toString("utf8")) as unknown;
  } catch {
    throw new SecretsError(
      "wrong_passphrase",
      "This passphrase does not open the secrets of this file (or the file was changed)."
    );
  }
}
