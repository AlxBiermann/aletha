import { createHash, createPublicKey, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { ReceiptCrypto, SignatureAlg } from "@aletha/core";

// `checkReceipt`'s sha256 and signature checks on `node:crypto` alone.

/** One SPKI PEM block and nothing else: no private key, no certificate, no second block. */
const SPKI_PEM =
  /^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]{1,76}\r?\n)+-----END PUBLIC KEY-----\r?\n?$/;

/** Half the order n of P-256: a signature whose `s` is above it is refused (low-s, as Delos signs). */
const P256_HALF_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n >> 1n;

/** The public key in `pem` when it is one SPKI PEM block, else null. */
function publicKey(pem: string): KeyObject | null {
  if (!SPKI_PEM.test(pem)) return null;
  try {
    return createPublicKey({ key: pem, format: "pem" });
  } catch (error) {
    // OpenSSL can reject the PEM envelope or the encoded key. Never report its decoder text.
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      error.code.startsWith("ERR_OSSL_")
    )
      return null;
    throw error;
  }
}

/** Whether `key` is of the type `alg` signs with: Ed25519, or EC on P-256 (`prime256v1`). */
function fits(alg: SignatureAlg, key: KeyObject): boolean {
  if (alg === "ed25519") return key.asymmetricKeyType === "ed25519";
  return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
}

/** Whether the `s` half of an IEEE P1363 P-256 signature (`r‖s`, 32 bytes each) is low. */
function lowS(signature: Buffer): boolean {
  return BigInt(`0x${signature.subarray(32).toString("hex")}`) <= P256_HALF_ORDER;
}

export const nodeReceiptCrypto: ReceiptCrypto = {
  sha256: (text) => createHash("sha256").update(text, "utf8").digest("hex"),
  keyFits: (alg, pem) => {
    const key = publicKey(pem);
    return key !== null && fits(alg, key);
  },
  verify: (alg, pem, signedText, value) => {
    const key = publicKey(pem);
    const signature = Buffer.from(value, "base64");
    if (key === null || !fits(alg, key) || signature.length !== 64) return false;
    const data = Buffer.from(signedText, "utf8");
    if (alg === "ed25519") return verify(null, data, key, signature);
    if (!lowS(signature)) return false;
    return verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  },
};
