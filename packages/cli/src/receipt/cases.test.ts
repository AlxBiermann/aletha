import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalJson, checkReceipt, delosReceiptSchema } from "@aletha/core";
import type { DelosBundle, DelosFile, Isolation } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { nodeReceiptCrypto } from "./crypto.ts";

// Delos's own cases (`fixtures/delos-receipt/`, copied unchanged, `source.json` names whence),
// each judged by `checkReceipt` with the Node adapter: `keys/` stands for the keys on the base
// ref, a case's `repo` for its `board.repo` (null: no base ref), a missing receipt or bundle is
// null. `expect` is `current` or the rule broken first.

const CASES_DIR = resolve(import.meta.dirname, "../../../../fixtures/delos-receipt");

interface DelosCase {
  readonly name: string;
  readonly repo: string | null;
  readonly issue: number;
  readonly currentChangeHash: string;
  readonly minIsolation: Isolation;
  readonly expect: string;
  readonly receipt: unknown;
  readonly bundle: unknown;
}

const CASES = JSON.parse(readFileSync(join(CASES_DIR, "cases.json"), "utf8")) as DelosCase[];

/** A case's file as the work tree would hold it: absent when null. */
function fileOf(value: unknown): DelosFile {
  return value === null ? "missing" : { text: JSON.stringify(value) };
}

/** The key file of `keyId` `<origin>:<name>` under `keys/`, as if pinned on the base ref. */
function keyOf(keyId: string): DelosFile {
  const [origin = "", name = ""] = keyId.split(":");
  const path = join(CASES_DIR, "keys", origin, `${name}.pub`);
  return existsSync(path) ? { text: readFileSync(path, "utf8") } : "missing";
}

describe("Delos receipt cases", () => {
  it("holds Delos's 34 cases", () => {
    expect(CASES).toHaveLength(34);
  });

  it.each(CASES)("Delos case $name gets $expect", (item) => {
    const result = checkReceipt(
      {
        issue: item.issue,
        minIsolation: item.minIsolation,
        repo: item.repo,
        receipt: fileOf(item.receipt),
        bundle: fileOf(item.bundle),
        key: keyOf,
        currentChangeHash: () => item.currentChangeHash,
      },
      nodeReceiptCrypto,
    );
    expect(result.ok ? "current" : result.rule).toBe(item.expect);
  });

  it("writes the canonical bundle and the signed text of local-run as the vectors, byte for byte", () => {
    const vectors = join(CASES_DIR, "vectors");
    const bundle = CASES.find(({ name }) => name === "local-run")?.bundle as DelosBundle;
    expect(canonicalJson(bundle)).toBe(
      readFileSync(join(vectors, "local-run.bundle-canonical.txt"), "utf8"),
    );
    const { alg, keyId } = bundle.signature;
    expect(canonicalJson({ ...bundle, signature: { alg, keyId } })).toBe(
      readFileSync(join(vectors, "local-run.signed-payload.txt"), "utf8"),
    );
  });
});

interface SchemaCase {
  readonly name: string;
  readonly path?: readonly (string | number)[];
  readonly value: unknown;
}

function schemaCases(file: string): SchemaCase[] {
  return JSON.parse(readFileSync(join(CASES_DIR, file), "utf8")) as SchemaCase[];
}

describe("Delos receipt schema cases", () => {
  it.each(schemaCases("schema.valid.json"))("accepts the receipt $name", ({ value }) => {
    expect(delosReceiptSchema.safeParse(value).error).toBeUndefined();
  });

  it.each(schemaCases("schema.invalid.json"))(
    "rejects the receipt $name at the path it names",
    ({ value, path }) => {
      const issues = delosReceiptSchema.safeParse(value).error?.issues ?? [];
      expect(issues.map((issue) => issue.path)).toContainEqual(path);
    },
  );
});
