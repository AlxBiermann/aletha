import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { boundedMatcher, findSecretsInBytes, unsafePattern } from "./audit-scan.ts";

// The product's preflight scan against Stage 0's byte scanner (`gate:secrets`), imported by URL:
// both must find the same families on the same lines. Every secret-shaped value is built here at
// run time, so this file holds none.

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const stage0 = (await import(
  pathToFileURL(join(REPO_ROOT, "tools/gate/checks/secrets.mjs")).href
)) as {
  findSecretsInBytes: (buffer: Buffer) => unknown[];
  SECRET_PATTERNS: readonly { family: string }[];
};

const alnum = (n: number) => "aZ0".repeat(n).slice(0, n);
const upper = (n: number) => "K7".repeat(n).slice(0, n);

/** One example per family as Stage 0 defines it today. */
const FAMILIES: Record<string, string> = {
  "GitHub token": `${["gh", "p_"].join("")}${alnum(36)}`,
  "GitHub OAuth token": `${["gh", "o_"].join("")}${alnum(36)}`,
  "GitHub user token": `${["gh", "u_"].join("")}${alnum(36)}`,
  "GitHub refresh token": `${["gh", "r_"].join("")}${alnum(36)}`,
  "GitHub installation token": `${["gh", "s_"].join("")}12345_${alnum(40)}.x-y`,
  "GitHub fine-grained token": `${["github", "_pat_"].join("")}${alnum(82)}`,
  "AWS access key id": `${["AK", "IA"].join("")}${upper(16)}`,
  "AWS session key id": `${["AS", "IA"].join("")}${upper(16)}`,
  "private key": `${["-----BEGIN", " RSA PRIVATE"].join("")} KEY-----`,
  "OpenSSH private key": `${["-----BEGIN", " OPENSSH PRIVATE"].join("")} KEY-----`,
  "PGP private key block": `${["-----BEGIN", " PGP PRIVATE"].join("")} KEY BLOCK-----`,
  "Slack token": `${["xo", "xb-"].join("")}${alnum(24)}`,
  "npm token": `${["np", "m_"].join("")}${alnum(36)}`,
};

/** Shapes one character or boundary away from a family: neither scanner may report them. */
const NEAR_MISSES: Record<string, string> = {
  "short GitHub token": `${["gh", "p_"].join("")}${alnum(35)}`,
  "long GitHub token": `${["gh", "p_"].join("")}${alnum(37)}`,
  "GitHub token in a word": `x${["gh", "p_"].join("")}${alnum(36)}`,
  "GitHub token with a hyphen after": `${["gh", "p_"].join("")}${alnum(36)}-x`,
  "unknown GitHub kind": `${["gh", "x_"].join("")}${alnum(36)}`,
  "short installation token": `${["gh", "s_"].join("")}${alnum(35)}`,
  "lowercase AWS key": `${["AK", "IA"].join("")}${upper(16).toLowerCase()}`,
  "AWS key in a word": `Z${["AK", "IA"].join("")}${upper(16)}`,
  "public key": `${["-----BEGIN", " PUBLIC"].join("")} KEY-----`,
  "short Slack token": `${["xo", "xb-"].join("")}${alnum(9)}`,
  "unknown Slack kind": `${["xo", "xz-"].join("")}${alnum(24)}`,
  "short npm token": `${["np", "m_"].join("")}${alnum(35)}`,
};

/** The byte forms each value is scanned in: plain, between other lines, UTF-16, beside bad bytes. */
function shapes(value: string): Record<string, Buffer> {
  return {
    plain: Buffer.from(value),
    "third line": Buffer.from(`one\ntwo ${value} three\nfour`),
    "NUL-interleaved (UTF-16LE)": Buffer.from(`line\n${value}\n`, "utf16le"),
    "NUL-interleaved (UTF-16BE)": Buffer.from(`\n${value}`, "utf16le").swap16(),
    "invalid bytes around": Buffer.concat([
      Buffer.from([0xff, 0x20]),
      Buffer.from(value),
      Buffer.from([0x20, 0xc3]),
    ]),
    "invalid byte inside": Buffer.concat([
      Buffer.from(value.slice(0, 6)),
      Buffer.from([0xfe]),
      Buffer.from(value.slice(6)),
    ]),
    "NUL inside": Buffer.from(`${value.slice(0, 6)}\0${value.slice(6)}`),
  };
}

function cases(values: Record<string, string>): [string, Buffer][] {
  return Object.entries(values).flatMap(([name, value]) =>
    Object.entries(shapes(value)).map(([shape, bytes]): [string, Buffer] => [
      `${name}, ${shape}`,
      bytes,
    ]),
  );
}

describe("secret scan parity", () => {
  it.each(cases(FAMILIES))("%s: the same findings as Stage 0", (_, bytes) => {
    expect(findSecretsInBytes(bytes)).toEqual(stage0.findSecretsInBytes(bytes));
  });

  it.each(Object.entries(FAMILIES))("%s: found in the plain and the UTF-16 forms", (_, value) => {
    const forms = shapes(value);
    for (const shape of [
      "plain",
      "third line",
      "NUL-interleaved (UTF-16LE)",
      "invalid bytes around",
    ]) {
      expect(findSecretsInBytes(forms[shape] ?? Buffer.alloc(0))).toHaveLength(1);
    }
  });

  it.each(cases(NEAR_MISSES))("%s: the same findings as Stage 0", (_, bytes) => {
    expect(findSecretsInBytes(bytes)).toEqual(stage0.findSecretsInBytes(bytes));
  });

  it.each(Object.entries(NEAR_MISSES))("%s: no finding", (_, value) => {
    expect(findSecretsInBytes(Buffer.from(value))).toEqual([]);
  });

  it("has an example of every family Stage 0 knows, each found as that family", () => {
    const found = Object.values(FAMILIES).flatMap((value) =>
      findSecretsInBytes(Buffer.from(value)).map((f) => f.family),
    );
    expect(new Set(found)).toEqual(new Set(stage0.SECRET_PATTERNS.map((p) => p.family)));
  });

  it("names line, family and prefix only, as Stage 0, for several secrets in one text", () => {
    const text = `${FAMILIES["npm token"] ?? ""}\nplain\n${FAMILIES["Slack token"] ?? ""} ${FAMILIES["GitHub token"] ?? ""}\n`;
    const bytes = Buffer.from(text, "utf16le");
    const findings = findSecretsInBytes(bytes);
    expect(findings).toEqual(stage0.findSecretsInBytes(bytes));
    expect(findings.map((f) => f.line)).toEqual([1, 3, 3]);
    expect(JSON.stringify(findings)).not.toContain(alnum(20));
  });

  it("reads a view into a larger buffer only within its bounds", () => {
    const whole = Buffer.from(`${FAMILIES["npm token"] ?? ""}\nclean text\n`);
    const view = whole.subarray(whole.indexOf("clean"));
    expect(findSecretsInBytes(view)).toEqual([]);
  });
});

describe("bounded matcher", () => {
  const match = boundedMatcher();

  it("gives the first match in UTF-16 offsets, with flag m", () => {
    expect(match("^b+", "aa\nbbb\nbb")).toEqual({ index: 3, length: 3 });
    expect(match("é(x)", "aé\nséx")).toEqual({ index: 4, length: 2 });
    expect(match("zz", "abc")).toBeNull();
  });

  it("refuses a backreference, an overlong or invalid pattern without running it", () => {
    for (const pattern of ["(a)\\1", "(?<n>a)\\k<n>", "a".repeat(1_025), "(", "\\\\1"]) {
      expect(unsafePattern(pattern)).toBe(true);
      expect(match(pattern, "aa")).toBe("refused");
    }
    expect(unsafePattern("Tests +[1-9][0-9]* passed")).toBe(false);
  });

  it("stops a catastrophic search and stays usable after it", () => {
    expect(match("^(a+)+$", `${"a".repeat(40)}!`)).toBe("refused");
    expect(match("a!", `${"a".repeat(40)}!`)).toEqual({ index: 39, length: 2 });
  });

  it("refuses a text over its bound", () => {
    expect(match("x", "y".repeat(1_048_577))).toBe("refused");
  });
});
