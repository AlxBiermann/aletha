import { describe, expect, it } from "vitest";
import {
  type DelosBundle,
  type DelosReceipt,
  type ReceiptCrypto,
  type ReceiptInput,
  canonicalJson,
  checkReceipt,
  delosBundleSchema,
  delosReceiptSchema,
  receiptReport,
} from "./index.ts";

// Delos's example, case `local-run` of `docs/architecture/receipt.md` (AlxBiermann/delos b6b1596).
const ID = "bel_01KB7R2M9Q4V6X8Z0A2C4E6G8J";
const HASH = "4f1c9a0e7d2b6c5a8e3f1d0b9c7a6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f";
const VALUE =
  "OSiGssMKO+1sL/wBLr/7ImCMINoaWa16M6U1KOVz/pFEUikhJ+oCCLSPDV55kxTYVCuVgMczmWUZL4lLePvpDg==";
const SIGNATURE = { alg: "ed25519", keyId: "local:receipt-fixture", value: VALUE } as const;
const URL_OF_REPORT = `http://127.0.0.1:4580/bundles/${ID}`;
const RECEIPT: DelosReceipt = {
  schema: 1,
  bundleId: ID,
  bundleSha256: "b5eb800d2da7274d521ee38c34931ccf3bbc2a93fd024fe53696d01861e4f7ce",
  signature: SIGNATURE,
  changeHash: HASH,
  isolation: "container",
  reportUrl: URL_OF_REPORT,
};
/** 64 hex digits: `digits` (two of them) repeated. */
const sha = (digits: string) => digits.repeat(32);
const BUNDLE: DelosBundle = {
  schema: 1,
  id: ID,
  repo: "AlxBiermann/delos",
  commit: "3a7f19c0d2e4b6a8c1e3f5a7b9d0c2e4f6a8b0c1",
  changeHash: HASH,
  issue: 27,
  pr: 81,
  featureMap: {
    app: "delos",
    sha256: "8d2e4f6a0b1c3d5e7f9a1b2c4d6e8f0a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e",
  },
  run: {
    id: "run_01KB7R1Z3N5P7R9T1V3X5Z7B9D",
    backend: "docker",
    isolation: "container",
    region: "local",
    readyMs: 1830,
  },
  verdict: { reviewer: "approve", proofs: "pass", gate: "green" },
  files: [
    {
      path: "evidence.json",
      role: "aletha-evidence",
      sha256: "c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2",
      bytes: 1874,
    },
    {
      path: "P1.txt",
      role: "transcript",
      sha256: "e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6",
      bytes: 412,
    },
    {
      path: "media/report.webm",
      role: "video",
      sha256: "a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
      bytes: 2483117,
    },
  ],
  createdAt: "2026-12-01T21:14:03Z",
  signature: SIGNATURE,
};

// `fixtures/receipt/vectors/local-run.signed-payload.txt`: the signed text, 1026 bytes.
const SIGNED = [
  `{"changeHash":"${HASH}","commit":"3a7f19c0d2e4b6a8c1e3f5a7b9d0c2e4f6a8b0c1",`,
  `"createdAt":"2026-12-01T21:14:03Z","featureMap":{"app":"delos",`,
  `"sha256":"8d2e4f6a0b1c3d5e7f9a1b2c4d6e8f0a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e"},"files":[`,
  `{"bytes":1874,"path":"evidence.json","role":"aletha-evidence",`,
  `"sha256":"c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2"},`,
  `{"bytes":412,"path":"P1.txt","role":"transcript",`,
  `"sha256":"e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6"},`,
  `{"bytes":2483117,"path":"media/report.webm","role":"video",`,
  `"sha256":"a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0"}],`,
  `"id":"${ID}","issue":27,"pr":81,"repo":"AlxBiermann/delos",`,
  `"run":{"backend":"docker","id":"run_01KB7R1Z3N5P7R9T1V3X5Z7B9D","isolation":"container",`,
  `"readyMs":1830,"region":"local"},"schema":1,`,
  `"signature":{"alg":"ed25519","keyId":"local:receipt-fixture"},`,
  `"verdict":{"gate":"green","proofs":"pass","reviewer":"approve"}}`,
].join("");
// `local-run.bundle-canonical.txt`, whose sha256 is the receipt's `bundleSha256`: the full bundle.
const CANONICAL = SIGNED.replace(
  `"keyId":"local:receipt-fixture"}`,
  `"keyId":"local:receipt-fixture","value":"${VALUE}"}`,
);

/** A stand-in for sha256: the spec's digest for its vector, a 32-bit FNV-1a spread otherwise. */
function fakeSha256(text: string): string {
  if (text === CANONICAL) return RECEIPT.bundleSha256;
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0").repeat(8);
}

/** What the signature signs, written from the spec: `signature` without `value`. */
function signedOf(bundle: DelosBundle): string {
  const { alg, keyId } = bundle.signature;
  return canonicalJson({ ...bundle, signature: { alg, keyId } });
}

interface Case {
  readonly bundle?: DelosBundle;
  readonly receipt?: DelosReceipt;
  /** The one text the fake key verifies; by default the spec's signed bytes. */
  readonly signed?: string;
  readonly input?: Partial<ReceiptInput>;
}

/** `edit` applied to a copy of the example bundle, signed again, with a receipt naming it. */
function resigned(edit: (bundle: DelosBundle) => void): Case {
  const bundle = structuredClone(BUNDLE);
  edit(bundle);
  const receipt = { ...RECEIPT, bundleSha256: fakeSha256(canonicalJson(bundle)) };
  return {
    bundle,
    receipt: { ...receipt, isolation: bundle.run.isolation },
    signed: signedOf(bundle),
  };
}

/** `checkReceipt` on the example for #27, with a fake port that records what it is asked. */
function check({ bundle = BUNDLE, receipt = RECEIPT, signed = SIGNED, input = {} }: Case = {}) {
  const calls = {
    verify: [] as string[],
    sha256: [] as string[],
    keys: [] as string[],
    changeHash: 0,
  };
  const crypto: ReceiptCrypto = {
    sha256: (text) => (calls.sha256.push(text), fakeSha256(text)),
    keyFits: (alg, pem) => pem === `${alg} key`,
    verify: (_alg, pem, text, value) => {
      calls.verify.push(text);
      return pem === "ed25519 key" && text === signed && value === VALUE;
    },
  };
  const result = checkReceipt(
    {
      issue: 27,
      minIsolation: "none",
      repo: "AlxBiermann/delos",
      receipt: { text: JSON.stringify(receipt, null, 2) },
      bundle: { text: JSON.stringify(bundle) },
      key: (keyId) => (
        calls.keys.push(keyId),
        keyId === SIGNATURE.keyId ? { text: "ed25519 key" } : "missing"
      ),
      currentChangeHash: () => (calls.changeHash++, HASH),
      ...input,
    },
    crypto,
  );
  return { result, calls, rule: result.ok ? "current" : result.rule };
}

/** The path of the first issue `schema` raises for `value`, or "accepted". */
function refusal(schema: typeof delosReceiptSchema | typeof delosBundleSchema, value: unknown) {
  const parsed = schema.safeParse(value);
  return parsed.success ? "accepted" : (parsed.error.issues[0]?.path.join(".") ?? "");
}

describe("receipt schema", () => {
  it("accepts the spec's example and refuses each malformed field by its path", () => {
    expect(refusal(delosReceiptSchema, RECEIPT)).toBe("accepted");
    const cases: [Record<string, unknown>, string][] = [
      [{ verified: true }, ""],
      [{ schema: 2 }, "schema"],
      [{ bundleId: ID.slice(4) }, "bundleId"],
      [{ bundleId: `${ID.slice(0, -1)}U` }, "bundleId"],
      [{ bundleSha256: "ABC".padEnd(64, "0") }, "bundleSha256"],
      [{ signature: { ...SIGNATURE, extra: 1 } }, "signature"],
      [{ signature: { ...SIGNATURE, alg: "rsa" } }, "signature.alg"],
      [{ signature: { ...SIGNATURE, keyId: "Local:x" } }, "signature.keyId"],
      [{ signature: { ...SIGNATURE, keyId: "local:a/b" } }, "signature.keyId"],
      [{ signature: { ...SIGNATURE, value: VALUE.slice(1) } }, "signature.value"],
      [{ signature: { ...SIGNATURE, value: `${VALUE.slice(0, 85)}B==` } }, "signature.value"],
      [{ isolation: "vm" }, "isolation"],
      [{ reportUrl: `ftp://h/${ID}` }, "reportUrl"],
      [{ reportUrl: "javascript:alert(1)" }, "reportUrl"],
      [{ reportUrl: `${URL_OF_REPORT}\n` }, "reportUrl"],
      [{ reportUrl: `http://h/\u001b[2K/${ID}` }, "reportUrl"],
      [{ reportUrl: `http://h/\u001b]8;;https://evil\u0007x\u001b]8;;\u0007/${ID}` }, "reportUrl"],
      [{ reportUrl: `http://h/\u202e/${ID}` }, "reportUrl"],
      [{ reportUrl: `https://h/${"a".repeat(2040)}` }, "reportUrl"],
    ];
    for (const [edit, path] of cases)
      expect(refusal(delosReceiptSchema, { ...RECEIPT, ...edit })).toBe(path);
  });
});

describe("bundle schema", () => {
  it("accepts the spec's example, a push without sandbox and every nullable field null", () => {
    expect(refusal(delosBundleSchema, BUNDLE)).toBe("accepted");
    const run = { ...BUNDLE.run, backend: "none", isolation: "none", readyMs: null };
    const nulls = {
      pr: null,
      featureMap: null,
      verdict: { reviewer: null, proofs: "pass", gate: null },
    };
    expect(refusal(delosBundleSchema, { ...BUNDLE, ...nulls, run })).toBe("accepted");
    const sandbox = { ...BUNDLE.run, baseImage: `node@sha256:${sha("0f")}` };
    const fraction = { createdAt: "2026-12-01T21:14:03.125Z", commit: sha("ab") };
    expect(refusal(delosBundleSchema, { ...BUNDLE, ...fraction, run: sandbox })).toBe("accepted");
  });

  it("refuses unknown fields at every level, another schema and malformed formats", () => {
    const file = BUNDLE.files[0];
    const cases: [Record<string, unknown>, string][] = [
      [{ note: "x" }, ""],
      [{ schema: 2 }, "schema"],
      [{ run: { ...BUNDLE.run, extra: 1 } }, "run"],
      [{ verdict: { ...BUNDLE.verdict, extra: 1 } }, "verdict"],
      [{ files: [{ ...file, extra: 1 }] }, "files.0"],
      [{ repo: "delos" }, "repo"],
      [{ repo: "AlxBiermann/.." }, "repo"],
      [{ repo: "-a/b" }, "repo"],
      [{ repo: "ä/b" }, "repo"],
      [{ repo: "a/b\n" }, "repo"],
      [{ repo: `${"a".repeat(40)}/b` }, "repo"],
      [{ featureMap: { ...BUNDLE.featureMap, extra: 1 } }, "featureMap"],
      [{ featureMap: { ...BUNDLE.featureMap, app: "Delos" } }, "featureMap.app"],
      [{ commit: "3A7F19C0D2E4B6A8C1E3F5A7B9D0C2E4F6A8B0C1" }, "commit"],
      [{ issue: 0 }, "issue"],
      [{ createdAt: "2026-12-01T21:14:03+01:00" }, "createdAt"],
      [{ files: [] }, "files"],
      [
        { files: Array.from({ length: 10_001 }, (_, i) => ({ ...file, path: `f${String(i)}` })) },
        "files",
      ],
      [{ files: [file, file] }, "files.1.path"],
      [{ files: [{ ...file, path: "a/../b" }] }, "files.0.path"],
      ...[
        "/etc/passwd",
        "~/a",
        "C:/a",
        "a\\b",
        "a/./b",
        "a/ /b",
        "a\u0000b",
        "a\u2028b",
        "a\u202eb",
      ].map((path): [Record<string, unknown>, string] => [
        { files: [{ ...file, path }] },
        "files.0.path",
      ]),
      [{ files: [{ ...file, path: "a//b" }] }, "files.0.path"],
      [{ files: [{ ...file, path: "a".repeat(1025) }] }, "files.0.path"],
      [{ files: [{ ...file, path: "bundle.json" }] }, "files.0.path"],
      [{ files: [{ ...file, role: "log" }] }, "files.0.role"],
      [{ files: [{ ...file, bytes: -1 }] }, "files.0.bytes"],
      [{ run: { ...BUNDLE.run, isolation: "none" } }, "run.isolation"],
      [{ run: { ...BUNDLE.run, backend: "none", isolation: "none" } }, "run.readyMs"],
      [{ run: { ...BUNDLE.run, baseImage: "node:22" } }, "run.baseImage"],
      [{ run: { ...BUNDLE.run, id: "run_x" } }, "run.id"],
    ];
    for (const [edit, path] of cases)
      expect(refusal(delosBundleSchema, { ...BUNDLE, ...edit })).toBe(path);
  });
});

describe("canonical form", () => {
  it("sorts keys by UTF-16 code units at every depth and keeps array order", () => {
    const value = { b: 1, a: { d: [3, 1, { z: true, Z: null }], c: "x\n" }, B: [] };
    expect(canonicalJson(value)).toBe(
      '{"B":[],"a":{"c":"x\\n","d":[3,1,{"Z":null,"z":true}]},"b":1}',
    );
  });

  it("is the spec's vector for its example, whatever the field order", () => {
    expect(canonicalJson(BUNDLE)).toBe(CANONICAL);
    const reversed = Object.fromEntries(Object.entries(BUNDLE).reverse());
    expect(canonicalJson(reversed)).toBe(CANONICAL);
  });

  it("signs the canonical bundle without signature.value and hashes it with the value", () => {
    const { result, calls } = check();
    expect(result.ok).toBe(true);
    expect(calls.verify).toEqual([SIGNED]);
    expect(calls.sha256).toEqual([CANONICAL]);
    expect(SIGNED).not.toContain(VALUE);
  });
});

describe("checkReceipt", () => {
  it("finds the spec's example current", () => {
    expect(check().result).toEqual({
      ok: true,
      bundleId: ID,
      issue: 27,
      keyId: "local:receipt-fixture",
      local: true,
      isolation: "container",
      reportUrl: URL_OF_REPORT,
    });
  });

  it("returns the report link as the URL parser normalizes it", () => {
    const receipt = { ...RECEIPT, reportUrl: `HTTP://127.0.0.1:4580/x/../bundles/${ID}` };
    expect(check({ receipt }).result).toMatchObject({ reportUrl: URL_OF_REPORT });
  });

  it("reports a missing base before a missing receipt", () => {
    const input = { repo: null, receipt: "missing", bundle: "missing" } as const;
    expect(check({ input }).rule).toBe("base-missing");
  });

  it("refuses missing, oversize and malformed files by their own rule", () => {
    expect(check({ input: { receipt: "missing" } }).rule).toBe("receipt-missing");
    const oversize = check({ input: { receipt: "oversize" } }).result;
    expect(oversize).toEqual({
      ok: false,
      rule: "receipt-invalid",
      detail: ".delos/receipts/27.json is larger than 16384 bytes",
    });
    expect(check({ input: { receipt: { text: "{" } } }).rule).toBe("receipt-invalid");
    expect(check({ receipt: { ...RECEIPT, schema: 2 } as unknown as DelosReceipt }).rule).toBe(
      "receipt-invalid",
    );
    expect(check({ input: { bundle: "missing" } }).rule).toBe("bundle-missing");
    expect(check({ input: { bundle: "oversize" } }).rule).toBe("bundle-invalid");
    expect(check({ input: { receipt: "irregular" } }).result).toEqual({
      ok: false,
      rule: "receipt-invalid",
      detail: ".delos/receipts/27.json is not a regular file",
    });
    expect(check({ input: { bundle: "irregular" } }).rule).toBe("bundle-invalid");
    expect(check({ bundle: { ...BUNDLE, note: 1 } as DelosBundle }).rule).toBe("bundle-invalid");
  });

  it("refuses a bundle edited after signing, then a receipt naming another bundle", () => {
    expect(check({ bundle: { ...BUNDLE, issue: 28 } }).rule).toBe("bundle-hash");
    const other = `http://127.0.0.1:4580/bundles/bel_01KB7R2M9Q4V6X8Z0A2C4E6G8K?to=/${ID}`;
    for (const edit of [
      { reportUrl: other },
      { isolation: "microvm" },
      { changeHash: sha("00") },
    ] as const)
      expect(check({ receipt: { ...RECEIPT, ...edit } }).rule).toBe("receipt-mismatch");
    const keyId = { ...SIGNATURE, keyId: "delos-eu:bundles" };
    expect(check({ receipt: { ...RECEIPT, signature: keyId } }).rule).toBe("receipt-mismatch");
  });

  it("refuses a key not pinned, an oversize or unfitting key, and a bad signature", () => {
    expect(check().calls.keys).toEqual(["local:receipt-fixture"]);
    expect(check({ input: { key: () => "missing" } }).rule).toBe("key-missing");
    expect(check({ input: { key: () => "oversize" } }).rule).toBe("key-invalid");
    expect(check({ input: { key: () => "irregular" } }).rule).toBe("key-invalid");
    expect(check({ input: { key: () => ({ text: "ecdsa-p256-sha256 key" }) } }).rule).toBe(
      "key-invalid",
    );
    const edited = resigned((bundle) => (bundle.verdict.proofs = "fail"));
    expect(check({ ...edited, signed: SIGNED }).rule).toBe("signature");
  });

  it("compares repo and ciRepo ASCII case-insensitively", () => {
    expect(check({ input: { repo: "alxbiermann/DELOS" } }).rule).toBe("current");
    expect(check({ input: { repo: "AlxBiermann/delos-twin" } }).rule).toBe("repo");
    expect(check({ input: { ciRepo: "alxbiermann/delos" } }).rule).toBe("current");
    expect(check({ input: { ciRepo: "someone/delos" } }).rule).toBe("repo");
  });

  it("refuses another issue and a stale change, calling currentChangeHash only when stale is reached", () => {
    const issue = check({ input: { issue: 28 } });
    expect([issue.rule, issue.calls.changeHash]).toEqual(["issue", 0]);
    const late = check({ input: { key: () => "missing" } });
    expect(late.calls.changeHash).toBe(0);
    const stale = check({ input: { currentChangeHash: () => sha("00") } });
    expect(stale.rule).toBe("stale");
    expect(check().calls.changeHash).toBe(1);
  });

  it("lets gate null and reviewer null pass and refuses a failed verdict", () => {
    const passing = resigned(
      (bundle) => (bundle.verdict = { reviewer: null, proofs: "pass", gate: null }),
    );
    expect(check(passing).rule).toBe("current");
    const failing: DelosBundle["verdict"][] = [
      { reviewer: "approve", proofs: "pass", gate: "red" },
      { reviewer: "approve", proofs: "fail", gate: "green" },
      { reviewer: "changes-requested", proofs: "pass", gate: null },
    ];
    for (const verdict of failing)
      expect(check(resigned((bundle) => (bundle.verdict = verdict))).rule).toBe("verdict");
  });

  it("refuses isolation below minIsolation and admits it at the minimum", () => {
    expect(check({ input: { minIsolation: "gvisor" } }).rule).toBe("isolation");
    expect(check({ input: { minIsolation: "container" } }).rule).toBe("current");
  });

  it("reports the earlier of two broken rules", () => {
    const both = resigned((bundle) => ((bundle.issue = 28), (bundle.verdict.gate = "red")));
    expect(check(both).rule).toBe("issue");
  });
});

describe("receiptReport", () => {
  it("renders a current receipt as the spec's example line, and an instance key as signed by it", () => {
    expect(receiptReport(check().result)).toBe(
      `receipt ok: ${ID} for #27, locally signed (local:receipt-fixture), isolation container; unsigned link ${URL_OF_REPORT}`,
    );
    const instance = { ...check().result, keyId: "delos-eu:bundles", local: false } as const;
    expect(receiptReport(instance)).toContain(", signed by delos-eu:bundles, isolation container;");
  });

  it("names the broken rule, what broke and its fix", () => {
    const line = (input: Partial<ReceiptInput>) => receiptReport(check({ input }).result);
    expect(line({ repo: null })).toMatch(
      /^receipt base-missing: refs\/remotes\/origin\/main or .+; fix: `git fetch origin main`$/,
    );
    expect(line({ key: () => "missing" })).toMatch(
      /^receipt key-missing: refs\/remotes\/origin\/main has no \.delos\/keys\/local\/receipt-fixture\.pub; fix: pin the key on main under \.delos\/keys\/<origin>\/<name>\.pub$/,
    );
    expect(line({ currentChangeHash: () => sha("00") })).toMatch(
      /^receipt stale: .+; fix: run `delos run` or MCP `verify_run` again$/,
    );
  });

  it("keeps a red line one line, writing control, bidi and format characters as escapes", () => {
    const detail = "a\nb\u001b[31m\u202ec\u200fd\u200b\ufeff";
    expect(receiptReport({ ok: false, rule: "repo", detail })).toBe(
      "receipt repo: a\\u{a}b\\u{1b}[31m\\u{202e}c\\u{200f}d\\u{200b}\\u{feff}; fix: run `delos run` or MCP `verify_run` again",
    );
    const evil = { ...RECEIPT, "x\n\u001b[31mevil\u200fa\u200bb": 1 } as DelosReceipt;
    expect(receiptReport(check({ receipt: evil }).result)).toMatch(
      /^receipt receipt-invalid: [^\p{Cc}\p{Cf}]+$/u,
    );
  });
});
